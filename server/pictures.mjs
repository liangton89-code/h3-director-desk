import fs from "node:fs";
import fsp from "node:fs/promises";
import * as store from "./store.mjs";

/** 去掉编号前缀、扩展名、下划线/连字符/括号等，只留下能比对的字 */
export function normName(text) {
  return String(text || "")
    .replace(/\.[a-z0-9]{2,4}$/i, "")
    .replace(/^[A-Za-z]{1,3}\d{1,3}[_\-—]?/, "")
    .replace(/[（）()\-_—·、,，。/\s]/g, "");
}

function tokensOf(text) {
  return String(text || "")
    .split(/[与和的]/)
    .map((part) => normName(part))
    .filter((part) => part.length >= 2);
}

/** 文件名与资产名有多像：完全一致 > 双向包含 > 共享词 ≥2 */
export function matchScore(fileName, assetName) {
  const a = normName(fileName);
  const b = normName(assetName);
  if (!a || !b) return 0;
  if (a === b) return 100;
  // 单字（比如正文里的 "a"）不能靠包含关系去撞 "image" 这种资产名
  if (Math.min(a.length, b.length) >= 2 && (a.includes(b) || b.includes(a))) return 60 + Math.min(a.length, b.length, 6);
  const shared = tokensOf(fileName).filter((token) => tokensOf(assetName).includes(token));
  if (shared.length >= 2) return 30 + shared.join("").length;
  return 0;
}

/** 从提示词的参考图清单里拆出 [{no, file}]：中文「图1=xxx.png」与英文「<Picture 1>=xxx.png」都认 */
export function parsePictureList(text) {
  const items = [];
  const re = /(?:图\s*(\d+)|<Picture\s*(\d+)>)\s*[=＝:：]\s*([^\s；;，,、。<]+)/g;
  // 只认「参考图清单」/「[Reference images]」那一段（含它的下一行）。
  // 以前扫描全文，正文里 "matching <Picture 3>: a gaunt…" 会被当成「图3=a」，再被 matchScore 撞到 image 资产。
  const lines = String(text || "").split(/\r?\n/);
  const chunks = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/参考图清单|\[Reference images\]/i.test(lines[i])) continue;
    chunks.push(lines[i]);
    for (let j = i + 1; j < lines.length; j++) {
      if (!lines[j].trim()) break;
      if (/^\s*(?:[-*•]\s*)?(?:<Picture\s*\d+|图\s*\d+)\s*[=＝:：]/.test(lines[j])) chunks.push(lines[j]);
      else break;
    }
  }
  const source = chunks.join("\n");
  let hit = re.exec(source);
  while (hit) {
    const no = Number(hit[1] || hit[2]);
    if (no) items.push({ no, file: hit[3] });
    hit = re.exec(source);
  }
  return items;
}

/**
 * 槽位是按顺序给的（ref_image_0/1/2…），所以提示词里的图号要跟着重排成 1..K，
 * 否则「图2 图3」会落到槽 0/1 上，号码对不上。返回新文本。
 */
export function compactPictureNumbers(text, mapping) {
  const to = (no) => mapping.get(no);
  return String(text || "")
    .replace(/<Picture\s*(\d+)>/g, (whole, no) => {
      const next = to(Number(no));
      return next === undefined ? whole : `<Picture ${next}>`;
    })
    .replace(/图\s*(\d+)\s*=/g, (whole, no) => {
      const next = to(Number(no));
      return next === undefined ? whole : `图${next}=`;
    });
}

/**
 * 把提示词里点名的图，按图号顺序换成资产图片。
 * 资产库里没有的图（或没有图片的）跳过——它们本来也进不了模型。
 */
/**
 * 清单缺失时的兜底：正文里点名的资产（人物/场景/道具）直接当参考图。
 * 名字长的先匹配并就地吃掉，避免「侯伯 / 侯刚」这类互相包含的名字重复命中。
 */
function guessPictureItems(project, promptText, limit = 5) {
  let text = String(promptText || "");
  if (!text) return [];
  const assets = [...(project.assets || [])]
    .filter((asset) => String(asset.name || "").trim().length >= 2)
    .sort((a, b) => String(b.name).length - String(a.name).length);
  const items = [];
  for (const asset of assets) {
    const name = String(asset.name).trim();
    if (/^(image|img|figure|picture|photo)$/i.test(name)) continue;
    if (!text.includes(name)) continue;
    items.push({ no: items.length + 1, file: name });
    text = text.split(name).join("　");
    if (items.length >= limit) break;
  }
  return items;
}

function pickVariant(asset, variantMap) {
  const wanted = variantMap?.[asset.id];
  return (
    asset.variants?.find((v) => v.id === wanted && v.file) ||
    asset.variants?.find((v) => v.id === asset.cover && v.file) ||
    asset.variants?.find((v) => v.file) ||
    null
  );
}

export async function picturePlan(project, promptText, limit = 9, refPlan = null, delta = 0, variantMap = null) {
  // 出词时钉下来的清单优先：那是模型写词时看到的那一套编号，不再靠名字猜
  if (Array.isArray(refPlan) && refPlan.length) {
    const pinned = await planFromRefList(project, promptText, refPlan, limit, delta, variantMap);
    if (pinned.images.length) return pinned;
  }
  const items = parsePictureList(promptText);
  if (!items.length) {
    const guessed = guessPictureItems(project, promptText);
    if (!guessed.length) return { images: [], mapping: new Map(), text: promptText };
    return picturePlanByItems(project, guessed, promptText, limit, variantMap);
  }
  return picturePlanByItems(project, items, promptText, limit, variantMap);
}

/**
 * 按 shot.refPlan（出词时钉死的参考清单）取图。refPlan 的 no 是当时承诺的槽位号；
 * delta = 首帧槽位的实际变化（出词时有尾帧、出片时没有，或反过来），整体平移。
 */
export async function planFromRefList(project, promptText, refPlan, limit = 9, delta = 0, variantMap = null) {
  const byId = new Map((project.assets || []).map((asset) => [asset.id, asset]));
  const slotOf = new Map();
  const picked = [];
  const mapping = new Map();
  for (const item of [...refPlan].sort((a, b) => Number(a.no) - Number(b.no))) {
    const asset = byId.get(item.assetId);
    if (!asset) continue;
    let slot = slotOf.get(asset.id);
    if (!slot) {
      const next = picked.length + 1 + delta;
      if (next < 1) continue;
      const variant = pickVariant(asset, variantMap);
      if (!variant?.file) continue;
      const abs = store.assetPath(project.id, asset.id, variant.file);
      if (!fs.existsSync(abs)) continue;
      slot = next;
      slotOf.set(asset.id, slot);
      picked.push({
        no: Number(item.no),
        slot,
        name: `${String(slot).padStart(2, "0")}_${asset.name}.png`.replace(/[\\/:*?"<>|\s]/g, "_"),
        buffer: await fsp.readFile(abs)
      });
      if (picked.length >= limit) break;
    }
    mapping.set(Number(item.no), slot);
  }
  return { images: picked, mapping, text: compactPictureNumbers(promptText, mapping) };
}

async function picturePlanByItems(project, items, promptText, limit, variantMap = null) {
  const assets = [...(project.assets || [])].sort((a, b) => String(b.name).length - String(a.name).length);
  const taken = new Set();
  const picked = [];
  const mapping = new Map();
  for (const item of items.slice().sort((a, b) => a.no - b.no)) {
    let best = null;
    let bestScore = 0;
    for (const asset of assets) {
      if (taken.has(asset.id)) continue;
      const score = matchScore(item.file, asset.name);
      if (score > bestScore) {
        best = asset;
        bestScore = score;
      }
    }
    if (!best) continue;
    taken.add(best.id);
    const variant = pickVariant(best, variantMap);
    if (!variant?.file) continue;
    const abs = store.assetPath(project.id, best.id, variant.file);
    if (!fs.existsSync(abs)) continue;
    const slot = picked.length + 1;
    mapping.set(item.no, slot);
    picked.push({
      no: item.no,
      slot,
      name: `${String(slot).padStart(2, "0")}_${best.name}.png`.replace(/[\\/:*?"<>|\s]/g, "_"),
      buffer: await fsp.readFile(abs)
    });
    if (picked.length >= limit) break;
  }
  return { images: picked, mapping, text: compactPictureNumbers(promptText, mapping) };
}

/** 只要图片（老写法），号码重排结果见 picturePlan */
export async function pictureImages(project, promptText, limit = 9) {
  const plan = await picturePlan(project, promptText, limit);
  return plan.images;
}
