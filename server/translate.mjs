import { resolveTranslateConfig } from "./settings.mjs";

const SYSTEM = `你是影视分镜提示词的翻译器。把用户给的中文提示词翻成英文，要求：
1. 只输出译文本身，不要任何解释、不要 Markdown 代码块、不要加引号。
2. 严格保留这些标记原样不动：<Subject N>、<Picture N>、<Audio N>、<Shot N>、[Shot N]、[reference generation + audio reference]。
3. 段名保持英文原样：subject_definitions:、summary:、retention_analysis:、detailed_description:、overall_soundscape:、non_diegetic_music:。
4. 时间码（0-4秒）、分辨率、帧率、镜头号原样保留；把中文时间表述换成英文写法（如 0-4秒 → 0-4s）。
5. 风格按影视摄影术语翻（景别、机位、运镜用 standard cinematography terms），不要文学润色、不要增删信息。
6. 参考图清单：每条的「图N=文件名」改成「<Picture N>=文件名」，文件名一个字都不许改；正文里出现的「图3」也写成 <Picture 3>。
7. <d>…</d> 里面是台词占位符（__KEEP_0__ 这类），整段连同标签原样复制到译文对应位置，不许翻译、不许改写、不许去掉。
8. 段头【段03】可译作 [Segment 03]，场景名可译，括号里的（12s · 2 shots · with dialogue）照译。`;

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

function restoreDialogue(text, kept) {
  let out = text;
  kept.forEach((inner, index) => {
    out = out.split(`__KEEP_${index}__`).join(inner);
  });
  return out;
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

/** 调 OpenAI 兼容接口做一次翻译；返回纯文本译文 */
export async function translateText(text) {
  const source = String(text || "").trim();
  if (!source) throw Object.assign(new Error("没有可翻译的内容"), { status: 400 });
  const cfg = await resolveTranslateConfig();
  if (!cfg.apiKey) {
    throw Object.assign(new Error("还没填翻译用的 API Key（右上角「设置」里填，或设环境变量 TRANSLATE_API_KEY）"), {
      status: 400
    });
  }

  const { out: guarded, kept } = protectDialogue(source);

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

  return normalizePictureRefs(restoreDialogue(cleaned, kept));
}
