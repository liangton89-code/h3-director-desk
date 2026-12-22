// 直连模型通道：工作台自己调语言模型，不驱动豆包窗口。
// 复用 data/settings.json 里已有的 key（settings.llm 优先，没有就用 settings.translate）。
// 这样「创作流程」的每一步都是点一下按钮就地出结果，和 OpenTV 一样：本机直接发请求，不切窗口。
import fs from "node:fs";
import path from "node:path";
import * as store from "./store.mjs";

const SETTINGS_FILE = () => path.join(store.DATA_DIR, "settings.json");

function readFile() {
  try {
    return JSON.parse(fs.readFileSync(SETTINGS_FILE(), "utf8").replace(/^\uFEFF/, "")) || {};
  } catch {
    return {};
  }
}

/** 取直连配置：settings.llm 优先，其次 settings.translate，最后环境变量 */
export function config() {
  const data = readFile();
  const pick = data.llm && (data.llm.apiKey || data.llm.baseUrl) ? data.llm : data.translate || {};
  const baseUrl = String(
    process.env.H3_LLM_BASE_URL || pick.baseUrl || "https://api.deepseek.com/v1"
  ).replace(/\/+$/, "");
  const apiKey = String(process.env.H3_LLM_API_KEY || pick.apiKey || "");
  const model = String(process.env.H3_LLM_MODEL || pick.model || "deepseek-chat");
  return { baseUrl, apiKey, model };
}

export function status() {
  const { baseUrl, apiKey, model } = config();
  return { ready: Boolean(apiKey), baseUrl, model };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 一次问答。system / user 都可以是空串；返回纯文本。
 * 失败（网络、限流、超时）会重试一次，仍失败则抛出带原文的错误。
 */
export async function chat({ system = "", user = "", temperature = 0.6, maxTokens = 8192, timeoutMs = 240000 }) {
  const { baseUrl, apiKey, model } = config();
  if (!apiKey) {
    throw Object.assign(new Error("没有可用的模型 key：请在设置里填 settings.llm.apiKey（或 settings.translate.apiKey）"), {
      status: 400
    });
  }
  const messages = [];
  if (String(system || "").trim()) messages.push({ role: "system", content: String(system) });
  messages.push({ role: "user", content: String(user || "") });

  let lastError = "";
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          model,
          messages,
          temperature,
          max_tokens: maxTokens,
          stream: false
        }),
        signal: controller.signal
      });
      const text = await res.text();
      if (!res.ok) {
        lastError = `${res.status} ${text.slice(0, 300)}`;
        // 4xx（除限流）重试没意义
        if (res.status !== 429 && res.status < 500) break;
      } else {
        let data = {};
        try {
          data = JSON.parse(text);
        } catch {
          throw new Error(`模型返回的不是 JSON：${text.slice(0, 200)}`);
        }
        const content = data?.choices?.[0]?.message?.content;
        if (typeof content === "string" && content.trim()) return content.trim();
        lastError = `模型没有返回正文：${text.slice(0, 200)}`;
      }
    } catch (error) {
      lastError =
        error?.name === "AbortError"
          ? `直连模型超时（${Math.round(timeoutMs / 1000)} 秒）`
          : error instanceof Error
            ? error.message
            : String(error);
    } finally {
      clearTimeout(timer);
    }
    if (attempt === 0) await sleep(1200);
  }
  throw new Error(`直连模型失败：${lastError}`);
}
