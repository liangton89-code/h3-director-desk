/**
 * 字幕清洗（中英文统一）。
 *
 * 背景（2026-11-30 实测）：MiniMax H3 序列工作流会把提示词里「呈现/朗读台词文字」的
 * 指令画成画面底部的硬字幕。触发源有两类，缺一不可地都要洗：
 *   (1)「字幕 / caption / subtitle」元词本身，尤其是「画面无字幕 / no subtitles」
 *       这类否定式指令——否定式同样会画字；
 *   (2)「这段字特写 / 读了一遍字幕 / reads the line aloud /
 *       on-screen text … held in close-up」这类让模型把 <d> 台词画到画面上的动作描述。
 *
 * 两个清洗入口：
 *   - 用户提示词：index.mjs 的 shotPromptText / 切段 / 分段出片
 *   - 工作流内置文本：sequence.mjs 的 buildShotWorkflow 对整张 API 图做兜底清洗，
 *     清掉 AICG3D_H3PromptSegmentSplit 等节点模板里自带的「画面无字幕」示例文本。
 *
 * 注意：正向描述里不能出现「画面无字幕 / no subtitles」这类夹在描述句中的否定式元指令
 * （会被当成画面描述，模型照着画字），改由末尾统一的负向清单拒掉（见 NO_SUBTITLE_TAIL）；
 * 也不能误伤剧情需要的屏幕内弹幕（「一条弹幕被红框放大 / one comment enlarged」要原样保留，弹幕画面由参考图提供）。
 */
/**
 * 反字幕约束块（2026-11-30 依据官方写法改版）。
 *
 * 依据：
 *   - MiniMax 官方示例提示词的第六块就是「negative list」，并且明写
 *     “Do not add subtitles. Do not add a watermark.”，位置在整段提示词的最后；
 *   - 官方 Full-Reference 指南只规定六个小节的顺序与写法，并没有「不许提字幕」的要求；
 *     「绝不提字幕」是 AICG3D 模板作者自己的经验，实测（00207 / 00209 / 00215）也无效；
 *   - 社区复述的模型默认行为：不写负向约束时，模型会自作主张加字幕条、加画面文字。
 *
 * 所以改成官方姿态：正向描述里不出现字幕元词，末尾用一句话式英文负向清单一次性拒掉。
 */
export const NO_SUBTITLE_TAIL =
  "Constraints: Do not add subtitles, captions, or any burned-in text for the spoken lines. Do not transcribe the dialogue on screen. Do not render spoken content as written words. No watermark, no title card, no logo, no UI overlay.";

/** 清洗时先换成的占位符，洗完再还原，保证约束块不被规则误伤 */
const GUARD_MARKS = [[NO_SUBTITLE_TAIL, "\u0000guard_tail\u0000"]];

/** 给一份提示词末尾加上反字幕负向清单（官方第六块位置），已存在则不重复添加 */
export function withNoSubtitleGuard(text) {
  const body = String(text ?? "").trim();
  if (!body) return body;
  if (body.includes(NO_SUBTITLE_TAIL)) return body;
  return `${body}\n\n${NO_SUBTITLE_TAIL}`;
}

export function stripCaptionMeta(text) {
  let s = String(text ?? "");
  for (const [from, to] of GUARD_MARKS) s = s.split(from).join(to);
  // ① 删否定式元指令整句（有台词无字幕 / 不加字幕 / 画面无字幕 / no subtitles …）
  //    先清带并列项的「画面无字幕、无文字、无水印」整串，再清单个「无字幕」
  s = s.replace(/(画面|屏幕|视频|全程)?\s*(中|里)?\s*(不出现|没有|无|不得出现|禁止出现)?\s*(任何)?\s*字幕(?:[、,，/]\s*(?:文字|水印|可读招牌字|可读文字))*([、,，/]?\s*无\s*(?:文字|水印|可读招牌字|可读文字))*[、,，/]?\s*/g, "");
  s = s.replace(/(有台词|无对白)?\s*[，、·]?\s*(无|没有|不加|不要|禁止|不带)字幕条?/g, "$1");
  s = s.replace(/\b(no|without|avoid|not)\s+(subtitles?|captions?)\b[.,;:]?\s*/gi, "");
  // ② 剩余「字幕」改成对画面内文字的陈述，避免模型把它当屏幕字幕
  s = s.replace(/字幕条?/g, "那行字");
  s = s.replace(/\b(subtitles?|captions?|closed captions?)\b/gi, "line");
  // ③ 中性化「朗读/呈现台词文字」的动作，让模型走 <d> 音频通道而非画字
  s = s.replace(/(读|念|朗读)(了)?(一)?遍?(那行字|这行字|那段字|字幕)/g, "说");
  s = s.replace(/(读|念|朗读)出(那行字|这行字|那段字|字幕)/g, "说");
  // ④ 「屏幕上「台词」这段字特写」整段去掉引文与「特写」，只留泛指（弹幕靠参考图）
  s = s.replace(/(屏幕|画面)上?(的)?\s*[「"]([^」"]{2,})[」"]\s*这段字特写/g, "屏幕上的评论内容");
  s = s.replace(/这段字特写/g, "这段内容");
  s = s.replace(/那行字特写/g, "那处内容");
  // ⑤ 英文对应
  s = s.replace(/\breads?\s+(the\s+)?(line|caption|text)\s+aloud\b/gi, "says");
  s = s.replace(/\breads?\s+aloud\b/gi, "says");
  s = s.replace(/the\s+on-screen\s+text\s+("[^"]*")\s+held\s+in\s+close-?up/gi, "the on-screen comment $1");
  for (const [from, to] of GUARD_MARKS) s = s.split(to).join(from);
  return s;
}

/**
 * 对整张 ComfyUI API 图做兜底字幕清洗：只洗「会被送进模型的文本输入字段」，
 * 不碰结构、连线、数值、文件名。字段白名单覆盖常见提示词字段名。
 */
export function stripCaptionInWorkflow(api) {
  const TEXT_FIELDS = /^(prompt|text|caption|negative|negative_prompt|positive|conditioning_text|description)$/i;
  let changed = 0;
  for (const node of Object.values(api || {})) {
    const inputs = node?.inputs;
    if (!inputs || typeof inputs !== "object") continue;
    for (const key of Object.keys(inputs)) {
      if (!TEXT_FIELDS.test(key)) continue;
      const val = inputs[key];
      if (typeof val !== "string" || !val) continue;
      const clean = stripCaptionMeta(val);
      if (clean !== val) {
        inputs[key] = clean;
        changed++;
      }
    }
  }
  return changed;
}
