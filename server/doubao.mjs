// 豆包桌面端桥：把面板里的用户消息通过豆包窗口的输入框发出去，
// 再从豆包当前会话的 trajectory.jsonl 里回读它的回复与工具调用。
// 豆包只在调用工作台工具时报到，没有反向推送接口，所以只能走「驱动窗口 + 读会话轨迹」。
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as thread from "./copilotthread.mjs";
import * as cdp from "./doubao_cdp.mjs";
import { DATA_DIR } from "./store.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, "doubao_bridge.ps1");
const SESSIONS = path.join(
  process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"),
  "Doubao",
  "User Data",
  "Default",
  ".doubao",
  "agent_mode",
  "workspace",
  ".sessions"
);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let running = false;

// 超长提示词（自动流水线那种上万字）不直接粘进输入框：豆包会把它转成文档，
// 迟到的 user 行还会被当成「用户自己发了新消息」把本轮判掉。改成落成文件、只发一条短指令。
const PROMPT_DIR = path.join(DATA_DIR, "out", "agent-prompts");
const BRIDGE_LOG = path.join(DATA_DIR, "out", "bridge.log");

/** 桥接每一步都留痕：面板气泡刷新一次就没了，日志不会 */
function logBridge(event, detail) {
  try {
    fs.mkdirSync(path.join(DATA_DIR, "out"), { recursive: true });
    fs.appendFileSync(BRIDGE_LOG, `${new Date().toISOString()} [${event}] ${detail}\n`, "utf8");
  } catch {
    /* 日志写不进去也不拦主流程 */
  }
}

function dumpPrompt(injected, key) {
  try {
    fs.mkdirSync(PROMPT_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const safe = String(key || "task").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 24) || "task";
    const file = path.join(PROMPT_DIR, `${stamp}-${safe}.md`);
    fs.writeFileSync(file, injected, "utf8");
    return file;
  } catch {
    return "";
  }
}

function shortPointer(file, injected) {
  const tail = injected.slice(-1600);
  return [
    "【工作台面板】你现在是在 H3 导演工作台的右侧「AI 副驾」里回话，主人在面板里等着，不要让他切窗口。",
    "",
    "这一轮的任务太长，没有直接贴在消息里，已经整段写进这个文件：",
    file,
    "",
    "请先用 Read 把整个文件读完，文件里是完整的技能规则、本集原文和【输出】要求，严格照它执行。",
    "只按文件里最后那段【回复要求】输出，不要解释、不要加开场白、不要 markdown 代码块。",
    "",
    "文件末尾这几行是原文，先给你对一眼，确认你读的是同一份：",
    tail
  ].join("\n");
}

function listTrajectories() {
  const out = [];
  let sessions = [];
  try {
    sessions = fs.readdirSync(SESSIONS, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const session of sessions) {
    if (!session.isDirectory()) continue;
    const agentsDir = path.join(SESSIONS, session.name, "agents");
    let agents = [];
    try {
      agents = fs.readdirSync(agentsDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const agent of agents) {
      if (!agent.isDirectory()) continue;
      const file = path.join(agentsDir, agent.name, "system", "trajectory.jsonl");
      try {
        const stat = fs.statSync(file);
        if (stat.isFile()) out.push({ file, size: stat.size });
      } catch {
        /* 未生成轨迹 */
      }
    }
  }
  return out;
}

const trajectorySignature = () =>
  listTrajectories()
    .map((row) => `${row.file}|${row.size}`)
    .sort()
    .join("\n");

/** 等豆包上一轮输出停下来再发消息，避免把上一轮的内容当成本轮回复 */
async function waitDoubaoIdle(quietMs, maxMs) {
  const started = Date.now();
  let sig = trajectorySignature();
  let since = Date.now();
  for (;;) {
    await sleep(250);
    const next = trajectorySignature();
    const now = Date.now();
    if (next !== sig) {
      sig = next;
      since = now;
    } else if (now - since >= quietMs) {
      return;
    }
    if (now - started > maxMs) return;
  }
}

function pumpLines(reader) {
  const lines = [];
  const fd = fs.openSync(reader.file, "r");
  let size = 0;
  try {
    size = fs.fstatSync(fd).size;
    if (size < reader.offset) {
      reader.offset = 0;
      reader.pending = Buffer.alloc(0);
    }
    if (size > reader.offset) {
      const buf = Buffer.alloc(size - reader.offset);
      fs.readSync(fd, buf, 0, buf.length, reader.offset);
      reader.offset = size;
      reader.pending = Buffer.concat([reader.pending, buf]);
    }
  } finally {
    fs.closeSync(fd);
  }
  for (;;) {
    const cut = reader.pending.indexOf(0x0a);
    if (cut < 0) break;
    const line = reader.pending.subarray(0, cut).toString("utf8").replace(/\r$/, "");
    reader.pending = reader.pending.subarray(cut + 1);
    if (!line.trim()) continue;
    try {
      lines.push(JSON.parse(line));
    } catch {
      /* 跳过写入中的半行 */
    }
  }
  return lines;
}

function sendViaWindow(text) {
  // 命令行有 32k 上限：长提示词（自动流水线那种几万字）绝不能塞进 argv，落成临时文件再传路径
  const tmpFile = path.join(os.tmpdir(), `h3-doubao-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.txt`);
  fs.writeFileSync(tmpFile, String(text || ""), "utf8");
  const cleanup = () => {
    try {
      fs.unlinkSync(tmpFile);
    } catch {
      /* 已经不在了 */
    }
  };
  return new Promise((resolve, reject) => {
    const ps = spawn(
      "powershell.exe",
      ["-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-File", SCRIPT, "-Action", "send", "-TextFile", tmpFile],
      { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }
    );
    let out = "";
    let err = "";
    // 长文本要一段段粘进输入框，按字数放宽等待上限（最短 20 秒，最长 3 分钟）
    const budget = Math.min(180000, Math.max(20000, 20000 + String(text || "").length * 8));
    const timer = setTimeout(() => {
      try {
        ps.kill();
      } catch {
        /* 已退出 */
      }
      cleanup();
      reject(new Error(`调用豆包窗口超时（${Math.round(budget / 1000)} 秒）`));
    }, budget);
    ps.stdout.on("data", (chunk) => {
      out += chunk.toString("utf8");
    });
    ps.stderr.on("data", (chunk) => {
      err += chunk.toString("utf8");
    });
    ps.on("error", (error) => {
      clearTimeout(timer);
      cleanup();
      reject(new Error(`启动 PowerShell 失败：${error.message}`));
    });
    ps.on("close", (code) => {
      clearTimeout(timer);
      cleanup();
      const textOut = out.trim();
      if (code !== 0) {
        reject(new Error((err || textOut || `PowerShell 退出码 ${code}`).trim().slice(-600)));
        return;
      }
      try {
        const last = textOut.split(/\r?\n/).filter(Boolean).pop();
        const info = JSON.parse(last || "{}");
        if (info && info.ok === false) {
          reject(new Error(info.error || "操作豆包窗口失败"));
          return;
        }
        resolve(info || { ok: true });
      } catch {
        reject(new Error(textOut.slice(-400) || "豆包窗口没有返回结果"));
      }
    });
  });
}

/**
 * 优先走豆包直连口（CDP）：在页面里写入并发送，不激活窗口、不占剪贴板、不用一遍遍粘贴。
 * 直连口没开就让豆包以直连模式重启一次；真不行再退回老的窗口驱动。
 */
async function sendText(text) {
  try {
    const out = await cdp.send(text);
    logBridge("send-cdp", `ok chars=${out.chars}`);
    return out;
  } catch (error) {
    logBridge("send-cdp-fail", (error instanceof Error ? error.message : String(error)).slice(0, 200));
  }
  try {
    const service = cdp.config().autoRestart ? await cdp.ensureService() : { ok: false, error: "autoRestart 关闭" };
    logBridge("cdp-ensure", JSON.stringify(service).slice(0, 240));
    if (service.ok) {
      const out = await cdp.send(text);
      logBridge("send-cdp", `ok chars=${out.chars} afterRestart`);
      return out;
    }
  } catch (error) {
    logBridge("cdp-ensure-fail", (error instanceof Error ? error.message : String(error)).slice(0, 200));
  }
  const out = await sendViaWindow(text);
  logBridge("send-window", `ok chars=${out.chars}`);
  return out;
}

const toolLabel = (name, args) => {  const command = args && typeof args === "object" ? String(args.command || "") : "";
  const hit = command.match(/h3\.mjs["']?\s+call\s+([A-Za-z0-9_]+)/);
  return hit ? hit[1] : name;
};

const TOOL_CLI = "D:\\director\\tools\\h3.mjs";

/** 每轮开头喂给豆包的「工作台面板说明 + 工具用法 + 前情提要」 */
export function buildPrompt({ text, projectId, projectTitle, key }) {
  const lines = [
    "【工作台面板】你现在是在 H3 导演工作台的右侧「AI 副驾」里回话，主人在面板里等着，不要让他切窗口。",
    `工作台的工具可以直接调（本机 PowerShell 里跑，工作目录随意）：`,
    `  node "${TOOL_CLI}" list                      # 列全部工具`,
    `  node "${TOOL_CLI}" describe <工具名>          # 看参数`,
    `  node "${TOOL_CLI}" call <工具名> '{"json":"参数"}'`,
    "读数据、查项目、查分镜、查素材，直接调就行；改数据也走它。",
    "但写入类操作（改分镜词、改素材描述、生成图/片等）要先征得主人同意：不要直接执行，改在这轮回复末尾登记一段：",
    "```h3-confirm",
    '{"tool":"shot_prompt_edit","args":{"projectId":"<项目id>","shotId":"<镜头id>","prompt":"<新文本>"},"summary":"一句话说清要改什么"}',
    "```",
    "面板会把它渲染成「执行 / 取消」按钮，主人点了才真正执行；一轮最多登记 3 个动作，别重复登记已经登记过的。"
  ];
  const digest = thread.digest(key, { turns: 6, perTurn: 240 });
  if (digest) lines.push("", digest);
  if (projectId) lines.push("", `【当前项目】${projectTitle || ""}（id: ${projectId}）`);
  lines.push("", "主人说：", text);
  return lines.join("\n");
}

export async function chatDoubao({ message, projectId, projectTitle, threadKey }, send, isCancelled) {
  const text = String(message || "").trim();
  if (!text) {
    send({ type: "error", message: "消息为空" });
    return;
  }
  if (running) {
    const queuedAt = Date.now();
    while (running && Date.now() - queuedAt < 120000) await sleep(300);
    if (running) {
      send({ type: "error", message: "豆包正在处理上一条消息，请等它答完再发" });
      return;
    }
  }
  running = true;
  const key = threadKey || projectId || "";
  try {
    await waitDoubaoIdle(1500, 60000);
    const full = buildPrompt({ text, projectId, projectTitle, key });
    // 超过 3500 字就改走文件：粘进输入框会被豆包转文档，还会把回读判定搞乱
    const promptFile = full.length > 3500 ? dumpPrompt(full, key) : "";
    const injected = promptFile ? shortPointer(promptFile, full) : full;
    thread.appendTurn(key, "user", text);
    const readers = new Map();
    for (const row of listTrajectories()) {
      readers.set(row.file, { file: row.file, offset: row.size, pending: Buffer.alloc(0) });
    }
    logBridge("turn", `chars=${injected.length}${promptFile ? " viaFile" : " inline"} prompt=${promptFile || "-"}`);
    try {
      await sendText(injected);
    } catch (error) {
      // 输入框还停在上一轮、页面还没渲染完，都会让第一次失败：等一下再发一次，别让主人重打一遍
      const first = error instanceof Error ? error.message : String(error);
      logBridge("send-fail", `attempt=1 ${first}`);
      await sleep(1500);
      await waitDoubaoIdle(1200, 15000);
      try {
        await sendText(injected);
        logBridge("send", "ok (retry)");
      } catch (again) {
        const second = again instanceof Error ? again.message : String(again);
        logBridge("send-fail", `attempt=2 ${second}`);
        throw new Error(`${second}（已自动重试一次，细节见 data\\out\\bridge.log）`);
      }
    }

    const started = Date.now();
    let active = null;
    let sawFinal = false;
    let finalText = "";
    let finalAt = 0;
    let lastActivity = Date.now();
    let pendingCalls = [];
    let seq = 0;

    const handleLine = (row) => {
      if (!row || typeof row !== "object") return;
      lastActivity = Date.now();
      if (active && row.role === "user") {
        const echo = String(row.content || "");
        // 我们自己粘进去的那条（可能迟到落盘、或被豆包转成文档）不算「用户插话」
        if (echo.includes("【工作台面板】") || echo.includes("主人说：") || echo.includes(promptFile || "\u0000")) {
          return;
        }
        // 用户在豆包窗口里自己发了新消息：停止跟随本轮
        sawFinal = true;
        finalAt = Date.now();
        return;
      }
      if (row.role === "assistant") {
        const content = typeof row.content === "string" ? row.content.trim() : "";
        const calls = Array.isArray(row.tool_calls) ? row.tool_calls : [];
        if (calls.length) {
          if (content) send({ type: "text", text: content });
          finalText = "";
          finalAt = 0;
          for (const call of calls) {
            const id = String(call.id || call.call_id || `d-${++seq}`);
            const fn = call.function || call;
            let args = fn.arguments;
            if (typeof args === "string") {
              try {
                args = JSON.parse(args);
              } catch {
                /* 保留原串 */
              }
            }
            const label = toolLabel(String(fn.name || "工具"), args);
            pendingCalls.push({ id });
            send({ type: "tool_call", callId: id, tool: label });
          }
        } else if (content) {
          finalText = content;
          finalAt = Date.now();
        }
      } else if (row.role === "tool") {
        const content = typeof row.content === "string" ? row.content : "";
        const hit = pendingCalls.shift();
        const callId = hit?.id || `t-${++seq}`;
        const code = content.match(/exited with code (-?\d+)/);
        const ok = !code || code[1] === "0";
        send({
          type: "tool_result",
          callId,
          status: ok ? "completed" : "failed",
          result: content.slice(0, 2000)
        });
      }
    };

    for (;;) {
      if (isCancelled()) return;
      if (Date.now() - started > 30 * 60 * 1000) {
        logBridge("wait-fail", "等待豆包回复超过 30 分钟");
        send({ type: "error", message: "等待豆包回复超过 30 分钟，已停止等待" });
        return;
      }
      if (active && Date.now() - lastActivity > 10 * 60 * 1000) {
        logBridge("wait-fail", "豆包超过 10 分钟没有新输出");
        send({ type: "error", message: "豆包超过 10 分钟没有新输出，已停止等待" });
        return;
      }

      const files = listTrajectories();
      const known = new Set();
      for (const row of files) {
        known.add(row.file);
        let reader = readers.get(row.file);
        if (!reader) {
          reader = { file: row.file, offset: 0, pending: Buffer.alloc(0) };
          readers.set(row.file, reader);
        }
        const lines = pumpLines(reader);
        for (const line of lines) {
          if (!active) {
            const role = line.role;
            const content = String(line.content || "").trim();
            // 普通消息会出现刚发的 user 行；长文本被豆包转成文档时没有 user 行，
            // 直接以新出现的 assistant/tool 输出认作本轮回复。
            if (role === "user" && content.length > 0) {
              active = reader;
              continue;
            }
            if (role === "assistant" || role === "tool") {
              active = reader;
            } else {
              continue;
            }
          }
          if (reader === active) handleLine(line);
        }
      }
      for (const file of [...readers.keys()]) {
        if (!known.has(file)) readers.delete(file);
      }

      if (!active) {
        if (Date.now() - started > 60000) {
          logBridge("read-fail", "已发送但 60 秒内没在豆包会话轨迹里看到这条消息");
          send({
            type: "error",
            message: "已把消息发给豆包窗口，但没在豆包会话里看到这条消息；请确认豆包停在对话页、已登录并且没有弹窗挡住输入框"
          });
          return;
        }
      } else if (sawFinal) {
        if (finalText) {
          finish(finalText);
          return;
        }
        // 判掉了但还没拿到正文：再给 20 秒缓冲，真没有才返回空
        if (Date.now() - finalAt > 20000) return;
      } else if (finalText && finalAt && Date.now() - finalAt > 800) {
        finish(finalText);
        return;
      }
      await sleep(250);
    }
  } catch (error) {
    send({ type: "error", message: error instanceof Error ? error.message : String(error) });
  } finally {
    running = false;
  }

  /** 收尾：剥掉 h3-confirm 块、登记待确认动作、写回记忆，再把干净正文推给面板 */
  function finish(raw) {
    const parsed = thread.extractConfirm(raw);
    const cleaned = parsed.text || raw;
    if (parsed.actions.length) {
      parsed.actions.slice(0, 3).forEach((action, index) => {
        const id = `a-${Date.now().toString(36)}-${index}`;
        const one = { id, tool: action.tool, args: action.args, summary: action.summary, at: Date.now() };
        thread.setPending(key, one);
        send({ type: "consent", actionId: id, tool: action.tool, args: action.args, summary: action.summary });
      });
    }
    thread.appendTurn(key, "assistant", cleaned);
    thread.compact(key);
    send({ type: "final", text: cleaned });
  }
}
