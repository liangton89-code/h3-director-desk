/**
 * 参考图编号的「钉死与归一」。
 *
 * 病根：模型出词时会在词里自己抄一份「图1=xx.png；图2=yy.png」清单，而正文里的
 * <Picture N> 又按它自己的理解写；这两处经常写串（清单说图2=林澈，正文说 <Picture 2> 是韩冬），
 * 出片时就按清单去配图，图和词对不上。
 *
 * 做法：只认「正文里把这一号解释成了谁」（定义句最硬，其次清单，最后看号后面跟着的名字），
 * 按它把号重排成 1..K 的连续槽位；模型自己写的清单整段删掉，再按认好的号回填一份
 * 权威的「参考图清单：图N=资产名.png」。清单不能留空——prompt 改过之后 refPlan 会重认，
 * 出片时也要靠这份文本清单兜底。
 */
import * as pics from './pictures.mjs';

const CATEGORY = { character: '角色', scene: '场景', prop: '道具' };

/** 模型自己写的「图N=文件名」整段删掉（<Picture N>=… 与 图N=… 两种写法） */
function stripOwnList(text) {
  let out = String(text || '')
    // 整行清掉模型自抄的清单（「参考图清单：；音频参考=…」这种半截的也要整行删，不能留个空清单头）
    .replace(/^.*参考图清单.*$/gm, '')
    .replace(/^\s*音频参考\s*[=＝:：].*$/gm, '')
    .replace(/(?:<Picture\s*\d+>|图\s*\d+)\s*[=＝]\s*[^\s；;，,、。<]+/g, '');
  out = out
    .replace(/[；;、,，]{2,}/g, '；')
    .replace(/[；;]\s*(?=\n|$)/g, '')
    .replace(/^\s*(?:参考图清单|音频参考)\s*[:：]?\s*$/gm, '')
    .replace(/^[\s；;、,，=＝]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n');
  return out;
}

/** 原清单行里的音频参考尾巴（<Audio 1>=韩冬、…），重建清单时原样带上 */
function audioPart(text) {
  const hit = /音频参考\s*[=＝]?\s*([^\n]*)/.exec(String(text || ''));
  return hit ? hit[1].trim().replace(/[；;。\s]+$/, '') : '';
}

function listName(name) {
  return String(name || '').trim().replace(/[\s；;，,、。：:]+/g, '_');
}

/** 按认好的 plan（no 已是本台最终槽位号）拼一行权威清单 */
export function refListLine(plan, audio = '') {
  const items = [...(plan || [])]
    .sort((a, b) => Number(a.no) - Number(b.no))
    .map((item) => `图${item.no}=${listName(item.name)}.png`);
  if (!items.length) return '';
  return `参考图清单：${items.join('；')}${audio ? `；音频参考=${audio}` : ''}。`;
}

/** 把权威清单插回段头下面（有「【段01】」标题就插在标题后，没有就放最前） */
function withRefList(text, plan, audio) {
  const line = refListLine(plan, audio);
  if (!line) return text;
  const lines = String(text || '').split('\n');
  let head = 0;
  while (head < lines.length && !lines[head].trim()) head++;
  const titled = head < lines.length && /^【[^】]*】/.test(lines[head].trim());
  const at = titled ? head + 1 : head;
  lines.splice(at, 0, line);
  if (lines[at + 1] !== undefined && lines[at + 1].trim() !== '') lines.splice(at + 1, 0, '');
  return lines.join('\n');
}

/**
 * 从词里恢复「这一号指的是哪个资产」。
 * 优先级：定义句（<Picture N> 中的角色X）> 清单（图N=file）> 号后面紧跟的名字。
 */
export function recover(project, prompt, base = 0) {
  const assets = (project.assets || []).filter((asset) => String(asset.name || '').trim().length >= 2);
  const byName = new Map(assets.map((asset) => [String(asset.name).trim(), asset]));
  const names = [...byName.keys()].sort((a, b) => b.length - a.length);
  const mentions = new Map();

  // ① 定义句：<Picture N> 中的角色X（带「角色/场景/道具」的算最硬，其次只是「中的」）
  const best = new Map(); // no -> {asset, score, index}
  const take = (no, asset, score, index) => {
    const prev = best.get(no);
    if (!prev || score > prev.score || (score === prev.score && index < prev.index)) best.set(no, { asset, score, index });
  };
  for (const hit of prompt.matchAll(/<Picture\s*(\d+)\s*>?\s*中(?:的)?\s*(角色|场景|道具|画面)?\s*([^\n]{0,24})/g)) {
    const no = Number(hit[1]);
    const kind = hit[2];
    const tail = hit[3];
    const name = names.find((n) => tail.slice(0, Math.min(14, n.length + 4)).includes(n));
    if (name) take(no, byName.get(name), kind ? 5 : 3, hit.index);
  }
  // ② 清单：图N=文件名
  for (const item of pics.parsePictureList(prompt)) {
    let guess = null;
    let guessScore = 0;
    for (const asset of assets) {
      const score = pics.matchScore(item.file, asset.name);
      if (score > guessScore) {
        guess = asset;
        guessScore = score;
      }
    }
    // 清单比正文弱：模型经常清单抄一份、正文又按自己的理解写，正文才是真正被执行的
    if (guess) take(item.no, guess, 2, prompt.indexOf(item.file, 0));
  }
  for (const [no, item] of best) mentions.set(no, item.asset);

  // ③ 号后面 48 字内最先出现的资产名（最弱，只补空白）
  for (const hit of prompt.matchAll(/<Picture\s*(\d+)>|图\s*(\d+)/g)) {
    const no = Number(hit[1] || hit[2]);
    if (mentions.has(no)) continue;
    const after = prompt.slice(hit.index + hit[0].length, hit.index + hit[0].length + 48);
    const name = names.find((n) => after.includes(n));
    if (name) mentions.set(no, byName.get(name));
  }

  // 一个资产只占一个槽；重排成 base+1 起的连续号
  const slotOf = new Map();
  const plan = [];
  const mapping = new Map();
  for (const no of [...mentions.keys()].sort((a, b) => a - b)) {
    const asset = mentions.get(no);
    let slot = slotOf.get(asset.id);
    if (!slot) {
      slot = base + slotOf.size + 1;
      slotOf.set(asset.id, slot);
      plan.push({ no: slot, assetId: asset.id, name: String(asset.name).trim(), category: CATEGORY[asset.type] || '参考图' });
    }
    mapping.set(no, slot);
  }
  return { mentions, plan, mapping, base };
}

/** 归一：删掉模型自抄的清单，把正文里的图号改成本台的槽位号，返回可落盘的 prompt 与 refPlan */
export function normalize(project, prompt, base = 0) {
  // 认号看原文（清单也算线索），输出时才把清单删掉
  const { plan, mapping } = recover(project, prompt, base);
  const audio = audioPart(prompt);
  const stripped = stripOwnList(prompt);
  const compacted = mapping.size ? pics.compactPictureNumbers(stripped, mapping) : stripped;
  // 清单不能空着：按认好的号写回本台自己的清单（名字就是资产名，不再用模型抄的文件名）
  const text = withRefList(compacted, plan, audio);
  return { prompt: text, plan, base };
}

/**
 * 改过提示词之后，用正文重新认一遍「哪一号是谁」，但**保持提示词里的原始号**不动
 * （normalize 会重排号，必须同时改文本；PATCH 只存用户输入的原样文本，所以这里只取映射）。
 */
export function pinFromPrompt(project, prompt, base = 0) {
  const { mentions } = recover(project, prompt, base);
  const plan = [...mentions.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([no, asset]) => ({
      no: Number(no),
      assetId: asset.id,
      name: String(asset.name).trim(),
      category: CATEGORY[asset.type] || '参考图'
    }));
  return { plan, base };
}
