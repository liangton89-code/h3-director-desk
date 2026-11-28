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
  if (a.includes(b) || b.includes(a)) return 60 + Math.min(a.length, b.length, 6);
  const shared = tokensOf(fileName).filter((token) => tokensOf(assetName).includes(token));
  if (shared.length >= 2) return 30 + shared.join("").length;
  return 0;
}

/** 从提示词的参考图清单里拆出 [{no, file}]：中文「图1=xxx.png」与英文「<Picture 1>=xxx.png」都认 */
export function parsePictureList(text) {
  const items = [];
  const re = /(?:图\s*(\d+)|<Picture\s*(\d+)>)\s*[=＝:：]\s*([^\s；;，,、。<]+)/g;
  const source = String(text || "");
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
export async function picturePlan(project, promptText, limit = 9) {
  const items = parsePictureList(promptText);
  if (!items.length) return { images: [], mapping: new Map(), text: promptText };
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
    const variant =
      best.variants?.find((v) => v.id === best.cover) || best.variants?.find((v) => v.file) || null;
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
