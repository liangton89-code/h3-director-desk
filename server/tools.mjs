// 工作台的全部能力，只在这里定义一次；外部 agent 的 MCP 服务（server/mcp.mjs）直接暴露这份工具表。
// 工作台不再自配模型：生成类流程一律「取上下文（技能规则 + 输入）→ 副驾产出 JSON → 保存（规范化 + 校验 + 落盘）」。
import path from "node:path";
import fsp from "node:fs/promises";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as gen from "./gen.mjs";
import * as edits from "./edits.mjs";
import * as refs from "./refs.mjs";
import * as assets from "./assets.mjs";
import * as store from "./store.mjs";
import * as storyboard from "./storyboard.mjs";
import * as storyline from "./storyline.mjs";
import * as assetshelf from "./assetshelf.mjs";
import * as skillpack from "./skillpack.mjs";

// 网页副驾整轮「改动预览」期间，提示词类的写工具先不落盘：
// 只让副驾回复改后的全文，用户在面板里点「应用」后由前端写入。
let previewTurn = 0;
export function beginPreviewTurn() {
  previewTurn += 1;
}
export function endPreviewTurn() {
  previewTurn = Math.max(0, previewTurn - 1);
}

// 不走 MCP、直接调 tools.mjs 的外部 agent（例如豆包把 h3.mjs 写在自己的会话目录里）：
// 每调一次工具就向工作台报到一次，AI 副驾的 agent 列表里才会出现它
function externalAgentName() {
  if (process.versions?.electron) return "";
  const self = process.argv[1] || "";
  if (!self) return "";
  const base = path.basename(self).toLowerCase();
  if (base === "mcp.mjs" || base === "index.mjs") return "";
  const given = String(process.env.H3DESK_AGENT_NAME || "").trim();
  if (given) return given.slice(0, 60);
  if (/[\\/]\.doubao[\\/]/i.test(self)) return "豆包";
  return "外部 agent";
}

let lastBeatAt = 0;
let daemonCheckedAt = 0;
function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
// 直调 tools.mjs 的 agent（豆包）每次调用只报到一次，90 秒后就会被判离线。
// 第一次调用时拉起常驻心跳进程（cliheartbeat.mjs），重启豆包期间它仍在报到。
async function ensureCliHeartbeat(name, bases) {
  const now = Date.now();
  if (now - daemonCheckedAt < 30000) return;
  daemonCheckedAt = now;
  const lockName = `cli-heartbeat-${encodeURIComponent(name)}.json`;
  const lockFile = path.join(store.DATA_DIR, lockName);
  try {
    const lock = JSON.parse(await fsp.readFile(lockFile, "utf8"));
    if (lock && lock.name === name && pidAlive(Number(lock.pid))) return;
  } catch {
    /* 还没拉起过 */
  }
  const systemNode = "C:\\Program Files\\nodejs\\node.exe";
  let nodeBin = process.execPath;
  try {
    await fsp.access(systemNode);
    nodeBin = systemNode;
  } catch {
    /* 用当前 node */
  }
  const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "cliheartbeat.mjs");
  try {
    const child = spawn(nodeBin, [script, name, String(TOOLS.length), store.DATA_DIR, bases[0] || ""], {
      detached: true,
      stdio: "ignore",
      windowsHide: true
    });
    child.unref();
  } catch {
    /* 拉不起来就退回单次报到 */
  }
}
async function beatCaller() {
  const name = externalAgentName();
  if (!name) return;
  const now = Date.now();
  if (now - lastBeatAt < 4000) return;
  lastBeatAt = now;
  const bases = [];
  const push = (value) => {
    const base = String(value || "").trim().replace(/\/+$/, "");
    if (base && !bases.includes(base)) bases.push(base);
  };
  try {
    push(await fsp.readFile(path.join(store.DATA_DIR, "workbench-url.txt"), "utf8"));
  } catch {
    /* 工作台还没写地址 */
  }
  push(process.env.H3DESK_WORKBENCH);
  for (const base of bases) {
    try {
      const res = await fetch(`${base}/api/agent/beat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ key: `cli-${name}`, name, tools: TOOLS.length }),
        signal: AbortSignal.timeout(1500)
      });
      if (res.ok) break;
    } catch {
      /* 工作台没开，不影响工具本身 */
    }
  }
  await ensureCliHeartbeat(name, bases);
}

const seconds = (frames, fps = 24) => (frames / fps).toFixed(2);
const clipLine = (clip, fps) =>
  `${clip.id} ${seconds(clip.start, fps)}s+${seconds(clip.frames, fps)}s ${clip.source}${clip.note ? `「${clip.note}」` : ""}`;
const ctxText = (ctx) => JSON.stringify(ctx, null, 2);

const S = {
  project: { type: "string", description: "项目 id" },
  extra: { type: "string", description: "额外要求，可省" },
  number: { type: "number", description: "第几集（从 1 开始）" },
  data: { type: "object", description: "副驾按上下文里的技能规则产出的 JSON 对象", additionalProperties: true }
};

const tool = (name, description, properties = {}, required = []) => ({
  type: "function",
  function: {
    name,
    description,
    parameters: { type: "object", properties, required, additionalProperties: false }
  }
});

export const TOOLS = [
  tool(
    "image_generate",
    "出一张图（本机 tela 的 H3 Image），等出完才返回，大约半分钟。",
    {
      prompt: { type: "string", description: "画面描述，中文即可" },
      aspect: {
        type: "string",
        enum: ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"],
        description: "画幅，默认 16:9"
      }
    },
    ["prompt"]
  ),
  tool(
    "shot_prompt_edit",
    "改一个镜头的分镜词（整段换成新文本，直接写入）。改之前先 shot_read 看原文。",
    {
      projectId: S.project,
      shotId: { type: "string", description: "镜头 id" },
      prompt: { type: "string", description: "改后的分镜词全文（不是只写改动的部分）" }
    },
    ["projectId", "shotId", "prompt"]
  ),
  tool(
    "shot_list",
    "列项目里的章节与镜头清单（只有标题和 id，不含分镜词正文）。用户说「第几段第几镜」但你手上没有那条的 id 时，先调这个找到 shotId。",
    {
      projectId: S.project,
      keyword: { type: "string", description: "按章节名 / 镜头标题过滤，可省" }
    },
    ["projectId"]
  ),
  tool(
    "shot_read",
    "读一个镜头的分镜词全文（还有英文稿、画幅、帧数、出没出过片）。要改分镜词之前必须先调它拿到原文。",
    {
      projectId: S.project,
      shotId: { type: "string", description: "镜头 id" }
    },
    ["projectId", "shotId"]
  ),
  tool(
    "asset_text_edit",
    "改一个素材的名字或一致性描述（只改文字，不动图片，直接写入）。",
    {
      projectId: S.project,
      assetId: { type: "string", description: "素材 id" },
      name: { type: "string", description: "改后的名字；不改就不传" },
      desc: { type: "string", description: "改后的一致性描述全文；不改就不传" }
    },
    ["projectId", "assetId"]
  ),
  tool(
    "asset_list",
    "列出项目的素材（资产库里的角色 / 场景 / 道具）及其变体数。往资产库放图之前先调这个：看是追加到已有资产，还是要新建。",
    {
      projectId: S.project,
      keyword: { type: "string", description: "按名字 / 描述 / 类型过滤，可省" }
    },
    ["projectId"]
  ),
  tool(
    "asset_add",
    "把一批文件存进资产库（角色 / 场景 / 道具的变体），一次可以传几百个 —— 不要一张图调一次。files 每项写本地绝对路径（优先）或 http(s) 链接，绝不传 base64。给了 assetId 就追加到那个资产；否则按 name + type 找同名的，没有就新建。同内容的图按 sha1 跳过，断了直接重试即可。",
    {
      projectId: S.project,
      files: {
        type: "array",
        description: "本地绝对路径或 http(s) 链接，最多 200 个",
        items: { type: "string" }
      },
      assetId: { type: "string", description: "追加到已有资产时给它的 id；给了就不用 name / type" },
      name: { type: "string", description: "资产名；同名同类型已存在就追加变体，否则新建" },
      type: {
        type: "string",
        enum: ["character", "scene", "prop"],
        description: "资产类型，默认 character"
      },
      desc: { type: "string", description: "一致性描述；新建时写入，追加时给了就覆盖" },
      label: { type: "string", description: "这批变体的名字，默认用文件名" }
    },
    ["projectId", "files"]
  ),

  /* ---------------- 01–04：选题 → 大纲 → 剧本 → 审核 ---------------- */
  tool("story_read", "读项目的选题、大纲、分集剧本（场次/原文）、审核结果与导入的原文状态。", { projectId: S.project }, ["projectId"]),
  tool(
    "story_source_import",
    "导入要改编的剧本原文（从剧本创作），按「第N集 / EP01」自动切集。",
    {
      projectId: S.project,
      text: { type: "string", description: "剧本原文全文" },
      name: { type: "string", description: "给这份原文起个名字，可省" }
    },
    ["projectId", "text"]
  ),
  tool(
    "story_topic_context",
    "①选题（从想法创作）：取技能规则与输入。按 rules 产出选题 JSON 后调 story_topic_save 落盘。",
    {
      projectId: S.project,
      idea: { type: "string", description: "用户给的方向，可省" },
      extra: S.extra
    },
    ["projectId"]
  ),
  tool(
    "story_topic_from_script_context",
    "①选题（从剧本创作）：取技能规则与输入。产出选题 JSON 后调 story_topic_save 落盘。",
    { projectId: S.project, extra: S.extra },
    ["projectId"]
  ),
  tool(
    "story_topic_save",
    "保存副驾产出的选题 JSON（键：title、genres、audience、tone、style、ending、totalEpisodes、language、notes、supplements、episodeDuration）。",
    { projectId: S.project, topic: { type: "object", additionalProperties: true, description: "选题 JSON" } },
    ["projectId", "topic"]
  ),
  tool(
    "story_outline_context",
    "②分集大纲（从想法创作）：取技能规则与输入。产出大纲 JSON 后调 story_outline_save 落盘。",
    { projectId: S.project, extra: S.extra },
    ["projectId"]
  ),
  tool(
    "story_outline_from_script_context",
    "②分集大纲（从剧本创作）：取各分段与聚合子技能的规则与输入。合并成一个大纲 JSON 后调 story_outline_save 落盘。",
    { projectId: S.project, extra: S.extra },
    ["projectId"]
  ),
  tool(
    "story_outline_save",
    "保存副驾产出的分集大纲 JSON。",
    { projectId: S.project, outline: { type: "object", additionalProperties: true, description: "大纲 JSON" } },
    ["projectId", "outline"]
  ),
  tool(
    "story_episode_context",
    "③分集剧本（从想法创作）：按集数取技能规则与输入。产出剧本 JSON 后调 story_episode_save 落盘。",
    { projectId: S.project, number: S.number, extra: S.extra },
    ["projectId", "number"]
  ),
  tool(
    "story_episode_from_script_context",
    "③分集剧本（从剧本创作）：按集数取原文切片与技能规则。产出剧本 JSON 后调 story_episode_save 落盘。",
    {
      projectId: S.project,
      number: S.number,
      extra: S.extra,
      adapt: { type: "string", enum: ["faithful", "extract", "shell"], description: "改编方式，默认 faithful" }
    },
    ["projectId", "number"]
  ),
  tool(
    "story_episode_save",
    "保存副驾产出的分集剧本 JSON（scenes、places、props）。",
    { projectId: S.project, number: S.number, json: { type: "object", additionalProperties: true, description: "剧本 JSON" } },
    ["projectId", "number", "json"]
  ),
  tool(
    "story_review_context",
    "④剧本审核：按集数取检测规则与输入。fix=true 时取修正指令（check_script）。产出 JSON 后调 story_review_save。",
    {
      projectId: S.project,
      number: S.number,
      sourceText: { type: "string", description: "本集原文，可省（从剧本创作会自动切片）" },
      fix: { type: "boolean", description: "true = 按问题清单修正剧本" }
    },
    ["projectId", "number"]
  ),
  tool(
    "story_review_save",
    "保存副驾产出的审核结果（或 fix=true 时保存修正后的剧本）。",
    {
      projectId: S.project,
      number: S.number,
      json: { type: "object", additionalProperties: true, description: "审核 / 修正结果 JSON" },
      fix: { type: "boolean", description: "true = 修正后的剧本" }
    },
    ["projectId", "number", "json"]
  ),
  tool(
    "story_apply",
    "把某一集剧本的场次落成章节，进入分镜台（replace=true 时替换该集已有的章节）。",
    {
      projectId: S.project,
      number: S.number,
      replace: { type: "boolean", description: "替换该集已有的章节，默认追加" }
    },
    ["projectId", "number"]
  ),

  /* ---------------- 05 拆分镜表 / 06 单镜提示词 ---------------- */
  tool(
    "storyboard_board_context",
    "拆分镜表：取 storyboard-board 技能规则与本场输入（剧本、已有镜头、资产）。按 rules 产出 shots JSON 后调 storyboard_board_save 落盘。",
    {
      projectId: S.project,
      chapterId: { type: "string", description: "章 id（用 shot_list 拿）" },
      script: { type: "string", description: "这一场的剧本正文；不传就用章节已有的正文" },
      targetSec: { type: "number", description: "这一场大约多少秒；不传按已有镜头帧数推" }
    },
    ["projectId", "chapterId"]
  ),
  tool(
    "storyboard_board_save",
    "保存副驾产出的分镜表 JSON（{ shots: [...] }，每镜按 storyboard-board 规则），写进本章并规范化。",
    {
      projectId: S.project,
      chapterId: { type: "string", description: "章 id" },
      data: S.data,
      replace: { type: "boolean", description: "true = 整章镜头换成新拆的（会删旧镜头记录）；默认追加" }
    },
    ["projectId", "chapterId", "data"]
  ),
  tool(
    "shot_prompt_context",
    "单镜出提示词：取 storyboard-shot-zh 技能规则与本镜输入。按 rules 产出 h3Prompt JSON 后调 shot_prompt_save 落盘。",
    {
      projectId: S.project,
      shotId: { type: "string", description: "镜头 id" },
      extra: { type: "string", description: "这轮要强调或改的要求，可省" }
    },
    ["projectId", "shotId"]
  ),
  tool(
    "shot_prompt_save",
    "校验并保存副驾产出的单镜提示词 JSON（{ h3Prompt: {...} } 或六段字段对象），不合规会列出缺少的要素。",
    {
      projectId: S.project,
      shotId: { type: "string", description: "镜头 id" },
      data: S.data,
      extra: { type: "string", description: "这轮要强调或改的要求，可省" }
    },
    ["projectId", "shotId", "data"]
  ),

  /* ---------------- 资产智能分析 / 补全信息 ---------------- */
  tool(
    "asset_analyze_context",
    "资产智能分析：取 asset-analyze 技能规则与剧本摘要、已有资产。产出 { characters, scenes, props } JSON 后调 asset_analyze_save 落盘。",
    { projectId: S.project },
    ["projectId"]
  ),
  tool(
    "asset_analyze_save",
    "保存副驾产出的资产分析 JSON（建/补人设卡；已存在的只填空字段）。",
    { projectId: S.project, data: S.data },
    ["projectId", "data"]
  ),
  tool(
    "asset_fill_context",
    "资产补全信息：取 asset-fill 技能规则与要补的资产列表。产出 { items: [...] } JSON 后调 asset_fill_save 落盘。",
    { projectId: S.project },
    ["projectId"]
  ),
  tool(
    "asset_fill_save",
    "保存副驾产出的资产补全 JSON（只填空白字段）。",
    { projectId: S.project, data: S.data },
    ["projectId", "data"]
  ),

  /* ---------------- 技能包 ---------------- */
  tool("skill_list", "列出技能包槽位、各槽位默认/当前绑定的技能，以及 pack 技能清单。", {}, []),
  tool(
    "skill_read",
    "读一条技能原文：group 为 chain（本工作台默认提示词）或 pack（导演大师原生技能）。",
    {
      group: { type: "string", enum: ["chain", "pack"], description: "技能包分组" },
      key: { type: "string", description: "技能 key" }
    },
    ["group", "key"]
  ),

  /* ---------------- 时间线 ---------------- */
  tool("timeline_list", "列出工作台里已有的剪辑时间线。改时间线之前先调这个拿 id。", {}, []),
  tool(
    "timeline_read",
    "读一条时间线的完整内容：轨道、每个片段（id、起止帧、素材、备注）、可用素材地址。",
    { id: { type: "string", description: "时间线 id" } },
    ["id"]
  ),
  tool(
    "timeline_create",
    "新建一条空时间线，返回它的 id。",
    {
      name: { type: "string", description: "名字" },
      width: { type: "number", description: "宽，默认 1344" },
      height: { type: "number", description: "高，默认 768" }
    },
    ["name"]
  ),
  tool(
    "timeline_edit",
    "对时间线做一次原子操作批（帧率固定 24）。op 可选：insert{source,at,frames,note}、split{clip_ids,frame}、trim{clip_ids,frame,edge:'start'|'end'}、remove{clip_ids}、remove_gaps、duplicate{clip_ids}、move{clip_ids,frames}、note{clip_ids,text}。",
    {
      id: { type: "string" },
      operations: {
        type: "array",
        description: "操作数组，最多 64 条",
        items: { type: "object", additionalProperties: true }
      }
    },
    ["id", "operations"]
  ),
  tool(
    "timeline_export",
    "把时间线导出成 MP4（本机 ffmpeg），返回成片地址。",
    { id: { type: "string" } },
    ["id"]
  )
];
export const TOOL_NAMES = TOOLS.map((tool) => tool.function.name);

const projectOf = async (id) => {
  const projectId = String(id || "");
  if (!projectId) throw new Error("缺少项目 id（projectId）");
  return store.loadProject(projectId);
};

// 网页副驾的「当前页面左边正在编辑/选中的对象」锁：
// DSH（MCP）走 H3DESK_SCOPE 环境变量；豆包直接调 tools.mjs，走临时文件。都没有 = 外部直连，不限制。
async function activeCopilotScope() {
  if (process.env.H3DESK_SCOPE !== undefined) {
    const raw = String(process.env.H3DESK_SCOPE || "").trim();
    let data = {};
    if (raw && raw !== "none") {
      try {
        data = JSON.parse(raw) || {};
      } catch {
        data = {};
      }
    }
    return {
      locked: true,
      projectId: String(data.projectId || ""),
      kind: String(data.kind || ""),
      id: String(data.id || "")
    };
  }
  try {
    const file = path.join(store.DATA_DIR, "copilot-scope.json");
    const stat = await fsp.stat(file);
    if (Date.now() - stat.mtimeMs > 15 * 60 * 1000) return null;
    const data = JSON.parse(await fsp.readFile(file, "utf8"));
    return {
      locked: true,
      projectId: String(data.projectId || ""),
      kind: String(data.kind || ""),
      id: String(data.id || "")
    };
  } catch {
    return null;
  }
}

function scopeDenyReason(scope, name, args) {
  if (!scope?.locked) return "";
  const projectId = String(args?.projectId || "");
  if (scope.projectId && projectId && projectId !== scope.projectId) {
    return `当前项目是 ${scope.projectId}，不能操作其他项目`;
  }
  const target = scope.kind && scope.id ? `${scope.kind} ${scope.id}` : "（当前没有选中对象）";
  const allow = (kind, id, number) =>
    scope.kind === kind && scope.id === String(id) && (number === undefined || String(number) === scope.id);
  switch (name) {
    case "shot_prompt_edit":
    case "shot_prompt_save":
      return allow("shot", String(args?.shotId || "")) ? "" : `这里只能改当前选中的镜头分镜词（${target}）`;
    case "asset_text_edit":
      return allow("asset", String(args?.assetId || "")) ? "" : `这里只能改当前选中的素材（${target}）`;
    case "asset_add":
      return scope.kind === "asset" && scope.id && String(args?.assetId || "") === scope.id
        ? ""
        : `这里只能往当前选中的素材追加变体（${target}）`;
    case "story_topic_save":
      return scope.kind === "story_topic" ? "" : `这里只能改当前页面的「选题」卡（${target}）`;
    case "story_outline_save":
      return scope.kind === "story_outline" ? "" : `这里只能改当前页面的「大纲」卡（${target}）`;
    case "story_episode_save":
      return allow("story_episode", scope.id, args?.number) ? "" : `这里只能改当前页面的这一集剧本（${target}）`;
    case "story_review_save": {
      const sameEpisode = String(args?.number || "") === scope.id;
      if (sameEpisode && (scope.kind === "story_review" || (scope.kind === "story_episode" && args?.fix))) return "";
      return `这里只能处理当前页面的这一集审核/剧本（${target}）`;
    }
    case "story_apply":
      return (scope.kind === "story_episode" || scope.kind === "story_review") && String(args?.number || "") === scope.id
        ? ""
        : `这里只能把当前这一集剧本落成章节（${target}）`;
    case "image_generate":
      return "";
    case "story_source_import":
    case "storyboard_board_save":
    case "asset_analyze_save":
    case "asset_fill_save":
      return `这项操作会改整个项目或多个对象，不在当前选中对象的处理范围（${target}）`;
    case "timeline_create":
    case "timeline_edit":
    case "timeline_export":
      return `时间线不在当前网页选中对象的处理范围（${target}）`;
    default:
      return "";
  }
}

/** 执行一个工具，返回一句给人看的结果；出错直接抛。 */
export async function runTool(name, args = {}) {
  await beatCaller();
  const scope = await activeCopilotScope();
  const denied = scopeDenyReason(scope, name, args);
  if (denied) {
    throw new Error(`${denied}。当前网页副驾只处理左边正在编辑/选中的对象：请只回答或提示用户先在左边点选要处理的对象，不要改动其他对象。`);
  }
  if (name === "shot_prompt_edit" || name === "asset_text_edit") {
    if (previewTurn > 0) {
      throw new Error("当前是网页副驾的改动预览：不要调用写入工具，直接按提示回复带 ```prompt 代码块的改后全文，等用户点「应用」");
    }
    const isShot = name === "shot_prompt_edit";
    const targetId = String((isShot ? args.shotId : args.assetId) || "");
    const projectId = String(args.projectId || "");
    if (!projectId || !targetId) throw new Error("缺少项目 id 或目标 id");
    let label;
    const after = {};
    if (isShot) {
      const { chapter, shot } = await refs.loadShot(projectId, targetId);
      const text = String(args.prompt ?? "").trim();
      if (!text) throw new Error("改后的分镜词是空的");
      label = refs.shotTitle(chapter, shot);
      if ((shot.prompt || "") === text) return `「${label}」的分镜词和现在一模一样，没改。`;
      after.prompt = text;
      await refs.writeShot(projectId, targetId, after);
    } else {
      const { asset } = await refs.loadAsset(projectId, targetId);
      label = asset.name || asset.id;
      if (args.name !== undefined && String(args.name).trim() && String(args.name) !== asset.name) {
        after.name = String(args.name).trim();
      }
      if (args.desc !== undefined && String(args.desc) !== (asset.desc || "")) {
        after.desc = String(args.desc);
      }
      if (!Object.keys(after).length) return `「${label}」的文字和现在一模一样，没改。`;
      await refs.writeAsset(projectId, targetId, after);
    }
    const fieldLabel = isShot ? "分镜词" : Object.keys(after).map((f) => (f === "name" ? "素材名" : "一致性描述")).join("、");
    return `已写入「${label}」的${fieldLabel}。`;
  }

  if (name === "story_read") {
    const project = await projectOf(args.projectId);
    const story = storyline.storyOf(project);
    return ctxText({
      project: { id: project.id, title: project.title, intro: project.intro },
      episodeSeconds: storyline.episodeSeconds(story.topic),
      source: storyline.sourceMeta(project),
      topic: story.topic,
      outline: story.outline,
      episodes: story.episodes,
      updatedAt: story.updatedAt
    });
  }

  if (name === "story_source_import") {
    const project = await projectOf(args.projectId);
    const source = await storyline.importSource({ project, text: args.text, name: args.name });
    return `已导入剧本原文「${source.name}」，${source.chars} 字，切成 ${source.sections.length} 段：\n${source.sections
      .map((s) => `- 第${s.number}段 ${s.title}（${s.chars} 字）`)
      .join("\n")}`;
  }

  if (name === "story_topic_context") {
    const project = await projectOf(args.projectId);
    return ctxText(await storyline.topicContext({ project, idea: args.idea, extra: args.extra }));
  }

  if (name === "story_topic_from_script_context") {
    const project = await projectOf(args.projectId);
    return ctxText(await storyline.topicFromScriptContext({ project, extra: args.extra }));
  }

  if (name === "story_topic_save") {
    const project = await projectOf(args.projectId);
    const topic = await storyline.saveTopic({ project, topic: args.topic });
    return `已保存选题：${topic.title || "（未命名）"}（${topic.totalEpisodes || "?"} 集）。`;
  }

  if (name === "story_outline_context") {
    const project = await projectOf(args.projectId);
    return ctxText(await storyline.outlineContext({ project, extra: args.extra }));
  }

  if (name === "story_outline_from_script_context") {
    const project = await projectOf(args.projectId);
    return ctxText(await storyline.outlineFromScriptContext({ project, extra: args.extra }));
  }

  if (name === "story_outline_save") {
    const project = await projectOf(args.projectId);
    const outline = await storyline.saveOutline({ project, outline: args.outline });
    return `已保存大纲：${outline.episodes.length} 集，角色 ${outline.characters.length} 个。`;
  }

  if (name === "story_episode_context") {
    const project = await projectOf(args.projectId);
    return ctxText(await storyline.episodeContext({ project, number: args.number, extra: args.extra }));
  }

  if (name === "story_episode_from_script_context") {
    const project = await projectOf(args.projectId);
    return ctxText(await storyline.episodeFromScriptContext({ project, number: args.number, extra: args.extra, adapt: args.adapt }));
  }

  if (name === "story_episode_save") {
    const project = await projectOf(args.projectId);
    const episode = await storyline.saveEpisode({ project, number: args.number, json: args.json });
    return `已保存第${episode.number}集剧本：${episode.scenes.length} 场。`;
  }

  if (name === "story_review_context") {
    const project = await projectOf(args.projectId);
    return ctxText(await storyline.reviewContext({ project, number: args.number, sourceText: args.sourceText, fix: Boolean(args.fix) }));
  }

  if (name === "story_review_save") {
    const project = await projectOf(args.projectId);
    const result = await storyline.saveReview({ project, number: args.number, json: args.json, fix: Boolean(args.fix) });
    if (result?.consistent) return `已按修正稿更新第${args.number}集剧本（${result.episode?.scenes?.length || 0} 场）。`;
    return result.needsRevision
      ? `审核完成：有 ${result.issues.length} 处要改，${result.summary}`
      : `审核完成：${result.summary}`;
  }

  if (name === "story_apply") {
    const project = await projectOf(args.projectId);
    const made = await storyline.applyEpisode({ project, number: args.number, replace: Boolean(args.replace) });
    return `已把第${args.number}集场次落成章节 ${made.map((c) => `「${c.title}」`).join("、")}。`;
  }

  if (name === "storyboard_board_context") {
    const project = await projectOf(args.projectId);
    const chapter = (project.chapters || []).find((c) => c.id === String(args.chapterId || ""));
    if (!chapter) throw new Error("这个项目里没有这一章，先用 shot_list 看一眼 chapterId");
    return ctxText(await storyboard.boardContext({ project, chapter, script: args.script, targetSec: args.targetSec }));
  }

  if (name === "storyboard_board_save") {
    const project = await projectOf(args.projectId);
    const chapter = (project.chapters || []).find((c) => c.id === String(args.chapterId || ""));
    if (!chapter) throw new Error("这个项目里没有这一章，先用 shot_list 看一眼 chapterId");
    const made = await storyboard.saveBoard({ project, chapter, data: args.data, replace: Boolean(args.replace) });
    const lines = made.map(
      (shot) => `  ${shot.title}（${shot.length / storyboard.FPS}s · ${shot.mode} · ${shot.size} · ${shot.camera}）`
    );
    return `给「${chapter.title}」写进 ${made.length} 镜：\n${lines.join("\n")}`;
  }

  if (name === "shot_prompt_context") {
    const project = await projectOf(args.projectId);
    const found = store.findShot(project, String(args.shotId || ""));
    if (!found) throw new Error("镜头不存在，先用 shot_list 看一眼 shotId");
    const ctx = await storyboard.shotPromptContext({ project, chapter: found.chapter, shot: found.shot, extra: args.extra });
    return ctxText({ ...ctx, shot: { id: found.shot.id, title: found.shot.title } });
  }

  if (name === "shot_prompt_save") {
    if (previewTurn > 0) {
      throw new Error("当前是网页副驾的改动预览：不要调用写入工具，直接按提示回复带 ```prompt 代码块的改后全文，等用户点「应用」");
    }
    const project = await projectOf(args.projectId);
    const found = store.findShot(project, String(args.shotId || ""));
    if (!found) throw new Error("镜头不存在，先用 shot_list 看一眼 shotId");
    const result = await storyboard.writeShotPrompt({
      project,
      chapter: found.chapter,
      shot: found.shot,
      extra: args.extra,
      data: args.data ?? args.json
    });
    return `已按 ${result.mode} 的写法写入「${refs.shotTitle(found.chapter, found.shot)}」的分镜词（${result.prompt.length} 字）。`;
  }

  if (name === "asset_analyze_context") {
    const project = await projectOf(args.projectId);
    return ctxText(await assetshelf.analyzeContext({ project }));
  }

  if (name === "asset_analyze_save") {
    const project = await projectOf(args.projectId);
    const result = await assetshelf.applyAnalyze({ project, data: args.data });
    return `资产分析已落盘：新建 ${result.created.length} 个，补全 ${result.updated.length} 个。`;
  }

  if (name === "asset_fill_context") {
    const project = await projectOf(args.projectId);
    const ctx = await assetshelf.fillContext({ project });
    if (!ctx) return "没有需要补全的资产（描述和提示词都齐了）。";
    return ctxText(ctx);
  }

  if (name === "asset_fill_save") {
    const project = await projectOf(args.projectId);
    const result = await assetshelf.applyFill({ project, data: args.data });
    return `资产补全已落盘：更新 ${result.updated.length} 个。`;
  }

  if (name === "skill_list") {
    const data = await skillpack.list();
    return ctxText({
      slots: data.slots.map((s) => ({ slot: s.slot, label: s.label, group: s.group, effective: s.effective })),
      pack: data.pack.map((p) => ({ key: p.key, name: p.name, stage: p.stage, description: p.description }))
    });
  }

  if (name === "skill_read") {
    const content = await skillpack.read({ group: String(args.group || ""), key: String(args.key || "") });
    return content;
  }

  if (name === "shot_list") {
    const project = await projectOf(args.projectId);
    const keyword = String(args.keyword || "").trim();
    const lines = [`项目「${project.title || project.id}」（${project.id}）`];
    (project.chapters || []).forEach((chapter, index) => {
      const shots = chapter.shots || [];
      const head = `第${index + 1}段「${chapter.title}」（chapterId=${chapter.id}，${shots.length} 镜）`;
      const hits = keyword ? shots.filter((shot) => `${chapter.title} ${shot.title}`.includes(keyword)) : shots;
      if (keyword && !hits.length && !head.includes(keyword)) return;
      lines.push(head);
      for (const shot of hits) {
        lines.push(
          `  第${shot.no}镜 ${shot.title}（shotId=${shot.id}，${shot.length || 0} 帧，${String(shot.prompt || "").trim() ? "有分镜词" : "分镜词是空的"}）`
        );
      }
    });
    if (lines.length === 1) {
      return `项目「${project.title || project.id}」里没有${keyword ? `匹配「${keyword}」的` : ""}章节或镜头。`;
    }
    return lines.join("\n");
  }

  if (name === "shot_read") {
    const { chapter, shot } = await refs.loadShot(String(args.projectId || ""), String(args.shotId || ""));
    const lines = [
      `${refs.shotTitle(chapter, shot)}（shotId=${shot.id}，${shot.aspect || "未设画幅"}，${shot.length || 0} 帧）`,
      `分镜词：${String(shot.prompt || "").trim() || "（空）"}`
    ];
    if (String(shot.promptEn || "").trim()) {
      lines.push(`英文稿：${String(shot.promptEn).trim()}（${shot.promptEnSrc ? "由中文稿翻译" : "手写"}）`);
    }
    lines.push(`出片：${shot.final ? "有成片" : "没成片"}，${shot.preview ? "有预览" : "没预览"}`);
    return lines.join("\n");
  }

  if (name === "image_generate") {
    const image = await gen.image({ prompt: args.prompt, aspect: args.aspect || "16:9" });
    return `出好了：${image.url}（${image.width}×${image.height}，${image.seconds}s）`;
  }

  if (name === "asset_list") {
    const data = await assets.listAssets(args.projectId, args.keyword);
    if (!data.total) return `项目「${data.title}」的资产库是空的。`;
    if (!data.assets.length) return `项目「${data.title}」有 ${data.total} 个资产，没有匹配「${args.keyword}」的。`;
    return [
      `项目「${data.title}」（${data.projectId}）共 ${data.total} 个资产：`,
      ...data.assets.map(
        (a) =>
          `${a.id} ｜ ${a.name} ｜ ${a.type} ｜ ${a.variants} 个变体｜ ${String(a.desc || "").slice(0, 40) || "（无描述）"}`
      )
    ].join("\n");
  }

  if (name === "asset_add") {
    const data = await assets.addAsset({
      projectId: args.projectId,
      assetId: args.assetId,
      name: args.name,
      type: args.type,
      desc: args.desc,
      label: args.label,
      files: args.files
    });
    const lines = [
      `「${data.assetName}」（${data.assetId}）现在 ${data.variants} 个变体，这次存进 ${data.added.length} 个。`
    ];
    if (data.added.length) lines.push(...data.added.map((v) => `+ ${v.url}`));
    if (data.skipped.length) lines.push(`跳过 ${data.skipped.length} 个（已经存过同样的内容）`);
    if (data.failed.length) lines.push(...data.failed.map((f) => `失败 ${f.source}：${f.error}`));
    return lines.join("\n");
  }

  if (name === "timeline_list") {
    const items = await edits.list();
    if (!items.length) return "工作台里还没有时间线。";
    return items
      .map((item) => `${item.id} ｜ ${item.name} ｜ ${seconds(item.frames)}s ｜ ${item.clips} 个片段`)
      .join("\n");
  }

  if (name === "timeline_read") {
    const { edit, sources } = await edits.get(args.id);
    const fps = edit.fps;
    const tracks = edit.tracks.map(
      (track) =>
        `${track.id}(${track.kind})：${(track.clips || []).map((clip) => clipLine(clip, fps)).join("，") || "空"}`
    );
    const names = Object.keys(sources);
    return [
      `时间线 ${edit.id}「${edit.name}」revision=${edit.revision} ${edit.width}×${edit.height} ${fps}fps`,
      ...tracks,
      names.length ? `素材：${names.join("，")}` : "素材：无"
    ].join("\n");
  }

  if (name === "timeline_create") {
    const doc = await edits.create({
      name: args.name || "未命名时间线",
      width: args.width,
      height: args.height
    });
    return `建好了：${doc.id}「${doc.name}」${doc.width}×${doc.height}`;
  }

  if (name === "timeline_edit") {
    const operations = Array.isArray(args.operations) ? args.operations.slice(0, 64) : [];
    if (!operations.length) return "没有给操作。";
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const { edit } = await edits.get(args.id);
      try {
        const result = await edits.operate(args.id, { revision: edit.revision, operations });
        const frames = (result.edit.tracks.find((track) => track.kind === "video")?.clips || []).reduce(
          (max, clip) => Math.max(max, clip.start + clip.frames),
          0
        );
        const count = result.edit.tracks.reduce((sum, track) => sum + (track.clips || []).length, 0);
        return `改好了，现在 ${count} 个片段，总长 ${seconds(frames)}s。`;
      } catch (error) {
        if (error?.status === 409 && attempt < 2) continue;
        throw error;
      }
    }
    return "改失败：版本一直在变，稍后再试。";
  }

  if (name === "timeline_export") {
    const video = await edits.exportMp4(args.id);
    return `导出完成：${video.url}（${Math.round(video.bytes / 1024)} KB）`;
  }

  return `没有这个工具：${name}`;
}
