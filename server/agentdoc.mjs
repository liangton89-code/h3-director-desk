// 「接入说明」：把工作台当成一个可以被任意 agent 连上的服务来介绍。
// 生成的文字与 tools.mjs 的工具表同源，所以 agent 看到的能力永远是真的。
import path from "node:path";
import fsp from "node:fs/promises";
import { DATA_DIR, ROOT, readJson, writeJson } from "./store.mjs";
import { TOOLS } from "./tools.mjs";

const NODE = process.execPath;
const MCP = path.join(ROOT, "server", "mcp.mjs");
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "127.0.0.1";
const BASE = `http://${HOST}:${PORT}`;

// 版本号只认 package.json，避免这里与 package.json 各写一份而漂移
const VERSION = await fsp
  .readFile(path.join(ROOT, "package.json"), "utf8")
  .then((text) => JSON.parse(text).version || "0.0.0")
  .catch(() => "0.0.0");

const ONE_LINE = {
  engine_status: "看本机 ComfyUI 在不在、显卡与显存",
  image_generate: "出一张图（本机 Qwen Image 2.1）",
  workflow_list: "列出 workflows 目录里的工作流与其可改参数",
  workflow_run: "跑一个工作流并等到出结果",
  asset_list: "列出项目的角色 / 场景 / 道具及其变体数",
  asset_add: "把一批本地文件或链接存成资产变体（可新建资产、自动去重）",
  timeline_list: "列出所有剪辑时间线",
  timeline_read: "读一条时间线的轨道、片段、素材",
  timeline_create: "新建一条空时间线",
  timeline_edit: "对时间线做一批原子操作（插入/切分/裁剪/删除/移动/备注）",
  timeline_export: "导出成 MP4（本机 ffmpeg）"
};

const meta = () => ({
  name: "h3-director-desk",
  version: VERSION,
  transport: "stdio",
  command: NODE,
  args: [MCP],
  cwd: ROOT,
  workbench: BASE,
  doc: "/api/agent/connect",
  tools: TOOLS.map((tool) => ({
    name: tool.function.name,
    description: ONE_LINE[tool.function.name] || tool.function.description
  }))
});

const claudeCmd = `claude mcp add h3desk -- "${NODE}" "${MCP}"`;
const codexCmd = `codex mcp add h3desk -- "${NODE}" "${MCP}"`;
const jsonConfig = JSON.stringify(
  { mcpServers: { h3desk: { command: NODE, args: [MCP], cwd: ROOT } } },
  null,
  2
);

function docZh() {
  const list = TOOLS.map((tool) => `- ${tool.function.name}：${ONE_LINE[tool.function.name] || tool.function.description}`).join("\n");
  return `# 接入 H3 导演工作台

给你的 agent 看这段话，它就能操作这个工作台。工作台跑在 ${BASE}，能力全部在本机：ComfyUI 工作流、自己的剪辑时间线、本机 ffmpeg 导出。

## 一、接法（任选一种）

1) Claude Code：
${claudeCmd}

2) Codex：
${codexCmd}

3) 其它支持 MCP 的客户端，把这段放进它的配置文件：
${jsonConfig}

接上之后，agent 会看到 ${TOOLS.length} 个工具，名字与下面「工具清单」一致。

## 二、不想装 MCP 也可以走 HTTP

工作台自带一个会自己动手的接口，把对话发过去、拿流式事件：

curl -s -X POST ${BASE}/api/copilot/chat -H "Content-Type: application/json" -d "{\\"messages\\":[{\\"role\\":\\"user\\",\\"content\\":\\"出一条雨夜灯笼的横图\\"}]}"

响应是 NDJSON，一行一个事件：tool（要调什么）/ tool_done（结果）/ text（说的话）/ done。

## 三、工具清单

${list}

## 四、干活纪律

- 不知道 id 就先读：timeline_list → timeline_read，再 timeline_edit。不要自己编 id、文件名。
- 往资产库放图：先 asset_list 看有什么，再 asset_add 一次给一批本地绝对路径（或 http 链接）；不要一张调一次，也不要传 base64。同内容的图按 sha1 跳过，断了直接重试。
- 改时间线一律走 timeline_edit 的 operations 批；revision 冲突时它内部会重取一次，你不用管。
- 一次只做用户要的那件事；做完用一两句中文说结果，不要把工具参数念一遍。
- 产物地址（图片 /api/gen/file/xxx.png、成片 /api/media/xxx.mp4）要原样给出来，用户可以点开看。
- 跑工作流前先 workflow_list 看参数叫什么；workflow_run 的 values 支持 "6.steps"、"steps"、"步数" 三种键写法，认不出的会回在 unused 里。
- 出图、跑工作流、导出都是重活（几十秒到几分钟），失败就先 engine_status，再看是不是 ComfyUI 没起。

## 五、工作台自己的网页

${BASE}  —— 左边是栏目（项目 / 资产库 / 图像视图 / 剪辑台 / 3D 导演台 / 生产台 / 工作流），右边是 AI 副驾。
顶栏的引擎状态点可以拉起或关掉本机 ComfyUI。
`;
}

export function connect(lang = "zh") {
  // 只有中文版；留个参数位以便以后加英文
  void lang;
  return docZh();
}

/* ---------------- 接入状态：外部 agent 到底有没有连上 ---------------- */
// agent 的 MCP 进程（server/mcp.mjs）起来时、以及之后每 30 秒，都会往这里打一次心跳。
// 心跳落盘，所以工作台重启后仍然知道「接过但断了」，而不是把断开当成从没配过。
const LINK_FILE = path.join(DATA_DIR, "agent-link.json");
const OFFLINE_MS = 90 * 1000;
let cached = null;

async function loadLink() {
  if (cached) return cached;
  const raw = await readJson(LINK_FILE, null);
  cached = { lastSeen: 0, clients: {}, ...(raw || {}) };
  return cached;
}

export async function beat(info = {}) {
  const link = await loadLink();
  const now = Date.now();
  const pid = Number(info.pid) || 0;
  const key = pid ? `pid-${pid}` : "unknown";
  link.clients[key] = {
    pid,
    name: String(info.name || "").slice(0, 80),
    tools: Number(info.tools) || 0,
    lastSeen: now
  };
  link.lastSeen = now;
  // 只记最近 10 个客户端，避免反复启停攒成垃圾场
  link.clients = Object.fromEntries(
    Object.entries(link.clients)
      .sort((a, b) => b[1].lastSeen - a[1].lastSeen)
      .slice(0, 10)
  );
  await fsp.mkdir(DATA_DIR, { recursive: true });
  await writeJson(LINK_FILE, link);
  return status();
}

/** unconfigured = 从没有 agent 连过；offline = 连过但心跳停了；online = 现在有心跳 */
export async function status() {
  const link = await loadLink();
  const now = Date.now();
  const clients = Object.values(link.clients || {})
    .map((row) => ({
      ...row,
      online: now - row.lastSeen < OFFLINE_MS,
      ageSec: Math.max(0, Math.round((now - row.lastSeen) / 1000))
    }))
    .sort((a, b) => b.lastSeen - a.lastSeen);
  const online = clients.filter((row) => row.online).length;
  return {
    state: !clients.length ? "unconfigured" : online ? "online" : "offline",
    online,
    clients,
    lastSeen: link.lastSeen || 0,
    offlineMs: OFFLINE_MS
  };
}

export { meta };
