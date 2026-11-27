import path from "node:path";
import fsp from "node:fs/promises";
import { DATA_DIR, readJson, writeJson } from "./store.mjs";

const FILE = path.join(DATA_DIR, "settings.json");

const DEFAULTS = {
  translate: {
    /** OpenAI 兼容接口的根地址（DeepSeek 就是 https://api.deepseek.com/v1） */
    baseUrl: "https://api.deepseek.com/v1",
    model: "deepseek-chat",
    apiKey: ""
  }
};

export async function loadSettings() {
  const raw = await readJson(FILE, null);
  return {
    ...DEFAULTS,
    ...(raw || {}),
    translate: { ...DEFAULTS.translate, ...(raw?.translate || {}) }
  };
}

/** 给前端看的版本：key 只回「有没有」「后四位」 */
export async function publicSettings() {
  const s = await loadSettings();
  const key = String(s.translate.apiKey || "");
  return {
    translate: {
      baseUrl: s.translate.baseUrl,
      model: s.translate.model,
      hasKey: Boolean(key),
      keyTail: key ? key.slice(-4) : ""
    }
  };
}

export async function saveSettings(patch = {}) {
  const current = await loadSettings();
  const next = {
    ...current,
    translate: {
      ...current.translate,
      ...(patch.translate || {})
    }
  };
  // 传空字符串表示「不改 key」；传 null/缺省也保留原值
  if (patch.translate && patch.translate.apiKey === "") next.translate.apiKey = current.translate.apiKey;
  await fsp.mkdir(DATA_DIR, { recursive: true });
  await writeJson(FILE, next);
  return next;
}

/** 环境变量优先，方便不开界面也能配：TRANSLATE_API_KEY / TRANSLATE_BASE_URL / TRANSLATE_MODEL */
export async function resolveTranslateConfig() {
  const s = await loadSettings();
  return {
    baseUrl: (process.env.TRANSLATE_BASE_URL || s.translate.baseUrl || "").replace(/\/+$/, ""),
    model: process.env.TRANSLATE_MODEL || s.translate.model || "deepseek-chat",
    apiKey: process.env.TRANSLATE_API_KEY || s.translate.apiKey || ""
  };
}
