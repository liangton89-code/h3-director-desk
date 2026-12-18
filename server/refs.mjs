// AI 副驾的「@ 引用」：把用户在右边输入框里 @ 到的分镜词 / 素材 / 产出视频
// 解析成模型看得懂的上下文；「改文字」只生成改动预览，用户在网页里点「应用」才落盘。
import * as store from "./store.mjs";

const secs = (frames) => `${(Number(frames || 0) / 24).toFixed(1)}s`;
const oneLine = (text, max = 120) => String(text || "").replace(/\s+/g, " ").trim().slice(0, max);

const mediaUrl = (projectId, rel) =>
  rel ? `/media/${encodeURIComponent(projectId)}/${String(rel).split(/[\\/]/).map(encodeURIComponent).join("/")}` : "";

const shotTitle = (chapter, shot) => `${chapter.title} / 第${shot.no}镜 ${shot.title}`;

/** 把前端传来的 [{kind,id,view}] 解析成「项目里真实存在的对象」；不存在的直接跳过。 */
export function resolveRefs(project, refs) {
  const out = [];
  for (const ref of Array.isArray(refs) ? refs.slice(0, 24) : []) {
    const kind = String(ref?.kind || "");
    const id = String(ref?.id || "");
    if (!id) continue;
    if (kind === "shot") {
      const found = store.findShot(project, id);
      if (found) out.push({ kind, shot: found.shot, chapter: found.chapter, id });
    } else if (kind === "asset") {
      const asset = (project.assets || []).find((a) => a.id === id);
      if (asset) out.push({ kind, asset, id });
    } else if (kind === "video") {
      const found = store.findShot(project, id);
      if (found) out.push({ kind, shot: found.shot, chapter: found.chapter, id, view: ref.view === "final" ? "final" : "preview" });
    } else if (kind === "chapter") {
      const chapter = (project.chapters || []).find((c) => c.id === id);
      if (chapter) out.push({ kind, chapter, id });
    }
  }
  return out;
}

const SCOPE_KINDS = new Set(["shot", "asset", "story_topic", "story_outline", "story_episode", "story_review"]);

/** 当前界面自动锁定的目标：分镜词 / 素材 / 剧本页的四张卡，不合法就返回 null。 */
export function resolveScope(scope) {
  const kind = String(scope?.kind || "");
  const id = String(scope?.id || "");
  if (!id || !SCOPE_KINDS.has(kind)) return null;
  return { kind, id };
}

/** 给模型的一段上下文：谁、在哪、现在是什么内容、能不能改。header 可换成「当前界面」那套说法。 */
export function refContext(project, refs, header) {
  const items = resolveRefs(project, refs);
  if (!items.length) return "";
  const lines = [header || `【用户 @ 到的内容】（项目 ${project.id}；分镜词与素材可改，产出视频只读）`];
  items.forEach((item, index) => {
    const n = index + 1;
    if (item.kind === "shot") {
      const { shot, chapter } = item;
      lines.push(
        `${n}. 分镜词｜${shotTitle(chapter, shot)}（shotId=${shot.id}，${shot.aspect || project.aspect}，${shot.length} 帧）`,
        `现在：${String(shot.prompt || "").trim() || "（空）"}`
      );
    } else if (item.kind === "asset") {
      const { asset } = item;
      lines.push(
        `${n}. 素材｜${asset.name}（assetId=${asset.id}，类型 ${asset.type}，${(asset.variants || []).length} 个变体）`,
        `一致性描述：${String(asset.desc || "").trim() || "（空）"}`
      );
    } else if (item.kind === "video") {
      const { shot, chapter, view } = item;
      const ref = shot[view];
      if (!ref) {
        lines.push(`${n}. 产出视频｜${shotTitle(chapter, shot)} · ${view === "final" ? "成品" : "预览"}：还没有`);
      } else {
        lines.push(
          `${n}. 产出视频｜${shotTitle(chapter, shot)} · ${view === "final" ? "成品" : "预览"}（只读，不能改）`,
          `${secs(ref.length)}${ref.width && ref.height ? ` ${ref.width}×${ref.height}` : ""} ${mediaUrl(project.id, ref.rel)}`
        );
      }
    } else if (item.kind === "chapter") {
      const { chapter } = item;
      lines.push(
        `${n}. 章合成视频｜${chapter.title}（只读，不能改）`,
        chapter.concat?.rel ? `${secs(chapter.concat.length)} ${mediaUrl(project.id, chapter.concat.rel)}` : "还没有合成过"
      );
    }
  });
  return lines.join("\n");
}

/** 当前这次请求允许改的对象：`shot:<id>` / `asset:<id>`。空集合表示没 @ 任何东西。 */
export function allowedTargets(refs) {
  const set = new Set();
  for (const ref of Array.isArray(refs) ? refs : []) {
    if (ref?.kind === "shot" || ref?.kind === "asset") set.add(`${ref.kind}:${ref.id}`);
    if (ref?.kind === "video") set.add(`shot:${ref.id}`);
  }
  return set;
}

/** 读一个镜头（工具用） */
export async function loadShot(projectId, shotId) {
  const project = await store.loadProject(projectId);
  const found = store.findShot(project, shotId);
  if (!found) throw store.httpError(404, "镜头不存在");
  return { project, ...found };
}

/** 读一个资产（工具用） */
export async function loadAsset(projectId, assetId) {
  const project = await store.loadProject(projectId);
  const asset = (project.assets || []).find((a) => a.id === assetId);
  if (!asset) throw store.httpError(404, "资产不存在");
  return { project, asset };
}

/** 只改一个镜头字段（MCP / 没有网页可点「应用」时用） */
export async function writeShot(projectId, shotId, body) {
  const { project, shot } = await loadShot(projectId, shotId);
  Object.assign(shot, body);
  shot.updatedAt = new Date().toISOString();
  await store.saveProject(project);
  return shot;
}

/** 只改一个资产字段（同上） */
export async function writeAsset(projectId, assetId, body) {
  const { project, asset } = await loadAsset(projectId, assetId);
  Object.assign(asset, body);
  await store.saveProject(project);
  return asset;
}

export { oneLine, secs, shotTitle, mediaUrl };
