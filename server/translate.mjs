import { resolveTranslateConfig } from "./settings.mjs";

const SYSTEM = `你是影视分镜提示词的翻译器。把用户给的中文提示词翻成英文，要求：
1. 只输出译文本身，不要任何解释、不要 Markdown 代码块、不要加引号。
2. 严格保留这些标记原样不动：<Subject N>、<Picture N>、<Audio N>、<Shot N>、<d>…</d>、[Shot N]、[reference generation + audio reference]。
3. 段名保持英文原样：subject_definitions:、summary:、retention_analysis:、detailed_description:、overall_soundscape:、non_diegetic_music:。
4. 时间码（0-4秒）、分辨率、帧率、镜头号原样保留；把中文时间表述换成英文写法（如 0-4秒 → 0-4s）。
5. 风格按影视摄影术语翻（景别、机位、运镜用标准 cinematography 术语），不要文学润色、不要增删信息。
6. 参考图清单里的中文文件名不要翻译，原样保留。`;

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
          { role: "user", content: source }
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
  return String(out)
    .replace(/^```[a-z]*\n?/i, "")
    .replace(/```$/, "")
    .trim();
}
