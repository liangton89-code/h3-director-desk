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

const DSH_DIR_DEFAULT = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "Programs", "DeepSeek Harness");

function findDsh() {
  const exe = process.env.DSH_EXECUTABLE || path.join(DSH_DIR_DEFAULT, "DeepSeek Harness.exe");
  const bin = path.join(path.dirname(exe), "resources", "app.asar", "dsh", "node_modules", "@deepseek-ai", "dsh", "lib", "bin.js");
  if (!fs.existsSync(exe) || !fs.existsSync(bin)) return null;
  return { exe, bin };
}

// 给 headless profile 补上：已保存账号凭证 + 工作台 MCP
function patchFile({ preview = false } = {}) {
  const nodeCandidates = [
    process.env.NODE_EXE,
    "C:\\Program Files\\nodejs\\node.exe",
    path.join(process.env.ProgramFiles || "C:\\Program Files", "nodejs", "node.exe")
  ].filter(Boolean);
  const node = nodeCandidates.find((file) => fs.existsSync(file)) || "node";
  const mcp = path.join(store.ROOT, "server", "mcp.mjs");
  const workbench = `http://127.0.0.1:${process.env.PORT || 8787}`;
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
    how +
    `完成后用简短中文说明做了什么。\n${project}\n\n用户说：${message}`
  );
}

function dshChat({ message, projectId, projectTitle, sessionId, preview, rawPrompt }, onLine, onSpawn) {
  const paths = findDsh();
  if (!paths) {
    onLine({ type: "error", message: "找不到 DeepSeek Harness（DSH）安装路径，可设置环境变量 DSH_EXECUTABLE 指向 DeepSeek Harness.exe" });
    return Promise.resolve(null);
  }
  const patch = patchFile({ preview });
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
          { message: prompt, projectId, projectTitle, sessionId, preview: false, rawPrompt: prompt },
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

const VIEW_LABEL = { shots: "分镜编辑台", director: "3D 导演台", assets: "资产库" };

export async function chat({ message, projectId, projectTitle, sessionId, agentKey, refs: refList, scope }, res) {
  const text = String(message || "").trim();
  if (!text) {
    res.status(400).json({ ok: false, error: "消息为空" });
    return;
  }
  let context = "";
  let previewShot = null;
  const picked = Array.isArray(refList) ? refList : [];
  const scopeRef = refs.resolveScope(scope);
  const useScope = Boolean(scopeRef) && !picked.length && projectId;
  if (projectId && (picked.length || useScope)) {
    try {
      const project = await store.loadProject(projectId);
      const used = useScope ? [scopeRef] : picked;
      const header = useScope
        ? `【当前界面】用户正停在「${VIEW_LABEL[String(scope?.view || "")] || "当前栏目"}」，选中的这一条就是这轮的修改目标，不用再 @、也不用先问改哪条（项目 ${project.id}；分镜词与素材可改）`
        : undefined;
      context = refs.refContext(project, used, header);
      const shots = refs.resolveRefs(project, used).filter((item) => item.kind === "shot");
      if (shots.length === 1) {
        previewShot = {
          projectId: project.id,
          shotId: shots[0].id,
          label: refs.shotTitle(shots[0].chapter, shots[0].shot),
          before: String(shots[0].shot.prompt || "")
        };
      }
    } catch (error) {
      context = `（用户 @ 的内容读不出来：${error instanceof Error ? error.message : String(error)}）`;
    }
  }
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
        { message: agentMessage, projectId, projectTitle, sessionId, preview: Boolean(previewShot) },
        send,
        (proc) => {
          child = proc;
        }
      );
      if (result?.sessionId) send({ type: "session", sessionId: result.sessionId });
    } else if (/豆包|doubao/i.test(name)) {
      await chatDoubao({ message: agentMessage, projectId, projectTitle }, send, () => closed || res.destroyed);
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
