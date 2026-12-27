// 音色：资产上单独存一段描述 + 四个档位；试音（SparkTTS）与出片配音（H3 的 voice_state）共用同一份。
import { matchScore } from "./pictures.mjs";
import * as workflows from "./workflows.mjs";
import { audioRefEntries } from "./audioRefs.mjs";

export const VOICE_AGE_TO_TTS = {
  child: "Child",
  teenager: "Teenager",
  young_adult: "Youth-Adult",
  adult: "Youth-Adult",
  middle_age: "Middle-aged",
  elder: "Elderly"
};
export const VOICE_PITCH_TO_TTS = {
  very_low: "very_low",
  low: "low",
  medium: "moderate",
  high: "high",
  very_high: "very_high"
};
export const VOICE_PACE_TO_TTS = { slow: "low", natural: "moderate", fast: "high" };

/**
 * H3 的音色库节点是「六个固定座位」：roles 必须按座位顺序用固定的 id
 * （girl / boy / heroine / hero / old_woman / old_man），
 * 节点只按 id 合并，自己编的 id 会被整条忽略、退回默认六个通用音色。
 * 所以我们要把角色填进这些座位里，名字/描述/参考音可以随便改，id 必须是这几个。
 */
export const VOICE_SEAT_IDS = ["girl", "boy", "heroine", "hero", "old_woman", "old_man"];

/** 占一个座位：seat 从 1 数，超出 1..6 返回 null。 */
function seatRole(seat) {
  const index = Number(seat) - 1;
  if (!Number.isInteger(index) || index < 0 || index >= VOICE_SEAT_IDS.length) return null;
  return VOICE_SEAT_IDS[index];
}

/** 把项目里的角色音色拼成 H3 的 voice_state（没有音色描述的角色不进表）。 */
export function buildVoiceState(project) {
  const roles = [];
  for (const asset of project.assets || []) {
    if (asset.type !== "character") continue;
    const voice = asset.voice || {};
    const desc = String(voice.desc || "").trim();
    // 有参考音色的角色，描述可以为空（H3 直接照那段音频克隆）
    const reference = String(voice.referenceFile || "").trim();
    if (!desc && !reference) continue;
    const id = seatRole(roles.length + 1);
    if (!id) break; // H3 只有 6 个座位，多出来的角色无法配音
    roles.push({
      id,
      name: asset.name,
      description: desc,
      language: "Chinese",
      age: voice.age || guessAge(desc),
      gender: voice.gender || guessGender(desc),
      pitch: voice.pitch || guessPitch(desc),
      pace: voice.pace || guessPace(desc),
      seat: roles.length + 1,
      mode: reference ? "reference" : "described",
      reference,
      reference_start: Number(voice.referenceStart) || 0,
      reference_duration: Number(voice.referenceDuration) || 8,
      rights_confirmed: Boolean(reference),
      picture_index: 0
    });
  }
  return roles.length ? { version: 1, roles } : null;
}

/** 从音色描述里猜性别，猜不到给 female */
export function guessGender(desc, fallback) {
  const text = String(desc || "");
  if (/男|老公|大爷|老头/.test(text)) return "male";
  if (/女|婆婆|老太|姑娘/.test(text)) return "female";
  return fallback || "female";
}

/**
 * 档位没填就从描述里猜。以前只有性别会猜，年龄/音高/语速一律吃默认 adult/medium/natural，
 * 于是「描述写了老年」的角色在 voice_state 里永远是成年嗓音，「描述写了男」也可能落到默认女声。
 * 顺序有讲究：先认老年/中年/少年，再认青年，避免「青年偏熟」这类词被后来的规则抢走。
 */
export function guessAge(desc, fallback) {
  const text = String(desc || "");
  if (/儿童|小孩|童声|孩童/.test(text)) return "child";
  if (/少年(?!年)/.test(text) && !/青年/.test(text)) return "teenager";
  if (/老年|老人|苍老|老爷子|老太/.test(text)) return "elder";
  if (/中年/.test(text)) return "middle_age";
  if (/青年|年轻|小伙|姑娘/.test(text)) return "young_adult";
  return fallback || "adult";
}
export function guessPitch(desc, fallback) {
  const text = String(desc || "");
  if (/很低|极低|闷厚|低频/.test(text)) return "very_low";
  if (/低沉|低音|低嗓|沙哑|低缓|浑厚|低/.test(text)) return "low";
  if (/很高|极亮|尖细|高频/.test(text)) return "very_high";
  if (/高亢|清亮|明亮|高音|上扬|响亮|高/.test(text)) return "high";
  return fallback || "medium";
}
export function guessPace(desc, fallback) {
  const text = String(desc || "");
  if (/偏慢|缓慢|放慢|慢条斯理|慢/.test(text)) return "slow";
  if (/偏快|急促|飞快|加快|快/.test(text)) return "fast";
  return fallback || "natural";
}

/**
 * 按提示词里的 <Audio N> 引用生成 voice_state：
 * 席位（seat）就是提示词里的 <Audio N>，所以「<Audio 2>=老阎」一定落在第 2 个音色上；
 * picture_index 指向同一个角色在参考图清单里的 <Picture M>，让模型知道这副声音属于画里哪个人。
 * 提示词里没写 <Audio> 时退回按资产表全量生成。
 */
export function buildVoiceStateForPrompt(project, promptText) {
  const text = String(promptText || "");
  const assets = [...(project.assets || [])].filter((a) => a.type === "character");
  const entries = audioRefEntries(project, text);
  if (!entries.length) return buildVoiceState(project);

  // 同一 Character 在提示词里的描述行，可能直接给出声音特征（如「是角色旁白的音色参考，男、低沉…」）
  const descByNo = new Map();
  for (const line of text.split("\n")) {
    const hit = /^\s*<Audio\s*(\d+)>/.exec(line);
    if (!hit) continue;
    const no = Number(hit[1]);
    if (descByNo.has(no)) continue;
    const tail = line.slice(hit[0].length);
    // 只取「音色参考」后面那段；英文提示词里可能是 "of <Subject 2>: ..."
    const after = tail.split(/[：:]/).length > 1 ? tail.split(/[：:]/).slice(1).join(":") : "";
    const cleaned = after.replace(/^[\s,，、]+/, "").replace(/<Subject[^>]*>/g, "").trim();
    if (cleaned && !/reference\s*-/i.test(cleaned)) descByNo.set(no, cleaned);
  }

  // <Picture M>=文件名 / 中文「图M=文件名」→ 角色名 → 图号
  const pictureByName = new Map();
  for (const hit of text.matchAll(/(?:<Picture\s*(\d+)>|图\s*(\d+))\s*=\s*([^\s；;，,、。<]+)/g)) {
    const no = Number(hit[1] || hit[2]);
    const file = hit[3];
    let best = null;
    let bestScore = 0;
    for (const asset of assets) {
      const score = matchScore(file, asset.name);
      if (score > bestScore) {
        best = asset;
        bestScore = score;
      }
    }
    if (best && bestScore >= 50 && !pictureByName.has(best.name)) pictureByName.set(best.name, no);
  }

  const roles = [];
  for (const entry of entries) {
    const no = entry.no;
    const asset = entry.asset;
    const wanted = entry.name;
    const voice = asset?.voice || {};
    const reference = String(voice.referenceFile || "").trim();
    const assetDesc = String(asset?.desc || "").match(/音色[：:]\s*([^\n]+)/)?.[1]?.trim() || "";
    const desc = String(voice.desc || assetDesc || descByNo.get(no) || "").trim();
    if (!desc && !reference) continue;
    const name = asset?.name || wanted;
    const seatId = seatRole(no);
    if (!seatId) continue; // <Audio 7> 之后没有座位，H3 只支持 6 个
    roles.push({
      id: seatId,
      name,
      description: desc,
      language: "Chinese",
      age: voice.age || guessAge(desc),
      gender: voice.gender || guessGender(desc),
      pitch: voice.pitch || guessPitch(desc),
      pace: voice.pace || guessPace(desc),
      seat: no,
      mode: reference ? "reference" : "described",
      reference,
      reference_start: Number(voice.referenceStart) || 0,
      reference_duration: Number(voice.referenceDuration) || 8,
      rights_confirmed: Boolean(reference),
      picture_index: pictureByName.get(name) || 0
    });
  }
  return roles.length ? { version: 1, roles } : buildVoiceState(project);
}

/** 工作流里若有 voice_state 输入，就把角色音色表写进去（pi-H3 四步没有这个节点，自动跳过）。 */
export async function voiceStateExtra(workflowKey, project) {
  const state = buildVoiceState(project);
  if (!state) return {};
  const { api } = await workflows.loadWorkflow(workflowKey);
  const extra = {};
  for (const [id, node] of Object.entries(api)) {
    if (node?.inputs?.voice_state !== undefined) extra[id] = { voice_state: JSON.stringify(state) };
  }
  return extra;
}
