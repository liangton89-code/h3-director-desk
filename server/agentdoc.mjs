// 「接入说明」：把工作台当成一个可以被任意 agent 连上的服务来介绍。
// 生成的文字与 tools.mjs 的工具表同源，所以 agent 看到的能力永远是真的。
import path from "node:path";
import fsp from "node:fs/promises";
import fs from "node:fs";
import { DATA_DIR, ROOT, readJson, writeJson } from "./store.mjs";
import { TOOLS } from "./tools.mjs";

// 桌面版进程里 process.execPath 是 H3导演工作台.exe（Electron 主程序），
// 拿它当 MCP 的 command 时别的客户端一执行只会打开工作台而不是跑 mcp.mjs，必须找真正的 node.exe
const findNode = () => {
  const list = [
    process.env.NODE_EXE,
    "C:\\Program Files\\nodejs\\node.exe",
    path.join(process.env.ProgramFiles || "C:\\Program Files", "nodejs", "node.exe")
  ];
  for (const dir of String(process.env.PATH || "").split(path.delimiter)) {
    if (dir) list.push(path.join(dir, "node.exe"));
  }
  return (
    list.filter(Boolean).find((file) => {
      try {
        return fs.existsSync(file) && !/electron/i.test(path.basename(file));
      } catch {
        return false;
      }
    }) || "node"
  );
};
const NODE = findNode();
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
  image_generate: "出一张图（本机 tela 的 H3 Image）",
  asset_list: "列出项目的角色 / 场景 / 道具及其变体数",
  asset_add: "把一批本地文件或链接存成资产变体（可新建资产、自动去重）",
  story_read: "读项目的选题、大纲、分集剧本原文与导入状态",
  story_source_import: "导入剧本原文（从剧本创作）",
  story_topic_context: "取「选题」这一步的技能规则与输入（原创作）",
  story_topic_from_script_context: "取「从原文提炼选题」的技能规则与输入",
  story_topic_save: "保存副驾产出的选题 JSON",
  story_outline_context: "取「分集大纲」这一步的技能规则与输入",
  story_outline_from_script_context: "取「从原文提炼大纲」的技能规则与输入",
  story_outline_save: "保存副驾产出的分集大纲 JSON",
  story_episode_context: "取「分集剧本」这一步的技能规则与输入",
  story_episode_from_script_context: "取「从原文改成分集剧本」的技能规则与输入",
  story_episode_save: "保存副驾产出的分集剧本 JSON",
  story_review_context: "取「剧本审核」这一步的技能规则与输入",
  story_review_save: "保存副驾产出的审核结果 JSON",
  story_apply: "把某一集剧本拆成章，进入分镜台",
  storyboard_board_context: "取「拆分镜」的技能规则与本场输入",
  storyboard_board_save: "保存副驾产出的分镜表 JSON",
  shot_prompt_context: "取「单镜出提示词」的技能规则与输入",
  shot_prompt_save: "校验并保存副驾产出的单镜提示词 JSON",
  shot_list: "列出项目的分镜（章 / 镜 / 时长 / 提示词状态）",
  shot_read: "读一条镜头的分镜词原文、英文稿与出片状态",
  shot_prompt_edit: "改一条镜头的提示词字段（可附修改理由）",
  asset_text_edit: "改一条资产的描述/提示词/音色",
  asset_analyze_context: "取「资产智能分析」的技能规则与输入",
  asset_analyze_save: "保存副驾产出的资产分析 JSON（建/补人设卡）",
  asset_fill_context: "取「资产补全信息」的技能规则与输入",
  asset_fill_save: "保存副驾产出的资产补全 JSON",
  skill_list: "列出技能包（流程模板与技能原文）",
  skill_read: "读一条技能原文",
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

给你的 agent 看这段话，它就能操作这个工作台。工作台跑在 ${BASE}，能力全部在本机：tela 出图/出片、自己的剪辑时间线、本机 ffmpeg 导出。

## 一、接法（任选一种）

1) Claude Code：
${claudeCmd}

2) Codex：
${codexCmd}

3) 其它支持 MCP 的客户端，把这段放进它的配置文件：
${jsonConfig}

接上之后，agent 会看到 ${TOOLS.length} 个工具，名字与下面「工具清单」一致。工作台不再自配模型，所有生成/修改都由接进来的 agent 按工具「取上下文 → 产出 JSON → 保存」完成。

## 二、工具清单

${list}

## 三、干活纪律

- 生成类流程（选题/大纲/剧本/审核/分镜/人设卡）：先调对应的 _context 工具拿技能规则和输入，按规则产出 JSON 后调 _save 落盘；不要跳过上下文自己猜格式。
- 资产补全、分镜表拆完，记得调用保存工具；保存工具会校验并规范化，报错就按报错修正后重调。
- 不知道 id 就先读：timeline_list → timeline_read，再 timeline_edit。不要自己编 id、文件名。
- 往资产库放图：先 asset_list 看有什么，再 asset_add 一次给一批本地绝对路径（或 http 链接）；不要一张调一次，也不要传 base64。同内容的图按 sha1 跳过，断了直接重试。
- 改时间线一律走 timeline_edit 的 operations 批；revision 冲突时它内部会重取一次，你不用管。
- 一次只做用户要的那件事；做完用一两句中文说结果，不要把工具参数念一遍。
- 产物地址（图片 /api/gen/file/xxx.png、片子 /api/gen/file/xxx.mp4）要原样给出来，用户可以点开看。
- 图像视图里出图（POST /api/gen/image）和图生视频（POST /api/gen/video，第一张 ref 当首帧、3–15 秒）不必先建项目；要进项目分镜再走分镜台那套。
- 出图、导出都是重活（几十秒到几分钟），失败就先看顶栏 tela 状态，再看服务日志。

## 四、工作台自己的网页

${BASE}  —— 左边是栏目（项目 / 资产库 / 图像视图 / 剪辑台 / 3D 导演台 / 生产台），生成与修改统一由接进来的 AI 副驾完成。
顶栏的状态点显示本机 tela 引擎在不在。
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

const normName = (value) => String(value || "").trim().toLowerCase();

// 心跳可能由别的进程（例如同时跑着的开发服务）写入，每次现读，不能进程内缓存
async function loadLink() {
  const raw = await readJson(LINK_FILE, null);
  const link = { lastSeen: 0, clients: {}, ...(raw || {}) };
  // 主人删掉的副驾记在这里：keys 是具体客户端，names 是名字（同名的一批 pid 一起删）
  const hidden = link.hidden && typeof link.hidden === "object" ? link.hidden : {};
  link.hidden = {
    keys: Array.isArray(hidden.keys) ? hidden.keys.map((k) => String(k)).filter(Boolean) : [],
    names: Array.isArray(hidden.names) ? hidden.names.map(normName).filter(Boolean) : []
  };
  return link;
}

async function saveLink(link) {
  await fsp.mkdir(DATA_DIR, { recursive: true });
  await writeJson(LINK_FILE, link);
}

/** 这条客户端是不是被主人删掉了（按 key 或名字匹配） */
function isHidden(hidden, row) {
  const keys = hidden?.keys || [];
  const names = hidden?.names || [];
  if (keys.includes(String(row?.key || ""))) return true;
  return [row?.name, row?.label].map(normName).filter(Boolean).some((name) => names.includes(name));
}

export async function beat(info = {}) {
  const link = await loadLink();
  const now = Date.now();
  const pid = Number(info.pid) || 0;
  const key = String(info.key || (pid ? `pid-${pid}` : "unknown")).slice(0, 80);
  link.clients[key] = {
    pid,
    name: String(info.name || "").slice(0, 80),
    tools: Number(info.tools) || 0,
    lastSeen: now
  };
  link.lastSeen = now;
  // 主人点名删掉的客户端不再上报，心跳直接忽略，列表里不会自己回来
  if (isHidden(link.hidden, { key, name: String(info.name || "") })) {
    await saveLink(link);
    return status();
  }
  // 只记最近 10 个客户端，避免反复启停攒成垃圾场
  link.clients = Object.fromEntries(
    Object.entries(link.clients)
      .sort((a, b) => b[1].lastSeen - a[1].lastSeen)
      .slice(0, 10)
  );
  await saveLink(link);
  return status();
}

/** unconfigured = 从没有 agent 连过；offline = 连过但心跳停了；online = 现在有心跳 */
export async function status() {
  const link = await loadLink();
  const now = Date.now();
  const clients = Object.entries(link.clients || {})
    .map(([key, row]) => ({
      ...row,
      key,
      label: row.name === "dsh-mcp-client" ? "DeepSeek Harness" : row.name || "未报名 agent",
      online: now - row.lastSeen < OFFLINE_MS,
      ageSec: Math.max(0, Math.round((now - row.lastSeen) / 1000))
    }))
    .filter((row) => !isHidden(link.hidden, row))
    .sort((a, b) => b.lastSeen - a.lastSeen);
  const online = clients.filter((row) => row.online).length;
  return {
    state: !clients.length ? "unconfigured" : online ? "online" : "offline",
    online,
    clients,
    hidden: link.hidden,
    lastSeen: link.lastSeen || 0,
    offlineMs: OFFLINE_MS
  };
}

/** 删掉不要的副驾：key 与名字一起记，同名客户端下次报到也不会自己回来 */
export async function hideClient({ key = "", name = "" } = {}) {
  const link = await loadLink();
  const wantedKey = String(key || "").trim().slice(0, 80);
  const wantedName = normName(name).slice(0, 80);
  if (!wantedKey && !wantedName) throw new Error("不知道要删哪一个副驾");
  if (wantedKey && !link.hidden.keys.includes(wantedKey)) link.hidden.keys.push(wantedKey);
  if (wantedName && !link.hidden.names.includes(wantedName)) link.hidden.names.push(wantedName);
  // 只留最近 30 条，别让这张黑名单越攒越长
  link.hidden.keys = link.hidden.keys.slice(-30);
  link.hidden.names = link.hidden.names.slice(-30);
  // 已经报到过的记录立刻清掉，列表不用等下一次心跳
  for (const [ck, row] of Object.entries(link.clients || {})) {
    if ((wantedKey && ck === wantedKey) || (wantedName && normName(row?.name) === wantedName)) delete link.clients[ck];
  }
  await saveLink(link);
  return status();
}

/** 把删掉的副驾放回列表（它下次报到就能看到） */
export async function unhideClient({ key = "", name = "" } = {}) {
  const link = await loadLink();
  const wantedKey = String(key || "").trim().slice(0, 80);
  const wantedName = normName(name).slice(0, 80);
  link.hidden.keys = link.hidden.keys.filter((k) => k !== wantedKey);
  link.hidden.names = link.hidden.names.filter((n) => n !== wantedName);
  await saveLink(link);
  return status();
}

export { meta };
