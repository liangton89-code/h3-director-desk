/**
 * 把 ComfyUI 的「界面版」工作流（带 nodes/links）转成 /prompt 能吃的 API 格式。
 *
 * 控件取值策略：**一律用本机 /object_info 的默认值**，只把「连线」照搬过来，
 * 再另存一份 UI 里的控件值到 meta.uiValues 供人核对。
 * 原因：界面版的 widgets_values 是位置数组，碰到折叠/隐藏控件就错位，
 * 强行对齐会把 tile 尺寸当 repair_scale 这类灾难性错位。而我们真正关心的参数
 * （提示词/秒数/分辨率/步数/模型槽）都在 server/sequence.mjs 里显式覆写。
 *
 * 用法：node scripts/convert-ui-workflow.mjs <界面版.json> <输出.json> [COMFY_URL]
 */
import fs from "node:fs/promises";

const WIDGET_SKIP = new Set([
  "MODEL", "CLIP", "VAE", "IMAGE", "LATENT", "AUDIO", "VIDEO", "MASK", "CONTROL_NET",
  "SAMPLER", "SIGMAS", "GUIDER", "NOISE", "CONDITIONING", "UPSCALE_MODEL", "CLIP_VISION",
  "STYLE_MODEL", "GLIGEN", "MODEL_PATCH", "WEBCAM", "PHOTOMAKER"
]);

function matchesSpec(spec, value) {
  if (!Array.isArray(spec) || spec.length === 0) return false;
  const type = spec[0];
  if (Array.isArray(type)) return type.includes(value); // 下拉框
  switch (type) {
    case "INT":
    case "FLOAT":
      return typeof value === "number";
    case "BOOLEAN":
      return typeof value === "boolean";
    case "STRING":
      return typeof value === "string";
    default:
      return true;
  }
}

function defaultOf(spec) {
  const type = spec[0];
  const opts = spec[1] || {};
  if (Array.isArray(type)) {
    if (opts.default !== undefined) return opts.default;
    return type.length ? type[0] : "";
  }
  // 动态下拉（SaveVideo 的 format/codec 这类）：options 是 [{key, inputs}] 列表
  if (Array.isArray(opts.options)) {
    if (opts.default !== undefined) return opts.default;
    return opts.options[0]?.key ?? "";
  }
  if (opts.default !== undefined) return opts.default;
  switch (type) {
    case "INT":
    case "FLOAT":
      return typeof opts.min === "number" ? opts.min : 0;
    case "BOOLEAN":
      return false;
    case "STRING":
      return "";
    default:
      return undefined;
  }
}


/** 把界面版的 widgets_values（位置数组）对齐到 object_info 的控件顺序上。
 *  用动态规划做序列对齐：值对不上就允许「跳过这个控件，用默认值」或「跳过这个值」。 */
function alignWidgets(widgetSpecs, values) {
  const n = widgetSpecs.length;
  const m = values.length;
  const score = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  const move = Array.from({ length: n + 1 }, () => new Uint8Array(m + 1)); // 1=匹配 2=跳过控件 3=跳过值
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      const hit = matchesSpec(widgetSpecs[i].spec, values[j]) ? 1 : -1;
      let best = hit + score[i + 1][j + 1];
      let dir = 1;
      if (score[i + 1][j] > best) { best = score[i + 1][j]; dir = 2; }
      if (score[i][j + 1] > best) { best = score[i][j + 1]; dir = 3; }
      score[i][j] = best;
      move[i][j] = dir;
    }
  }
  const result = new Map(); // widget 下标 -> 值
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    const dir = move[i][j];
    if (dir === 1) { result.set(i, values[j]); i += 1; j += 1; }
    else if (dir === 2) { i += 1; }
    else { j += 1; }
  }
  return result;
}

/** autogrow / 对象型 / 缓存引用类输入不接受界面值，永远走默认值 */
const IGNORE_WIDGET = /^(previous_segment|inline_media_state|sequence_scope|draw_previous_.*|media_\d+|media_type_\d+)$/;
const ASSIGNABLE_TYPES = new Set(["INT", "FLOAT", "STRING", "BOOLEAN", "COMBO", "COMFY_DYNAMICCOMBO_V3"]);
function canAssign(name, spec) {
  if (IGNORE_WIDGET.test(name)) return false;
  const type = Array.isArray(spec) ? spec[0] : spec?.type;
  if (Array.isArray(type)) return true;
  return ASSIGNABLE_TYPES.has(String(type));
}

async function objectInfo(base) {
  const res = await fetch(`${base}/object_info`);
  if (!res.ok) throw new Error(`拿不到 /object_info（HTTP ${res.status}）`);
  return res.json();
}

function isWidgetType(spec) {
  if (!Array.isArray(spec) || spec.length === 0) return false;
  const type = spec[0];
  if (typeof type === "string") {
    // autogrow 这类「可增长槽」的输入本身没有控件值，值是靠 base.child 的连线给的
    if (/AUTOGROW/i.test(type)) return false;
    return !WIDGET_SKIP.has(type);
  }
  return Array.isArray(type); // 下拉框
}

export async function convertUiWorkflow(uiJson, info, baseUrl = "http://127.0.0.1:8188") {
  const nodes = Array.isArray(uiJson.nodes) ? uiJson.nodes : [];
  const links = Array.isArray(uiJson.links) ? uiJson.links : [];
  // link id -> [源节点, 源槽位]
  const linkMap = new Map();
  for (const link of links) {
    // [id, origin_node, origin_slot, target_node, target_slot, type]
    linkMap.set(link[0], { node: link[1], slot: link[2] });
  }

  const api = {};
  const skipped = [];
  const problems = [];

  // 子图节点（definitions.subgraphs 里定义的）本机 /object_info 不认识，
  // 它们只是把上游的值透传下去，转换时按「直通」解析。
  const subgraphs = new Set((uiJson.definitions?.subgraphs || []).map((s) => s.id).filter(Boolean));
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const resolveSource = (nodeId, slot, depth = 0) => {
    const src = nodeById.get(nodeId);
    if (depth > 8 || !src || !subgraphs.has(src.type)) return [nodeId, slot];
    // 子图节点：用同一槽号的输入连线继续往上找
    const slotLink = src.inputs?.[slot]?.link ?? src.inputs?.find((s) => s.link != null)?.link;
    const up = slotLink != null ? linkMap.get(slotLink) : null;
    if (!up) return [nodeId, slot];
    return resolveSource(up.node, up.slot, depth + 1);
  };

  for (const node of nodes) {
    const type = node.type;
    if (/^Label|^Note$/i.test(type || "")) {
      skipped.push(`${node.id}:${type}`);
      continue;
    }
    const def = info[type];
    if (!def) {
      if (subgraphs.has(type)) {
        skipped.push(`${node.id}:子图`);
        continue;
      }
      problems.push(`节点 ${node.id} 的类型 ${type} 在本机 ComfyUI 里没有`);
      continue;
    }
    const order = [];
    for (const group of ["required", "optional"]) {
      for (const name of def.input_order?.[group] || Object.keys(def.input?.[group] || {})) {
        const spec = def.input?.[group]?.[name];
        if (!spec) continue;
        order.push({ name, spec, group });
      }
    }
    const uiInputs = new Map((node.inputs || []).map((slot) => [slot.name, slot]));
    const inputs = {};
    const missing = [];
    // 连线目标可能是 autogrow 子槽（如 `images.image_1`、`ref_images.ref_image_0`），
    // 这些在 object_info 里只表现为一个父输入，所以要把子槽的连线也照搬。
    const childOf = new Map();
    for (const [name, slot] of uiInputs) {
      const dot = name.indexOf(".");
      if (dot < 0) continue;
      const base = name.slice(0, dot);
      if (!childOf.has(base)) childOf.set(base, []);
      childOf.get(base).push([name, slot]);
    }
    // 被连线占掉的控件也要吃掉一个界面值（界面版里它的值仍在 widgets_values 里），
    // 否则后续控件会整体错位（EmptyLatentImage 的 batch_size 被当成 2048 就是这个 bug）。
    const widgetSpecs = order.filter((o) => isWidgetType(o.spec) && canAssign(o.name, o.spec));
    const widgets = Array.isArray(node.widgets_values) ? node.widgets_values : [];
    const aligned = alignWidgets(widgetSpecs, widgets);
    const valueOf = new Map();
    widgetSpecs.forEach((o, index) => { if (aligned.has(index)) valueOf.set(o.name, aligned.get(index)); });

    for (const { name, spec, group } of order) {
      // autogrow 子槽：父输入本身不赋值，只把子槽的连线搬过来
      const children = childOf.get(name);
      if (children && children.length) {
        for (const [childName, childSlot] of children) {
          if (childSlot?.link == null) continue;
          const src = linkMap.get(childSlot.link);
          if (!src) {
            missing.push(`${childName}(连线丢了)`);
            continue;
          }
          const [srcNode, srcSlot] = resolveSource(src.node, src.slot);
          inputs[childName] = [String(srcNode), srcSlot];
        }
        continue;
      }
      const slot = uiInputs.get(name);
      if (slot && slot.link != null) {
        const src = linkMap.get(slot.link);
        if (!src) {
          missing.push(`${name}(连线丢了)`);
          continue;
        }
        const [srcNode, srcSlot] = resolveSource(src.node, src.slot);
        inputs[name] = [String(srcNode), srcSlot];
        continue;
      }
      // 纯连线型输入（没有控件）且没连：required 才算问题
      if (!isWidgetType(spec)) {
        if (group === "required") missing.push(name);
        continue;
      }
      const value = valueOf.has(name) ? valueOf.get(name) : defaultOf(spec);
      if (value === undefined) {
        if (group === "required") missing.push(`${name}(没有默认值)`);
        continue;
      }
      inputs[name] = value;
    }

    if (missing.length) problems.push(`节点 ${node.id}（${type}）缺输入：${missing.join("、")}`);
    api[String(node.id)] = { class_type: type, inputs, _meta: { title: node.title || type } };
  }

  return { api, problems, skipped };
}

/* 直接命令行跑：node scripts/convert-ui-workflow.mjs in.json out.json */
if (process.argv[1] && process.argv[1].endsWith("convert-ui-workflow.mjs")) {
  const [, , inFile, outFile, baseArg] = process.argv;
  if (!inFile || !outFile) {
    console.error("用法：node scripts/convert-ui-workflow.mjs <界面版.json> <输出.json> [COMFY_URL]");
    process.exit(1);
  }
  const base = baseArg || process.env.COMFY_URL || "http://127.0.0.1:8188";
  const info = await objectInfo(base);
  const ui = JSON.parse(await fs.readFile(inFile, "utf8"));
  const { api, problems, skipped } = await convertUiWorkflow(ui, info, base);
  await fs.writeFile(outFile, JSON.stringify(api, null, 2), "utf8");
  console.log(`节点 ${Object.keys(api).length} 个；跳过显示类节点 ${skipped.length} 个`);
  if (problems.length) {
    console.log("需要修的地方：");
    for (const p of problems) console.log(" -", p);
  } else {
    console.log("没有发现缺失输入");
  }
}
