// 技能包仓库：导演大师 80 个 skill 原文 + 本工作台每个 AI 环节的默认提示词（chain/）。
// 每个 AI 环节都有一个槽位：默认吃 chain/<slot>.md（或直接吃 pack 里的原生技能），也可换绑任意 pack 技能。
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as store from "./store.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "skills");
const PACK = path.join(ROOT, "pack");
const CHAIN = path.join(ROOT, "chain");

/**
 * 所有 AI 环节的槽位（顺序 = 工作流顺序）。
 * group：界面分组；file：默认 chain 模板；pack：默认直接用导演大师原生技能（不写 chain）。
 * 两者都有的，chain 优先；当前只给从剧本等原生技能留 pack 默认。
 */
export const SLOTS = [
  { slot: "story-topic", label: "选题 · 从想法", group: "从想法创作", file: "story-topic.md" },
  { slot: "story-outline", label: "大纲 · 从想法", group: "从想法创作", file: "story-outline.md" },
  { slot: "story-script", label: "分集剧本 · 从想法", group: "从想法创作", file: "story-script.md" },
  { slot: "story-check", label: "剧本审核 · 从想法", group: "从想法创作", file: "story-check.md" },
  { slot: "story-topic-script", label: "选题 · 从剧本", group: "从剧本创作", pack: "drama-topic-from-script" },
  { slot: "story-outline-summary", label: "大纲 · 分集摘要", group: "从剧本创作", pack: "drama-01-outline-from-script__episodes" },
  { slot: "story-outline-cast", label: "大纲 · 角色时空", group: "从剧本创作", pack: "drama-01-outline-from-script__cast" },
  { slot: "story-outline-story", label: "大纲 · 故事线三幕", group: "从剧本创作", pack: "drama-01-outline-from-script__story" },
  { slot: "story-outline-ending", label: "大纲 · 爽点结局", group: "从剧本创作", pack: "drama-01-outline-from-script__ending" },
  { slot: "story-script-from", label: "分集剧本 · 从剧本", group: "从剧本创作", pack: "drama-04-script-from-script" },
  { slot: "story-check-from", label: "剧本审核 · 从剧本", group: "从剧本创作", pack: "drama-04-script-check-from-script" },
  { slot: "storyboard-board", label: "拆分镜表", group: "分镜", file: "storyboard-board.md" },
  { slot: "storyboard-shot-zh", label: "分镜提示词", group: "分镜", file: "storyboard-shot-zh.md" },
  { slot: "asset-analyze", label: "资产 · 智能分析", group: "资产", file: "asset-analyze.md" },
  { slot: "asset-fill", label: "资产 · 补全信息", group: "资产", file: "asset-fill.md" }
];

export const GROUPS = ["从想法创作", "从剧本创作", "分镜", "资产"];

const slotOf = (slot) => SLOTS.find((item) => item.slot === slot) || null;

/** 绑定表落盘在 data/skills.json：{ slot: { group, key } } */
async function bindings() {
  try {
    const raw = JSON.parse(await fsp.readFile(path.join(store.DATA_DIR, "skills.json"), "utf8"));
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

async function saveBindings(map) {
  await fsp.mkdir(store.DATA_DIR, { recursive: true });
  await fsp.writeFile(path.join(store.DATA_DIR, "skills.json"), JSON.stringify(map, null, 2), "utf8");
  return map;
}

function frontmatter(raw) {
  const text = String(raw || "");
  if (!text.startsWith("---")) return { meta: {}, body: text };
  const end = text.indexOf("\n---", 3);
  if (end < 0) return { meta: {}, body: text };
  const head = text.slice(3, end);
  const meta = {};
  for (const line of head.split(/\r?\n/)) {
    const hit = line.match(/^([A-Za-z_]+):\s*(.*)$/);
    if (hit) meta[hit[1]] = hit[2].replace(/^["']|["']$/g, "").trim();
  }
  return { meta, body: text.slice(end + 4).replace(/^\s*\n/, "") };
}

/** 送进模型的那段：去掉 YAML 头和版权引用行 */
export function stripSkill(raw) {
  const { body } = frontmatter(raw);
  return body
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith("> **版权声明**"))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** 槽位的默认来源：chain 模板优先，没有就吃 pack 原生技能 */
function defaultOf(slot) {
  if (slot?.file) return { group: "chain", key: slot.slot };
  if (slot?.pack) return { group: "pack", key: slot.pack };
  return null;
}

/** 槽位现在实际用的那一条（换绑优先，否则默认） */
export async function effectiveOf(slot, map) {
  const hit = slotOf(slot);
  if (!hit) return null;
  const all = map || (await bindings());
  const bound = all[slot];
  if (bound?.group && bound?.key) return { group: bound.group, key: bound.key, bound: true };
  return { ...defaultOf(hit), bound: false };
}

export async function list() {
  const files = (await fsp.readdir(PACK)).filter((name) => name.endsWith(".md"));
  const pack = [];
  for (const name of files.sort()) {
    const raw = await fsp.readFile(path.join(PACK, name), "utf8");
    const { meta } = frontmatter(raw);
    pack.push({
      key: name.replace(/\.md$/, ""),
      name: meta.name || name.replace(/\.md$/, ""),
      stage: meta.stage || "",
      description: meta.description || "",
      chars: raw.length
    });
  }
  const map = await bindings();
  const slots = [];
  const chain = [];
  for (const slot of SLOTS) {
    const eff = await effectiveOf(slot.slot, map);
    let chars = 0;
    try {
      chars = (await read({ group: eff.group, key: eff.key })).length;
    } catch {
      chars = 0;
    }
    slots.push({
      slot: slot.slot,
      label: slot.label,
      group: slot.group,
      default: defaultOf(slot),
      effective: eff,
      chars
    });
    if (slot.file) {
      let count = 0;
      try {
        count = (await fsp.readFile(path.join(CHAIN, slot.file), "utf8")).length;
      } catch {
        count = 0;
      }
      chain.push({ key: slot.slot, slot: slot.slot, label: slot.label, file: slot.file, chars: count });
    }
  }
  return { slots, groups: GROUPS, pack, chain, bindings: map };
}

function fileOf(group, key) {
  if (group === "chain") {
    const hit = slotOf(key);
    if (hit?.file) return path.join(CHAIN, hit.file);
    if (hit?.pack) return path.join(PACK, `${hit.pack}.md`);
    return path.join(CHAIN, `${key}.md`);
  }
  return path.join(PACK, `${key}.md`);
}

export async function read({ group, key }) {
  if (group !== "chain" && group !== "pack") throw store.httpError(404, "这个技能包不存在");
  try {
    return await fsp.readFile(fileOf(group, key), "utf8");
  } catch {
    throw store.httpError(404, "这个技能包不存在");
  }
}

export async function save({ group, key, content }) {
  const file = fileOf(group, key);
  if (!String(content || "").trim()) throw store.httpError(400, "内容不能为空");
  await fsp.writeFile(file, String(content), "utf8");
  clearCache();
  return { key, group, chars: String(content).length };
}

export async function bind({ slot, group, key }) {
  if (!slotOf(slot)) throw store.httpError(400, "没有这个槽位");
  const map = await bindings();
  if (!group || !key) delete map[slot];
  else {
    await read({ group, key }); // 不存在就别绑
    map[slot] = { group, key };
  }
  await saveBindings(map);
  clearCache();
  return map;
}

const cache = new Map();

/** 链路实际用的那段提示词（带缓存；save/bind 会清缓存） */
export async function body(slot) {
  if (cache.has(slot)) return cache.get(slot);
  const eff = await effectiveOf(slot);
  if (!eff) throw new Error(`没有这个槽位：${slot}`);
  const raw = await read({ group: eff.group, key: eff.key });
  const text = stripSkill(raw);
  cache.set(slot, text);
  return text;
}

export function clearCache() {
  cache.clear();
}
