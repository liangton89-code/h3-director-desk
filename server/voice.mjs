// 音色：资产上单独存一段描述 + 四个档位；试音（SparkTTS）与出片配音（H3 的 voice_state）共用同一份。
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
    roles.push({
      id: asset.id,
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
      reference_start: 0,
      reference_duration: 8,
      rights_confirmed: Boolean(reference),
      picture_index: 0
    });
  }
  return roles.length ? { version: 1, roles } : null;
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
