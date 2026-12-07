// 工作台自己的 MCP 服务（stdio）：把副驾那套工具原样交给外部智能体用。
// 用法（任选一种客户端，把路径换成你这个仓库的位置）：
//   claude mcp add h3desk -- node <仓库>/server/mcp.mjs
//   codex mcp add h3desk -- node <仓库>/server/mcp.mjs
// 通用配置：
//   {"mcpServers":{"h3desk":{"command":"node","args":["<仓库>/server/mcp.mjs"]}}}
// 说明：全部是工作台自己的能力（本机 ComfyUI 原生工作流 + data/edits + 本机 ffmpeg），不经过任何别的软件的接口，也不需要工作台网页开着。
// stdout 只走 JSON-RPC，日志一律走 stderr。
import { createInterface } from "node:readline";
import fsp from "node:fs/promises";
import path from "node:path";
import { ROOT } from "./store.mjs";
import { TOOLS, runTool } from "./tools.mjs";

const NAME = "h3-director-desk";
// 版本号只认 package.json
const VERSION = await fsp
  .readFile(path.join(ROOT, "package.json"), "utf8")
  .then((text) => JSON.parse(text).version || "0.0.0")
  .catch(() => "0.0.0");
const PROTOCOL = "2025-06-18";

const SPECS = TOOLS.map((tool) => ({
  name: tool.function.name,
  description: tool.function.description,
  inputSchema: tool.function.parameters || { type: "object", properties: {} }
}));

const log = (text) => process.stderr.write(`[h3desk-mcp] ${text}\n`);
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

const reply = (id, result) => send({ jsonrpc: "2.0", id, result });
const fail = (id, code, message) => send({ jsonrpc: "2.0", id, error: { code, message } });

// 向工作台报接入状态：工作台没开就算了，绝不影响 MCP 本身干活
const WORKBENCH = (process.env.H3DESK_WORKBENCH || "http://127.0.0.1:8787").replace(/\/+$/, "");
let clientName = "";

function beat() {
  fetch(`${WORKBENCH}/api/agent/beat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pid: process.pid, name: clientName, tools: SPECS.length }),
    signal: AbortSignal.timeout(2500)
  }).catch(() => {});
}

async function call(name, args) {
  try {
    const text = await runTool(name, args || {});
    return { content: [{ type: "text", text: String(text) }] };
  } catch (error) {
    return { content: [{ type: "text", text: `出错：${error?.message || error}` }], isError: true };
  }
}

async function handle(message) {
  const { id, method, params } = message;
  if (method === "initialize") {
    clientName = String(params?.clientInfo?.name || "").slice(0, 80);
    beat();
    reply(id, {
      protocolVersion: params?.protocolVersion || PROTOCOL,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: NAME, version: VERSION },
      instructions: [
        "这是「H3 导演工作台」的本机能力：出图、跑 ComfyUI 工作流、自己的剪辑时间线、本机 ffmpeg 导出。",
        "不知道 id 就先读：timeline_list → timeline_read，再 timeline_edit；不要自己编 id 或文件名。",
        "往资产库放图：先 asset_list 看有什么，再 asset_add 一次给一批本地绝对路径；不要一张调一次，也不要传 base64。同内容的图会被 sha1 跳过，断了直接重试。",
        "改时间线走 timeline_edit 的 operations 批，revision 冲突它内部会重取一次。",
        "一次只做用户要的那件事，做完用一两句中文说结果，把产物地址原样给出来。",
        "出图/跑工作流/导出都是重活（几十秒到几分钟），失败先调 engine_status。"
      ].join("\n")
    });
    return;
  }
  if (method === "notifications/initialized" || method === "initialized") return;
  if (method === "ping") {
    reply(id, {});
    return;
  }
  if (method === "tools/list") {
    reply(id, { tools: SPECS });
    return;
  }
  if (method === "tools/call") {
    const name = String(params?.name || "");
    if (!SPECS.some((spec) => spec.name === name)) {
      fail(id, -32602, `没有这个工具：${name}`);
      return;
    }
    reply(id, await call(name, params?.arguments));
    return;
  }
  if (method === "resources/list") {
    reply(id, { resources: [] });
    return;
  }
  if (method === "prompts/list") {
    reply(id, { prompts: [] });
    return;
  }
  if (id !== undefined) fail(id, -32601, `不支持的方法：${method}`);
}

const pending = new Set();

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on("line", (line) => {
  const text = line.trim();
  if (!text) return;
  let message;
  try {
    message = JSON.parse(text);
  } catch {
    log(`不是 JSON：${text.slice(0, 120)}`);
    return;
  }
  const job = handle(message)
    .catch((error) => {
      log(`处理 ${message?.method} 失败：${error?.stack || error}`);
      if (message?.id !== undefined) fail(message.id, -32603, String(error?.message || error));
    })
    .finally(() => pending.delete(job));
  pending.add(job);
});
lines.on("close", () => {
  // 客户端断开时把还没回完的调用跑完再退，否则最后一个工具调用会被截断
  const wait = () => (pending.size ? setTimeout(wait, 50) : process.exit(0));
  wait();
});
process.on("uncaughtException", (error) => log(`未捕获：${error?.stack || error}`));
process.on("unhandledRejection", (error) => log(`未处理：${error}`));
log(`启动，工具 ${SPECS.map((spec) => spec.name).join(", ")}`);
// 会话可能很久不调工具，靠定时心跳维持「正常」状态（工作台 90 秒没收到就算断开）
const timer = setInterval(beat, 30 * 1000);
timer.unref?.();
