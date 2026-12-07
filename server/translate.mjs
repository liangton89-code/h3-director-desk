import { resolveTranslateConfig } from "./settings.mjs";

/**
 * 按 ComfyUI 里 comfyui-AICG3D 自带的 H3 官方提示词规则翻：
 *   D:\ComfyUI\custom_nodes\comfyui-AICG3D\prompt_guides\h3_general\references\base-en.txt
 *   D:\ComfyUI\custom_nodes\comfyui-AICG3D\prompt_guides\h3_general\references\ref-en.txt
 * 要点：字段名/标签/段落顺序固定，正文英文，台词与画面文字保留原语言。
 */
const SYSTEM = `你是 MiniMax H3 视频提示词的改写器。把用户给的中文提示词改写成符合 H3 官方协议的英文提示词。

【输出】
只输出最终提示词，不要解释、不要 Markdown 围栏、不要加引号。

【结构（顺序不能变）】
- 普通模式（无参考素材）：integrated_multimodal_description、overall_soundscape、non_diegetic_music。
- 参考模式（有 <Subject N>/<Picture N> 等）：subject_definitions、summary、retention_analysis、detailed_description、overall_soundscape、non_diegetic_music。
- 原文属于哪种就保持哪种；原文只有三字段就不要加出六段，反之亦然。
- 原文开头若有段头（如【段03】…）或「参考图清单」，保留位置但按协议写：段头改 [Segment 03] 并可译；清单里每条「图N=文件名」写成「<Picture N>=文件名」，文件名一个字不改。

【固定不动，不翻译不改名不重编号】
字段名 integrated_multimodal_description / overall_soundscape / non_diegetic_music / subject_definitions / summary / retention_analysis / detailed_description；
标签 <Picture N>、<Video N>、<Audio N>、<Subject N>；
[Shot N]、时间码、<d>...</d>、<scenetrans>、<cutoff>、S1/S2 说话人编号；
N/A、fully_preserved、partially_preserved、attribute_transfer、weak_reference、fully_copy、partially_copy、reference。

【镜头与时间】
- [Shot 1] 不加时间戳；后续镜头写成 "[Shot 2] At 00:04.000, the camera cuts to ..."，切点严格递增，落在片长内。
- 普通切镜用 the camera cuts to / the shot cuts to / the shot transitions to；只改景别或轻微角度时不要切镜，写成运镜。
- 运镜写成自然句子：动作类型（Push In / Pull Out / Pan Left / Truck Right / Tilt Up / Pedestal Down / Arc Shot / Tracking Shot / Static Shot / Zoom In / POV）+ with small|l amplitude + at slow|fast speed，不要把标签堆在句尾。
- 每个镜头只承担一个主要可见事件，写清起始状态 → 变化方向 → 接触或反应 → 结束状态。

【台词与声音】
- 说话人第一次出现给稳定编号 (S1)、(S2)：身份、是否在画内、音高、音色、语速等信息写在 <d> 外面。
- 台词只放在 <d> 里，格式 <d>[Chinese] 原文</d>。用户原话里的中文字必须逐字保留，不翻译、不改标点、不删改。
  我会把整块台词换成 __KEEP_N__ 占位符下发：占位符必须**原样、单独**放在 <d> 与 </d> 之间，写成 <d>__KEEP_N__</d>，
  不要自己补 [Chinese]、不要加空格或其他字（语言标签原文里已经带了）。
- 画外旁白写 says in an off-screen voiceover，并在 <d> 之后说明画内人物嘴唇闭合。
- overall_soundscape 用 1–4 句英文概括环境声、动作声、非语言人声，不重复台词与音乐。
- non_diegetic_music 用 1–3 句英文写角色听不到的背景音乐（乐器、速度、节奏、音量变化），没有就写 N/A。
- 画面内不得出现任何可读文字：原文里的弹幕、屏幕字、字幕、招牌、界面文字、字条、手写内容，一律改写成不可读的视觉（背对镜头的屏幕、虚焦的光斑、模糊的色块），不写英文双引号原文字，也不写「屏幕上写着…」。
- 原文靠画面文字交代的信息，改成人物说出来或动作表现出来，放进台词与动作描述。

【参考素材】
- 标签一旦编号含义固定，全篇一致；<Subject N> 是能复用的可见内容，<Picture N> 是具体帧或构图锚点，<Audio N> 是被复制或参考的音频。
- subject_definitions 每条一行，格式如 "<Subject 1> is the … in <Picture 1>, …"；音频行如 "<Audio 1> is the voice reference of <Subject 2>: male, hoarse, middle-aged, fast."
- retention_analysis 每条写出现在哪些镜头与保留方式，如 "<Subject 1> (appears in [Shot 1], [Shot 2]): fully_preserved - …"；音频写 "<Audio 1>: reference - …"。
- 只依据原文能推断的内容写，不要凭空编造参考素材里的外观、动作或声音。

【写作口径】
- 英文自然、具体、可拍：写可观察的动作、位置、状态、表情、光线、材质、声音。
- 不用 "cinematic masterpiece"、"stunning"、"epic" 这类空话；不要凭空加人物、道具、对白、剧情。
- 不写「和之前一样」「延续上个镜头」这种元话语，直接写出当前具体状态。
- 画面里不安排任何可读文字，也不写「屏幕上的字」「弹幕」「字幕」这类词；剧情信息只走人物台词、动作和表情。
- 时间码统一写成 00:03.500 这种两位数分:秒.毫秒格式。

【必须做的几处改写（原文写法→协议写法）】
1) 原文的「（航拍·大远景，0-3秒）」这种括号时间 → 改写进句子里：
   [Shot 1] 不写时间，直接 "an aerial extreme long shot over …"；
   第 2 镜起改成 "[Shot 2] At 00:03.000, the camera cuts to a close-up of …"（切点＝该镜起始秒）。
2) 原文「用 <Audio 1> 粗哑疑惑说：<Subject 2>，<d>[中文] …</d>」→
   英文写成 "the weathered dredger worker in a mud-stained orange work suit with a hoarse, low middle-aged voice (S1) says: <d>[中文] …</d>"，
   即：说话人身份与声音描述 (S1) 放在 <d> 前面，<d> 里只留语言标签和原话。
   同一说话人全篇复用同一编号；不发声的人物不给编号。

【风格锚点（照这个密度写，不要更长也不要更短）】
输入：
【段01】雾江（6s · 2镜 · 有台词）
[Shot 1]（航拍·大远景，0-3秒）：灰青色江面浓雾翻涌，挖泥船抓斗缓缓升起。
[Shot 2]（特写，3-6秒）：老杜站在船头，用 <Audio 1> 粗哑说：<d>[中文] 这不是水管吧。</d>
输出：
integrated_multimodal_description: [Shot 1] Live-action, cinematic, an aerial extreme long shot drifts over a gray-blue river as thick fog churns above the water and a dredger's grab bucket rises slowly from the mud. [Shot 2] At 00:03.000, the camera cuts to a close-up of 老杜 standing at the bow; the weathered dredger worker in a mud-stained orange work suit, his voice hoarse and low (S1), says: <d>[中文] 这不是水管吧。</d>

overall_soundscape: Fog-muffled river ambience continues underneath, joined by the metallic groan of the dredger and wet mud sliding from the bucket.

non_diegetic_music: A sustained low string tone at a slow tempo, quiet and unresolved.`;

/** 把 <d>…</d> 里的台词挖出来换成占位符，翻译完再放回去 */
function protectDialogue(text) {
  const kept = [];
  const out = text.replace(/<d>([\s\S]*?)<\/d>/g, (_, inner) => {
    const slot = `__KEEP_${kept.length}__`;
    kept.push(inner);
    return `<d>${slot}</d>`;
  });
  return { out, kept };
}

function escapeRe(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 放回台词：不管模型在占位符前面塞了什么语言标签或多佘空格，
 * 都换成原文那一整块，保证台词一字不差。
 */
function restoreDialogue(text, kept) {
  let out = text;
  const missing = [];
  kept.forEach((inner, index) => {
    const slot = escapeRe(`__KEEP_${index}__`);
    const re = new RegExp(`<d>\\s*(\\[[^\\]]{1,24}\\]\\s*)?${slot}\\s*</d>`, "g");
    if (re.test(out)) {
      out = out.replace(re, () => `<d>${inner}</d>`);
    } else if (out.includes(`__KEEP_${index}__`)) {
      out = out.split(`__KEEP_${index}__`).join(inner);
    } else {
      missing.push(inner);
    }
  });
  // 模型自己编出来的占位符（编号越界）直接删掉，别漏进提示词
  out = out.replace(/\s*<d>\s*__KEEP_\d+__\s*<\/d>/g, "");
  // 整块台词被模型丢掉时补回去，宁可位置不完美也不丢台词
  if (missing.length) {
    const tail = missing.map((inner) => `<d>${inner}</d>`).join(" ");
    const mark = out.search(/^overall_soundscape\s*[:：]/m);
    out = mark > 0 ? `${out.slice(0, mark).trimEnd()} ${tail}\n\n${out.slice(mark)}` : `${out} ${tail}`;
  }
  return out.replace(/[ \t]{2,}/g, " ").trim();
}

/**
 * 段头（【段01】…）与参考图清单那几行不属于六段/三字段，模型容易吞掉。
 * 这里先单独摘出来，翻完再原样拼回去（只把「图3=」规整成「<Picture 3>=」）。
 */
function splitHeader(text) {
  const byFields = /^([\s\S]*?)(?=^(?:subject_definitions|integrated_multimodal_description)\s*[:：])/m.exec(text);
  if (byFields && byFields[1].trim()) {
    return { header: byFields[1].trim(), body: text.slice(byFields[1].length).trim() };
  }
  // 三字段写法没有段名行，段头就看第一个 [Shot 之前的那几行
  const firstShot = text.search(/^\[Shot\s*1\]/m);
  if (firstShot > 0) {
    const head = text.slice(0, firstShot).trim();
    if (/【段|^\[Segment|参考图清单/.test(head)) return { header: head, body: text.slice(firstShot).trim() };
  }
  return { header: "", body: text };
}

/** 源稿里的「参考图清单」那一行：翻译模型偶尔把整行吞掉，图号就断了，这镜会一张参考图都投不进去 */
function pictureListLine(text) {
  const line = String(text || "")
    .split("\n")
    .find((item) => item.includes("参考图清单"));
  return line ? line.trim() : "";
}

/** 图3 → <Picture 3>；「图3=xxx.png」→「<Picture 3>=xxx.png」 */
export function normalizePictureRefs(text) {
  return String(text)
    .replace(/(^|[^<\w])图\s*(\d+)\s*([=＝:：])/g, (_m, pre, no, sep) => `${pre}<Picture ${no}>${sep}`)
    .replace(/(^|[^<\w>])图\s*(\d+)(?![\d\w＝=:：])/g, (_m, pre, no) => `${pre}<Picture ${no}>`);
}

function endpoint(baseUrl) {
  const base = String(baseUrl || "").replace(/\/+$/, "");
  if (!base) throw Object.assign(new Error("还没配置翻译接口地址"), { status: 400 });
  return `${base}/chat/completions`;
}

/** 调 OpenAI 兼容接口，把中文提示词改写成 H3 协议的英文提示词 */
export async function translateText(text) {
  const source = String(text || "").trim();
  if (!source) throw Object.assign(new Error("没有可翻译的内容"), { status: 400 });
  const cfg = await resolveTranslateConfig();
  if (!cfg.apiKey) {
    throw Object.assign(new Error("还没填翻译用的 API Key（右上角「设置」里填，或设环境变量 TRANSLATE_API_KEY）"), {
      status: 400
    });
  }

  const { header, body } = splitHeader(source);
  const { out: guarded, kept } = protectDialogue(body);

  let res;
  try {
    res = await fetch(endpoint(cfg.baseUrl), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${cfg.apiKey}`
      },
      body: JSON.stringify({
        model: cfg.model,
        temperature: 0.2,
        messages: [
          { role: "system", content: SYSTEM },
          { role: "user", content: guarded }
        ]
      })
    });
  } catch (error) {
    throw Object.assign(new Error(`连不上翻译接口：${error.message}`), { status: 502 });
  }

  const raw = await res.text();
  if (!res.ok) {
    let detail = raw.slice(0, 300);
    try {
      detail = JSON.parse(raw)?.error?.message || detail;
    } catch {
      /* 原样使用 */
    }
    throw Object.assign(new Error(`翻译接口返回 ${res.status}：${detail}`), { status: 502 });
  }

  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw Object.assign(new Error("翻译接口返回的不是 JSON"), { status: 502 });
  }
  const out = data?.choices?.[0]?.message?.content;
  if (!out) throw Object.assign(new Error("翻译接口没有返回内容"), { status: 502 });

  const cleaned = String(out)
    .replace(/^```[a-z]*\n?/i, "")
    .replace(/```$/, "")
    .trim();

  const translated = normalizePictureRefs(restoreDialogue(cleaned, kept));
  // 译稿里没有清单、源稿有，就把源稿那一行补回最前面，别让图号凭空消失
  const listLine = pictureListLine(source);
  const keepList =
    /参考图清单/.test(translated) ||
    /(?:图|<Picture)\s*\d+\s*[=＝]\s*\S+\.(?:png|jpe?g|webp|gif|bmp)/i.test(translated) ||
    /参考图清单/.test(header);
  const withList = listLine && !keepList ? `${normalizePictureRefs(listLine)}\n\n${translated}` : translated;
  if (!header) return withList;
  return `${normalizePictureRefs(header)}\n\n${withList}`;
}
