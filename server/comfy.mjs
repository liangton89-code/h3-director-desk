// ComfyUI 客户端：探活 / 投递 / 上传首帧 / 轮询历史 / 下载产物。
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";

export const COMFY_BASE = (process.env.COMFY_URL || "http://127.0.0.1:8188").replace(/\/+$/, "");
const CLIENT_ID = `h3desk_${crypto.randomBytes(6).toString("hex")}`;

async function jsonFetch(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { raw: text };
    }
    if (!res.ok) {
      const detail = data?.error?.message || data?.error || data?.raw || res.statusText;
      throw new Error(`ComfyUI ${res.status}：${typeof detail === "string" ? detail : JSON.stringify(detail)}`);
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

export async function status() {
  try {
    const stats = await jsonFetch(`${COMFY_BASE}/system_stats`, {}, 3000);
    const queue = await jsonFetch(`${COMFY_BASE}/queue`, {}, 3000).catch(() => null);
    const devices = stats?.devices || [];
    const device = devices[0] || {};
    return {
      ok: true,
      base: COMFY_BASE,
      gpu: device.name || "",
      vramTotalGb: device.vram_total ? +(device.vram_total / 1024 ** 3).toFixed(1) : 0,
      vramFreeGb: device.vram_free ? +(device.vram_free / 1024 ** 3).toFixed(1) : 0,
      queueRunning: queue?.queue_running?.length ?? 0,
      queuePending: queue?.queue_pending?.length ?? 0
    };
  } catch (error) {
    return { ok: false, base: COMFY_BASE, error: String(error.message || error) };
  }
}

export async function submitPrompt(workflow) {
  const body = { prompt: workflow, client_id: CLIENT_ID };
  const data = await jsonFetch(`${COMFY_BASE}/prompt`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  }, 20000);
  if (!data?.prompt_id) throw new Error("ComfyUI 未返回 prompt_id");
  return data.prompt_id;
}

export async function history(promptId) {
  return jsonFetch(`${COMFY_BASE}/history/${encodeURIComponent(promptId)}`, {}, 8000);
}

export async function interrupt() {
  return jsonFetch(`${COMFY_BASE}/interrupt`, { method: "POST", body: "{}" }, 5000).catch(() => null);
}

export async function uploadImage(buffer, fileName) {
  const form = new FormData();
  form.append("image", new Blob([buffer]), fileName);
  form.append("overwrite", "true");
  const res = await fetch(`${COMFY_BASE}/upload/image`, { method: "POST", body: form });
  if (!res.ok) throw new Error(`上传参考图失败：${res.status}`);
  const data = await res.json();
  return data.subfolder ? `${data.subfolder}/${data.name}` : data.name;
}

/** 从 history 输出里挑第一个视频/图片，下载到 destAbsPath。 */
export async function downloadOutput(outputs, destAbsPath) {
  const items = [];
  for (const nodeOut of Object.values(outputs || {})) {
    for (const key of ["videos", "gifs", "images", "audio"]) {
      for (const item of nodeOut?.[key] || []) items.push(item);
    }
  }
  const picked =
    items.find((i) => /\.(mp4|webm|mov)$/i.test(i.filename || "")) || items[0];
  if (!picked) throw new Error("工作流跑完了，但输出里没有视频/图片");

  const url = new URL(`${COMFY_BASE}/view`);
  url.searchParams.set("filename", picked.filename);
  if (picked.subfolder) url.searchParams.set("subfolder", picked.subfolder);
  url.searchParams.set("type", picked.type || "output");
  const res = await fetch(url);
  if (!res.ok) throw new Error(`下载产物失败：${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  await fsp.mkdir(path.dirname(destAbsPath), { recursive: true });
  await fsp.writeFile(destAbsPath, buf);
  return { file: picked.filename, bytes: buf.length, kind: /\.mp4$/i.test(picked.filename) ? "video" : "image" };
}

export function isFinished(entry) {
  if (!entry) return false;
  const st = entry.status || {};
  if (st.status_str === "error" || st.completed === false && st.status_str === "error") return true;
  return Boolean(entry.outputs && Object.keys(entry.outputs).length) || st.status_str === "success";
}
