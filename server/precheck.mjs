// 启动自检：看这台机器缺什么——模型、节点、ffmpeg、翻译配置、数据目录。
// 检查结果给界面用（GET /api/precheck），也可 `node scripts/precheck.mjs` 在终端跑。
import fsp from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import * as store from "./store.mjs";
import * as comfy from "./comfy.mjs";
import { FFMPEG, FFPROBE } from "./ffmpeg.mjs";
import * as settings from "./settings.mjs";
import * as engine from "./engine.mjs";

/** 模型文件放在哪个子目录（只用于报错时告诉人去哪下载/放哪） */
const MODEL_DIR_HINT = {
  UNETLoader: "models/diffusion_models",
  UnetLoaderGGUF: "models/unet",
  CLIPLoader: "models/text_encoders",
  CLIPLoaderGGUF: "models/text_encoders",
  VAELoader: "models/vae",
  LoraLoader: "models/loras",
  LoraLoaderModelOnly: "models/loras",
  LoadLakonLabAdapter: "models/loras",
  HyperFlowLoader: "models/unet",
  MiniMaxH3Loader: "models",
  AICG3D_Qwen21ModelLoader: "models/diffusion_models（unet）/ models/text_encoders（clip）/ models/vae",
  AICG3D_H3Loader: "models/diffusion_models（fl2va/ref2va）/ models/text_encoders / models/vae / models/loras",
};

/** 缺这个节点说明要装哪个自定义节点包（能对上就写清楚，对不上让人去 ComfyUI Manager 搜） */
const NODE_HINT = [
  [/^AICG3D_/, "comfyui-AICG3D（https://github.com/AICG3D/ComfyUI-AICG3D 或 ComfyUI Manager 搜 AICG3D）"],
  [/^MiniMaxH3/, "comfyui-AICG3D（MiniMax H3 系列节点）"],
  [/^(HyperFlowLoader|HyperFlowSigmas)$/, "ComfyUI-HyperFlow-Flash（H3 参考生视频加速）"],
  [/^RelayVSR|^VSRDecode$/, "RelayVSR 节点包（视频超分）"],
  [/^SparkTTS/, "comfyui-AICG3D 的 SparkTTS 节点"],
  [/^AICG3D_CharacterCardStudio$|^AICG3D_CardSettingsFive$|^AICG3D_CharacterCardGeneratorSingle$/, "ComfyUI-CharacterCardStudio（角色卡）"],
];

function hintForNode(cls) {
  for (const [re, hint] of NODE_HINT) if (re.test(cls)) return hint;
  return "去 ComfyUI Manager 搜这个节点名，或看 README 的「工作流依赖」";
}

function run(cmd, args, timeoutMs = 8000) {
  return new Promise((resolve) => {
    let out = "";
    let done = false;
    const done_ = (code) => {
      if (done) return;
      done = true;
      resolve({ code, out });
    };
    let child;
    try {
      child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      return done_(127);
    }
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      done_(124);
    }, timeoutMs);
    child.stdout?.on("data", (buf) => {
      out += String(buf);
    });
    child.stderr?.on("data", (buf) => {
      out += String(buf);
    });
    child.on("error", () => {
      clearTimeout(timer);
      done_(127);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      done_(code ?? 0);
    });
  });
}

/** 工作流里出现过的节点类型 + 它们的「文件枚举」输入值（模型名、采样器等） */
function requirementsFromWorkflow(api) {
  const nodes = [];
  for (const [id, node] of Object.entries(api)) {
    if (!node || typeof node !== "object" || !node.class_type) continue;
    nodes.push({ id, cls: node.class_type, inputs: node.inputs || {} });
  }
  return nodes;
}

function isLink(value) {
  return Array.isArray(value) && value.length === 2 && typeof value[0] === "string";
}

async function checkComfy() {
  const base = comfy.COMFY_BASE;
  try {
    const info = await comfy.objectInfo?.();
    if (info) return { ok: true, base, info };
  } catch {
    /* 继续走下面的 fetch */
  }
  try {
    const res = await fetch(`${base}/object_info`, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const info = await res.json();
    return { ok: true, base, info };
  } catch (error) {
    return { ok: false, base, error: error?.message || String(error) };
  }
}

/** 主检查：返回 { ok, checkedAt, checks: [{id, level, label, detail, fix}] } */
export async function runCheck({ deep = true } = {}) {
  const checks = [];
  const add = (level, id, label, detail, fix) => checks.push({ id, level, label, detail, fix });

  // 1) ComfyUI 连得上吗
  const comfyState = await checkComfy();
  if (!comfyState.ok) {
    add(
      "error",
      "comfy",
      "ComfyUI 连不上",
      `试过 ${comfyState.base}：${comfyState.error}`,
      "先把 ComfyUI 起起来（工作台也能替你拉起：不传 --no-engine 时会自动检查并启动），或改环境变量 COMFY_URL 指向实际地址"
    );
    return finish(checks);
  }
  add("ok", "comfy", "ComfyUI 已连接", comfyState.base);

  // 2) ffmpeg / ffprobe（切段、超分、抽帧、合成都靠它）
  const ff = await run(FFMPEG, ["-version"]);
  if (ff.code === 0) add("ok", "ffmpeg", "ffmpeg 可用", (ff.out.split("\n")[0] || "").trim());
  else
    add(
      "error",
      "ffmpeg",
      "ffmpeg 不可用",
      `跑 ${FFMPEG} -version 失败（退出码 ${ff.code}）`,
      "装 ffmpeg 并加进 PATH，或设环境变量 FFMPEG_PATH 指向 ffmpeg.exe"
    );
  const fp = await run(FFPROBE, ["-version"]);
  if (fp.code === 0) add("ok", "ffprobe", "ffprobe 可用", (fp.out.split("\n")[0] || "").trim());
  else
    add(
      "error",
      "ffprobe",
      "ffprobe 不可用",
      `跑 ${FFPROBE} -version 失败（退出码 ${fp.code}）`,
      "ffprobe 通常跟 ffmpeg 一起装；也可设环境变量 FFPROBE_PATH"
    );

  // 3) 数据目录能写吗
  try {
    const probe = path.join(store.DATA_DIR, `.write-test-${Date.now()}`);
    await fsp.mkdir(store.DATA_DIR, { recursive: true });
    await fsp.writeFile(probe, "ok", "utf8");
    await fsp.rm(probe, { force: true });
    add("ok", "data", "数据目录可写", store.DATA_DIR);
  } catch (error) {
    add("error", "data", "数据目录不可写", String(error?.message || error), "检查目录权限，或用环境变量 DIRECTOR_DATA 换一个可写目录");
  }

  // 4) 翻译配置（一键翻译成英文要用）
  try {
    const cfg = (await settings.resolveTranslateConfig?.()) || {};
    if (cfg.apiKey) add("ok", "translate", "翻译接口已配置", `${cfg.baseUrl} · ${cfg.model}`);
    else
      add(
        "warn",
        "translate",
        "翻译接口没配",
        "一键翻译成英文不可用（不影响出片）",
        "在右上角「设置」里填 DeepSeek/OpenAI 兼容的 baseUrl、模型名、apiKey，或设环境变量 TRANSLATE_API_KEY"
      );
  } catch (error) {
    add("warn", "translate", "翻译配置读取失败", String(error?.message || error), "在右上角「设置」里重填翻译配置");
  }

  if (!deep) return finish(checks);

  // 5) 内置工作流要的节点 / 模型在不在（默认槽用到的是 error，其余是 warn）
  const info = comfyState.info || {};
  const usedKeys = await usedWorkflowKeys();
  let list = [];
  try {
    list = builtinWorkflows();
  } catch {
    list = [];
  }
  const wfKeyByName = new Map();
  for (const wf of list) wfKeyByName.set(wf.name || wf.key, wf.key);
  const missingNodes = new Map(); // cls -> 哪些工作流用到
  const missingModels = new Map(); // `${cls}::${file}` -> {cls, file, node, workflows:Set}

  for (const wf of list) {
    const key = wf.key;
    const weight = usedKeys.has(key) ? "error" : "warn";
    for (const node of requirementsFromWorkflow(wf.api)) {
      const spec = info[node.cls];
      if (!spec) {
        if (!missingNodes.has(node.cls)) {
          missingNodes.set(node.cls, { hint: hintForNode(node.cls), workflows: new Set(), level: weight });
        }
        const hit = missingNodes.get(node.cls);
        hit.workflows.add(wf.name || key);
        if (weight === "error") hit.level = "error";
        continue;
      }
      const buckets = [spec?.input?.required || {}, spec?.input?.optional || {}];
      for (const bucket of buckets) {
        for (const [field, def] of Object.entries(bucket)) {
          const value = node.inputs[field];
          if (value === undefined || isLink(value)) continue;
          // 运行时才填的占位（我们会在出片前上传真图/真音频）
          if (node.cls === "LoadImage" && typeof value === "string" && /^h3desk_/.test(value)) continue;
          const choices = Array.isArray(def?.[0]) ? def[0] : null;
          if (!choices || !choices.length) continue;
          if (typeof value !== "string") continue;
          if (choices.includes(value)) continue;
          // 有些枚举是「任意字符串」型（如 prompt），靠长度过滤：太长的肯定不是模型名
          if (value.length > 120) continue;
          const id = `${node.cls}::${value}`;
          if (!missingModels.has(id)) {
            missingModels.set(id, { cls: node.cls, field, file: value, workflows: new Set(), level: weight });
          }
          const hit = missingModels.get(id);
          hit.workflows.add(wf.name || key);
          if (weight === "error") hit.level = "error";
        }
      }
    }
  }

  const nodeLevel = (items) => (items.some((it) => it.level === "error") ? "error" : "warn");
  if (missingNodes.size === 0) add("ok", "nodes", "工作流要的节点都在", `${Object.keys(info).length} 个节点可用`);
  else {
    const items = [...missingNodes.entries()].map(([cls, v]) => ({ cls, ...v, workflows: [...v.workflows] }));
    add(
      nodeLevel(items),
      "nodes",
      `缺 ${items.length} 个节点`,
      items
        .map(
          (it) =>
            `${it.cls}（${it.workflows.slice(0, 3).join("、")}${it.workflows.length > 3 ? "…" : ""}${it.level === "warn" ? "，不是你正在用的工作流" : ""}）`
        )
        .join("；"),
      items
        .map((it) => {
          const usage = usedBy(wfKeyByName, it.workflows, usedKeys);
          return `${it.cls} → ${it.hint}${usage ? `\n   现在用到它的：${usage}\n   临时解法：在生产台把那个槽换成 h3-sequence-api（不用这个节点），或升级/安装对应插件包` : ""}`;
        })
        .join("\n")
    );
  }

  if (missingModels.size === 0) add("ok", "models", "工作流要的模型都在", "按内置工作流里写死的文件名核对");
  else {
    const items = [...missingModels.values()].map((v) => ({ ...v, workflows: [...v.workflows], dir: MODEL_DIR_HINT[v.cls] || "models/" }));
    add(
      nodeLevel(items),
      "models",
      `缺 ${items.length} 个模型文件`,
      items
        .map((it) => `${it.file}（${it.cls}.${it.field}，${it.workflows.slice(0, 2).join("、")}）`)
        .join("；"),
      items
        .map(
          (it, i) =>
            `${i + 1}. ${it.file}\n   放到：${guessComfyModelDir(it.dir)}\n   来源：这份文件名来自工作流作者，去它的模型页/发布页下载同名文件；放好后在 ComfyUI 里刷新一次` +
            (usedBy(wfKeyByName, it.workflows, usedKeys) ? `\n   现在用到它的：${usedBy(wfKeyByName, it.workflows, usedKeys)}` : "")
        )
        .join("\n")
    );
  }

  return finish(checks);
}

function guessComfyModelDir(sub) {
  try {
    const dir = engine.resolveComfyDir?.();
    if (!dir) return `（没找到 ComfyUI 目录，可用环境变量 COMFY_DIR 指定）→ ${sub}`;
    return path.join(dir, sub);
  } catch {
    return sub;
  }
}

/** 现有项目里正在用的工作流 key → 用到它的地方（"项目名 · 槽位"） */
async function usedWorkflowKeys() {
  const keys = new Map();
  try {
    const entries = await fsp.readdir(store.PROJECTS_DIR, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const project = await store.loadProject(entry.name).catch(() => null);
      for (const [slot, value] of Object.entries(project?.workflows || {})) {
        if (typeof value !== "string" || !value) continue;
        const label = `${project.title} · ${SLOT_LABEL[slot] || slot}`;
        if (!keys.has(value)) keys.set(value, []);
        keys.get(value).push(label);
      }
    }
  } catch {
    /* 没有项目目录也无所谓 */
  }
  return keys;
}

let cache = { at: 0, value: null };

export async function getCheck({ refresh = false, maxAgeMs = 120000 } = {}) {
  if (!refresh && cache.value && Date.now() - cache.at < maxAgeMs) return cache.value;
  const value = await runCheck();
  cache = { at: Date.now(), value };
  return value;
}

export function cached() {
  return cache.value;
}

function finish(checks) {
  const errors = checks.filter((c) => c.level === "error");
  const warns = checks.filter((c) => c.level === "warn");
  return {
    ok: true,
    passed: errors.length === 0,
    checkedAt: new Date().toISOString(),
    summary: errors.length ? `缺 ${errors.length} 项` : warns.length ? `可用，${warns.length} 项提醒` : "全部通过",
    errors: errors.length,
    warns: warns.length,
    checks
  };
}

const SLOT_LABEL = { preview: "预览", production: "生产", upscale: "超分", portrait: "造型", voice: "配音" };

/** 把「哪些工作流名」反查成「谁在用」的文字 */
function usedBy(keyByName, names, usedKeys) {
  const out = [];
  for (const name of names) {
    const key = keyByName.get(name);
    if (!key) continue;
    const places = usedKeys.get(key);
    if (places && places.length) out.push(...places);
  }
  return [...new Set(out)].join("、");
}

/** 内置工作流文件（转成 API 节点表） */
function builtinWorkflows() {
  const out = [];
  let files = [];
  try {
    files = fsSync.readdirSync(store.BUILTIN_WF_DIR).filter((f) => f.endsWith(".json") && !f.endsWith(".meta.json"));
  } catch {
    return out;
  }
  for (const file of files) {
    const key = file.replace(/\.json$/, "");
    try {
      const raw = JSON.parse(fsSync.readFileSync(path.join(store.BUILTIN_WF_DIR, file), "utf8"));
      const api = raw.prompt && typeof raw.prompt === "object" ? raw.prompt : raw;
      out.push({ key, name: workflowsName(key), api });
    } catch {
      /* 坏文件跳过 */
    }
  }
  return out;
}

function workflowsName(key) {
  try {
    const meta = JSON.parse(fsSync.readFileSync(path.join(store.BUILTIN_WF_DIR, `${key}.meta.json`), "utf8"));
    return meta?.name || key;
  } catch {
    return key;
  }
}
