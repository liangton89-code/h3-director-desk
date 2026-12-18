// 右侧 AI 副驾：把面板里的对话交给当前「已接入」的外部 agent 执行。
// 现阶段接入的是 DSH（MCP 客户端），由这里 spawn 它的无头模式，并把事件流原样转给前端。
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { spawn } from "node:child_process";
import * as store from "./store.mjs";
import * as agentdoc from "./agentdoc.mjs";
import * as refs from "./refs.mjs";
import { beginPreviewTurn, endPreviewTurn } from "./tools.mjs";
import { chatDoubao } from "./doubao.mjs";
import { translateText } from "./translate.mjs";
import * as storyline from "./storyline.mjs";

const DSH_DIR_DEFAULT = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "Programs", "DeepSeek Harness");

function findDsh() {
  const exe = process.env.DSH_EXECUTABLE || path.join(DSH_DIR_DEFAULT, "DeepSeek Harness.exe");
  const bin = path.join(path.dirname(exe), "resources", "app.asar", "dsh", "node_modules", "@deepseek-ai", "dsh", "lib", "bin.js");
  if (!fs.existsSync(exe) || !fs.existsSync(bin)) return null;
  return { exe, bin };
}

const SCOPE_FILE = () => path.join(store.DATA_DIR, "copilot-scope.json");

function lockScope(scope) {
  return {
    projectId: String(scope?.projectId || ""),
    kind: String(scope?.kind || ""),
    id: String(scope?.id || "")
  };
}

function writeDoubaoScope(scope) {
  const file = SCOPE_FILE();
  fs.mkdirSync(store.DATA_DIR, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ ...lockScope(scope), at: Date.now() }), "utf8");
}

function clearDoubaoScope() {
  try {
    fs.unlinkSync(SCOPE_FILE());
  } catch {
    /* 没有就算了 */
  }
}

// 给 headless profile 补上：已保存账号凭证 + 工作台 MCP
function patchFile({ preview = false, scope = null } = {}) {
  const nodeCandidates = [
    process.env.NODE_EXE,
    "C:\\Program Files\\nodejs\\node.exe",
    path.join(process.env.ProgramFiles || "C:\\Program Files", "nodejs", "node.exe")
  ].filter(Boolean);
  const node = nodeCandidates.find((file) => fs.existsSync(file)) || "node";
  const mcp = path.join(store.ROOT, "server", "mcp.mjs");
  const workbench = `http://127.0.0.1:${process.env.PORT || 8787}`;
  const scopeJson = JSON.stringify(lockScope(scope)).replace(/'/g, "''");
  const yml = `# 由工作台 AI 副驾自动生成
- id: credentials
  disabled: false
- id: authorization
  disabled: false
- id: deepseek-account
  disabled: false
- insert:
    - id: mcp-h3desk
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: h3desk
        transport: stdio
        command: '${node.replace(/'/g, "''")}'
        args:
          - '${mcp.replace(/\\/g, "/").replace(/'/g, "''")}'
        env:
          H3DESK_WORKBENCH: '${workbench}'
          H3DESK_PREVIEW: '${preview ? "shot" : ""}'
          H3DESK_SCOPE: '${scopeJson}'
        toolCallTimeoutMs: 120000
        failOnStartupError: false
        reconnect: { enabled: true, initialDelayMs: 500, maxDelayMs: 30000, maxAttempts: 10 }
`;
  const file = path.join(
    store.DATA_DIR,
    `copilot-patch-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}.yml`
  );
  fs.mkdirSync(store.DATA_DIR, { recursive: true });
  fs.writeFileSync(file, yml, "utf8");
  return file;
}

function pickClient(link, agentKey) {
  const all = link?.clients || [];
  if (agentKey) return all.find((row) => row.key === agentKey) || null;
  return all.find((row) => row.online) || null;
}

function dshPrompt({ message, projectId, projectTitle, preview }) {
  const project = projectId ? `当前项目：${projectTitle || ""}（id: ${projectId}）` : "当前没有选择项目";
  const how = preview
    ? `这次是网页副驾的改动预览：如果用户是要改上面选中的分镜词，不要调用 shot_prompt_save / shot_prompt_edit（会被拦截），也不要先读 skill 或扫描其他镜头；直接按消息里的要求回复改后的完整分镜词（放在 \`\`\`prompt 代码块里），工作台会生成改动预览，用户点「应用」后才写入；如果用户不是要改这一镜的分镜词，照常完成即可。`
    : `需要生成/改写内容时，先读对应的 context（以及 skill_read 看模板），再保存。`;
  return (
    `你是 H3 导演工作台的右侧「AI 副驾」。用户在工作台里对你说话，请直接完成需求。\n` +
    `规则：工作台里的项目、剧本、分镜、资产、时间线等数据，只能通过 mcp__h3desk__ 工具读取和修改；` +
    `不要使用 pwsh、读文件、搜索源码等开发工具去查工作台数据，也不要修改工作台源码。` +
    `你只处理消息里【当前界面】指定的那一个对象：不要修改其他对象，也不要扫描或改动整个项目；` +
    `如果消息说没有选中可编辑的对象，就只回答或提示用户先在左边点选要处理的对象，不要调用写入工具（会被拦截）。` +
    how +
    `完成后用简短中文说明做了什么。\n${project}\n\n用户说：${message}`
  );
}

function dshChat({ message, projectId, projectTitle, sessionId, preview, scope, rawPrompt }, onLine, onSpawn) {
  const paths = findDsh();
  if (!paths) {
    onLine({ type: "error", message: "找不到 DeepSeek Harness（DSH）安装路径，可设置环境变量 DSH_EXECUTABLE 指向 DeepSeek Harness.exe" });
    return Promise.resolve(null);
  }
  const patch = patchFile({ preview, scope });
  const args = [paths.bin, "--profile", "headless", "--patch", patch, "--json"];
  if (sessionId) args.push("--session-id", sessionId);
  args.push("--add-dir", store.ROOT, "-");
  return new Promise((resolve) => {
    const child = spawn(paths.exe, args, {
      cwd: store.ROOT,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: "1",
        H3DESK_WORKBENCH: `http://127.0.0.1:${process.env.PORT || 8787}`
      },
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"]
    });
    onSpawn?.(child);
    let buf = "";
    let err = "";
    let finalSession = sessionId || "";
    let sawFinal = false;
    const handle = (line) => {
      const text = line.trim();
      if (!text) return;
      let event;
      try {
        event = JSON.parse(text);
      } catch {
        return;
      }
      if (event.type === "session" && event.sessionId) finalSession = String(event.sessionId);
      if (event.type === "final") sawFinal = true;
      onLine(event);
    };
    child.stdout.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      let cut = buf.indexOf("\n");
      while (cut >= 0) {
        handle(buf.slice(0, cut));
        buf = buf.slice(cut + 1);
        cut = buf.indexOf("\n");
      }
    });
    child.stderr.on("data", (chunk) => {
      err += chunk.toString("utf8");
      if (err.length > 8000) err = err.slice(-8000);
    });
    child.on("error", (error) => {
      onLine({ type: "error", message: `启动 DSH 失败：${error.message}` });
      try {
        fs.unlinkSync(patch);
      } catch {
        /* 已删 */
      }
      resolve({ sessionId: finalSession });
    });
    child.on("close", (code) => {
      try {
        fs.unlinkSync(patch);
      } catch {
        /* 已删 */
      }
      if (buf.trim()) handle(buf);
      if (code !== 0 && !sawFinal) {
        onLine({ type: "error", message: `DSH 退出码 ${code}${err.trim() ? `：${err.trim().slice(-600)}` : ""}` });
      }
      resolve({ sessionId: finalSession });
    });
    child.stdin.end(rawPrompt || dshPrompt({ message, projectId, projectTitle, preview }));
  });
}

const PREVIEW_PROMPT = [
  "【网页副驾 · 改动预览模式】",
  "用户在右侧面板里选中（或 @）的是上面这一镜。如果用户是在让你改写/修改这一镜的分镜词：",
  "- 只根据上面提供的当前内容改，不要再去读其他镜头或扫描整个项目；",
  "- 不要调用 shot_prompt_save、shot_prompt_edit（会被拦截），直接回复改后的完整分镜词；",
  "- 改后的全文放在 ```prompt 代码块里（代码块内只放分镜词全文，不要写差异，不要加解释）；",
  "- 工作台会把代码块变成改动预览，用户点「应用」后才写入。",
  "如果用户不是要改这一镜的分镜词，按正常方式完成即可。"
].join("\n");

function buildShotProposal(text, target) {
  const raw = String(text || "");
  const blocks = [...raw.matchAll(/```([^\r\n`]*)\r?\n([\s\S]*?)```/g)].map((m) => ({
    lang: m[1].trim(),
    body: m[2].trim()
  }));
  const preferred =
    blocks.find((b) => /^(prompt|分镜词|text|txt|json)$/i.test(b.lang)) || (blocks.length === 1 ? blocks[0] : null);
  if (!preferred) return null;
  let after = preferred.body;
  if (/^json$/i.test(preferred.lang) || after.startsWith("{")) {
    try {
      const parsed = JSON.parse(after);
      const value = parsed?.prompt ?? parsed?.["分镜词"];
      if (typeof value === "string") after = value;
    } catch {
      /* 不是 JSON，按原文处理 */
    }
  }
  after = after.replace(/\r\n/g, "\n").trim();
  if (!after || after === String(target.before || "").trim()) return null;
  return {
    id: `p_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    kind: "shot",
    projectId: target.projectId,
    targetId: target.shotId,
    label: target.label,
    changes: [{ field: "prompt", fieldLabel: "分镜词", before: target.before, after }]
  };
}

// 把中文分镜词交给当前副驾（DSH / 豆包）翻成 H3 英文提示词；只读不写。
export async function translate({ text, agentKey, sessionId, projectId, projectTitle }) {
  const link = await agentdoc.status();
  const wantedKey = String(agentKey || "");
  const client = pickClient(link, wantedKey);
  const name = client?.name || "";
  if (wantedKey && !client) {
    throw Object.assign(new Error("所选的 agent 已不在接入列表里，请重新选择"), { status: 400 });
  }
  const useDsh = !name || /dsh/i.test(name);
  const useDoubao = !useDsh && /豆包|doubao/i.test(name);
  if (!useDsh && !useDoubao) {
    throw Object.assign(
      new Error(`所选 agent（${client?.label || name}）暂不支持在面板内翻译，请改选 DeepSeek Harness 或豆包`),
      { status: 400 }
    );
  }

  let child = null;
  let cancelled = false;
  const runAgent = (prompt) =>
    new Promise((resolve, reject) => {
      let finalText = "";
      let streamedText = "";
      let errorMessage = "";
      const onLine = (event) => {
        if (event?.type === "final" && event.text) finalText = String(event.text);
        else if (event?.type === "text" && event.text) streamedText += String(event.text);
        else if (event?.type === "error") errorMessage = String(event.message || "未知错误");
      };
      const done = () => {
        if (errorMessage) reject(new Error(errorMessage));
        else resolve(finalText || streamedText);
      };
      if (useDsh) {
        dshChat(
          // 翻译是无状态任务：每次开新会话，避免几十个镜头共用一个副驾会话把上下文撑爆后批量失败
          { message: prompt, projectId, projectTitle, sessionId: "", preview: false, rawPrompt: prompt },
          onLine,
          (proc) => {
            child = proc;
          }
        )
          .then(done)
          .catch(reject);
      } else {
        chatDoubao({ message: prompt, projectId, projectTitle }, onLine, () => cancelled)
          .then(done)
          .catch(reject);
      }
    });

  beginPreviewTurn();
  try {
    const en = await translateText(text, runAgent);
    return { en };
  } finally {
    cancelled = true;
    endPreviewTurn();
    try {
      child?.kill();
    } catch {
      /* 已退出 */
    }
  }
}

function extractTopicJson(raw) {
  const text = String(raw || "").trim();
  const blocks = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)].map((m) => m[1]);
  for (const candidate of [...blocks, text]) {
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start < 0 || end <= start) continue;
    try {
      const parsed = JSON.parse(candidate.slice(start, end + 1));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch {
      /* 继续找下一个候选 */
    }
  }
  return null;
}

function cleanTopic(raw) {
  const t = {};
  if (typeof raw.title === "string" && raw.title.trim()) t.title = raw.title.trim();
  if (Array.isArray(raw.genres)) {
    t.genres = raw.genres
      .map((g) => String(g).trim())
      .filter(Boolean)
      .slice(0, 2);
  }
  for (const key of ["audience", "tone", "style", "ending", "language", "notes", "episodeDuration"]) {
    if (typeof raw[key] === "string" && raw[key].trim()) t[key] = raw[key].trim();
  }
  if (raw.totalEpisodes != null) {
    const n = Math.round(Number(raw.totalEpisodes));
    if (Number.isFinite(n)) t.totalEpisodes = Math.max(1, Math.min(200, n));
  }
  if (Array.isArray(raw.supplements)) {
    const items = raw.supplements
      .filter((x) => x && typeof x === "object")
      .map((x) => ({ title: String(x.title || "").trim(), body: String(x.body || "").trim() }))
      .filter((x) => x.title || x.body);
    if (items.length) t.supplements = items;
  }
  if (!t.title) throw new Error("选题结果缺少标题");
  return t;
}

// 从已导入的剧本原文自动分析出一份「选题草稿」：交给当前副驾按导演大师技能拆字段，只返回草稿、不写入。
export async function analyzeScriptTopic({ project, projectTitle, agentKey, sessionId }) {
  const title = projectTitle || project?.title || "";
  const fallback = (note) => ({ topic: storyline.basicTopic(project), fallback: true, note });
  const link = await agentdoc.status();
  const wantedKey = String(agentKey || "");
  const client = pickClient(link, wantedKey);
  if (wantedKey && !client) {
    throw Object.assign(new Error("所选的 agent 已不在接入列表里，请重新选择"), { status: 400 });
  }
  if (!client || !client.online) return fallback("AI 副驾未接入");
  const name = client.name || "";
  const useDsh = /dsh/i.test(name);
  const useDoubao = /豆包|doubao/i.test(name);
  if (!useDsh && !useDoubao) return fallback(`所选 agent（${client.label || name}）暂不支持自动分析选题`);

  const prompt = [
    "请对当前工作台项目执行「从剧本分析选题」。",
    `项目：${title}（id: ${project.id}）`,
    "步骤：调用工作台的 story_topic_from_script_context 工具（DSH 里工具名带 mcp__h3desk__ 前缀），传入当前项目 id，拿到选题规则 system 和剧本原文输入 input；按规则分析原文。",
    "不要调用 story_topic_save 或任何写入类工具，不要保存，只生成草稿。",
    "最终回复只输出一个 JSON 对象，不要 markdown 代码块、不要解释；键只用 title、genres、audience、tone、style、ending、totalEpisodes、language、notes、supplements、episodeDuration（有值才给）。"
  ].join("\n");

  let child = null;
  const cancelled = false;
  const runAgent = (text) =>
    new Promise((resolve, reject) => {
      let finalText = "";
      let streamedText = "";
      let errorMessage = "";
      const onLine = (event) => {
        if (event?.type === "final" && event.text) finalText = String(event.text);
        else if (event?.type === "text" && event.text) streamedText += String(event.text);
        else if (event?.type === "error") errorMessage = String(event.message || "未知错误");
      };
      const done = () => {
        if (errorMessage) reject(new Error(errorMessage));
        else resolve(finalText || streamedText);
      };
      if (useDsh) {
        dshChat({ message: text, projectId: project.id, projectTitle: title, sessionId, preview: false, rawPrompt: text }, onLine, (proc) => {
          child = proc;
        })
          .then(done)
          .catch(reject);
      } else {
        chatDoubao({ message: text, projectId: project.id, projectTitle: title }, onLine, () => cancelled)
          .then(done)
          .catch(reject);
      }
    });

  beginPreviewTurn();
  try {
    const reply = await runAgent(prompt).catch((error) => {
      throw new Error(error instanceof Error ? error.message : String(error));
    });
    const parsed = extractTopicJson(reply);
    if (!parsed) return fallback("AI 副驾没有返回可用的选题 JSON");
    return { topic: cleanTopic(parsed), fallback: false };
  } catch (error) {
    return fallback(error instanceof Error ? error.message : String(error));
  } finally {
    endPreviewTurn();
    try {
      child?.kill();
    } catch {
      /* 已退出 */
    }
  }
}

/** 从 AI 回复里取第一个 JSON 对象（代码块或全文都行）。 */
export function extractJsonObject(raw) {
  return extractTopicJson(raw);
}

/** 选一个可用的副驾（DSH 或豆包）；不可用时抛出带 status 的错误。 */
export async function pickOnlineAgent(agentKey) {
  const link = await agentdoc.status();
  const wantedKey = String(agentKey || "");
  const client = pickClient(link, wantedKey);
  if (wantedKey && !client) {
    throw Object.assign(new Error("所选的 agent 已不在接入列表里，请重新选择"), { status: 400 });
  }
  if (!client || !client.online) {
    throw Object.assign(new Error("AI 副驾未接入或不在线（请先接入 DeepSeek Harness 或豆包）"), { status: 400 });
  }
  const name = client.name || "";
  const useDsh = /dsh/i.test(name);
  const useDoubao = !useDsh && /豆包|doubao/i.test(name);
  if (!useDsh && !useDoubao) {
    throw Object.assign(
      new Error(`所选 agent（${client.label || name}）暂不支持在工作台内自动生成，请改选 DeepSeek Harness 或豆包`),
      { status: 400 }
    );
  }
  return { client, name, useDsh, useDoubao };
}

/** 让当前副驾直接回答一段提示词，返回最终文本（不做任何写入）。 */
export async function runAgentText({ prompt, projectId, projectTitle, agentKey, sessionId }) {
  const { useDsh } = await pickOnlineAgent(agentKey);
  let child = null;
  let cancelled = false;
  let timer = null;
  const runAgent = (text) =>
    new Promise((resolve, reject) => {
      let finalText = "";
      let streamedText = "";
      let errorMessage = "";
      const onLine = (event) => {
        if (event?.type === "final" && event.text) finalText = String(event.text);
        else if (event?.type === "text" && event.text) streamedText += String(event.text);
        else if (event?.type === "error") errorMessage = String(event.message || "未知错误");
      };
      const done = () => {
        if (errorMessage) reject(new Error(errorMessage));
        else resolve(finalText || streamedText);
      };
      if (useDsh) {
        dshChat(
          { message: text, projectId, projectTitle, sessionId, preview: false, rawPrompt: text },
          onLine,
          (proc) => {
            child = proc;
          }
        )
          .then(done)
          .catch(reject);
      } else {
        chatDoubao({ message: text, projectId, projectTitle }, onLine, () => cancelled)
          .then(done)
          .catch(reject);
      }
    });

  try {
    const result = await Promise.race([
      runAgent(prompt),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          cancelled = true;
          try {
            child?.kill();
          } catch {
            /* 已退出 */
          }
          reject(new Error("AI 副驾生成超时（10 分钟）"));
        }, 10 * 60 * 1000);
      })
    ]);
    if (!String(result || "").trim()) throw new Error("AI 副驾没有返回内容");
    return String(result);
  } finally {
    clearTimeout(timer);
    cancelled = true;
    try {
      child?.kill();
    } catch {
      /* 已退出 */
    }
  }
}

const VIEW_LABEL = { shots: "分镜编辑台", director: "3D 导演台", assets: "资产库", story: "创作流程" };

const STORY_SCOPE_LABEL = {
  story_topic: "选题",
  story_outline: "大纲",
  story_episode: "分集剧本",
  story_review: "审核"
};

function storyScopeContext(project, scopeRef, view) {
  let story;
  try {
    story = storyline.storyOf(project);
  } catch (error) {
    return `（剧本数据读不出来：${error instanceof Error ? error.message : String(error)}）`;
  }
  const no = Number(scopeRef.id) || 1;
  let label = STORY_SCOPE_LABEL[scopeRef.kind] || scopeRef.kind;
  let payload;
  if (scopeRef.kind === "story_topic") payload = { topic: story.topic || null };
  else if (scopeRef.kind === "story_outline") payload = { outline: story.outline || null };
  else if (scopeRef.kind === "story_episode") {
    label += `· 第${no}集`;
    payload = { number: no, episode: story.episodes?.[String(no)] || null };
  } else {
    label += `· 第${no}集`;
    payload = {
      number: no,
      episode: story.episodes?.[String(no)] || null,
      review: story.episodes?.[String(no)]?.review || null
    };
  }
  return (
    `【当前界面】用户正停在「${view}」，左边当前正在编辑/选中的是「${label}」这一张卡（项目 ${project.id}）。` +
    `这是这轮唯一可改的对象，不用再 @、也不用先问改哪张卡；只能改它，不要改动其他卡、其他集数或整个项目；` +
    `下面就是它现在的完整内容：\n${JSON.stringify(payload, null, 2)}`
  );
}

export async function chat({ message, projectId, projectTitle, sessionId, agentKey, refs: refList, scope }, res) {
  const text = String(message || "").trim();
  if (!text) {
    res.status(400).json({ ok: false, error: "消息为空" });
    return;
  }
  const contextParts = [];
  let previewShot = null;
  const picked = Array.isArray(refList) ? refList : [];
  const scopeRef = refs.resolveScope(scope);
  let project = null;
  if (projectId) {
    try {
      project = await store.loadProject(projectId);
    } catch (error) {
      contextParts.push(`（项目读不出来：${error instanceof Error ? error.message : String(error)}）`);
    }
  }
  const view = VIEW_LABEL[String(scope?.view || "")] || "当前栏目";
  let validScope = null;
  if (project && scopeRef) {
    if (scopeRef.kind === "shot" || scopeRef.kind === "asset") {
      if (refs.resolveRefs(project, [scopeRef]).length) validScope = scopeRef;
    } else validScope = scopeRef;
  }
  if (project) {
    if (validScope) {
      if (validScope.kind === "shot" || validScope.kind === "asset") {
        const header =
          `【当前界面】用户正停在「${view}」，左边当前选中的这一条就是这轮唯一可改的对象（项目 ${project.id}）：` +
          `不用再 @、也不用先问改哪条；只能改它，不要改动其他对象或整个项目。`;
        const ctx = refs.refContext(project, [validScope], header);
        if (ctx) contextParts.push(ctx);
        if (validScope.kind === "shot") {
          const item = refs.resolveRefs(project, [validScope]).find((row) => row.kind === "shot");
          if (item) {
            previewShot = {
              projectId: project.id,
              shotId: item.id,
              label: refs.shotTitle(item.chapter, item.shot),
              before: String(item.shot.prompt || "")
            };
          }
        }
      } else {
        contextParts.push(storyScopeContext(project, validScope, view));
      }
    } else {
      contextParts.push(
        `【当前界面】用户正停在「${view}」，但没有选中可编辑的对象：这轮只允许查看和回答，不要调用任何写入/改动工具（会被拦截）；` +
          `如果要改动，请提示用户先在左边点选要处理的对象。`
      );
    }
    if (picked.length) {
      const pickedCtx = refs.refContext(
        project,
        picked,
        `【用户 @ 的参考内容】（只读参考；这轮只能改当前界面的对象，不能改这些被引用的对象）`
      );
      if (pickedCtx) contextParts.push(pickedCtx);
    }
  }
  const context = contextParts.join("\n\n");
  const scopeLocked = {
    projectId: project?.id || String(projectId || ""),
    kind: validScope?.kind || "",
    id: validScope?.id || ""
  };
  const agentMessage = [text, context, previewShot ? PREVIEW_PROMPT : ""].filter(Boolean).join("\n\n");
  const link = await agentdoc.status();
  const wantedKey = String(agentKey || "");
  const client = pickClient(link, wantedKey);
  const name = client?.name || "";
  res.writeHead(200, {
    "content-type": "application/x-ndjson; charset=utf-8",
    "cache-control": "no-cache",
    "x-accel-buffering": "no"
  });
  let finalText = "";
  let streamedText = "";
  const send = (event) => {
    if (event?.type === "final" && event.text) finalText = String(event.text);
    else if (event?.type === "text" && event.text) streamedText += String(event.text);
    if (!res.writableEnded) res.write(`${JSON.stringify(event)}\n`);
  };

  let child = null;
  let closed = false;
  let previewStarted = false;
  const onClose = () => {
    closed = true;
    try {
      child?.kill();
    } catch {
      /* 已退出 */
    }
  };
  res.on("close", onClose);
  if (res.socket) res.socket.setTimeout(0);

  try {
    if (wantedKey && !client) {
      send({ type: "error", message: "所选的 agent 已不在接入列表里，请重新选择" });
      return;
    }
    if (previewShot) {
      beginPreviewTurn();
      previewStarted = true;
    }
    if (!name || /dsh/i.test(name)) {
      const result = await dshChat(
        { message: agentMessage, projectId, projectTitle, sessionId, preview: Boolean(previewShot), scope: scopeLocked },
        send,
        (proc) => {
          child = proc;
        }
      );
      if (result?.sessionId) send({ type: "session", sessionId: result.sessionId });
    } else if (/豆包|doubao/i.test(name)) {
      writeDoubaoScope(scopeLocked);
      try {
        await chatDoubao({ message: agentMessage, projectId, projectTitle }, send, () => closed || res.destroyed);
      } finally {
        clearDoubaoScope();
      }
    } else if (client && !client.online) {
      send({
        type: "error",
        message: `所选 agent（${client.label || name}）当前离线：它只在调用工作台工具时才会报到，现在请改选 DeepSeek Harness（自动启动），或到它自己的窗口里操作`
      });
    } else {
      send({
        type: "error",
        message: `所选 agent（${client.label || name}）已接入工作台，但面板内对话只支持 DeepSeek Harness（自动启动）和豆包（桌面端）`
      });
    }
    if (previewShot) {
      const proposal = buildShotProposal(finalText || streamedText, previewShot);
      if (proposal) send({ type: "proposal", proposal });
    }
  } catch (error) {
    send({ type: "error", message: error instanceof Error ? error.message : String(error) });
  } finally {
    if (previewStarted) endPreviewTurn();
    res.off("close", onClose);
    if (!res.writableEnded) res.end();
  }
}
