// 工作台自己的 MCP 服务（stdio）：把工作台工具表原样交给外部智能体（AI 副驾）用。
// 用法（任选一种客户端，把路径换成你这个仓库的位置）：
//   claude mcp add h3desk -- node <仓库>/server/mcp.mjs
//   codex mcp add h3desk -- node <仓库>/server/mcp.mjs
// 通用配置：
//   {"mcpServers":{"h3desk":{"command":"node","args":["<仓库>/server/mcp.mjs"]}}}
// 说明：全部是工作台自己的能力（本机 tela 出图/出片 + data/edits + 本机 ffmpeg），不经过任何别的软件的接口，也不需要工作台网页开着。
// stdout 只走 JSON-RPC，日志一律走 stderr。
import { createInterface } from "node:readline";
import fsp from "node:fs/promises";
import path from "node:path";
import { DATA_DIR, ROOT } from "./store.mjs";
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
// 桌面版端口每次启动会变：优先读工作台写入的 workbench-url.txt，环境变量和 8787 作为兜底
const WORKBENCH_FILE = path.join(DATA_DIR, "workbench-url.txt");
let clientName = "";

async function workbenchCandidates() {
  const list = [];
  const push = (value) => {
    const base = String(value || "").trim().replace(/\/+$/, "");
    if (base && !list.includes(base)) list.push(base);
  };
  try {
    push(await fsp.readFile(WORKBENCH_FILE, "utf8"));
  } catch {
    /* 工作台还没启动或还是老版本，走兜底地址 */
  }
  push(process.env.H3DESK_WORKBENCH);
  push("http://127.0.0.1:8787");
  return list;
}

async function beat() {
  for (const base of await workbenchCandidates()) {
    try {
      const res = await fetch(`${base}/api/agent/beat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pid: process.pid, name: clientName, tools: SPECS.length }),
        signal: AbortSignal.timeout(2500)
      });
      if (res.ok) return;
    } catch {
      /* 下一个地址 */
    }
  }
}

async function call(name, args) {
  try {
    if (
      process.env.H3DESK_PREVIEW === "shot" &&
      (name === "shot_prompt_save" || name === "shot_prompt_edit")
    ) {
      throw new Error("当前是网页副驾的改动预览：不要调用写入工具，直接回复带 ```prompt 代码块的改后全文，等用户点「应用」");
    }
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
        "这是「H3 导演工作台」的本机能力：选题/大纲/分集剧本/审核/拆分镜/单镜提示词/资产分析等生成类流程、出图、剪辑时间线、本机 ffmpeg 导出。",
        "工作台自己不配模型：生成类流程先调对应的 *_context 工具拿技能规则与输入，按规则产出 JSON 后调对应的 *_save（或 story_*_save / storyboard_board_save / shot_prompt_save / asset_*_save）落盘；不要跳过上下文自己猜格式。",
        "不知道 id 就先读：timeline_list → timeline_read，再 timeline_edit；不要自己编 id 或文件名。",
        "往资产库放图：先 asset_list 看有什么，再 asset_add 一次给一批本地绝对路径；不要一张调一次，也不要传 base64。同内容的图会被 sha1 跳过，断了直接重试。",
        "改时间线走 timeline_edit 的 operations 批，revision 冲突它内部会重取一次。",
        "一次只做用户要的那件事，做完用一两句中文说结果，把产物地址原样给出来。",
        "出图/导出都是重活（几十秒到几分钟），失败先看工作台顶栏 tela 状态与服务日志。"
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
