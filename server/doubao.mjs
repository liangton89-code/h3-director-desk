// 豆包桌面端桥：把面板里的用户消息通过豆包窗口的输入框发出去，
// 再从豆包当前会话的 trajectory.jsonl 里回读它的回复与工具调用。
// 豆包只在调用工作台工具时报到，没有反向推送接口，所以只能走「驱动窗口 + 读会话轨迹」。
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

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
  const b64 = Buffer.from(text, "utf8").toString("base64");
  return new Promise((resolve, reject) => {
    const ps = spawn(
      "powershell.exe",
      ["-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-File", SCRIPT, "-Action", "send", "-TextBase64", b64],
      { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }
    );
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      try {
        ps.kill();
      } catch {
        /* 已退出 */
      }
      reject(new Error("调用豆包窗口超时（20 秒）"));
    }, 20000);
    ps.stdout.on("data", (chunk) => {
      out += chunk.toString("utf8");
    });
    ps.stderr.on("data", (chunk) => {
      err += chunk.toString("utf8");
    });
    ps.on("error", (error) => {
      clearTimeout(timer);
      reject(new Error(`启动 PowerShell 失败：${error.message}`));
    });
    ps.on("close", (code) => {
      clearTimeout(timer);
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

const toolLabel = (name, args) => {
  const command = args && typeof args === "object" ? String(args.command || "") : "";
  const hit = command.match(/h3\.mjs["']?\s+call\s+([A-Za-z0-9_]+)/);
  return hit ? hit[1] : name;
};

export async function chatDoubao({ message, projectId, projectTitle }, send, isCancelled) {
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
  try {
    await waitDoubaoIdle(1500, 60000);
    const injected = projectId
      ? `（工作台当前项目：${projectTitle || ""}，id：${projectId}）\n${text}`
      : text;
    const readers = new Map();
    for (const row of listTrajectories()) {
      readers.set(row.file, { file: row.file, offset: row.size, pending: Buffer.alloc(0) });
    }
    await sendViaWindow(injected);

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
        send({ type: "error", message: "等待豆包回复超过 30 分钟，已停止等待" });
        return;
      }
      if (active && Date.now() - lastActivity > 10 * 60 * 1000) {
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
          send({
            type: "error",
            message: "已把消息发给豆包窗口，但没在豆包会话里看到这条消息；请确认豆包停在对话页、已登录并且没有弹窗挡住输入框"
          });
          return;
        }
      } else if (sawFinal) {
        if (finalText) send({ type: "final", text: finalText });
        return;
      } else if (finalText && finalAt && Date.now() - finalAt > 800) {
        send({ type: "final", text: finalText });
        return;
      }
      await sleep(250);
    }
  } catch (error) {
    send({ type: "error", message: error instanceof Error ? error.message : String(error) });
  } finally {
    running = false;
  }
}
