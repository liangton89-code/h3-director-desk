/**
 * 按提示词里的 [Shot N] 把一镜切成几段，好让「重抽」只跑不满意的那几秒。
 *
 * H3 的参考模式提示词里，detailed_description 用
 *   [Shot 1]（近景·微俯，0-8秒）：…
 * 这种写法标出每个镜头的时间范围。切段就是照这个范围切，
 * 每段单独成一条完整的参考模式提示词（段头 + 参考图清单 + 四段共用块 + 本镜那一条）。
 */

const SHOT_LINE = /^\s*\[Shot\s*(\d+)\]\s*[（(]\s*([^）)]*?)\s*[，,]\s*([0-9.]+)\s*[-–~至]\s*([0-9.]+)\s*秒?\s*[）)]\s*[:：]?\s*(.*)$/;

const SECTION_RE = /^(subject_definitions|summary|retention_analysis|detailed_description|overall_soundscape|non_diegetic_music)\s*[:：]\s*$/;

/** 把提示词拆成「段头 + 各段块」 */
function splitSections(text) {
  const lines = String(text || "").split("\n");
  const header = [];
  const sections = new Map();
  let current = null;
  for (const line of lines) {
    const hit = line.match(SECTION_RE);
    if (hit) {
      current = hit[1];
      sections.set(current, []);
      continue;
    }
    if (current) sections.get(current).push(line);
    else header.push(line);
  }
  return { header: header.join("\n").trim(), sections };
}

function blockText(sections, name) {
  const lines = sections.get(name);
  if (!lines) return "";
  return lines.join("\n").trim();
}

/**
 * 切段。
 * @returns {{ segments: { seconds: number, prompt: string, label: string }[], total: number, reason?: string }}
 */
export function splitByShots(promptText) {
  const { header, sections } = splitSections(promptText);
  const detailed = blockText(sections, "detailed_description");
  if (!detailed) return { segments: [], total: 0, reason: "提示词里没有 detailed_description 段" };

  const lines = detailed.split("\n");
  const styleLines = [];
  const shots = [];
  for (const line of lines) {
    const hit = line.match(SHOT_LINE);
    if (hit) {
      shots.push({
        no: Number(hit[1]),
        framing: hit[2].trim(),
        start: Number(hit[3]),
        end: Number(hit[4]),
        body: hit[5].trim()
      });
    } else if (!shots.length) {
      styleLines.push(line);
    }
  }
  if (shots.length < 2) {
    return { segments: [], total: 0, reason: "提示词里只有一个（或没有）[Shot N]，不用切" };
  }

  const shared = ["subject_definitions", "summary", "retention_analysis"]
    .map((name) => {
      const text = blockText(sections, name);
      return text ? `${name}:\n${text}` : "";
    })
    .filter(Boolean);
  const tail = ["overall_soundscape", "non_diegetic_music"]
    .map((name) => {
      const text = blockText(sections, name);
      return text ? `${name}: ${text}` : "";
    })
    .filter(Boolean);
  const style = styleLines.join("\n").trim();

  const segments = shots.map((shot) => {
    const seconds = Math.max(0.5, Math.round((shot.end - shot.start) * 10) / 10);
    // 单段提示词里这唯一的镜头就是 [Shot 1]，按 H3 规范不写时间戳
    const shotLine = `[Shot 1]（${shot.framing}）：${shot.body}`;
    const parts = [
      header,
      ...shared,
      ["detailed_description:", style, shotLine].filter(Boolean).join("\n"),
      ...tail
    ].filter(Boolean);
    return {
      from: shot.start,
      to: shot.end,
      seconds,
      prompt: parts.join("\n\n"),
      label: `原 [Shot ${shot.no}] · ${shot.start}-${shot.end}s`
    };
  });

  const total = segments.reduce((sum, item) => sum + item.seconds, 0);
  return { segments, total };
}
