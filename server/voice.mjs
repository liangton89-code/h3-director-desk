// 音色：资产上单独存一段描述 + 四个档位；试音（SparkTTS）与出片配音（H3 的 voice_state）共用同一份。
import { matchScore } from "./pictures.mjs";
import * as workflows from "./workflows.mjs";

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
      age: voice.age || "adult",
      gender: voice.gender || "female",
      pitch: voice.pitch || "medium",
      pace: voice.pace || "natural",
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
function guessGender(desc, fallback) {
  const text = String(desc || "");
  if (/男/.test(text)) return "male";
  if (/女/.test(text)) return "female";
  return fallback || "female";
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

  const nameByNo = new Map();
  for (const hit of text.matchAll(/<Audio\s*(\d+)>\s*(?:=|＝|是|:)\s*([^\s，,。；;、<>]{1,20})/g)) {
    const no = Number(hit[1]);
    if (no && !nameByNo.has(no)) nameByNo.set(no, hit[2]);
  }
  if (!nameByNo.size) return buildVoiceState(project);

  // 「<Audio 2> 是 … 的音色参考，男、低沉厚实」/「<Audio 2> is the voice reference of <Subject 2>: male, low…」
  // 只看以 <Audio N> 开头的行，避免把「参考图清单」那一行误食
  const descByNo = new Map();
  for (const line of text.split("\n")) {
    const hit = /^\s*<Audio\s*(\d+)>/.exec(line);
    if (!hit) continue;
    const tail = line.slice(hit[0].length).split(/[：:]/).pop().trim();
    if (tail && !/<Subject|<Picture/.test(tail)) descByNo.set(Number(hit[1]), tail);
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
  for (const no of [...nameByNo.keys()].sort((a, b) => a - b)) {
    const wanted = nameByNo.get(no);
    const asset =
      assets.find((a) => a.name === wanted) ||
      assets.find((a) => a.name.includes(wanted) || wanted.includes(a.name)) ||
      null;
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
      age: voice.age || "adult",
      gender: voice.gender || guessGender(desc),
      pitch: voice.pitch || "medium",
      pace: voice.pace || "natural",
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
