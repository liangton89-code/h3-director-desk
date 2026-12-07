// 工作台的全部能力，只在这里定义一次：
// 副驾（server/copilot.mjs）与外部 agent 的 MCP 服务（server/mcp.mjs）共用这份工具表，
// 所以「接入的 agent 能干什么」永远和「副驾能干什么」一致。
import * as comfy from "./comfy.mjs";
import * as gen from "./gen.mjs";
import * as edits from "./edits.mjs";
import * as flows from "./flows.mjs";
import * as refs from "./refs.mjs";
import * as assets from "./assets.mjs";

const seconds = (frames, fps = 24) => (frames / fps).toFixed(2);
const clipLine = (clip, fps) =>
  `${clip.id} ${seconds(clip.start, fps)}s+${seconds(clip.frames, fps)}s ${clip.source}${clip.note ? `「${clip.note}」` : ""}`;

export const TOOLS = [
  {
    type: "function",
    function: {
      name: "engine_status",
      description: "看本机 ComfyUI 在不在、显卡是什么、显存还剩多少。出图/跑工作流出问题先调这个。",
      parameters: { type: "object", properties: {}, additionalProperties: false }
    }
  },
  {
    type: "function",
    function: {
      name: "image_generate",
      description: "出一张图（本机 Qwen Image 2.1），等出完才返回，大约半分钟到两分钟。",
      parameters: {
        type: "object",
        properties: {
          prompt: { type: "string", description: "画面描述，中文即可" },
          aspect: {
            type: "string",
            enum: ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"],
            description: "画幅，默认 16:9"
          }
        },
        required: ["prompt"],
        additionalProperties: false
      }
    }
  },
  {
    type: "function",
    function: {
      name: "workflow_list",
      description: "列出工作台 workflows 目录里的工作流（名字 + 可改参数）。想跑额外工作流时先调这个。",
      parameters: { type: "object", properties: {}, additionalProperties: false }
    }
  },
  {
    type: "function",
    function: {
      name: "workflow_run",
      description:
        "跑一个工作流（本机 ComfyUI），等出结果才返回。values 支持三种键写法：\"6.steps\"（精确）、\"steps\"（字段名）、\"步数\"（中文标签）。",
      parameters: {
        type: "object",
        properties: {
          file: { type: "string", description: "工作流文件名，如 h3desk-t2i-qwen.json" },
          values: { type: "object", description: "要改的参数，可以不给", additionalProperties: true }
        },
        required: ["file"],
        additionalProperties: false
      }
    }
  },
  {
    type: "function",
    function: {
      name: "shot_prompt_edit",
      description:
        "改一个镜头的分镜词（整段换成新文本）。只能改用户 @ 到的镜头。网页副驾里只生成改动预览，用户点「应用」后才写入；MCP 直接调用时立即写入。",
      parameters: {
        type: "object",
        properties: {
          projectId: { type: "string", description: "项目 id" },
          shotId: { type: "string", description: "镜头 id" },
          prompt: { type: "string", description: "改后的分镜词全文（不是只写改动的部分）" }
        },
        required: ["projectId", "shotId", "prompt"],
        additionalProperties: false
      }
    }
  },
  {
    type: "function",
    function: {
      name: "asset_text_edit",
      description:
        "改一个素材的名字或一致性描述（只改文字，不动图片）。只能改用户 @ 到的素材。网页副驾里只生成改动预览，用户点「应用」后才写入；MCP 直接调用时立即写入。",
      parameters: {
        type: "object",
        properties: {
          projectId: { type: "string", description: "项目 id" },
          assetId: { type: "string", description: "素材 id" },
          name: { type: "string", description: "改后的名字；不改就不传" },
          desc: { type: "string", description: "改后的一致性描述全文；不改就不传" }
        },
        required: ["projectId", "assetId"],
        additionalProperties: false
      }
    }
  },
  {
    type: "function",
    function: {
      name: "asset_list",
      description:
        "列出项目的素材（资产库里的角色 / 场景 / 道具）及其变体数。往资产库放图之前先调这个：看是追加到已有资产，还是要新建。",
      parameters: {
        type: "object",
        properties: {
          projectId: { type: "string", description: "项目 id" },
          keyword: { type: "string", description: "按名字 / 描述 / 类型过滤，可省" }
        },
        required: ["projectId"],
        additionalProperties: false
      }
    }
  },
  {
    type: "function",
    function: {
      name: "asset_add",
      description:
        "把一批文件存进资产库（角色 / 场景 / 道具的变体），一次可以传几百个 —— 不要一张图调一次。files 每项写本地绝对路径（优先）或 http(s) 链接，绝不传 base64。给了 assetId 就追加到那个资产；否则按 name + type 找同名的，没有就新建。同内容的图按 sha1 跳过，断了直接重试即可。",
      parameters: {
        type: "object",
        properties: {
          projectId: { type: "string", description: "项目 id" },
          files: {
            type: "array",
            description: "本地绝对路径或 http(s) 链接，最多 200 个",
            items: { type: "string" }
          },
          assetId: { type: "string", description: "追加到已有资产时给它的 id；给了就不用 name / type" },
          name: { type: "string", description: "资产名；同名同类型已存在就追加变体，否则新建" },
          type: {
            type: "string",
            enum: ["character", "scene", "prop"],
            description: "资产类型，默认 character"
          },
          desc: { type: "string", description: "一致性描述；新建时写入，追加时给了就覆盖" },
          label: { type: "string", description: "这批变体的名字，默认用文件名" }
        },
        required: ["projectId", "files"],
        additionalProperties: false
      }
    }
  },
  {
    type: "function",
    function: {
      name: "timeline_list",
      description: "列出工作台里已有的剪辑时间线。改时间线之前先调这个拿 id。",
      parameters: { type: "object", properties: {}, additionalProperties: false }
    }
  },
  {
    type: "function",
    function: {
      name: "timeline_read",
      description: "读一条时间线的完整内容：轨道、每个片段（id、起止帧、素材、备注）、可用素材地址。",
      parameters: {
        type: "object",
        properties: { id: { type: "string", description: "时间线 id" } },
        required: ["id"],
        additionalProperties: false
      }
    }
  },
  {
    type: "function",
    function: {
      name: "timeline_create",
      description: "新建一条空时间线，返回它的 id。",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "名字" },
          width: { type: "number", description: "宽，默认 1344" },
          height: { type: "number", description: "高，默认 768" }
        },
        required: ["name"],
        additionalProperties: false
      }
    }
  },
  {
    type: "function",
    function: {
      name: "timeline_edit",
      description:
        "对时间线做一次原子操作批（帧率固定 24）。op 可选：insert{source,at,frames,note}、split{clip_ids,frame}、trim{clip_ids,frame,edge:'start'|'end'}、remove{clip_ids}、remove_gaps、duplicate{clip_ids}、move{clip_ids,frames}、note{clip_ids,text}。",
      parameters: {
        type: "object",
        properties: {
          id: { type: "string" },
          operations: {
            type: "array",
            description: "操作数组，最多 64 条",
            items: { type: "object", additionalProperties: true }
          }
        },
        required: ["id", "operations"],
        additionalProperties: false
      }
    }
  },
  {
    type: "function",
    function: {
      name: "timeline_export",
      description: "把时间线导出成 MP4（本机 ffmpeg），返回成片地址。",
      parameters: {
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"],
        additionalProperties: false
      }
    }
  }
];

/** 工具名清单，给接入说明和 /api/agent 用。 */
export const TOOL_NAMES = TOOLS.map((tool) => tool.function.name);

/** 执行一个工具，返回一句给人看的结果；出错直接抛。
 * ctx.allowed（Set<"shot:id"|"asset:id">）存在时，只能改这些对象——网页副驾就是这么保证「只动 @ 到的」。 */
export async function runTool(name, args = {}, emit, ctx) {
  if (name === "shot_prompt_edit" || name === "asset_text_edit") {
    const isShot = name === "shot_prompt_edit";
    const targetId = String((isShot ? args.shotId : args.assetId) || "");
    const projectId = String(args.projectId || "");
    if (!projectId || !targetId) throw new Error("缺少项目 id 或目标 id");
    const key = `${isShot ? "shot" : "asset"}:${targetId}`;
    if (ctx?.allowed && !ctx.allowed.has(key)) throw new Error("这个内容没被你 @ 到，先让用户 @ 它再改");

    let label;
    let before = {};
    const after = {};
    if (isShot) {
      const { chapter, shot } = await refs.loadShot(projectId, targetId);
      const text = String(args.prompt ?? "").trim();
      if (!text) throw new Error("改后的分镜词是空的");
      label = refs.shotTitle(chapter, shot);
      if ((shot.prompt || "") === text) return `「${label}」的分镜词和现在一模一样，没改。`;
      before = { prompt: shot.prompt || "" };
      after.prompt = text;
    } else {
      const { asset } = await refs.loadAsset(projectId, targetId);
      label = asset.name || asset.id;
      if (args.name !== undefined && String(args.name).trim() && String(args.name) !== asset.name) {
        before.name = asset.name || "";
        after.name = String(args.name).trim();
      }
      if (args.desc !== undefined && String(args.desc) !== (asset.desc || "")) {
        before.desc = asset.desc || "";
        after.desc = String(args.desc);
      }
      if (!Object.keys(after).length) return `「${label}」的文字和现在一模一样，没改。`;
    }

    const changes = Object.keys(after).map((field) => ({
      field,
      fieldLabel: field === "prompt" ? "分镜词" : field === "name" ? "素材名" : "一致性描述",
      before: before[field] ?? "",
      after: after[field]
    }));

    if (!emit) {
      if (isShot) await refs.writeShot(projectId, targetId, after);
      else await refs.writeAsset(projectId, targetId, after);
      return `已写入「${label}」的${changes.map((c) => c.fieldLabel).join("、")}。`;
    }

    emit({
      type: "proposal",
      proposal: {
        id: `p_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
        kind: isShot ? "shot" : "asset",
        projectId,
        targetId,
        label,
        changes
      }
    });
    return `已生成改动预览：「${label}」的${changes.map((c) => c.fieldLabel).join("、")}（等用户点「应用」后才写入）`;
  }

  if (name === "engine_status") {
    const info = await comfy.status();
    if (!info.ok) return `ComfyUI 连不上：${info.error || "没有响应"}`;
    return `ComfyUI 可用（${info.base}）${info.gpu ? `，显卡 ${info.gpu}` : ""}`;
  }

  if (name === "image_generate") {
    const image = await gen.image({ prompt: args.prompt, aspect: args.aspect || "16:9" });
    emit?.({ type: "progress", value: 1 });
    return `出好了：${image.url}（${image.width}×${image.height}，${image.seconds}s）`;
  }

  if (name === "workflow_list") {
    const { items } = await flows.list();
    if (!items.length) return "workflows 目录里还没有 API 格式的工作流。";
    return items
      .map(
        (item) =>
          `${item.file}（${item.nodes} 节点）参数：${item.params
            .map((p) => `${p.label}=${p.key}`)
            .slice(0, 12)
            .join("、") || "无"}`
      )
      .join("\n");
  }

  if (name === "workflow_run") {
    const data = await flows.run({ file: args.file, values: args.values || {} });
    const urls = data.run.files.map((f) => f.url).join(" ");
    const left = data.run.unused?.length ? `（这几个参数没认出来，没生效：${data.run.unused.join("、")}）` : "";
    return `跑完了（${data.run.seconds}s）：${urls}${left}`;
  }

  if (name === "asset_list") {
    const data = await assets.listAssets(args.projectId, args.keyword);
    if (!data.total) return `项目「${data.title}」的资产库是空的。`;
    if (!data.assets.length) return `项目「${data.title}」有 ${data.total} 个资产，没有匹配「${args.keyword}」的。`;
    return [
      `项目「${data.title}」（${data.projectId}）共 ${data.total} 个资产：`,
      ...data.assets.map(
        (a) =>
          `${a.id} ｜ ${a.name} ｜ ${a.type} ｜ ${a.variants} 个变体｜ ${String(a.desc || "").slice(0, 40) || "（无描述）"}`
      )
    ].join("\n");
  }

  if (name === "asset_add") {
    const data = await assets.addAsset({
      projectId: args.projectId,
      assetId: args.assetId,
      name: args.name,
      type: args.type,
      desc: args.desc,
      label: args.label,
      files: args.files
    });
    const lines = [
      `「${data.assetName}」（${data.assetId}）现在 ${data.variants} 个变体，这次存进 ${data.added.length} 个。`
    ];
    if (data.added.length) lines.push(...data.added.map((v) => `+ ${v.url}`));
    if (data.skipped.length) lines.push(`跳过 ${data.skipped.length} 个（已经存过同样的内容）`);
    if (data.failed.length) lines.push(...data.failed.map((f) => `失败 ${f.source}：${f.error}`));
    return lines.join("\n");
  }

  if (name === "timeline_list") {
    const items = await edits.list();
    if (!items.length) return "工作台里还没有时间线。";
    return items
      .map((item) => `${item.id} ｜ ${item.name} ｜ ${seconds(item.frames)}s ｜ ${item.clips} 个片段`)
      .join("\n");
  }

  if (name === "timeline_read") {
    const { edit, sources } = await edits.get(args.id);
    const fps = edit.fps;
    const tracks = edit.tracks.map(
      (track) =>
        `${track.id}(${track.kind})：${(track.clips || []).map((clip) => clipLine(clip, fps)).join("，") || "空"}`
    );
    const names = Object.keys(sources);
    return [
      `时间线 ${edit.id}「${edit.name}」revision=${edit.revision} ${edit.width}×${edit.height} ${fps}fps`,
      ...tracks,
      names.length ? `素材：${names.join("，")}` : "素材：无"
    ].join("\n");
  }

  if (name === "timeline_create") {
    const doc = await edits.create({
      name: args.name || "未命名时间线",
      width: args.width,
      height: args.height
    });
    return `建好了：${doc.id}「${doc.name}」${doc.width}×${doc.height}`;
  }

  if (name === "timeline_edit") {
    const operations = Array.isArray(args.operations) ? args.operations.slice(0, 64) : [];
    if (!operations.length) return "没有给操作。";
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const { edit } = await edits.get(args.id);
      try {
        const result = await edits.operate(args.id, { revision: edit.revision, operations });
        const frames = (result.edit.tracks.find((track) => track.kind === "video")?.clips || []).reduce(
          (max, clip) => Math.max(max, clip.start + clip.frames),
          0
        );
        const count = result.edit.tracks.reduce((sum, track) => sum + (track.clips || []).length, 0);
        return `改好了，现在 ${count} 个片段，总长 ${seconds(frames)}s。`;
      } catch (error) {
        if (error?.status === 409 && attempt < 2) {
          emit?.({ type: "note", text: "版本冲突，重取一次" });
          continue;
        }
        throw error;
      }
    }
    return "改失败：版本一直在变，稍后再试。";
  }

  if (name === "timeline_export") {
    const video = await edits.exportMp4(args.id);
    return `导出完成：${video.url}（${Math.round(video.bytes / 1024)} KB）`;
  }

  return `没有这个工具：${name}`;
}
