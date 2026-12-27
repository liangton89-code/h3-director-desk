import type { DragEvent as ReactDragEvent, KeyboardEvent as ReactKeyboardEvent, ReactNode, RefObject } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api, mediaUrl } from "../api";
import { toast, toastError } from "../toast";
import type { Aspect, Asset, Job, Project, Shot, ShotEditClip, ShotFields } from "../types";
import type { Selection } from "../App";
import { IconCamera, IconPlay, IconPlus, IconCopy, IconTrash, IconSpark, IconFilm, IconLayers, IconFolder } from "../icons";

const ASPECTS: Aspect[] = ["9:16", "16:9", "1:1", "4:3"];
const SHOOT_FPS = 24;

/**
 * 出片画布档位：名字就是真实像素量，不再用 360P…1080P 那些名义档位（历史上一直按 0.97 MP 出，纯误导）。
 * 与 server/tela.mjs 的 RES_PRESETS 一一对应。
 */
const RES_OPTIONS = [
  { key: "draft", label: "草稿 0.46 MP（480p 级）" },
  { key: "auto", label: "自动（0.97 MP · 720p 级）" },
  { key: "high", label: "高 1.5 MP" },
  { key: "2k", label: "2K 2.07 MP" }
];
const RES_KEYS = RES_OPTIONS.map((r) => r.key);

/** 「填入模板」用：与 templates/剧本分镜导入模板.txt 同文 */
const SCRIPT_TEMPLATE = `第1章 雨巷

镜头1 书生入巷
雨夜的青石长巷，@书生阿青 撑一把破油纸伞独自行走，长衫下摆湿透贴在腿上，积水映出两侧斑驳的白墙，镜头从中景缓慢推近到近景，冷蓝色调，只有屋檐滴水声

镜头2 檐下避雨
@书生阿青 退到一处门楼下收伞，抬头看见对面二层窗户透出昏黄灯光，窗纸上映出一个女人的剪影，镜头由仰视缓缓下移，雨丝在灯光里斜织

第2章 旧梦

镜头1 灯下回忆
昏暗室内，@书生阿青 坐在桌边就着油灯看书，手指停在书页上不再翻动，目光失焦，镜头从手部特写缓慢拉开到全景，暖黄光与窗外冷雨形成对比，胶片颗粒感

镜头2 门缝微光
走廊尽头一道门缝透出微光，@书生阿青 的影子从走廊外侧靠近停在门外，镜头贴着地面低机位向前推进，影子边缘被光切出一条细亮线`;

/** 拖素材卡的 payload：把资产 id 从左侧素材条传到右侧分镜词 */
const ASSET_DND = "application/x-director-asset";

/** 按文件名猜素材类型（导入时用） */
function guessAssetType(fileName: string): Asset["type"] {
  if (/角色|人物|主角|配角|C0?\d|CHAR/i.test(fileName)) return "character";
  if (/道具|物件|PROP/i.test(fileName)) return "prop";
  return "scene";
}

/** 资产封面图（缩略图用） */
function coverUrl(asset: Asset) {
  const v = asset.variants.find((x) => x.id === asset.cover) || asset.variants[0];
  return v?.url || "";
}

// ── 分镜词富文本：改成 contenteditable 后，<Picture N>/<Audio N> 在正文里就地渲染成缩略图 chip，
//    底层文本仍然是纯文本（存库、翻译、出片都不变） ──
const PROMPT_TOKEN = /<(Picture|Audio)\s*(\d+)>/g;

/** 把编辑区 DOM 读回纯文本（chip 还原成它代表的 token） */
function readEditor(el: HTMLElement): string {
  let out = "";
  const walk = (node: Node) => {
    node.childNodes.forEach((child) => {
      if (child.nodeType === Node.TEXT_NODE) out += (child as Text).data;
      else if (child.nodeName === "BR") out += "\n";
      else if (child instanceof HTMLElement && child.dataset.token) out += child.dataset.token;
      else walk(child);
    });
  };
  walk(el);
  return out;
}

/** 光标在纯文本里的偏移；不在编辑区里返回 -1 */
function editorCaret(el: HTMLElement | null): number {
  if (!el) return -1;
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return -1;
  const range = sel.getRangeAt(0);
  if (!el.contains(range.startContainer)) return -1;
  const head = range.cloneRange();
  head.selectNodeContents(el);
  head.setEnd(range.startContainer, range.startOffset);
  const box = document.createElement("div");
  box.append(head.cloneContents());
  return readEditor(box).length;
}

/** 把光标放到纯文本偏移处 */
function placeCaret(el: HTMLElement, offset: number) {
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  let left = Math.max(offset, 0);
  let placed = false;
  const walk = (node: Node) => {
    if (placed) return;
    if (node.nodeType === Node.TEXT_NODE) {
      const len = (node as Text).data.length;
      if (left <= len) {
        range.setStart(node, left);
        placed = true;
        return;
      }
      left -= len;
      return;
    }
    if (node instanceof HTMLElement && node.dataset.token) {
      const len = node.dataset.token.length;
      if (left < len) {
        // 落在 chip 上就贴到它后面，别把光标塞进不可编辑元素
        range.setStartAfter(node);
        placed = true;
        return;
      }
      left -= len;
      return;
    }
    node.childNodes.forEach(walk);
  };
  walk(el);
  if (placed) range.collapse(true);
  else {
    range.selectNodeContents(el);
    range.collapse(false);
  }
  sel.removeAllRanges();
  sel.addRange(range);
}

/** 在光标处插纯文本（Enter、粘贴都走它，免得浏览器塞 <div>/<br> 把纯文本弄乱） */
function insertAtCaret(text: string) {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return;
  const range = sel.getRangeAt(0);
  range.deleteContents();
  const node = document.createTextNode(text);
  range.insertNode(node);
  range.setStartAfter(node);
  range.collapse(true);
  sel.removeAllRanges();
  sel.addRange(range);
}

/** 重画编辑区：普通文字是文本节点，token 是带缩略图的 chip */
function paintEditor(el: HTMLElement, value: string, chips: Map<number, { url?: string; label?: string }>, audios: Map<number, string>) {
  const frag = document.createDocumentFragment();
  let last = 0;
  for (const m of value.matchAll(PROMPT_TOKEN)) {
    const at = m.index ?? 0;
    if (at > last) frag.append(document.createTextNode(value.slice(last, at)));
    const picture = m[1] === "Picture";
    const no = Number(m[2]);
    const info = picture ? chips.get(no) : undefined;
    const label = picture ? info?.label : audios.get(no);
    const chip = document.createElement("span");
    chip.className = "tok-inline";
    chip.contentEditable = "false";
    chip.dataset.token = m[0];
    chip.title = label ? `${m[0]} → ${label}` : m[0];
    if (picture && info?.url) {
      const img = document.createElement("img");
      img.src = info.url;
      img.alt = "";
      chip.append(img);
    }
    const noText = document.createElement("b");
    noText.textContent = picture ? `图${no}` : `A${no}`;
    chip.append(noText);
    if (label) {
      const em = document.createElement("em");
      em.textContent = label;
      chip.append(em);
    }
    frag.append(chip);
    last = at + m[0].length;
  }
  if (last < value.length) frag.append(document.createTextNode(value.slice(last)));
  el.textContent = "";
  el.append(frag);
}

export function expandPrompt(project: Project, text: string) {
  return String(text || "").replace(/@([\u4e00-\u9fa5A-Za-z0-9_\-]+)/g, (whole, name: string) => {
    const asset = project.assets.find((a) => a.name === name);
    if (!asset) return whole;
    const desc = String(asset.desc || "").trim();
    return desc ? `${asset.name}：${desc}` : asset.name;
  });
}

export function ShotsView({
  project,
  setProject,
  patchProject,
  jobs,
  selection,
  setSelection,
  onGoDirector,
  onGoStudio,
  targetBar
}: {
  project: Project;
  setProject: (p: Project) => void;
  patchProject: (body: Partial<Project>) => Promise<void>;
  jobs: Job[];
  selection: Selection;
  setSelection: (s: Selection) => void;
  onGoDirector: () => void;
  onGoStudio: () => void;
  /** 顶上的「产出目标」选择器：短剧项目（章 → 镜）和互动影游作品（关 → 镜）都在这里换 */
  targetBar?: ReactNode;
}) {
  const [openChapters, setOpenChapters] = useState<Record<string, boolean>>({});
  const [importing, setImporting] = useState(false);
  const [script, setScript] = useState("");
  const [busy, setBusy] = useState(false);
  // 拖拽重排：拖的是谁、当前落在哪
  const [drag, setDrag] = useState<{ kind: "chapter" | "shot"; id: string; chapterId: string } | null>(null);
  const [dropAt, setDropAt] = useState<{ kind: "chapter" | "shot"; id: string } | null>(null);
  /** 右栏把「立即保存提示词」的函数挂在这里，预览前调它，保证跑的是最新那一版 */
  const promptFlush = useRef<() => Promise<void>>(async () => {});
  /** 右栏把「把素材加进本镜 / 从本镜摘掉」挂在这里：预览下方的素材条要增减，改写提示词的活还是交给右栏做 */
  type MatOps = {
    add: (asset: Asset, variantId?: string) => void;
    remove: (asset: Asset) => void;
    addAudio: (asset: Asset) => void;
    removeAudio: (asset: Asset) => void;
  };
  const matOps = useRef<MatOps>({
    add: () => {},
    remove: () => {},
    addAudio: () => {},
    removeAudio: () => {}
  });

  const chapter = project.chapters.find((c) => c.id === selection.chapterId) || project.chapters[0] || null;
  const shot = chapter?.shots.find((s) => s.id === selection.shotId) || chapter?.shots[0] || null;

  useEffect(() => {
    if (chapter && chapter.id !== selection.chapterId) {
      setSelection({ chapterId: chapter.id, shotId: chapter.shots[0]?.id || "" });
    }
  }, [chapter?.id]);

  useEffect(() => {
    if (shot && shot.id !== selection.shotId) {
      setSelection({ chapterId: chapter!.id, shotId: shot.id });
    }
  }, [shot?.id]);

  const refresh = async () => {
    const data = await api.getProject(project.id);
    setProject(data.project);
    return data.project;
  };

  /* 整片级的三个批量动作：作用范围是整个项目所有章、所有镜头 */
  const [bulk, setBulk] = useState<"" | "preview" | "produce" | "translate">("");
  const [bulkTip, setBulkTip] = useState("");

  /** 一键排队：整片一次排完，只排还没有结果的那些（和章级按钮的 onlyMissing 一致） */
  const queueAll = async (kind: "preview" | "produce") => {
    if (bulk) return;
    setBulk(kind);
    try {
      await promptFlush.current();
      const fresh = await refresh();
      let queued = 0;
      let skipped = 0;
      for (const c of fresh.chapters) {
        setBulkTip(`${c.title} ${queued + 1}`);
        const res =
          kind === "preview"
            ? await api.previewChapter(project.id, c.id, { onlyMissing: true })
            : await api.produceChapter(project.id, c.id, { onlyMissing: true });
        queued += res.jobs.length;
        skipped += (res as { skipped?: number }).skipped ?? 0;
      }
      await refresh();
      if (!queued) {
        toast(kind === "preview" ? "每一镜都已经有预览了" : "每一镜都已经有成品了");
        return;
      }
      toast(`${queued} 个${kind === "preview" ? "预览" : "生产"}任务已进队列${skipped ? `，跳过已有的 ${skipped} 个` : ""}`);
    } catch (error) {
      toastError(error);
    } finally {
      setBulkTip("");
      setBulk("");
    }
  };

  /** 整片翻译：把所有还没有英文版（或中文改过导致英文过期）的镜头一次译完 */
  const translateAll = async () => {
    if (bulk) return;
    setBulk("translate");
    try {
      const fresh = await refresh();
      const targets: { chapterId: string; shotId: string; title: string; prompt: string }[] = [];
      for (const c of fresh.chapters) {
        for (const s of c.shots) {
          const src = String(s.prompt || "").trim();
          if (!src) continue;
          if (s.promptEn && s.promptEnSrc === s.prompt) continue;
          if (s.promptEn && !s.promptEnSrc) continue;
          targets.push({ chapterId: c.id, shotId: s.id, title: s.title || "未命名镜头", prompt: s.prompt });
        }
      }
      if (!targets.length) {
        toast("所有镜头都已有英文版");
        return;
      }
      const agentKey = localStorage.getItem("h3desk:copilot:agent") || "";
      let done = 0;
      const failures: string[] = [];
      for (let i = 0; i < targets.length; i += 1) {
        const t = targets[i];
        setBulkTip(`${i + 1}/${targets.length} ${t.title}`);
        let lastError = "";
        for (let attempt = 0; attempt < 2; attempt += 1) {
          try {
            const { en } = await api.copilotTranslate({
              text: t.prompt,
              agentKey,
              sessionId: "",
              projectId: project.id,
              projectTitle: project.title
            });
            if (!en || /__KEEP_\d+__/.test(en)) throw new Error("译稿不完整");
            await api.patchShot(project.id, t.shotId, { promptEn: en, promptEnSrc: t.prompt, useEnglish: true });
            await refresh();
            done += 1;
            lastError = "";
            break;
          } catch (error) {
            lastError = error instanceof Error ? error.message : String(error);
          }
        }
        if (lastError) failures.push(`${t.title}：${lastError}`);
      }
      await refresh();
      toast(
        `已翻译 ${done} 个镜头${
          failures.length ? `，${failures.length} 个失败（再点「全部翻译」会重试）：${failures.slice(0, 2).join("；")}` : ""
        }`
      );
    } catch (error) {
      toastError(error);
    } finally {
      setBulkTip("");
      setBulk("");
    }
  };

  const addChapter = async () => {
    try {
      const data = await api.addChapter(project.id);
      await refresh();
      setOpenChapters((prev) => ({ ...prev, [data.chapter.id]: true }));
      setSelection({ chapterId: data.chapter.id, shotId: "" });
    } catch (error) {
      toastError(error);
    }
  };

  const addShot = async (chapterId: string) => {
    try {
      const data = await api.addShot(project.id, chapterId);
      await refresh();
      setOpenChapters((prev) => ({ ...prev, [chapterId]: true }));
      setSelection({ chapterId, shotId: data.shot.id });
    } catch (error) {
      toastError(error);
    }
  };

  // 拖拽落点 → 生成新布局 → 交回服务端重排
  const applyLayout = async (mutate: (layout: { chapterId: string; shotIds: string[] }[]) => void) => {
    const layout = project.chapters.map((c) => ({ chapterId: c.id, shotIds: c.shots.map((s) => s.id) }));
    mutate(layout);
    try {
      const data = await api.reorder(project.id, layout);
      setProject(data.project);
    } catch (error) {
      toastError(error);
    }
  };

  const dropOnChapter = (targetChapterId: string) => {
    if (!drag) return;
    if (drag.kind === "chapter") {
      if (drag.id === targetChapterId) return;
      void applyLayout((layout) => {
        const from = layout.findIndex((c) => c.chapterId === drag.id);
        const to = layout.findIndex((c) => c.chapterId === targetChapterId);
        if (from < 0 || to < 0) return;
        const [moved] = layout.splice(from, 1);
        layout.splice(to, 0, moved);
      });
    } else {
      void applyLayout((layout) => {
        for (const c of layout) c.shotIds = c.shotIds.filter((id) => id !== drag.id);
        const target = layout.find((c) => c.chapterId === targetChapterId);
        target?.shotIds.push(drag.id);
      });
    }
    setDrag(null);
    setDropAt(null);
  };

  const dropOnShot = (targetShotId: string, targetChapterId: string) => {
    if (!drag || drag.kind !== "shot" || drag.id === targetShotId) return;
    void applyLayout((layout) => {
      for (const c of layout) c.shotIds = c.shotIds.filter((id) => id !== drag.id);
      const target = layout.find((c) => c.chapterId === targetChapterId);
      if (!target) return;
      const at = target.shotIds.indexOf(targetShotId);
      target.shotIds.splice(at < 0 ? target.shotIds.length : at, 0, drag.id);
    });
    setDrag(null);
    setDropAt(null);
  };

  const doImport = async () => {
    if (!script.trim()) return;
    setBusy(true);
    try {
      const data = await api.importScript(project.id, script);
      setProject(data.project);
      setImporting(false);
      setScript("");
      const first = data.project.chapters.find((c) => c.shots.length);
      if (first) setSelection({ chapterId: first.id, shotId: first.shots[0].id });
      toast(`切出 ${data.added.chapters} 章 / ${data.added.shots} 个镜头`);
    } catch (error) {
      toastError(error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="shots-layout">
      {/* ---- 左：项目 → 章 → 镜头 ---- */}
      <div className="col">
        <div className="side-head">
          <div className="side-title">
            <span className="project-name" title={project.title}>
              {project.title}
            </span>
            <span className="tag mono">{project.aspect}</span>
          </div>
          {targetBar && (
            <div className="row" style={{ marginTop: 8 }}>
              {targetBar}
            </div>
          )}
          <div className="row" style={{ marginTop: 8 }}>
            <button className="btn sm" onClick={() => void addChapter()}>
              <IconPlus size={12} /> 章
            </button>
            <button className="btn sm" onClick={() => setImporting(true)}>
              导入剧本
            </button>
            <div className="spacer" />
            <span className="mono" style={{ fontSize: 11, color: "var(--faint)" }}>
              {project.chapters.reduce((n, c) => n + c.shots.length, 0)} 镜
            </span>
          </div>
          <div className="row" style={{ marginTop: 6, flexWrap: "wrap" }}>
            <button
              className="btn sm"
              disabled={!!bulk}
              onClick={() => void queueAll("preview")}
              title="整个项目：把还没有预览的镜头一次排进队列"
            >
              {bulk === "preview" ? bulkTip || "排队中…" : "全排预览"}
            </button>
            <button
              className="btn sm"
              disabled={!!bulk}
              onClick={() => void queueAll("produce")}
              title="整个项目：把还没有成品的镜头一次排进生产队列"
            >
              {bulk === "produce" ? bulkTip || "排队中…" : "全排生产"}
            </button>
            <button
              className="btn sm"
              disabled={!!bulk}
              onClick={() => void translateAll()}
              title="整个项目：把所有还没有英文版的镜头一次翻译成英文"
            >
              {bulk === "translate" ? bulkTip || "翻译中…" : "全部翻译"}
            </button>
          </div>
        </div>

        <div className="pane-body">
          <div className="tree">
            {project.chapters.map((c, ci) => {
              const open = openChapters[c.id] !== false;
              return (
                <div className="chapter" key={c.id}>
                  <div
                    className={`chapter-head${open ? " open" : ""}${dropAt?.kind === "chapter" && dropAt.id === c.id ? " drop-before" : ""}`}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.effectAllowed = "move";
                      setDrag({ kind: "chapter", id: c.id, chapterId: c.id });
                    }}
                    onDragEnd={() => {
                      setDrag(null);
                      setDropAt(null);
                    }}
                    onDragOver={(e) => {
                      if (!drag) return;
                      e.preventDefault();
                      setDropAt({ kind: "chapter", id: c.id });
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      dropOnChapter(c.id);
                    }}
                    onClick={() => setOpenChapters((prev) => ({ ...prev, [c.id]: !open }))}
                  >
                    <span className="caret">▶</span>
                    <span className="cname">{c.title}</span>
                    <span className="count mono">{c.shots.length}</span>
                    <button
                      className="btn ghost sm"
                      title="在这个章里加镜头"
                      onClick={(e) => {
                        e.stopPropagation();
                        void addShot(c.id);
                      }}
                    >
                      <IconPlus size={11} />
                    </button>
                    <button
                      className="btn ghost sm"
                      title={`预览本章还没预览的镜头（${c.shots.filter((s) => !s.preview?.rel).length} 个）`}
                      disabled={!c.shots.some((s) => !s.preview?.rel)}
                      onClick={async (e) => {
                        e.stopPropagation();
                        try {
                          const r = await api.previewChapter(project.id, c.id, { onlyMissing: true });
                          toast(
                            r.jobs.length
                              ? `本章已排上 ${r.jobs.length} 个镜头的预览${r.skipped ? `，跳过已有预览的 ${r.skipped} 个` : ""}`
                              : "本章每个镜头都已有预览"
                          );
                          await refresh();
                        } catch (error) {
                          toastError(error);
                        }
                      }}
                    >
                      <IconPlay size={11} />
                    </button>
                    <button
                      className="btn ghost sm"
                      title="删除这一章"
                      onClick={async (e) => {
                        e.stopPropagation();
                        if (!window.confirm(`删掉「${c.title}」和它下面的镜头？`)) return;
                        try {
                          await api.deleteChapter(project.id, c.id);
                          await refresh();
                        } catch (error) {
                          toastError(error);
                        }
                      }}
                    >
                      <IconTrash size={11} />
                    </button>
                  </div>
                  {open &&
                    c.shots.map((s) => (
                      <div
                        key={s.id}
                        className={`shot-item${s.id === shot?.id ? " active" : ""}${drag?.id === s.id ? " dragging" : ""}${dropAt?.kind === "shot" && dropAt.id === s.id ? " drop-before" : ""}`}
                        draggable
                        onDragStart={(e) => {
                          e.dataTransfer.effectAllowed = "move";
                          setDrag({ kind: "shot", id: s.id, chapterId: c.id });
                        }}
                        onDragEnd={() => {
                          setDrag(null);
                          setDropAt(null);
                        }}
                        onDragOver={(e) => {
                          if (!drag) return;
                          e.preventDefault();
                          e.stopPropagation();
                          setDropAt({ kind: "shot", id: s.id });
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          dropOnShot(s.id, c.id);
                        }}
                        onClick={() => setSelection({ chapterId: c.id, shotId: s.id })}
                      >
                        <span className="no mono">
                          {ci + 1}-{s.no}
                        </span>
                        <span className="t">{s.title || "未命名镜头"}</span>
                        <span className={`dot${s.final?.rel ? " final" : s.preview?.rel ? " preview" : ""}`} />
                      </div>
                    ))}
                  {open && !c.shots.length && (
                    <div style={{ padding: "4px 10px 8px 40px", fontSize: 11.5, color: "var(--faint)" }}>
                      还没有镜头
                    </div>
                  )}
                </div>
              );
            })}
            {!project.chapters.length && (
              <div className="empty" style={{ height: "auto", padding: "30px 16px" }}>
                <strong>还没有章节</strong>
                <span>先建一章，或者把小说/分镜文本粘进来</span>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ---- 中：预览 ---- */}
      <div className="col">
        {shot && chapter ? (
          <Stage
            project={project}
            chapterTitle={chapter.title}
            shot={shot}
            jobs={jobs}
            onRefresh={refresh}
            onProjectPatch={patchProject}
            beforePreview={() => promptFlush.current()}
            matOps={matOps}
            onGoDirector={onGoDirector}
            onGoStudio={onGoStudio}
            isFirstShot={project.chapters[0]?.shots[0]?.id === shot.id}
          />
        ) : (
          <div className="empty">
            <IconFilm size={26} />
            <strong>左边选一个镜头</strong>
            <span>或者先导入剧本自动切分</span>
          </div>
        )}
      </div>

      {/* ---- 右：提示词 / 资源 ---- */}
      <div className="col">
        {shot && chapter ? (
          <ShotInspector project={project} shot={shot} onRefresh={refresh} onGoDirector={onGoDirector} setSelection={setSelection} chapterId={chapter.id} flushRef={promptFlush} matOpsRef={matOps} jobs={jobs} />
        ) : (
          <div className="empty">选中镜头后在这里写提示词</div>
        )}
      </div>

      {importing && (
        <div className="overlay" onClick={() => !busy && setImporting(false)}>
          <div className="modal wide" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>粘贴剧本 / 分镜表</h3>
              <div className="spacer" />
              <span style={{ fontSize: 11.5, color: "var(--faint)" }}>
                空行分段；「第X章」开新章；「镜头N / 1- / S1」开新镜头
              </span>
            </div>
            <div className="modal-body">
              <textarea
                className="textarea mono"
                rows={16}
                style={{ fontSize: 12 }}
                value={script}
                placeholder={`第 1 章 夜雨入城\n镜头 1\n大全景，雨夜古城门，火把在风里晃。\n\n镜头 2\n中景，少年抱剑站在门洞阴影里，抬头。`}
                onChange={(e) => setScript(e.target.value)}
                autoFocus
              />
            </div>
            <div className="modal-foot">
              <button className="btn ghost" onClick={() => setScript(SCRIPT_TEMPLATE)} disabled={busy}>
                填入模板
              </button>
              <div className="spacer" />
              <button className="btn ghost" onClick={() => setImporting(false)} disabled={busy}>
                取消
              </button>
              <button className="btn primary" onClick={() => void doImport()} disabled={busy || !script.trim()}>
                {busy ? "切分中…" : "切分并追加"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Stage({
  project,
  chapterTitle,
  shot,
  jobs,
  onRefresh,
  onProjectPatch,
  beforePreview,
  matOps,
  onGoDirector,
  onGoStudio,
  isFirstShot
}: {
  project: Project;
  chapterTitle: string;
  shot: Shot;
  jobs: Job[];
  onRefresh: () => Promise<Project>;
  /** 改项目画幅（画幅是项目级的，所有镜头共用） */
  onProjectPatch: (body: Partial<Project>) => Promise<void>;
  /** 预览前先把提示词落盘，保证这次用的是最新的一版 */
  beforePreview: () => Promise<void>;
  /** 右栏提供的增删素材（改写提示词、同步英文稿都在右栏做） */
  matOps: {
    current: {
      add: (asset: Asset, variantId?: string) => void;
      remove: (asset: Asset) => void;
      addAudio: (asset: Asset) => void;
      removeAudio: (asset: Asset) => void;
    };
  };
  onGoDirector: () => void;
  onGoStudio: () => void;
  /** 只有第一个镜头能定画幅，后面的都沿用它的 */
  isFirstShot: boolean;
}) {
  const [title, setTitle] = useState(shot.title);
  /** 画幅只认项目级（老数据里某几镜单独存过 aspect，一律以项目为准） */
  const aspect: Aspect = project.aspect;
  const [length, setLength] = useState(shot.length || 124);
  /** 输入框里正在敲的原文（不受 clamp 干扰，敲完再归一） */
  const [lengthText, setLengthText] = useState(String(shot.length || 124));
  const [busy, setBusy] = useState(false);
  /** 出片引擎：只有 tela 一条链路 */
  const engine = "tela";
  const [bgBusy, setBgBusy] = useState(false);
  /** 「AI 出词」：按流程调大模型重写本镜分镜词，几十秒 */
  /** 素材弹窗：从资产库挑图（含电脑导入）/ 挑角色的音色参考 */
  const [matPick, setMatPick] = useState(false);
  const [matTab, setMatTab] = useState<"pic" | "audio">("pic");
  const [matQuery, setMatQuery] = useState("");
  const [matBusy, setMatBusy] = useState(false);
  const matInput = useRef<HTMLInputElement | null>(null);
  const [upBusy, setUpBusy] = useState(false);
  /** 超分引擎：relayvsr 是通用 2×；refvsr 是 TaoMate-RefVSR 的 2 步 2K（参照引导，吃 Ref2VA 基座） */
  const [upEngine, setUpEngine] = useState<"relayvsr" | "refvsr">("relayvsr");
  /** 换脸：选一张脸模图 + 重绘强度（0.95 是实测能真正换过去的口径，低于 0.8 只会微调） */
  const [facePick, setFacePick] = useState(false);
  const [faceQuery, setFaceQuery] = useState("");
  const [faceTarget, setFaceTarget] = useState("");
  const [faceDenoise, setFaceDenoise] = useState(0.95);
  const [faceBusy, setFaceBusy] = useState(false);
  const [editBusy, setEditBusy] = useState(false);
  const editClips = shot.edit?.clips || [];
  /** 某个版本的总时长（秒），用来限制裁切范围 */
  const sourceSeconds = (src: string) => {
    const pool = [shot.preview, shot.final, shot.upscale, ...(shot.previews || []), ...(shot.segments || []).map((item) => item.media)];
    const hit = pool.find((item) => item?.rel === src);
    return hit?.length ? hit.length / 24 : 0;
  };
  const videoRef = useRef<HTMLVideoElement | null>(null);
  /** 帧数用防抖落盘（不再靠 onBlur，焦点没丢也能存下来） */
  const lengthTimer = useRef<number>(0);

  useEffect(() => {
    setTitle(shot.title);
    setLength(shot.length || 124);
    setLengthText(String(shot.length || 124));
  }, [shot.id, shot.title, shot.length]);

  const previewJob = jobs.find(
    (j) => j.shotId === shot.id && j.kind === "preview" && (j.status === "running" || j.status === "queued")
  );
  const finalJob = jobs.find(
    (j) => j.shotId === shot.id && j.kind === "final" && (j.status === "running" || j.status === "queued")
  );
  const upscaleJob = jobs.find(
    (j) => j.shotId === shot.id && j.kind === "upscale" && (j.status === "running" || j.status === "queued")
  );
  const faceswapJob = jobs.find(
    (j) => j.shotId === shot.id && j.kind === "faceswap" && (j.status === "running" || j.status === "queued")
  );
  // 这个镜头最近一次预览/生产如果失败了，就在镜头上明说失败原因，
  // 不然点完「一键预览」只看到一句「已排队」，任务在后台悄悄挂掉没人知道。
  const lastShotJob = jobs.find((j) => j.shotId === shot.id && (j.kind === "preview" || j.kind === "final"));
  const failedJob = !previewJob && !finalJob && lastShotJob?.status === "error" ? lastShotJob : undefined;

  // 生成时长只算「真在算片」那一段：启动中（冷起 tela / 落参考图 / 查显存）显示已等多久，
  // 开算以后跳成生成秒数，两次数字分开算，不把启动时间混进生成时长。
  const activeJob = previewJob || finalJob;
  const [nowTick, setNowTick] = useState(() => Date.now());
  useEffect(() => {
    if (!activeJob || activeJob.status !== "running") return;
    const timer = window.setInterval(() => setNowTick(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [activeJob?.id, activeJob?.status]);
  const activeEngine = activeJob ? (activeJob.engine === "tela" ? "tela" : activeJob.workflowKey) : "";
  const genSeconds = activeJob?.renderStartedAt ? Math.max(0, (nowTick - activeJob.renderStartedAt) / 1000) : 0;

  /** 取消正在跑的这一条（tela 掐 daemon） */
  const cancelRunning = async () => {
    const job = previewJob || finalJob;
    if (!job) return;
    try {
      await api.cancelJob(job.id);
      toast("已取消，tela 渲染进程已终止");
    } catch (error) {
      toastError(error);
    }
  };

  const runUpscale = async () => {
    if (!videoSrc) return;
    setUpBusy(true);
    try {
      const source = shot.preview?.rel ? "preview" : "final";
      await api.upscaleShot(project.id, shot.id, { source, upscaler: upEngine });
      toast(
        upEngine === "refvsr"
          ? "已排上 RefVSR 2K（潜变量放大 + 2 步补细节），出好会填进这一镜"
          : "已排上超分（RelayVSR 2×），出好会填进这一镜"
      );
      await onRefresh();
    } catch (error) {
      toastError(error);
    } finally {
      setUpBusy(false);
    }
  };

  const runFaceswap = async () => {
    if (!faceTarget) {
      toast("先在弹窗里选一张脸模图（角色卡变体都行）");
      return;
    }
    setFaceBusy(true);
    try {
      await api.faceswapShot(project.id, shot.id, { faceRel: faceTarget, denoise: faceDenoise });
      toast(`已排上换脸（强度 ${faceDenoise}）· 只重绘脸部再贴回，背景与音轨沿用原片`);
      setFacePick(false);
      await onRefresh();
    } catch (error) {
      toastError(error);
    } finally {
      setFaceBusy(false);
    }
  };

  const patch = async (body: Partial<Shot>) => {
    try {
      await api.patchShot(project.id, shot.id, body);
      await onRefresh();
    } catch (error) {
      toastError(error);
    }
  };

  /** 帧数：停手 600ms 就存，不靠失焦 */
  const saveLength = (value: number) => {
    window.clearTimeout(lengthTimer.current);
    lengthTimer.current = window.setTimeout(() => {
      void api
        .patchShot(project.id, shot.id, { length: value })
        .then(onRefresh)
        .catch(toastError);
    }, 600);
  };

  const runPreview = async () => {
    setBusy(true);
    try {
      // 先把提示词存最新的，再拿去跑（不然刚改的字还没落盘，跑的还是上一版）
      await beforePreview();
      await api.previewShot(project.id, shot.id, { engine });
      toast("预览已排队（tela · H3 视频）");
    } catch (error) {
      toastError(error);
    } finally {
      setBusy(false);
    }
  };

  const savePrompt = async () => {
    try {
      await beforePreview();
      toast("提示词已保存，一键预览会用这一版");
    } catch (error) {
      toastError(error);
    }
  };

  const grabBackground = async () => {
    const video = videoRef.current;
    const at = video ? Math.round(video.currentTime * 10) / 10 : 0;
    const source: "preview" | "final" = shot.preview?.rel ? "preview" : "final";
    setBgBusy(true);
    try {
      await api.captureBackground(project.id, shot.id, { source, at });
      await onRefresh();
      toast(`已把 ${at.toFixed(1)}s 那一帧存成 3D 台背景板`);
    } catch (error) {
      toastError(error);
    } finally {
      setBgBusy(false);
    }
  };

  // 历次预览：老 → 新（新的排在下面，方便和上一版对着看）
  const previewVersions = shot.previews?.length
    ? [...shot.previews].reverse()
    : shot.preview?.rel
      ? [shot.preview]
      : [];
  const videoSrc = previewVersions.length
    ? mediaUrl(project.id, previewVersions[previewVersions.length - 1].rel)
    : shot.final?.rel
      ? mediaUrl(project.id, shot.final.rel)
      : "";

  const deleteVersion = async (jobId: string) => {
    if (!window.confirm("删掉这一版预览？文件也一起删。")) return;
    try {
      // 老数据没有版本号，走「删当前预览」这条
      if (jobId) await api.deletePreview(project.id, shot.id, jobId);
      else await api.clearPreview(project.id, shot.id);
      await onRefresh();
      toast("已删除这一版预览");
    } catch (error) {
      toastError(error);
    }
  };

  const posterSrc = shot.from3d?.rel ? mediaUrl(project.id, shot.from3d.rel) : "";

  // 预览下方那一栏：本镜用到的图 + 音色，跟着当前镜头走
  const stageAssets = project.assets;
  const stagePrompt = shot.prompt || "";
  const stagePictures = linkedPictureMap(stagePrompt, shot, stageAssets);
  /** 正文引用了、清单里却没有的号：素材条也要占一格，不然提示词里的 <Picture N> 在条上凭空消失 */
  const stageListedNos = new Set([...stagePictures.map.values(), ...stagePictures.missing.map((m) => m.no)]);
  const stageBodyOnly = [...new Set([...stagePrompt.matchAll(/<Picture\s*(\d+)>/g)].map((m) => Number(m[1])))]
    .filter((no) => !stageListedNos.has(no))
    .sort((a, b) => a - b);
  const stageAudios = audioSlotsOf(stagePrompt, stageAssets);
  const stagePictureOf = (assetId: string) => {
    const asset = stageAssets.find((a) => a.id === assetId);
    if (!asset) return null;
    const chosen = shot.pictureVariants?.[assetId];
    return (
      asset.variants.find((x) => x.id === chosen) ||
      asset.variants.find((x) => x.id === asset.cover) ||
      asset.variants[0] ||
      null
    );
  };

  // 加图弹窗：有图的资产都能当参考图（角色/场景/道具不分）
  const pickableAssets = stageAssets.filter((a) => a.variants.some((v) => v.url));
  const matQ = matQuery.trim().toLowerCase();
  const shownAssets = matQ ? pickableAssets.filter((a) => a.name.toLowerCase().includes(matQ)) : pickableAssets;
  /** 换脸弹窗的脸模候选：资产库里每一张有实体文件的图（角色卡变体都在里面） */
  const faceQ = faceQuery.trim().toLowerCase();
  const faceChoices = (project.assets || [])
    .flatMap((a) =>
      a.variants
        .filter((v) => v.url && v.file)
        .map((v) => ({ asset: a, variant: v, rel: `assets/${a.id}/${v.file}` }))
    )
    .filter((x) => !faceQ || x.asset.name.toLowerCase().includes(faceQ));
  // 加音弹窗：只有角色能当音色参考，绑了样音的排前面
  const pickableAudios = stageAssets
    .filter((a) => a.type === "character")
    .sort((a, b) => Number(!a.voice?.referenceFile) - Number(!b.voice?.referenceFile) || a.name.localeCompare(b.name));
  const shownAudios = matQ ? pickableAudios.filter((a) => a.name.toLowerCase().includes(matQ)) : pickableAudios;
  /** 音色卡片上那行小字：有没有样音 + 性别描述 */
  const voiceLabel = (a: Asset) => {
    const v = a.voice || {};
    const bits = [v.gender === "male" ? "男" : v.gender === "female" ? "女" : "", String(v.desc || "").trim()].filter(Boolean);
    return `${v.referenceFile ? "有样音" : "无样音"}${bits.length ? ` · ${bits.join(" · ")}` : ""}`;
  };

  /** 从电脑导入：一张图建成一个资产，再逐个加进本镜 */
  const importMaterials = async (files: FileList | null) => {
    if (!files?.length) return;
    setMatBusy(true);
    try {
      for (const file of Array.from(files)) {
        const form = new FormData();
        form.append("name", file.name.replace(/\.[^.]+$/, ""));
        form.append("type", guessAssetType(file.name));
        form.append("label", "本镜导入");
        form.append("file", file);
        const created = await api.addAsset(project.id, form);
        await onRefresh();
        matOps.current.add(created.asset);
      }
      toast(`已导入 ${files.length} 个素材并加进本镜`);
    } catch (error) {
      toastError(error);
    } finally {
      setMatBusy(false);
      if (matInput.current) matInput.current.value = "";
    }
  };

  return (
    <div className="stage">
      <div className="stage-head">
        <span className="tag">{chapterTitle}</span>
        <input
          className="input"
          style={{ width: 220, height: 28, padding: "0 9px", fontWeight: 600 }}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => title !== shot.title && void patch({ title })}
        />
        <div className="spacer" />
        {isFirstShot ? (
          <select
            className="select"
            title="项目画幅：在这里定一次，后面的镜头全部沿用（只影响之后生成的预览与成品）"
            style={{ width: 84, height: 28, padding: "0 8px" }}
            value={aspect}
            onChange={(e) => {
              const next = e.target.value as Aspect;
              // 画幅是项目级的：写项目，所有镜头一起沿用
              void onProjectPatch({ aspect: next }).then(() => toast(`画幅改为 ${next}，全部镜头沿用`));
            }}
          >
            {ASPECTS.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        ) : (
          <span className="tag" title="沿用第一个镜头定的画幅，要改去第一个镜头改">
            {aspect} · 沿用
          </span>        )}
        <select
          className="select"
          title="出片画布档位：草稿 0.46 MP（896×512，480p 级）/ 自动 0.97 MP（16:9 落 1312×736，720p 级）/ 高 1.5 MP / 2K 2.07 MP。预览、分段重抽都跟着它；越往上越慢，2K 在 14 GB 显存上可能 OOM（草稿档低于 0.6 MP，出成品时会自动 2× 超分）"
          style={{ width: 150, height: 28, padding: "0 8px" }}
          value={RES_KEYS.includes(String(project.resolution || "auto")) ? String(project.resolution || "auto") : "auto"}
          onChange={(e) => {
            const next = e.target.value;
            void onProjectPatch({ resolution: next }).then(() => toast(`出片档位改为 ${RES_OPTIONS.find((r) => r.key === next)?.label || next}`));
          }}
        >
          {RES_OPTIONS.map((r) => (
            <option key={r.key} value={r.key}>
              {r.label}
            </option>
          ))}
        </select>
        <div className="row" title="帧数（24fps，124 ≈ 5 秒）">
          <input
            className="input mono"
            style={{ width: 72, height: 28, padding: "0 8px" }}
            type="number"
            min={24}
            max={600}
            step={4}
            value={lengthText}
            onFocus={(e) => e.target.select()}
            onChange={(e) => {
              const raw = e.target.value.replace(/[^0-9]/g, "");
              setLengthText(raw);
              const n = Number(raw);
              if (raw && n >= 24 && n <= 600) {
                setLength(n);
                saveLength(n);
              }
            }}
            onBlur={() => {
              const n = Number(lengthText);
              const next = Number.isFinite(n) && n > 0 ? Math.min(600, Math.max(24, Math.round(n))) : 124;
              setLengthText(String(next));
              setLength(next);
              saveLength(next);
            }}
          />
          <span style={{ fontSize: 11, color: "var(--faint)" }}>
            ≈{(length / SHOOT_FPS).toFixed(1)}s
          </span>
        </div>
      </div>

      <div className="stage-body">
        {failedJob && (
          <div className="hint err" style={{ width: "100%", maxWidth: 900, marginBottom: 10 }}>
            上一次{failedJob.kind === "preview" ? "预览" : "生产"}没跑起来：{failedJob.error || "未知原因"}
          </div>
        )}
        {(previewJob || finalJob) && (
          <div style={{ width: "100%", maxWidth: 900 }}>
            <div className="row" style={{ marginBottom: 10 }}>
              <span className="tag warn">
                {previewJob ? "预览" : "生产"} {previewJob?.status === "queued" || finalJob?.status === "queued" ? "排队中" : "渲染中"}
              </span>
              <span className="mono" style={{ fontSize: 11.5, color: "var(--faint)" }}>
                {genSeconds > 0
                  ? `生成 ${genSeconds.toFixed(1)}s`
                  : `启动中 · 已等 ${(previewJob || finalJob)!.elapsed}s`}{" "}
                · {activeEngine}
              </span>
              <div className="progress">
                <i />
              </div>
              <button
                className="btn ghost sm"
                title="杀掉 tela 渲染进程；下一次出片会自动重启"
                onClick={() => void cancelRunning()}
              >
                取消
              </button>
            </div>
            <div className="frame">
              <div className="placeholder">
                <IconSpark size={22} />
                <div>出片中，完成后自动播放</div>
              </div>
            </div>
          </div>
        )}

        {!previewJob && !finalJob && previewVersions.length > 0 && (
          <div className="ver-stack">
            {previewVersions.map((v, i) => {
              const latest = i === previewVersions.length - 1;
              return (
                <div className={`ver-card${latest ? " latest" : ""}`} key={v.jobId || v.rel}>
                  <div className="ver-cap">
                    <span className={`tag${latest ? " accent" : ""}`}>
                      {latest ? "最新" : `第 ${i + 1} 版`}
                    </span>
                    <span className="mono">{new Date(v.at).toLocaleTimeString("zh-CN")}</span>
                    {v.length ? (
                      <span className="mono">
                        {(v.length / 24).toFixed(1)}s · {v.length} 帧
                      </span>
                    ) : null}
                    {v.renderMs ? (
                      <span
                        className={`tag${latest ? " accent" : ""}`}
                        title={
                          v.hotServed === false
                            ? `生成耗时 ${(v.renderMs / 1000).toFixed(1)}s（只算算片，不含启动；这次冷启 ${((v.startupMs || 0) / 1000).toFixed(1)}s 未计入）`
                            : `生成耗时 ${(v.renderMs / 1000).toFixed(1)}s，吃的是热 daemon，没有启动开销`
                        }
                      >
                        生成 {(v.renderMs / 1000).toFixed(1)}s
                        {v.hotServed === false && v.startupMs ? `（+启动 ${(v.startupMs / 1000).toFixed(1)}s）` : ""}
                      </span>
                    ) : null}
                    <span className="mono">{v.engine === "tela" ? "tela" : v.workflowKey}</span>
                    <div className="spacer" />
                    <button
                      className="btn ghost sm"
                      title="把这一整版加进剪辑台"
                      onClick={() => {
                        if ((shot.edit?.clips || []).some((clip) => clip.src === v.rel)) {
                          toast("这一版已经在剪辑台里了");
                          return;
                        }
                        const seconds = v.length ? v.length / 24 : 5;
                        const next = [...(shot.edit?.clips || []), { src: v.rel, from: 0, to: Math.round(seconds * 100) / 100 }];
                        void api
                          .saveEdit(project.id, shot.id, { clips: next, fade: shot.edit?.fade || 0 })
                          .then(onRefresh)
                          .then(() => toast("已加进剪辑台"))
                          .catch(toastError);
                      }}
                    >
                      加进剪辑台
                    </button>
                    <button
                      className="btn ghost sm"
                      title="删掉这一版（文件一起删）"
                      onClick={() => void deleteVersion(v.jobId || "")}
                    >
                      <IconTrash size={11} />
                    </button>
                  </div>
                  {/* 尺寸交给视频自己定（各版本比例可能不同），外面不加固定画幅，免得被裁或留黑边 */}
                  <div className="frame">
                    <video
                      key={v.rel}
                      ref={latest ? videoRef : undefined}
                      src={mediaUrl(project.id, v.rel)}
                      controls
                      autoPlay={latest}
                      loop
                      muted
                      playsInline
                      poster={latest ? posterSrc || undefined : undefined}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {editClips.length > 0 && (
          <div className="edit-strip">
            <ClipTimeline
              project={project}
              shot={shot}
              clips={editClips}
              sourceSeconds={sourceSeconds}
              videoRef={videoRef}
              save={(next) => api.saveEdit(project.id, shot.id, { clips: next, fade: shot.edit?.fade || 0 }).then(onRefresh).then(() => undefined)}
              onSeek={(src, at) => {
                const el = videoRef.current;
                if (!el) return;
                el.src = mediaUrl(project.id, src);
                const seek = () => {
                  const max = Math.max(0, (el.duration || 0) - 0.05);
                  el.currentTime = Math.max(0, Math.min(at, max));
                  void el.play().catch(() => {});
                  el.removeEventListener("loadedmetadata", seek);
                };
                el.addEventListener("loadedmetadata", seek);
              }}
            />
            <div className="edit-head">
              <span className="label">剪辑台</span>
              <span className="mono">{editClips.length} 段 · {editClips.reduce((sum, c) => sum + Math.max(0, c.to - c.from), 0).toFixed(1)}s</span>
              <div className="spacer" />
              <span className="label">转场</span>
              <input
                className="inp num"
                type="number"
                min={0}
                max={1}
                step={0.1}
                value={shot.edit?.fade || 0}
                title="相邻两段之间的交叉淡化秒数，0 = 硬切"
                onChange={(e) => {
                  const fade = Math.min(1, Math.max(0, Number(e.target.value) || 0));
                  void api.saveEdit(project.id, shot.id, { clips: editClips, fade }).then(onRefresh).catch(toastError);
                }}
              />
              <span className="label">s</span>
              <button
                className="btn sm"
                disabled={editBusy}
                title="按剪辑台顺序拼成一条，作为新的一版"
                onClick={async () => {
                  setEditBusy(true);
                  try {
                    const done = await api.renderEdit(project.id, shot.id, { fade: shot.edit?.fade || 0 });
                    toast(`拼好了：${done.info.seconds.toFixed(1)}s`);
                    await onRefresh();
                  } catch (error) {
                    toastError(error);
                  } finally {
                    setEditBusy(false);
                  }
                }}
              >
                {editBusy ? "渲染中…" : "拼成一条"}
              </button>
              <button
                className="btn ghost sm"
                title="清空剪辑台"
                onClick={() => void api.saveEdit(project.id, shot.id, { clips: [], fade: 0 }).then(onRefresh).catch(toastError)}
              >
                清空
              </button>
            </div>
            {editClips.map((clip, index) => (
              <div className="edit-row" key={`${clip.src}-${index}`}>
                <span className="mono">{String(index + 1).padStart(2, "0")}</span>
                <span className="src" title={clip.src}>
                  {clip.src === shot.preview?.rel ? "当前版" : clip.src.split("/").pop()}
                </span>
                <input
                  className="inp num"
                  type="number"
                  min={0}
                  step={0.1}
                  value={clip.from}
                  title="从第几秒开始"
                  onChange={(e) => {
                    const next = editClips.map((item, i) =>
                      i === index ? { ...item, from: Math.max(0, Number(e.target.value) || 0) } : item
                    );
                    void api.saveEdit(project.id, shot.id, { clips: next, fade: shot.edit?.fade || 0 }).then(onRefresh).catch(toastError);
                  }}
                />
                <span className="label">–</span>
                <input
                  className="inp num"
                  type="number"
                  min={0}
                  step={0.1}
                  value={clip.to}
                  title="到第几秒结束"
                  onChange={(e) => {
                    const next = editClips.map((item, i) =>
                      i === index ? { ...item, to: Math.max(0.2, Number(e.target.value) || 0.2) } : item
                    );
                    void api.saveEdit(project.id, shot.id, { clips: next, fade: shot.edit?.fade || 0 }).then(onRefresh).catch(toastError);
                  }}
                />
                <span className="label">s · {Math.max(0, clip.to - clip.from).toFixed(1)}s</span>
                <button
                  className="btn ghost sm"
                  disabled={index === 0}
                  title="往前挪"
                  onClick={() => {
                    const next = [...editClips];
                    [next[index - 1], next[index]] = [next[index], next[index - 1]];
                    void api.saveEdit(project.id, shot.id, { clips: next, fade: shot.edit?.fade || 0 }).then(onRefresh).catch(toastError);
                  }}
                >
                  ↑
                </button>
                <button
                  className="btn ghost sm"
                  disabled={index === editClips.length - 1}
                  title="往后挪"
                  onClick={() => {
                    const next = [...editClips];
                    [next[index + 1], next[index]] = [next[index], next[index + 1]];
                    void api.saveEdit(project.id, shot.id, { clips: next, fade: shot.edit?.fade || 0 }).then(onRefresh).catch(toastError);
                  }}
                >
                  ↓
                </button>
                <button
                  className="btn ghost sm"
                  title="从剪辑台删掉这一段"
                  onClick={() => {
                    const next = editClips.filter((_, i) => i !== index);
                    void api.saveEdit(project.id, shot.id, { clips: next, fade: shot.edit?.fade || 0 }).then(onRefresh).catch(toastError);
                  }}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}

        {!previewJob && !finalJob && !previewVersions.length && shot.final?.rel && (
          <div className="frame" style={{ aspectRatio: aspect.replace(":", " / ") }}>
            <video
              key={shot.final.rel}
              src={mediaUrl(project.id, shot.final.rel)}
              controls
              autoPlay
              loop
              muted
              playsInline
              poster={posterSrc || undefined}
            />
          </div>
        )}

        {!previewJob && !finalJob && !previewVersions.length && !shot.final?.rel && (
          <div className="frame" style={{ aspectRatio: aspect.replace(":", " / "), minWidth: 300 }}>
            {posterSrc ? (
              <img src={posterSrc} alt="3D 机位" />
            ) : (
              <div className="placeholder">
                <IconFilm size={24} />
                <div>这个镜头还没出片</div>
                <div style={{ fontSize: 11.5 }}>
                写提示词 → 一键预览（tela · H3 视频）
              </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 本镜素材：图片 + 音色，横排在预览下方，选中哪一镜就跟着换 */}
      <div className="stage-mats">
        <div className="stage-mats-head">
          <span className="label">本镜素材</span>
          <span className="mono">
            {stagePictures.map.size + stagePictures.missing.length + stageBodyOnly.length} 图 · {stageAudios.length} 音
          </span>
          <button
            className="btn ghost sm"
            onClick={() => {
              setMatTab("pic");
              setMatPick(true);
            }}
            title="从资产库挑一张图，或从电脑导入新图加进这一镜"
          >
            <IconPlus size={12} /> 加图
          </button>
          <button
            className="btn ghost sm"
            onClick={() => {
              setMatTab("audio");
              setMatPick(true);
            }}
            title="从资产库里挑一个角色的音色参考加进这一镜（补 <Audio N> 声明）"
          >
            <IconPlus size={12} /> 加音
          </button>
          <div className="spacer" />
          <span className="label" style={{ color: "var(--faint)" }}>
            拖卡片到右侧分镜词 → 光标处插 &lt;Picture N&gt;；× 只从这一镜摘掉，不删资产
          </span>
        </div>
        <div className="stage-mats-row">
          {[...stagePictures.map.entries()].map(([assetId, no]) => {
            const asset = stageAssets.find((a) => a.id === assetId);
            const v = stagePictureOf(assetId);
            return (
              <figure
                className="sm-card"
                key={`pic-${assetId}`}
                title={`${asset?.name || "未知素材"}${asset?.desc ? `：${asset.desc}` : ""}（拖进分镜词 = <Picture ${no}>）`}
                draggable={Boolean(asset)}
                onDragStart={(e) => {
                  if (!asset) return;
                  e.dataTransfer.setData(ASSET_DND, asset.id);
                  e.dataTransfer.effectAllowed = "copy";
                }}
              >
                <div className="sm-img">
                  {v?.url ? <img src={v.url} alt={asset?.name || ""} loading="lazy" /> : <div className="ff-empty">无图</div>}
                  {asset ? (
                    <button className="sm-del" title="从这一镜摘掉（清单条目 + <Picture N> + @名字，不删资产）" onClick={() => matOps.current.remove(asset)}>
                      ×
                    </button>
                  ) : null}
                </div>
                <figcaption>
                  <span>{asset?.name || "未知素材"}</span>
                  <span className="mono">图{no}</span>
                </figcaption>
              </figure>
            );
          })}
          {stagePictures.missing.map((m) => (
            <figure
              className="sm-card missing"
              key={`miss-${m.no}`}
              title={`参考图清单里写了 ${m.file}，但资产库里没有对应资产：去资产库按文件名导入`}
            >
              <div className="sm-img">
                <div className="ff-empty">没导入</div>
              </div>
              <figcaption>
                <span>{m.file.replace(/\.[a-z0-9]{2,4}$/i, "")}</span>
                <span className="mono">图{m.no} · 缺</span>
              </figcaption>
            </figure>
          ))}
          {stageBodyOnly.map((no) => (
            <figure
              className="sm-card missing"
              key={`bodyonly-${no}`}
              title={`分镜词正文用了 <Picture ${no}>，但参考图清单里没有「图${no}=文件名」，这张参考图对不上素材：在清单里补一条`}
            >
              <div className="sm-img">
                <div className="ff-empty">未入清单</div>
              </div>
              <figcaption>
                <span>正文引用了图{no}</span>
                <span className="mono">图{no} · 未绑定</span>
              </figcaption>
            </figure>
          ))}
          {stageAudios.map((slot) => (
            <div className="sm-sound" key={`snd-${slot.seat}`}>
              {slot.asset ? (
                <button
                  className="sm-del"
                  title="从这一镜摘掉这条音色参考（<Audio N> 声明），不删资产"
                  onClick={() => matOps.current.removeAudio(slot.asset as Asset)}
                >
                  ×
                </button>
              ) : null}
              <div className="sm-sound-meta">
                <span className="mono">A{slot.seat}</span>
                <span>{slot.name}</span>
                {slot.mode === "reference" ? (
                  <span className="tag ok">{slot.seconds ? `${slot.seconds.toFixed(1)}s` : "克隆"}</span>
                ) : (
                  <span className="tag warn">没参考音</span>
                )}
              </div>
              {slot.url ? (
                <audio controls preload="none" src={slot.url} />
              ) : (
                <div className="sm-sound-miss">
                  {slot.asset ? "这个角色还没绑参考音：去资产库传一段录音" : "资产库里没有这个角色"}
                </div>
              )}
            </div>
          ))}
          {!stagePictures.map.size && !stagePictures.missing.length && !stageBodyOnly.length && !stageAudios.length && (
            <div className="sm-empty">这一镜还没用到素材。点上面「加图」挑一张，或者把卡片拖进右侧分镜词。</div>
          )}
        </div>
      </div>

      <div className="stage-foot">
        <button className="btn" title="把右侧提示词立刻存进这一镜" onClick={() => void savePrompt()}>
          保存分镜提示词
        </button>
        <button className="btn primary" onClick={() => void runPreview()} disabled={busy || !!previewJob}>
          <IconPlay size={13} /> {previewJob ? "预览中…" : "一键预览"}
        </button>
        <button className="btn" onClick={onGoDirector}>
          <IconCamera size={14} /> 去 3D 台调整
        </button>
        <button
          className="btn"
          onClick={() => void grabBackground()}
          disabled={!videoSrc || bgBusy}
          title="把画面上当前这一帧存下来，进 3D 台时当背景板"
        >
          <IconLayers size={13} /> {bgBusy ? "抽帧中…" : "抽这一帧当 3D 背景"}
        </button>
        <button className="btn" onClick={onGoStudio}>
          去生产台
        </button>
        <select
          className="input"
          style={{ width: "auto" }}
          value={upEngine}
          onChange={(e) => setUpEngine(e.target.value === "refvsr" ? "refvsr" : "relayvsr")}
          disabled={upBusy || !!upscaleJob}
          title="RefVSR：TaoMate 的 2 步 2K 超分，靠潜变量放大器抬分辨率，只到两倍、比 SeedVR2 快；RelayVSR：通用 2×"
        >
          <option value="relayvsr">RelayVSR 2×</option>
          <option value="refvsr">RefVSR 2K</option>
        </select>
        <button
          className="btn"
          onClick={() => void runUpscale()}
          disabled={!videoSrc || upBusy || !!upscaleJob}
          title={
            upEngine === "refvsr"
              ? "TaoMate-RefVSR：最好在 480p 左右的草稿上跑，出 2 步 2K（需要 Ref2VA 基座，会自动停掉 daemon 让显存）"
              : "把这条片子拉到 RelayVSR 做成 2 倍分辨率（检查完再交付）"
          }
        >
          <IconSpark size={13} /> {upscaleJob ? "超分中…" : upEngine === "refvsr" ? "2K 超分" : "2× 超分"}
        </button>
        <button
          className="btn"
          onClick={() => setFacePick(true)}
          disabled={!videoSrc || faceBusy || !!faceswapJob}
          title="换脸：圈出这一镜里的人脸，按选定的脸模重绘后再羽化贴回；背景、运镜、原音轨都不动（tela FaceFix）"
        >
          <IconLayers size={13} /> {faceswapJob ? "换脸中…" : "换脸"}
        </button>
        <button
          className="btn ghost"
          onClick={() => {
            const target = shot.final?.rel || shot.upscale?.rel || shot.preview?.rel || "";
            void api
              .reveal(project.id, target ? target.split("/").slice(0, -1).join("/") : "")
              .then(() => toast("已打开这一镜的文件夹"))
              .catch(toastError);
          }}
          title="在资源管理器里打开这一镜的文件夹（预览、成品、尾帧、机位截图都在里面）"
        >
          <IconFolder size={13} /> 文件夹
        </button>
        <div className="spacer" />
        {shot.background && <span className="meta-chip mono">背景板 {shot.background.at.toFixed(1)}s</span>}
        <span className="meta-chip mono">{shot.preview?.at ? `预览 ${new Date(shot.preview.at).toLocaleTimeString("zh-CN")}` : "无预览"}</span>
        <span className="meta-chip mono">{shot.final?.at ? "已有成品" : "无成品"}</span>
        {shot.upscale?.rel ? (
          <a
            className="meta-chip mono"
            href={mediaUrl(project.id, shot.upscale.rel)}
            target="_blank"
            rel="noreferrer"
            title="打开超分后的片子（新窗口）"
          >
            超分 {shot.upscale.width || "?"}×{shot.upscale.height || "?"}
          </a>
        ) : null}
        {shot.faceswap?.rel ? (
          <a
            className="meta-chip mono"
            href={mediaUrl(project.id, shot.faceswap.rel)}
            target="_blank"
            rel="noreferrer"
            title="打开换脸后的片子（新窗口）· 背景与音轨沿用源片，只重绘了人脸区"
          >
            换脸 {shot.faceswap.width || "?"}×{shot.faceswap.height || "?"}
          </a>
        ) : null}
        {shot.from3d && <span className="tag accent">3D 场号已存</span>}
        {shot.useEnglish && shot.promptEn ? <span className="tag ok" title="预览/生产投给模型的是英文版">用英文版</span> : null}
      </div>

      {facePick && (
        <div className="overlay" onClick={() => !faceBusy && setFacePick(false)}>
          <div className="modal wide" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>换脸 · 选脸模</h3>
              <input
                className="input"
                style={{ width: 180, height: 28 }}
                placeholder="搜角色名"
                value={faceQuery}
                onChange={(e) => setFaceQuery(e.target.value)}
              />
              <div className="spacer" />
              <button className="btn ghost sm" onClick={() => setFacePick(false)}>
                关闭
              </button>
            </div>
            <div className="modal-body">
              <p className="dialog-hint">
                挑一张脸 → 这一镜里的人会换成它：整段先圈出人脸区，再由 tela 按这张脸重绘、羽化贴回。
                原片的背景、运镜、光影和音轨都不动，眼镜、帽子这类遮挡也会跟着保留。
              </p>
              <div className="mat-pick-grid">
                {faceChoices.map(({ asset, variant, rel }) => (
                  <button
                    key={`${asset.id}-${variant.id}`}
                    className={`mat-pick${faceTarget === rel ? " on" : ""}`}
                    disabled={faceBusy}
                    title={`${asset.name}${variant.label ? ` · ${variant.label}` : ""}`}
                    onClick={() => setFaceTarget(rel)}
                  >
                    <span className="mp-img">
                      <img src={variant.url} alt="" loading="lazy" />
                    </span>
                    <span className="mp-name">{asset.name}</span>
                    <span className="mono">{faceTarget === rel ? "✓ 已选" : variant.label || "变体"}</span>
                  </button>
                ))}
                {!faceChoices.length && <div className="sm-empty">资产库里还没有带图的脸模：先去资产库给角色出一张图。</div>}
              </div>
              <div className="row" style={{ gap: 12, marginTop: 14, alignItems: "center" }}>
                <span className="mono">重绘强度 {faceDenoise.toFixed(2)}</span>
                <input
                  type="range"
                  min={0.6}
                  max={1}
                  step={0.05}
                  value={faceDenoise}
                  onChange={(e) => setFaceDenoise(Number(e.target.value))}
                  style={{ flex: 1, maxWidth: 260 }}
                />
                <span className="dialog-hint" style={{ margin: 0 }}>
                  0.95 才真正换得过去；0.8 以下只会轻微改脸，更像修容
                </span>
              </div>
            </div>
            <div className="modal-foot">
              <button className="btn ghost" disabled={faceBusy} onClick={() => setFacePick(false)}>
                取消
              </button>
              <button className="btn primary" disabled={!faceTarget || faceBusy || !!faceswapJob} onClick={() => void runFaceswap()}>
                {faceBusy ? "排队中…" : faceswapJob ? "换脸中…" : "开始换脸"}
              </button>
            </div>
          </div>
        </div>
      )}

      {matPick && (
        <div className="overlay" onClick={() => !matBusy && setMatPick(false)}>
          <div className="modal wide" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>{matTab === "audio" ? "加音色参考进这一镜" : "加图进这一镜"}</h3>
              <div className="mat-tabs">
                <button className={`btn sm ${matTab === "pic" ? "primary" : "ghost"}`} onClick={() => setMatTab("pic")}>
                  图
                </button>
                <button className={`btn sm ${matTab === "audio" ? "primary" : "ghost"}`} onClick={() => setMatTab("audio")}>
                  音
                </button>
              </div>
              <input
                className="input"
                style={{ width: 180, height: 28 }}
                placeholder="搜素材名"
                value={matQuery}
                onChange={(e) => setMatQuery(e.target.value)}
              />
              <div className="spacer" />
              {matTab === "pic" && (
                <button className="btn ghost sm" disabled={matBusy} onClick={() => matInput.current?.click()}>
                  {matBusy ? "导入中…" : "从电脑导入"}
                </button>
              )}
              <button className="btn ghost sm" onClick={() => setMatPick(false)}>
                关闭
              </button>
            </div>
            <div className="modal-body">
              <input
                ref={matInput}
                type="file"
                accept="image/*"
                multiple
                hidden
                onChange={(e) => void importMaterials(e.target.files)}
              />
              <p className="dialog-hint">
                {matTab === "audio"
                  ? "点一张就把这个角色的音色参考加进本镜：主体定义里补一行「<Audio N> 是 X 的音色参考」；再点一次取消。右侧分镜词会立刻跟着变。"
                  : "点一张就加进本镜：参考图清单补一条「图N=文件名」，正文插一个 <Picture N>；再点一次同一张就取消。有多个变体的素材可点下方缩略图选本镜用哪一张。右侧分镜词会立刻跟着变。"}
              </p>
              {matTab === "audio" ? (
                <div className="mat-pick-grid">
                  {shownAudios.map((a) => {
                    const v = stagePictureOf(a.id);
                    const seat = stageAudios.find((s) => s.asset?.id === a.id)?.seat;
                    return (
                      <button
                        key={a.id}
                        className={`mat-pick${seat ? " on" : ""}`}
                        disabled={matBusy}
                        title={seat ? `${a.name}：再点一次取消这条音色参考` : `${a.name}：${voiceLabel(a)}`}
                        onClick={() => (seat ? matOps.current.removeAudio(a) : matOps.current.addAudio(a))}
                      >
                        <span className="mp-img">{v?.url ? <img src={v.url} alt="" loading="lazy" /> : <span className="ff-empty">无图</span>}</span>
                        <span className="mp-name">{a.name}</span>
                        <span className="mono">{seat ? `✓ 已选 A${seat}` : voiceLabel(a)}</span>
                      </button>
                    );
                  })}
                  {!shownAudios.length && <div className="sm-empty">资产库里还没有角色：先去资产库建角色、绑一段样音。</div>}
                </div>
              ) : (
              <div className="mat-pick-grid">
                {shownAssets.map((a) => {
                  const v = stagePictureOf(a.id);
                  const no = stagePictures.map.get(a.id);
                  const variants = a.variants.filter((x) => x.url);
                  const chosen = shot.pictureVariants?.[a.id] || a.cover || variants[0]?.id || "";
                  return (
                    <div key={a.id} className="mat-pick-wrap">
                      <button
                        className={`mat-pick${no ? " on" : ""}`}
                        disabled={matBusy}
                        title={no ? `${a.name}：再点一次从本镜取消` : `${a.name}${a.desc ? `：${a.desc}` : ""}`}
                        onClick={() => (no ? matOps.current.remove(a) : matOps.current.add(a))}
                      >
                        <span className="mp-img">{v?.url ? <img src={v.url} alt="" loading="lazy" /> : <span className="ff-empty">无图</span>}</span>
                        <span className="mp-name">{a.name}</span>
                        <span className="mono">{no ? `✓ 已选 图${no}` : "未选"}</span>
                      </button>
                      {variants.length > 1 && (
                        <div className="mat-vars">
                          {variants.map((x) => (
                            <button
                              key={x.id}
                              type="button"
                              className={`mat-var${chosen === x.id ? " on" : ""}`}
                              disabled={matBusy}
                              title={`用这张：${x.label || "变体"}`}
                              onClick={() => matOps.current.add(a, x.id)}
                            >
                              <img src={x.url} alt="" loading="lazy" />
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
                {!shownAssets.length && <div className="sm-empty">资产库里还没有能当参考图的素材：点右上「从电脑导入」。</div>}
              </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ---- 提示词六面框架（按 H3 官方提示词指南的六段结构） ---- */
const FIELD_KEYS = [
  "subject_definitions",
  "summary",
  "retention_analysis",
  "detailed_description",
  "overall_soundscape",
  "non_diegetic_music"
] as const;
type FieldKey = (typeof FIELD_KEYS)[number];
/** 这两段官方写法是单行「key: 内容」，其余四段是「key:」换行接正文 */
const INLINE_KEYS: ReadonlySet<FieldKey> = new Set<FieldKey>(["overall_soundscape", "non_diegetic_music"]);
const FIELD_META: Record<FieldKey, { label: string; hint: string; ph: string }> = {
  subject_definitions: {
    label: "主体定义",
    hint: "逐个主体写「<场景名/角色名> 是 <Picture N> 中的主体，…」。有参考图时禁止复述外貌服装，只写身份与当下状态；有配音的再加「<Audio N> 是 <角色名> 的音色参考，性别/年龄感/音色/语速」。",
    ph: "<场景名> 是 <Picture 1> 中的主体，清晨浓雾、灰青色江面、挖泥船停于江心。\n老阎 是 <Picture 2> 中的主体，58岁法医、蹲姿、戴胶手套。\n<Audio 1> 是 老阎 的音色参考，男、低沉厚实、中老年音、句尾带叹。"
  },
  summary: {
    label: "一句话概要",
    hint: "以 [reference generation + audio reference] 开头，一句话概括本段全部镜头的动作链。",
    ph: "[reference generation + audio reference] 林澈蹼泥走向骨架，老阎手电初检报出性别年龄，两人对话确认死亡年限。"
  },
  retention_analysis: {
    label: "保留分析",
    hint: "逐个主体写「<主体名> (出现在 [Shot N], …): fully_preserved - 哪些视觉要素全程锁定」；音频行写「<Audio N>: reference - 只取音色与情绪，不复制原声」。",
    ph: "<场景名> (出现在 [Shot 1], [Shot 3]): fully_preserved - 雾、封锁带、滩涂光线一致。\n<Audio 1>: reference - 只用其厚实音色，不复制原声。"
  },
  detailed_description: {
    label: "详细描述",
    hint: "先写「目标视频为<风格>，<氛围>，<本段光线基调>。声音约束：谁说话、谁无台词。」再逐镜「[Shot N]（景别·机位/运动，起-止秒）：动作…；台词写成 用 <Audio N> 情绪说：<角色名>，<d>[中文] 台词原文</d>」；末镜结尾保持 1 秒静止供截尾帧。",
    ph: "目标视频为电影感3D写实都市剧（UE5、8K、电影级调色），悬疑黑色电影氛围，雾中冷藏调。声音约束：林澈与老阎说话。\n[Shot 1]（全景·跟拍，0-4秒）：林澈弯腰钻过封锁带，雨靴一步一拔走向骨架。\n[Shot 2]（切·中近景，4-9秒）：老阎蹲在骨架旁，手电扫过骨面，用 <Audio 1> 低沉厚实说：<d>[中文] 女性，骨盆窄。</d> 结尾保持1秒静止供截尾帧。"
  },
  overall_soundscape: {
    label: "环境声场",
    hint: "1-4 句：环境音 + 动作音 + 非语言人声；不含台词与配乐。",
    ph: "滩涂泥水声、手电开关、江鸥远鸣、雨落泥面。"
  },
  non_diegetic_music: {
    label: "非画内音乐",
    hint: "1-3 句：观众可闻、剧中人不可闻的配乐；无则写 N/A。",
    ph: "N/A"
  }
};

type FieldsDraft = Record<FieldKey, string> & { preamble: string };
const EMPTY_FIELDS: FieldsDraft = {
  preamble: "",
  subject_definitions: "",
  summary: "",
  retention_analysis: "",
  detailed_description: "",
  overall_soundscape: "",
  non_diegetic_music: ""
};

const SECTION_RE = new RegExp(
  `(^|\\n)(${FIELD_KEYS.join("|")})\\s*[:：]\\s*`,
  "g"
);

/** 把一整段官方格式提示词按六段拆开（段头/参考图清单落到 preamble）；认不出两段以上返回 null */
function parseSix(text: string): FieldsDraft | null {
  const t = String(text || "");
  const hits = [...t.matchAll(SECTION_RE)];
  if (hits.length < 2) return null;
  const next: FieldsDraft = { ...EMPTY_FIELDS };
  next.preamble = t.slice(0, hits[0].index! + hits[0][1].length).trim();
  hits.forEach((h, i) => {
    const start = h.index! + h[0].length;
    const end = i + 1 < hits.length ? hits[i + 1].index! : t.length;
    next[h[2] as FieldKey] = t.slice(start, end).trim();
  });
  return next;
}

type EditKey = FieldKey | "preamble" | "free";

/**
 * 提示词里「参考图清单：图1=xxx.png」的原文位置：正常在六段的段头里；
 * 清单落在正文段里、或者这镜压根不是六段格式时，段头里找不到就往全文找那几行。
 * 只认段头会让预览下方的素材条一张都不显示（正文明明引用了 <Picture N>）。
 */
function pictureListText(text: string): string {
  const src = String(text || "");
  const preamble = parseSix(src)?.preamble || "";
  if (preamble.includes("参考图清单")) return preamble;
  const lines = src.split("\n").filter((l) => l.includes("参考图清单"));
  return lines.length ? lines.join("\n") : preamble;
}

/** 段头里的「参考图清单：图1=xxx.png；图2=yyy.png」拆成 [{no,file}] */
function parsePictureList(preamble: string): { no: number; file: string }[] {
  const out: { no: number; file: string }[] = [];
  const re = /图\s*(\d+)\s*[=＝:：]\s*([^\s；;，,、。]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(preamble || ""))) {
    const no = Number(m[1]);
    if (Number.isFinite(no) && no > 0) out.push({ no, file: m[2] });
  }
  return out;
}

/**
 * 文件名和资产名做归一化对比：去掉 S02_/C10_/P03_ 这类编号前缀、扩展名、
 * 下划线/连字符/空格/括号，剩下的字用来比对。
 */
function normName(text: string): string {
  return String(text || "")
    .replace(/\.[a-z0-9]{2,4}$/i, "")
    .replace(/^[A-Za-z]{1,3}\d{1,3}[_\-—]?/, "")
    .replace(/[（）()\-_—·、,，。/\s]/g, "")
    .trim();
}

/**
 * 清单里写的文件名：资产名常带空格（CHR-02-A2 外星人3/4定妆），直接写进「图N=…」
 * 会被空格截断（解析按空白收尾），回读就映到别的资产上。按既有命名习惯换成下划线。
 */
function assetFile(asset: Asset): string {
  return String(asset.name || asset.id)
    .replace(/[\s/\\]+/g, "_")
    .replace(/[；;，,、。：:]+/g, "_")
    .replace(/_+/g, "_")
    .trim();
}

/** 词序可能反了（老式录音机与无标签磁带 ↔ 无标签磁带与旧录音机），拆词比交集 */
function tokensOf(text: string): string[] {
  return normName(text)
    .split(/与|和|的/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
}

function matchScore(fileName: string, assetName: string): number {
  const f = normName(fileName);
  const a = normName(assetName);
  if (!f || !a) return 0;
  if (f === a) return 100;
  if (f.includes(a) || a.includes(f)) return 60 + Math.min(a.length, 6);
  const ft = tokensOf(fileName);
  const at = tokensOf(assetName);
  const shared = ft.filter((t) => at.some((x) => x.includes(t) || t.includes(x)));
  if (shared.length >= 2) return 30 + shared.join("").length;
  return 0;
}

/** 资产 → 参考图编号；对不上的文件名单独列出来，界面上要显式标「资产库没有」 */
function assetPictureMap(
  preamble: string,
  assets: Asset[]
): { map: Map<string, number>; missing: { no: number; file: string }[] } {
  const map = new Map<string, number>();
  const missing: { no: number; file: string }[] = [];
  for (const item of parsePictureList(preamble)) {
    let best: { id: string; score: number } | null = null;
    for (const a of assets) {
      if (!a.name || map.has(a.id)) continue;
      const score = matchScore(item.file, a.name);
      if (score > 0 && (!best || score > best.score)) best = { id: a.id, score };
    }
    if (best) map.set(best.id, item.no);
    else missing.push(item);
  }
  return { map, missing };
}

/**
 * 本镜的参考图映射：先认提示词里的「参考图清单」，再并上出词时钉死的 refPlan
 * （AI 出词生成的词常常不带清单，只用正文描述）；两处都没有时按正文里点名的
 * 资产兜底（长名优先、最多 5 张，和服务端出片时按名字认图一致）。
 */
function linkedPictureMap(
  text: string,
  shot: { refPlan?: { no: number; assetId: string }[] },
  assets: Asset[]
): { map: Map<string, number>; missing: { no: number; file: string }[] } {
  const index = assetPictureMap(pictureListText(text), assets);
  const plan = Array.isArray(shot.refPlan) ? shot.refPlan : [];
  for (const item of plan) {
    const asset = assets.find((a) => a.id === item.assetId);
    if (!asset || index.map.has(asset.id)) continue;
    const no = Number(item.no);
    if (Number.isFinite(no) && no > 0) index.map.set(asset.id, no);
  }
  // 清单 / refPlan 没覆盖到的 <Picture N>：按紧跟其后的名字认回来
  // （旧提示词没有清单，或者加新图时只补了一条新清单，其余图的编号还在正文里）
  const takenAssets = new Set(index.map.keys());
  const takenNos = new Set(index.map.values());
  for (const line of String(text || "").split(/\r?\n/)) {
    const hits = [...line.matchAll(/<Picture\s*(\d+)>/g)];
    for (let i = 0; i < hits.length; i++) {
      const no = Number(hits[i][1]);
      if (!no || takenNos.has(no)) continue;
      const start = (hits[i].index || 0) + hits[i][0].length;
      const end = i + 1 < hits.length ? hits[i + 1].index! : line.length;
      const tail = line.slice(start, end);
      const best = assets
        .filter((a) => {
          const name = String(a.name || "").trim();
          return (
            name.length >= 2 &&
            !/^(image|img|figure|picture|photo)$/i.test(name) &&
            !takenAssets.has(a.id) &&
            tail.includes(name)
          );
        })
        .sort((a, b) => String(b.name).length - String(a.name).length)[0];
      if (best) {
        index.map.set(best.id, no);
        takenAssets.add(best.id);
        takenNos.add(no);
      }
    }
  }
  if (index.map.size) return index;
  const listed = parsePictureList(text);
  let next = (listed.length ? Math.max(...listed.map((i) => i.no)) : 0) + 1;
  let rest = String(text || "");
  const sorted = [...assets]
    .filter((a) => {
      const name = String(a.name || "").trim();
      const hasImage = (a.variants || []).some((v) => v && (v.url || v.file));
      return hasImage && name.length >= 2 && !/^(image|img|figure|picture|photo)$/i.test(name);
    })
    .sort((a, b) => String(b.name).length - String(a.name).length);
  for (const asset of sorted) {
    const name = String(asset.name || "").trim();
    if (!rest.includes(name)) continue;
    index.map.set(asset.id, next++);
    rest = rest.split(name).join("　");
    if (index.map.size >= 5) break;
  }
  return index;
}

/** 往段头的参考图清单里补一条；没有清单行就在段头下面新起一行 */
function ensurePictureInPreamble(preamble: string, no: number, name: string): string {
  const line = `图${no}=${name}.png`;
  const text = preamble || "";
  const lines = text.split("\n");
  const idx = lines.findIndex((l) => l.includes("参考图清单"));
  if (idx >= 0) {
    const l = lines[idx].replace(/[。.]\s*$/, "");
    lines[idx] = /[；;]\s*$/.test(l) ? `${l}${line}。` : `${l}；${line}。`;
    return lines.join("\n");
  }
  return text ? `${text}\n参考图清单：${line}。` : `参考图清单：${line}。`;
}

/** 自由文本里同样补清单（找「参考图清单」那一行，没有就插在段头行之后）；英文清单沿用 <Picture N>= 写法 */
function ensurePictureInText(text: string, no: number, name: string): string {
  const lines = (text || "").split("\n");
  const idx = lines.findIndex((l) => l.includes("参考图清单"));
  const line = idx >= 0 && /<Picture\s*\d+>/.test(lines[idx]) ? `<Picture ${no}>=${name}.png` : `图${no}=${name}.png`;
  if (idx >= 0) {
    // 这一号已经占着了就别再补一条，否则同一号对应两个文件名，回读会串到别的资产
    if (new RegExp(`(?:图|<Picture)\\s*${no}\\s*[=＝:：]`).test(lines[idx])) return text;
    const l = lines[idx].replace(/[。.]\s*$/, "");
    lines[idx] = /[；;]\s*$/.test(l) ? `${l}${line}。` : `${l}；${line}。`;
    return lines.join("\n");
  }
  const head = lines.findIndex((l) => l.trim().startsWith("【"));
  lines.splice(head >= 0 ? head + 1 : 0, 0, `参考图清单：${line}。`);
  return lines.join("\n");
}

/** 把若干参考图条目一次补进「参考图清单」行（按编号去重；没有清单行就新起一行） */
function ensurePicturesInText(text: string, entries: { no: number; file: string }[]): string {
  const lines = (text || "").split("\n");
  const idx = lines.findIndex((l) => l.includes("参考图清单"));
  const enStyle = idx >= 0 && /<Picture\s*\d+>/.test(lines[idx]);
  const fmt = (e: { no: number; file: string }) => (enStyle ? `<Picture ${e.no}>=${e.file}.png` : `图${e.no}=${e.file}.png`);
  const have = idx >= 0 ? lines[idx] : "";
  const seen = new Set<number>();
  for (const m of have.matchAll(/(?:图|<Picture)\s*(\d+)\s*>?\s*[=＝:：]/g)) seen.add(Number(m[1]));
  const items = entries
    .filter((e) => Number.isFinite(e.no) && e.no > 0 && e.file && !seen.has(e.no))
    .sort((a, b) => a.no - b.no)
    .map(fmt);
  if (!items.length) return text;
  if (idx >= 0) {
    const l = lines[idx].replace(/[。.]\s*$/, "");
    lines[idx] = /[；;]\s*$/.test(l) ? `${l}${items.join("；")}。` : `${l}；${items.join("；")}。`;
    return lines.join("\n");
  }
  const head = lines.findIndex((l) => l.trim().startsWith("【"));
  lines.splice(head >= 0 ? head + 1 : 0, 0, `参考图清单：${items.join("；")}。`);
  return lines.join("\n");
}

/** 正文（不含参考图清单那一行）里是否已经引用了这个 <Picture N> */
function bodyUsesPicture(text: string, no: number): boolean {
  const token = new RegExp(`<Picture\\s*${no}>\\s*(?![=＝:])`);
  return (text || "")
    .split("\n")
    .filter((l) => !l.includes("参考图清单"))
    .some((l) => token.test(l));
}

/** 英文本子里的参考图编号：清单里已经点到这个资产的号，或接在最大号后面 */
function enPictureNo(enText: string, name: string): number {
  const items = parsePictureList(enText);
  let best = 0;
  let bestScore = 0;
  for (const item of items) {
    const score = matchScore(item.file, name);
    if (score > bestScore) {
      bestScore = score;
      best = item.no;
    }
  }
  if (best) return best;
  return (items.length ? Math.max(...items.map((i) => i.no)) : 0) + 1;
}

/** 从正文里去掉一个参考图：清单里的「图N=…」条目 + 所有 <Picture N> + @名字 */
function dropPictureFromText(text: string, no: number, name: string): string {
  let out = text || "";
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // 只吃掉后面的那一个分隔符：两头都吃会把前后两条清单粘成一条，图号就丢了
  out = out.replace(new RegExp(`图\\s*${no}\\s*[=＝:：][^；;。，,、\\n]*[；;。，,、]?`, "g"), "");
  out = out.replace(new RegExp(`<Picture\\s*${no}>\\s*[=＝:：][^；;。，,、\\n]*[；;。，,、]?`, "g"), "");
  out = out.replace(new RegExp(`\\s*<Picture\\s*${no}>`, "g"), "");
  out = out.replace(new RegExp(`\\s*@${esc}(?![\\w-])`, "g"), "");
  // 清单分隔符清理：连续分号、行尾悬空分号
  out = out.replace(/[；;，,、]{2,}/g, "；").replace(/[；;，,、]\s*(\n|$)/g, "$1");
  return out;
}

/**
 * 把某一路音色参考从提示词里摘干净：整行就是这条声明（subject_definitions 的「<Audio 1> 是 X 的音色参考…」、
 * retention_analysis 的「<Audio 1>: reference - …」、清单里的「音频参考=<Audio 1>」）就整行删，
 * 夹在正文句子中间的就只删 token，免得把整句描述一起带走。
 */
function dropAudioFromText(text: string, seat: number): string {
  const token = new RegExp(`<Audio\\s*${seat}\\s*>`, "gi");
  const startsWith = new RegExp(`^\\s*<Audio\\s*${seat}\\s*>`, "i");
  const out: string[] = [];
  for (const line of String(text || "").split("\n")) {
    if (!new RegExp(`<Audio\\s*${seat}\\s*>`, "i").test(line)) {
      out.push(line);
      continue;
    }
    if (startsWith.test(line.trim().replace(/^[-*]\s*/, ""))) continue;
    const cleaned = line
      .replace(token, "")
      .replace(/(?:音频参考|audio\s*reference)\s*[=＝]\s*(?=[；;。\n]|$)/gi, "")
      .replace(/[ \t]{2,}/g, " ")
      .replace(/([，,、；;])\s*([。.])/g, "$2")
      .trim();
    if (cleaned) out.push(cleaned);
  }
  return out.join("\n");
}

/** 这镜下一个可用的音色座位号：已有的 <Audio N> 取最大号 +1 */
function nextAudioSeat(text: string): number {
  let max = 0;
  for (const hit of String(text || "").matchAll(/<Audio\s*(\d+)>/g)) {
    max = Math.max(max, Number(hit[1]));
  }
  return max + 1;
}

const VOICE_AGE_ZH: Record<string, string> = {
  child: "儿童",
  teenager: "少年",
  young_adult: "青年",
  adult: "成年",
  middle_age: "中年",
  elder: "老年"
};

/** 用资产里存的音色描述拼一句「<Audio N> 是 XX 的音色参考，…」 */
function audioLineZh(seat: number, asset: Asset): string {
  const voice = asset.voice || {};
  const bits = [
    voice.gender === "male" ? "男" : voice.gender === "female" ? "女" : "",
    VOICE_AGE_ZH[voice.age || ""] || ""
  ].filter(Boolean);
  const desc = String(voice.desc || "").trim() || bits.join("、") || "音色按参考样音克隆";
  return `<Audio ${seat}> 是 ${asset.name} 的音色参考，${desc}。`;
}

function audioLineEn(seat: number, asset: Asset): string {
  const voice = asset.voice || {};
  const bits = [voice.gender || "", voice.age || ""].filter(Boolean).join(", ");
  const desc = String(voice.desc || "").trim() || bits || "clone the timbre from the reference clip";
  return `<Audio ${seat}> is the voice reference of ${asset.name}: ${desc}; use this timbre only and do not copy the original audio.`;
}

/** 往指定小节末尾追加一行；小节不存在就补在正文末尾 */
function appendToSection(text: string, key: string, line: string): string {
  const t = String(text || "");
  SECTION_RE.lastIndex = 0;
  const hits = [...t.matchAll(SECTION_RE)];
  const i = hits.findIndex((h) => h[2] === key);
  if (i < 0) return `${t.replace(/\s+$/, "")}\n${line}`;
  const start = hits[i].index! + hits[i][0].length;
  const end = i + 1 < hits.length ? hits[i + 1].index! : t.length;
  const body = t.slice(start, end).replace(/\s+$/, "");
  return `${t.slice(0, start)}${body}\n${line}\n\n${t.slice(end).replace(/^\n+/, "")}`;
}

/** 本子里是否已经给这个角色写过 <Audio N> 声明 */
function audioDeclaredFor(text: string, name: string): boolean {
  const esc = String(name || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!esc) return false;
  return new RegExp(`<Audio\\s*\\d+>[^\\n]{0,60}${esc}`).test(String(text || ""));
}

/** 名字归一化：去掉 R01_ / C03- 这类编号前缀和括号、下划线、空格 */
function normVoiceName(value: string): string {
  return String(value || "")
    .replace(/\.[a-z0-9]{2,4}$/i, "")
    .replace(/^[A-Za-z]{1,3}\d{1,3}[彟_-]?/, "")
    .replace(/[（()）\-_—·、,，。\/\s]/g, "")
    .toLowerCase();
}

/** 图号 → 资产：从「参考图清单：图1=XXX.png；…」那行建表 */
function pictureAssetMap(text: string, assets: Asset[]): Map<number, Asset> {
  const out = new Map<number, Asset>();
  for (const hit of String(text || "").matchAll(/图\s*(\d+)\s*[=＝:：]\s*([^\s；;，,、。]+)/g)) {
    const no = Number(hit[1]);
    const file = normVoiceName(hit[2]);
    const asset = assets.find((a) => {
      const key = normVoiceName(a.name);
      return key && key.length >= 2 && (file.includes(key) || key.includes(file));
    });
    if (asset && !out.has(no)) out.set(no, asset);
  }
  return out;
}

/** <Subject N> → 资产：靠「<Subject N> 是 <Picture M> 中的…」把主体接到图上 */
function subjectAssetMap(text: string, pictures: Map<number, Asset>): Map<number, Asset> {
  const out = new Map<number, Asset>();
  const src = String(text || "");
  for (const hit of src.matchAll(/<Subject\s*(\d+)>[^\n]{0,40}?<Picture\s*(\d+)>/g)) {
    const subject = Number(hit[1]);
    const pic = Number(hit[2]);
    const asset = pictures.get(pic);
    if (asset && !out.has(subject)) out.set(subject, asset);
  }
  return out;
}
function assetOfAudioLine(line: string, assets: Asset[]): Asset | null {
  const norm = normVoiceName(line);
  const sorted = assets.filter((a) => a.type === "character").sort((a, b) => b.name.length - a.name.length);
  for (const asset of sorted) {
    const key = normVoiceName(asset.name);
    if (key && key.length >= 2 && norm.includes(key)) return asset;
  }
  return null;
}

type AudioSlot = {
  seat: number;
  name: string;
  asset: Asset | null;
  mode: "reference" | "described";
  url?: string;
  seconds?: number;
};

/**
 * 按提示词里的 <Audio N> 行列出这镜会加载哪些声音，以及是不是真克隆。
 * 不依赖固定写法：`<Audio 1>=林澈`、`<Audio 1> 是 林澈 的音色参考`、`<Audio 1>: reference - …`
 * 都能认；认不出人名时就在这一行里找资产名，再找不到就空着。
 */
function audioSlotsOf(text: string, assets: Asset[]): AudioSlot[] {
  // 同一个 <Audio N> 可能出现在多行（参考图清单的「音频参考=<Audio 1>」、subject_definitions 里的声明、
  // retention_analysis 里的「<Audio 1>: reference - …」），优先取真能对上角色的那行
  const pictures = pictureAssetMap(text, assets);
  const subjects = subjectAssetMap(text, pictures);
  const seatLine = new Map<number, { line: string; score: number; asset: Asset | null }>();
  for (const line of String(text || "").split(/\r?\n/)) {
    const isPreamble = /参考图清单|音频参考\s*=/.test(line);
    const tokens = [...line.matchAll(/<Audio\s*(\d+)>/g)];
    const multiSeat = tokens.length > 1;
    for (const hit of tokens) {
      const seat = Number(hit[1]);
      if (!seat) continue;
      // 一行里写多个座位时（「音色锚：<Audio 1>=主持人；<Audio 2>=外星人视察员」），
      // 只看本座位后面那一小截；拿整行去找资产，两个座位都会认成名字更长的那个角色。
      const frag = line.slice((hit.index ?? 0) + hit[0].length).split(/<Audio\s*\d+>/)[0];
      const subjectNo = Number((line.match(/<Subject\s*(\d+)>/) || [])[1] || 0);
      const subjectAsset = subjectNo ? subjects.get(subjectNo) || null : null;
      const asset = assetOfAudioLine(frag, assets) || (multiSeat ? null : assetOfAudioLine(line, assets)) || subjectAsset;
      const declares = /^\s*(?:=|＝|是|:|：|is\b)/i.test(frag);
      const score = (asset ? 3 : 0) + (declares ? 1 : 0) - (isPreamble ? 6 : 0);
      const prev = seatLine.get(seat);
      if (!prev || score > prev.score) seatLine.set(seat, { line, score, asset });
    }
  }
  const out: AudioSlot[] = [];
  for (const seat of [...seatLine.keys()].sort((a, b) => a - b)) {
    const picked = seatLine.get(seat) as { line: string; asset: Asset | null };
    const line = picked.line;
    const after = line.slice(line.search(new RegExp(`<Audio\\s*${seat}\\s*>`)) + String(seat).length + 8);
    const guessedRaw = (after.match(/(?:=|＝|是|:|：)\s*([^\s，,。；;、<>《》“”"']{1,24})/) || [])[1] || "";
    const guessed = /^(reference|is|the|voice|timbre|clone)$/i.test(guessedRaw) ? "" : guessedRaw;
    const asset = picked.asset || assets.find((a) => a.name === guessed) || null;
    const voice = asset?.voice || {};
    const sounds = asset?.sounds || [];
    const reference = String(voice.referenceFile || "");
    const sound = sounds.find((s) => s.id === voice.referenceSoundId) || null;
    out.push({
      seat,
      name: asset?.name || guessed || `第 ${seat} 路`,
      asset,
      mode: reference ? "reference" : "described",
      url: sound?.url,
      seconds: sound?.seconds || voice.referenceDuration
    });
  }
  return out;
}

/**
 * 可视化时间轴：每段是一块（宽度按时长），拖左右边缘裁切、拖块本身换顺序、点一下定位到该段起点。
 */
function ClipTimeline({
  project,
  shot,
  clips,
  save,
  onSeek,
  sourceSeconds,
  videoRef
}: {
  project: Project;
  shot: Shot;
  clips: ShotEditClip[];
  save: (clips: ShotEditClip[]) => Promise<void>;
  onSeek: (src: string, at: number) => void;
  sourceSeconds: (src: string) => number;
  videoRef: RefObject<HTMLVideoElement | null>;
}) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [live, setLive] = useState(clips);
  const liveRef = useRef(clips);
  liveRef.current = live;
  const [drag, setDrag] = useState<{ index: number; edge: "left" | "right" | null; startX: number; from: number; to: number; moved: boolean } | null>(null);
  const [order, setOrder] = useState<number | null>(null);
  const [playhead, setPlayhead] = useState(0);
  const [playing, setPlaying] = useState(false);
  const total = clips.reduce((sum, clip) => sum + Math.max(0.1, clip.to - clip.from), 0) || 1;

  /** 每段在“拼出来”的成品里从第几秒开始 */
  const offsets = clips.reduce<number[]>((acc, clip, index) => {
    acc.push(index === 0 ? 0 : acc[index - 1] + Math.max(0.1, clips[index - 1].to - clips[index - 1].from));
    return acc;
  }, []);
  const clipAt = (pos: number) => {
    for (let index = 0; index < clips.length; index += 1) {
      const dur = Math.max(0.1, clips[index].to - clips[index].from);
      if (pos < offsets[index] + dur || index === clips.length - 1) return { index, start: offsets[index], clip: clips[index] };
    }
    return null;
  };
  const playingIndex = useRef(0);

  /** 从成品时间轴的第 pos 秒开始播 */
  const playFrom = (pos: number) => {
    const hit = clipAt(pos);
    const el = videoRef.current;
    if (!hit || !el) return;
    playingIndex.current = hit.index;
    const into = Math.max(0, pos - hit.start);
    el.src = mediaUrl(project.id, hit.clip.src);
    const go = () => {
      el.currentTime = Math.min(hit.clip.to - 0.05, hit.clip.from + into);
      void el.play().catch(() => setPlaying(false));
      el.removeEventListener("loadedmetadata", go);
    };
    el.addEventListener("loadedmetadata", go);
  };

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    const onTime = () => {
      if (!playing) return;
      const index = playingIndex.current;
      const clip = clips[index];
      if (!clip) return setPlaying(false);
      setPlayhead(offsets[index] + Math.max(0, Math.min(clip.to - clip.from, el.currentTime - clip.from)));
      if (el.currentTime >= clip.to - 0.06) {
        const next = index + 1;
        if (next >= clips.length) {
          setPlaying(false);
          setPlayhead(total);
          el.pause();
          return;
        }
        playFrom(offsets[next]);
      }
    };
    el.addEventListener("timeupdate", onTime);
    return () => el.removeEventListener("timeupdate", onTime);
  }, [playing, clips.map((clip) => `${clip.from}-${clip.to}`).join("|"), total]);

  useEffect(() => {
    setLive(clips);
  }, [clips]);

  useEffect(() => {
    for (const clip of clips) {
      const key = `${clip.src}@${clip.from.toFixed(1)}`;
      if (thumbs[key]) continue;
      void api
        .makeThumb(project.id, shot.id, { src: clip.src, at: clip.from })
        .then((data) => setThumbs((prev) => ({ ...prev, [key]: data.url })))
        .catch(() => {});
    }
  }, [clips.map((clip) => `${clip.src}@${clip.from.toFixed(1)}`).join("|")]);

  useEffect(() => {
    if (!drag) return;
    const width = trackRef.current?.getBoundingClientRect().width || 600;
    const secondsPerPx = total / Math.max(120, width);
    const onMove = (event: PointerEvent) => {
      const dx = (event.clientX - drag.startX) * secondsPerPx;
      if (Math.abs(event.clientX - drag.startX) > 3) setDrag((prev) => (prev ? { ...prev, moved: true } : prev));
      if (drag.edge) {
        const limit = sourceSeconds(clips[drag.index]?.src || "");
        setLive(
          clips.map((clip, index) => {
            if (index !== drag.index) return clip;
            const max = limit > 0 ? limit : 600;
            if (drag.edge === "left") return { ...clip, from: Math.max(0, Math.min(clip.to - 0.2, drag.from + dx)) };
            return { ...clip, to: Math.min(max, Math.max(clip.from + 0.2, drag.to + dx)) };
          })
        );
      } else {
        const rect = trackRef.current?.getBoundingClientRect();
        if (!rect) return;
        const ratio = Math.min(0.999, Math.max(0, (event.clientX - rect.left) / rect.width));
        setOrder(Math.min(clips.length - 1, Math.floor(ratio * clips.length)));
      }
    };
    const onUp = () => {
      if (drag.edge && drag.moved) {
        void save(liveRef.current);
      } else if (!drag.edge && order !== null && order !== drag.index) {
        const next = [...clips];
        const [moved] = next.splice(drag.index, 1);
        next.splice(order, 0, moved);
        void save(next);
      }
      setDrag(null);
      setOrder(null);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp, { once: true });
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [drag, order, total, clips, save]);

  if (!clips.length) return null;

  return (
    <div className="tl">
      <div className="tl-ruler">
        <div className="tl-controls">
          <button
            className="btn ghost sm"
            title="把播放头所在的那一段从中间切开，切成两块"
            onClick={() => {
              const hit = clipAt(playhead);
              if (!hit) return;
              const cut = hit.clip.from + (playhead - hit.start);
              if (cut <= hit.clip.from + 0.2 || cut >= hit.clip.to - 0.2) {
                toast("播放头太靠边了，往里拖一点再切");
                return;
              }
              const next = [...clips];
              next.splice(hit.index, 1, { ...hit.clip, to: Math.round(cut * 100) / 100 }, { ...hit.clip, from: Math.round(cut * 100) / 100 });
              void save(next).then(() => toast(`已在 ${playhead.toFixed(1)}s 处切开`));
            }}
          >
            切开
          </button>
          <button
            className="btn ghost sm"
            title={playing ? "暂停" : "从播放头开始播拼出来的序列"}
            onClick={() => {
              if (playing) {
                videoRef.current?.pause();
                setPlaying(false);
                return;
              }
              setPlaying(true);
              playFrom(playhead >= total - 0.05 ? 0 : playhead);
            }}
          >
            {playing ? "暂停" : "▶ 播放"}
          </button>
          <span className="mono tl-time">
            {playhead.toFixed(1)} / {total.toFixed(1)}s
          </span>
        </div>
        <span className="mono">拼出来共 {total.toFixed(1)}s</span>
      </div>
      <div
        className="tl-scrub"
        title="点或拖这里定位，再用左右边缘裁切"
        onPointerDown={(event) => {
          const bar = event.currentTarget;
          const seek = (clientX: number) => {
            const rect = bar.getBoundingClientRect();
            const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / Math.max(1, rect.width)));
            const pos = Math.min(total - 0.05, ratio * total);
            setPlayhead(pos);
            if (playing) playFrom(pos);
            else {
              const hit = clipAt(pos);
              if (hit) onSeek(hit.clip.src, hit.clip.from + (pos - hit.start));
            }
          };
          seek(event.clientX);
          const move = (moveEvent: PointerEvent) => seek(moveEvent.clientX);
          window.addEventListener("pointermove", move);
          window.addEventListener("pointerup", () => window.removeEventListener("pointermove", move), { once: true });
        }}
      >
        <i style={{ width: `${Math.min(100, (playhead / total) * 100)}%` }} />
        <b style={{ left: `${Math.min(100, (playhead / total) * 100)}%` }} />
      </div>
      <div className="tl-track" ref={trackRef}>
        <div className="tl-playhead" style={{ left: `${Math.min(100, (playhead / total) * 100)}%` }} />
        {live.map((clip, index) => {
          const dur = Math.max(0.1, clip.to - clip.from);
          const key = `${clip.src}@${clip.from.toFixed(1)}`;
          const near = thumbs[key] || Object.entries(thumbs).find(([k]) => k.split("@")[0] === clip.src)?.[1];
          return (
            <div
              key={`${clip.src}-${index}`}
              className={`tl-clip${order === index ? " drop" : ""}${drag?.index === index ? " active" : ""}`}
              style={{ flexGrow: dur, flexBasis: 0 }}
              title={`${clip.src.split("/").pop()} · 取 ${clip.from.toFixed(1)}–${clip.to.toFixed(1)}s（源共 ${sourceSeconds(clip.src).toFixed(1)}s）`}
              onPointerDown={(event) => {
                onSeek(clip.src, clip.from);
                setDrag({ index, edge: null, startX: event.clientX, from: clip.from, to: clip.to, moved: false });
              }}
            >
              {near ? <img src={near} alt="" draggable={false} /> : <div className="tl-blank" />}
              <span className="tl-n">{index + 1}</span>
              <span className="tl-dur mono">{dur.toFixed(1)}s</span>
              {sourceSeconds(clip.src) > 0 ? (
                <span className="tl-src mono">
                  {clip.from.toFixed(1)} → {clip.to.toFixed(1)}s
                </span>
              ) : null}
              <div
                className="tl-handle left"
                title="拖这里改起点"
                onPointerDown={(event) => {
                  event.stopPropagation();
                  setDrag({ index, edge: "left", startX: event.clientX, from: clip.from, to: clip.to, moved: false });
                }}
              />
              <div
                className="tl-handle right"
                title="拖这里改终点"
                onPointerDown={(event) => {
                  event.stopPropagation();
                  setDrag({ index, edge: "right", startX: event.clientX, from: clip.from, to: clip.to, moved: false });
                }}
              />
            </div>
          );
        })}
      </div>
      <div className="tl-hint">定位条拖到不要的地方 → 「切开」→ 选中那块按 × 删掉；剩下的自动接上 · 拖边缘也可直接裁切</div>
    </div>
  );
}

function ShotInspector({  project,
  shot,
  onRefresh,
  onGoDirector,
  setSelection,
  chapterId,
  flushRef,
  matOpsRef,
  jobs
}: {
  project: Project;
  shot: Shot;
  onRefresh: () => Promise<Project>;
  onGoDirector: () => void;
  setSelection: (s: Selection) => void;
  chapterId: string;
  /** 把「现在输入框里的提示词」立即存进后端（预览前会调它，保证用的是最新的） */
  flushRef: { current: () => Promise<void> };
  /** 把「加进本镜 / 从本镜摘掉」提给预览下方的素材条用（图 + 音色） */
  matOpsRef: {
    current: {
      add: (asset: Asset) => void;
      remove: (asset: Asset) => void;
      addAudio: (asset: Asset) => void;
      removeAudio: (asset: Asset) => void;
    };
  };
  jobs: Job[];
}) {
  const [text, setText] = useState(shot.prompt);
  const [showExpanded, setShowExpanded] = useState(false);
  const [mention, setMention] = useState<{ query: string; start: number; index: number } | null>(null);
  const editorRef = useRef<HTMLDivElement | null>(null);
  const timer = useRef<number>(0);
  const [dirty, setDirty] = useState(false);
  const [enText, setEnText] = useState(shot.promptEn || "");
  const [enBusy, setEnBusy] = useState(false);
  useEffect(() => {
    setText(shot.prompt);
    setMention(null);
    setDirty(false);
    setEnText(shot.promptEn || "");
  }, [shot.id, shot.prompt, shot.promptEn]);

  const source = text;
  const enStale = Boolean(shot.promptEn) && shot.promptEnSrc !== text;

  const segments = shot.segments || [];
  const segTotal = segments.reduce((sum, seg) => sum + (Number(seg.seconds) || 0), 0);
  const [openSeg, setOpenSeg] = useState<string | null>(null);
  const [segPromptDraft, setSegPromptDraft] = useState<Record<string, string>>({});
  const segTimer = useRef<number>(0);

  /** 停手 600ms 才落盘 */
  const later = (fn: () => Promise<unknown>) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void fn().catch(toastError), 600);
  };

  /** 一键翻译走右侧 AI 副驾：译完直接填入英文版 */
  const translateToEn = async () => {
    const src = text.trim();
    if (!src) {
      toast("先写中文提示词");
      return;
    }
    setEnBusy(true);
    try {
      window.clearTimeout(timer.current);
      if (text !== shot.prompt) await api.patchShot(project.id, shot.id, { prompt: text });
      const agentKey = localStorage.getItem("h3desk:copilot:agent") || "";
      const { en } = await api.copilotTranslate({
        text: src,
        agentKey,
        sessionId: "",
        projectId: project.id,
        projectTitle: project.title
      });
      if (!en || /__KEEP_\d+__/.test(en)) {
        toastError(new Error("译稿不完整，请重试"));
        return;
      }
      setEnText(en);
      await patch({ promptEn: en, promptEnSrc: src, useEnglish: true });
      toast("英文版已经填入");
    } catch (error) {
      toastError(error);
    } finally {
      setEnBusy(false);
    }
  };

  /** 立即落盘当前文本（不等防抖）；手动保存和预览前都走它 */
  const flush = async () => {
    window.clearTimeout(timer.current);
    if (text === shot.prompt && !dirty) return;
    await api.patchShot(project.id, shot.id, { prompt: text });
    setDirty(false);
    await onRefresh();
  };
  flushRef.current = flush;

  const assets = project.assets;

  // 参考图清单（段头里的 图N=文件名）→ 资产到 <Picture N> 的映射
  const pictureIndex = linkedPictureMap(text, shot, assets);
  const pictureMap = pictureIndex.map;
  const audioSlots = audioSlotsOf(text, assets);
  // 正文里的 <Picture N>/<Audio N> 就地渲染成缩略图 chip 用
  const pictureChips = new Map<number, { url?: string; label: string }>();
  pictureMap.forEach((no, assetId) => {
    const a = assets.find((x) => x.id === assetId);
    if (a) pictureChips.set(no, { url: coverUrl(a), label: a.name });
  });
  const audioChips = new Map<number, string>();
  audioSlots.forEach((slot) => audioChips.set(slot.seat, slot.name));
  // 编辑区 DOM 跟着 text 走；打字时 DOM 已经是新的，就不重画（重画会丢光标）
  const chipSig = `${[...pictureChips].map(([no, v]) => `${no}|${v.url || ""}|${v.label}`).join(",")}#${[...audioChips]
    .map(([seat, name]) => `${seat}|${name}`)
    .join(",")}`;
  useEffect(() => {
    const el = editorRef.current;
    if (!el) return;
    if (readEditor(el) === text) return;
    const caret = editorCaret(el);
    paintEditor(el, text, pictureChips, audioChips);
    if (caret >= 0 && document.activeElement === el) placeCaret(el, Math.min(caret, text.length));
  }, [text, chipSig, shot.id]);
  // 已经绑了参考音、但这镜还没写的角色：下面直接列出来一键加
  const usedVoiceIds = new Set(audioSlots.map((s) => s.asset?.id).filter(Boolean));
  const voiceReady = assets.filter((a) => a.type === "character" && a.voice?.referenceFile && !usedVoiceIds.has(a.id));
  // H3 靠提示词里的 (S1)/(S2) 说话人标记或 @角色 来锁定音色；都没有就不生效
  const hasSpeakerLabel = /\(\s*S\d+\s*\)/i.test(text);
  const pictureNo = (asset: Asset) => {
    const known = pictureMap.get(asset.id);
    if (known) return known;
    // 编号要避开清单里出现过的所有号（含没兑上资产的号），不然新加的会顶掉旧的那条
    const used = [...pictureMap.values(), ...parsePictureList(text).map((i) => i.no), ...parsePictureList(enText).map((i) => i.no)];
    return (used.length ? Math.max(...used) : 0) + 1;
  };

  /** 当前这镜已知的全部图号（清单 + refPlan + 正文兜底）；加新图时一起写全，旧图才不会丢 */
  const allPictureEntries = (extra?: { no: number; asset: Asset }) => {
    const out: { no: number; file: string }[] = [];
    pictureMap.forEach((no, assetId) => {
      const a = assets.find((x) => x.id === assetId);
      if (a) out.push({ no, file: assetFile(a) });
    });
    if (extra && !out.some((e) => e.no === extra.no)) out.push({ no: extra.no, file: assetFile(extra.asset) });
    return out;
  };

  /** 把资产同步补进英文本子（出片实际用的是它）：清单条目 + 正文 <Picture N> */
  const syncEnAddPicture = (asset: Asset) => {
    if (!shot.promptEn) return;
    const items = parsePictureList(enText);
    const known = items.find((i) => matchScore(i.file, asset.name) > 0);
    const no = known ? known.no : enPictureNo(enText, asset.name);
    const entries: { no: number; file: string }[] = [];
    linkedPictureMap(enText, shot, assets).map.forEach((n, assetId) => {
      const a = assets.find((x) => x.id === assetId);
      if (a) entries.push({ no: n, file: assetFile(a) });
    });
    if (!entries.some((e) => e.no === no)) entries.push({ no, file: assetFile(asset) });
    let next = ensurePicturesInText(enText, entries);
    if (!bodyUsesPicture(next, no)) next = `${next.replace(/\s+$/, "")}\n<Picture ${no}>`;
    if (next === enText) return;
    setEnText(next);
    later(() => api.patchShot(project.id, shot.id, { promptEn: next }));
  };

  /** 从英文本子里一起摘掉 */
  const syncEnDropPicture = (asset: Asset) => {
    if (!shot.promptEn) return;
    const hit = parsePictureList(enText).find((i) => matchScore(i.file, asset.name) > 0);
    if (!hit) return;
    const next = dropPictureFromText(enText, hit.no, asset.name);
    setEnText(next);
    later(() => api.patchShot(project.id, shot.id, { promptEn: next }));
  };

  /** 素材条上的增删是点击动作，不是边打边改：立即落盘并刷新，左侧素材条才能同步 */
  const commitPrompt = (next: string, extra: Partial<Shot> = {}) => {
    window.clearTimeout(timer.current);
    setDirty(false);
    void api.patchShot(project.id, shot.id, { prompt: next, ...extra }).then(onRefresh).catch(toastError);
  };

  /** 把资产加进本镜：补一条参考图清单，并在正文末尾插 <Picture N>；带 variantId 时记下本镜选用的变体 */
  const addMaterial = (asset: Asset, variantId?: string) => {
    const existed = pictureMap.get(asset.id);
    if (existed) {
      if (!variantId) {
        toast(`「${asset.name}」已经是 图${existed} 了，再点一次可以取消`);
        return;
      }
      const currentVariant = shot.pictureVariants?.[asset.id];
      if (currentVariant === variantId) {
        toast(`「${asset.name}」本镜用的就是这个变体`);
        return;
      }
      const nextVariants = { ...(shot.pictureVariants || {}), [asset.id]: variantId };
      void api.patchShot(project.id, shot.id, { pictureVariants: nextVariants }).then(onRefresh).catch(toastError);
      toast(`已把「${asset.name}」换成本镜选用的变体`);
      return;
    }
    const no = pictureNo(asset);
    const already = new RegExp(`<Picture\\s*${no}>`).test(text);
    let next = ensurePicturesInText(text, allPictureEntries({ no, asset }));
    if (!already) next = `${next.replace(/\s+$/, "")}\n<Picture ${no}>`;
    setText(next);
    syncEnAddPicture(asset);
    const nextVariants = variantId
      ? { ...(shot.pictureVariants || {}), [asset.id]: variantId }
      : null;
    commitPrompt(next, nextVariants ? { pictureVariants: nextVariants } : {});
    toast(`已把「${asset.name}」加进本镜（<Picture ${no}>）`);
  };

  /** 从本镜摘掉：删清单条目、<Picture N> 和 @名字 */
  const removeMaterial = (asset: Asset) => {
    const no = assetPictureMap(pictureListText(text), assets).map.get(asset.id);
    const atHit = atRegexp(asset).test(text);
    if (!no && !atHit) {
      toast(pictureMap.has(asset.id) ? "这镜是按正文名字或出词结果自动关联的，改正文名字即可取消" : "这镜只是在正文里提到了它，提示词里没有引用，不用删");
      return;
    }
    const next = dropPictureFromText(text, no || 0, asset.name);
    setText(next);
    syncEnDropPicture(asset);
    commitPrompt(next);
    // 首帧用的就是它，一起清掉，免得还挂着已删的素材
    if (shot.firstFrame?.type === "asset" && shot.firstFrame.assetId === asset.id) {
      void api.patchShot(project.id, shot.id, { firstFrame: null }).then(onRefresh).catch(toastError);
    }
    toast(`已从本镜摘掉「${asset.name}」`);
  };

  /** 把某个角色的音色参考加进本镜：subject_definitions 里补一行 <Audio N> 声明 */
  const addVoiceRef = (asset: Asset) => {
    const existed = audioSlots.find((s) => s.asset?.id === asset.id)?.seat;
    if (existed) {
      toast(`「${asset.name}」已经是 <Audio ${existed}> 了，再点一次可以取消`);
      return;
    }
    const seat = nextAudioSeat(text);
    const next = appendToSection(text, "subject_definitions", audioLineZh(seat, asset));
    setText(next);
    if (shot.promptEn) {
      const enSeat = nextAudioSeat(enText);
      const enNext = appendToSection(enText, "subject_definitions", audioLineEn(enSeat, asset));
      setEnText(enNext);
      void api.patchShot(project.id, shot.id, { promptEn: enNext }).catch(toastError);
    }
    commitPrompt(next);
    toast(`已把「${asset.name}」的音色参考加进本镜（<Audio ${seat}>）`);
  };

  /** 从本镜摘掉某个角色的音色参考：<Audio N> 声明行整个删，正文里的引用只删 token */
  const removeVoiceRef = (asset: Asset) => {
    const zhSeats = audioSlots.filter((s) => s.asset?.id === asset.id).map((s) => s.seat);
    const enSeats = shot.promptEn ? audioSlotsOf(enText, assets).filter((s) => s.asset?.id === asset.id).map((s) => s.seat) : [];
    if (!zhSeats.length && !enSeats.length) {
      toast(`这一镜里没有「${asset.name}」的音色参考`);
      return;
    }
    let next = text;
    for (const seat of zhSeats) next = dropAudioFromText(next, seat);
    setText(next);
    if (shot.promptEn && enSeats.length) {
      let enNext = enText;
      for (const seat of enSeats) enNext = dropAudioFromText(enNext, seat);
      setEnText(enNext);
      void api.patchShot(project.id, shot.id, { promptEn: enNext }).catch(toastError);
    }
    commitPrompt(next);
    toast(`已从本镜摘掉「${asset.name}」的音色参考`);
  };

  /** 从电脑选图直接加进本镜：先建成资产（一张图一个资产），再补进参考图清单 */
  const matInput = useRef<HTMLInputElement | null>(null);
  const [matBusy, setMatBusy] = useState(false);
  const guessType = guessAssetType;
  // 预览下方的素材条要增删：挂在 ref 上让它直接改这里的 text，不再另外算一遍提示词
  matOpsRef.current = { add: addMaterial, remove: removeMaterial, addAudio: addVoiceRef, removeAudio: removeVoiceRef };
  const pickMaterials = async (files: FileList | null) => {
    if (!files || !files.length) return;
    setMatBusy(true);
    try {
      let last: Asset | null = null;
      for (const file of Array.from(files)) {
        const form = new FormData();
        form.append("name", file.name.replace(/\.[^.]+$/, ""));
        form.append("type", guessType(file.name));
        form.append("label", "本镜导入");
        form.append("file", file);
        const created = await api.addAsset(project.id, form);
        last = created.asset;
      }
      await onRefresh();
      if (last) addMaterial(last);
      toast(`已导入 ${files.length} 个素材并加进本镜`);
    } catch (error) {
      toastError(error);
    } finally {
      setMatBusy(false);
      if (matInput.current) matInput.current.value = "";
    }
  };

  const atRegexp = (a: Asset) =>
    new RegExp(`@${a.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`);
  const usedPictures = new Set([...source.matchAll(/<Picture\s*(\d+)>/g)].map((m) => Number(m[1])));
  // 只有清单里真的给了编号、且正文用到这个编号的资产才算「本镜用到」；
  // 不在清单里的资产 pictureNo 是「下一个号」，不能拿来判断。
  const referenced = assets.filter((a) => {
    if (atRegexp(a).test(source)) return true;
    const no = pictureMap.get(a.id);
    return typeof no === "number" && usedPictures.has(no);
  });
  // 本镜画面会用到的东西：提示词里 @ 到的资产 + 正文点到名 + 首帧参考
  const materials: { asset: Asset; role: string }[] = referenced.map((a) => ({ asset: a, role: "@引用" }));
  for (const a of assets) {
    if (!a.name || a.name.length < 2) continue;
    if (materials.some((m) => m.asset.id === a.id)) continue;
    if (source.includes(a.name)) materials.push({ asset: a, role: "正文提到" });
  }
  if (shot.firstFrame?.type === "asset") {
    const ffRef = shot.firstFrame;
    const ffAsset = assets.find((a) => a.id === ffRef.assetId);
    if (ffAsset) {
      const hit = materials.find((m) => m.asset.id === ffAsset.id);
      if (hit) hit.role = "@引用 · 首帧";
      else materials.unshift({ asset: ffAsset, role: "首帧" });
    }
  }

  // @ 候选：本段落已经在用的素材排前面，其余全量排后面
  const candidates = useMemo(() => {
    if (!mention) return [];
    const q = mention.query.toLowerCase();
    const ok = (a: Asset) => !q || a.name.toLowerCase().includes(q) || a.type.toLowerCase().includes(q);
    const used = materials.map((m) => m.asset).filter(ok);
    const usedIds = new Set(used.map((a) => a.id));
    const rest = assets.filter((a) => !usedIds.has(a.id) && ok(a));
    return [...used, ...rest].slice(0, 12);
  }, [mention, assets, source, shot.firstFrame]);
  const usedCount = candidates.filter((a) => materials.some((m) => m.asset.id === a.id)).length;

  const onEdit = (value: string, caret: number) => {
    setText(value);
    setDirty(true);
    // 原样存：不再拆/拼，输入什么就存什么
    later(() => api.patchShot(project.id, shot.id, { prompt: value }));
    const m = /@([\u4e00-\u9fa5A-Za-z0-9_\-]*)$/.exec(value.slice(0, caret));
    if (m) setMention({ query: m[1], start: caret - m[0].length, index: 0 });
    else setMention(null);
  };

  /** 从编辑区 DOM 读一遍纯文本送回 state（输入、回车、粘贴、拖拽都走它） */
  const syncFromEditor = () => {
    const el = editorRef.current;
    if (!el) return;
    const value = readEditor(el);
    const caret = editorCaret(el);
    if (caret >= 0) caretRef.current = caret;
    onEdit(value, caret < 0 ? value.length : caret);
  };

  /** 只有样音、没有图的角色（R01/R02 这种）：@ 它只该插 <Audio N>，别插成 <Picture N> */
  const isVoiceOnly = (a: Asset) =>
    a.type === "character" && Boolean(a.voice?.referenceFile) && !(a.variants || []).some((v) => v.url);

  const insertMention = (asset: Asset) => {
    if (!mention) return;
    const caret = editorCaret(editorRef.current);
    const at = caret >= 0 ? caret : text.length;
    if (isVoiceOnly(asset)) {
      const existed = audioSlots.find((s) => s.asset?.id === asset.id)?.seat;
      const seat = existed || nextAudioSeat(text);
      const audioToken = `<Audio ${seat}>`;
      const declared = audioDeclaredFor(text, asset.name);
      let next = declared
        ? text.slice(0, mention.start) + audioToken + text.slice(at)
        : appendToSection(text.slice(0, mention.start) + audioToken + text.slice(at), "subject_definitions", audioLineZh(seat, asset));
      setText(next);
      if (shot.promptEn && !audioDeclaredFor(enText, asset.name)) {
        const enNext = appendToSection(enText, "subject_definitions", audioLineEn(nextAudioSeat(enText), asset));
        setEnText(enNext);
        later(() => api.patchShot(project.id, shot.id, { promptEn: enNext }));
      }
      setMention(null);
      later(() => api.patchShot(project.id, shot.id, { prompt: next }));
      requestAnimationFrame(() => {
        const el = editorRef.current;
        if (!el) return;
        el.focus();
        placeCaret(el, mention.start + audioToken.length);
      });
      toast(declared ? `已插入 <Audio ${seat}>（这个角色的音色参考本来就在本镜里）` : `已插入 <Audio ${seat}>，并在主体定义补了音色参考`);
      return;
    }
    const no = pictureNo(asset);
    const token = `<Picture ${no}>`;
    const bare = text.slice(0, mention.start) + token + text.slice(at);
    // 清单里没有的素材，顺便补进参考图清单，编号才站得住
    let next = pictureMap.has(asset.id) ? bare : ensurePicturesInText(bare, allPictureEntries({ no, asset }));
    // @ 一个有音色的角色：顺手把 <Audio N> 声明补进去，不写就只能出静音
    let audioSeat = 0;
    if (asset.type === "character" && asset.voice?.referenceFile && !audioDeclaredFor(next, asset.name)) {
      audioSeat = nextAudioSeat(next);
      next = appendToSection(next, "subject_definitions", audioLineZh(audioSeat, asset));
    }
    setText(next);
    syncEnAddPicture(asset);
    if (asset.type === "character" && asset.voice?.referenceFile && !audioDeclaredFor(enText, asset.name) && shot.promptEn) {
      const enNext = appendToSection(enText, "subject_definitions", audioLineEn(nextAudioSeat(enText), asset));
      setEnText(enNext);
      later(() => api.patchShot(project.id, shot.id, { promptEn: enNext }));
    }
    setMention(null);
    later(() => api.patchShot(project.id, shot.id, { prompt: next }));
    requestAnimationFrame(() => {
      const el = editorRef.current;
      if (!el) return;
      el.focus();
      placeCaret(el, mention.start + token.length);
    });
    toast(audioSeat ? `已插入 <Picture ${no}>，并在主体定义补了 <Audio ${audioSeat}> 音色参考` : `已插入 <Picture ${no}>`);
  };

  /** 上次停在哪个光标位（拖拽进来时 textarea 未必有焦点，得记住光标；-1 = 还没点过，就接在末尾） */
  const caretRef = useRef(-1);
  /** 拖素材卡进分镜词：在光标处插 <Picture N>；清单里没有就先补清单，角色带参考音再补 <Audio N> */
  const insertPictureAt = (asset: Asset, at: number) => {
    const pos = at >= 0 ? Math.min(at, text.length) : text.length;
    const no = pictureNo(asset);
    const token = `<Picture ${no}>`;
    const bare = `${text.slice(0, pos)}${token}${text.slice(pos)}`;
    let next = pictureMap.has(asset.id) ? bare : ensurePicturesInText(bare, allPictureEntries({ no, asset }));
    if (asset.type === "character" && asset.voice?.referenceFile && !audioDeclaredFor(next, asset.name)) {
      next = appendToSection(next, "subject_definitions", audioLineZh(nextAudioSeat(next), asset));
    }
    setText(next);
    syncEnAddPicture(asset);
    if (shot.promptEn && asset.type === "character" && asset.voice?.referenceFile && !audioDeclaredFor(enText, asset.name)) {
      const enNext = appendToSection(enText, "subject_definitions", audioLineEn(nextAudioSeat(enText), asset));
      setEnText(enNext);
      later(() => api.patchShot(project.id, shot.id, { promptEn: enNext }));
    }
    commitPrompt(next);
    requestAnimationFrame(() => {
      const el = editorRef.current;
      if (!el) return;
      el.focus();
      const caret = pos + token.length;
      placeCaret(el, caret);
      caretRef.current = caret;
    });
    toast(`已在光标处插入 <Picture ${no}>`);
  };

  /** 从素材卡拖进来的资产 id */
  const dropAsset = (e: ReactDragEvent) => {
    const id = e.dataTransfer.getData(ASSET_DND);
    const asset = id ? assets.find((a) => a.id === id) : null;
    if (!asset) return false;
    e.preventDefault();
    insertPictureAt(asset, caretRef.current);
    return true;
  };

  const patch = async (body: Partial<Shot>) => {
    try {
      await api.patchShot(project.id, shot.id, body);
      await onRefresh();
    } catch (error) {
      toastError(error);
    }
  };

  // 尾帧承接：上一镜（扁平顺序）有没有尾帧，决定「采用」能不能勾
  const [tailBusy, setTailBusy] = useState(false);
  const prevShot = useMemo(() => {
    const flat = project.chapters.flatMap((c) => c.shots);
    const index = flat.findIndex((s) => s.id === shot.id);
    return index > 0 ? flat[index - 1] : null;
  }, [project.chapters, shot.id]);
  const prevTail = Boolean(prevShot?.tail?.rel);
  const prevTitle = prevShot?.title || "上一镜";
  const tailLineText = `首帧承接：本段首帧取自上一段「${prevTitle}」的尾帧（<Picture 1>），人物、服化、光线与空间需与其完全衔接。`;

  // 「采用尾帧」勾了但上一镜没尾帧时，自动取消并提示
  useEffect(() => {
    if (shot.useTail && !prevTail) {
      void api.patchShot(project.id, shot.id, { useTail: false }).then(onRefresh).catch(toastError);
      toast(prevShot ? `上一镜「${prevTitle}」还没尾帧，先去那一镜抽一帧` : "这是第一镜，没有上一镜尾帧可用");
    }
  }, [shot.useTail, prevTail, prevShot?.id]);

  const onFieldKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (!mention) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const dir = e.key === "ArrowDown" ? 1 : -1;
      setMention({ ...mention, index: (mention.index + dir + candidates.length) % Math.max(candidates.length, 1) });
    } else if (e.key === "Enter" || e.key === "Tab") {
      if (candidates[mention.index]) {
        e.preventDefault();
        insertMention(candidates[mention.index]);
      }
    } else if (e.key === "Escape") {
      setMention(null);
    }
  };

  const renderMention = () => {
    const isUsed = (a: Asset) => materials.some((m) => m.asset.id === a.id);
    // 清单里已有的用它的编号；清单外的按候选顺序依次编号，和插入后的真实结果一致
    let nextNo = (pictureMap.size ? Math.max(...pictureMap.values()) : 0) + 1;
    const numbered = candidates.map((a) => {
      const known = pictureMap.get(a.id);
      if (known) return { asset: a, no: known };
      const no = nextNo;
      nextNo += 1;
      return { asset: a, no };
    });
    return (
      <div className="mention-pop">
        <div className="mp-head">插入参考（↑↓ 选择，Enter 插入；有音色的角色会连带写好 &lt;Audio N&gt;）</div>
        {numbered.map(({ asset: a, no }, i) => {
          const cover = a.variants.find((v) => v.id === a.cover) || a.variants[0];
          return (
            <div key={a.id}>
              {i === 0 && usedCount > 0 ? <div className="mp-group">本段落用到的</div> : null}
              {i === usedCount ? <div className="mp-group">全部素材</div> : null}
              <div
                className={`mention-item${i === mention!.index ? " on" : ""}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  insertMention(a);
                }}
              >
                {cover?.url ? <img className="thumb" src={cover.url} alt="" /> : <span className="thumb" />}
                <span className="nm">{a.name}</span>
                <span className="px">{isVoiceOnly(a) ? "音色参考" : `<Picture ${no}>`}</span>
                <span className="ty">{a.type === "character" ? "角色" : a.type === "scene" ? "场景" : "道具"}</span>
                {a.type === "character" && a.voice?.referenceFile ? <span className="ty">+音色</span> : null}
                {isUsed(a) ? null : <span className="ty new">新</span>}
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  const expanded = expandPrompt(project, source);

  return (
    <div className="inspector">
      <div className="pane-head">
        <h3>提示词</h3>
        <span className="tag">@ 引用资源</span>
        <div className="spacer" />
        <button
          className="btn ghost sm"
          title="复制展开后的提示词"
          onClick={async () => {
            await navigator.clipboard.writeText(expanded);
            toast("展开后的提示词已复制");
          }}
        >
          <IconCopy size={12} />
        </button>
        <button
          className="btn ghost sm"
          title="复制这个镜头"
          onClick={async () => {
            try {
              const data = await api.duplicateShot(project.id, shot.id);
              await onRefresh();
              setSelection({ chapterId, shotId: data.shot.id });
            } catch (error) {
              toastError(error);
            }
          }}
        >
          <IconPlus size={12} />
        </button>
        <button
          className="btn danger sm"
          title="删除镜头"
          onClick={async () => {
            if (!window.confirm("删掉这个镜头？")) return;
            try {
              await api.deleteShot(project.id, shot.id);
              await onRefresh();
            } catch (error) {
              toastError(error);
            }
          }}
        >
          <IconTrash size={12} />
        </button>
      </div>

      <div className="insp-section third">
        <div className="row" style={{ marginBottom: 8 }}>
          <span className="label">提示词（H3 原文，写什么就存什么）</span>
          <div className="spacer" />
          <span className="mono" style={{ fontSize: 11, color: "var(--faint)" }}>
            {source.length} 字 → 投递 {expanded.length} 字
          </span>
        </div>

        <div className="prompt-wrap">
          <div
            ref={editorRef}
            className="prompt-area tall prompt-rich"
            contentEditable
            suppressContentEditableWarning
            spellCheck={false}
            role="textbox"
            aria-multiline
            data-ph="整段粘贴 / 手写 H3 提示词：段头＋参考图清单＋六段正文。输入 @ 可插入 <Picture N>，也可以把素材卡拖进来。"
            onInput={syncFromEditor}
            onKeyDown={(e) => {
              if (mention && candidates.length && ["Enter", "Tab", "ArrowUp", "ArrowDown", "Escape"].includes(e.key)) {
                onFieldKeyDown(e);
                return;
              }
              if (e.key === "Enter") {
                // 回车插纯文本换行，不让浏览器把正文拆成 <div>
                e.preventDefault();
                insertAtCaret("\n");
                syncFromEditor();
              }
            }}
            onKeyUp={() => {
              const caret = editorCaret(editorRef.current);
              if (caret >= 0) caretRef.current = caret;
            }}
            onMouseUp={() => {
              const caret = editorCaret(editorRef.current);
              if (caret >= 0) caretRef.current = caret;
            }}
            onPaste={(e) => {
              const raw = e.clipboardData.getData("text/plain");
              if (!raw) return;
              e.preventDefault();
              insertAtCaret(raw.replace(/\r\n/g, "\n"));
              syncFromEditor();
            }}
            onDragOver={(e) => {
              if (!e.dataTransfer.types.includes(ASSET_DND)) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = "copy";
            }}
            onDrop={(e) => {
              dropAsset(e);
            }}
            onBlur={() => window.setTimeout(() => setMention(null), 160)}
          />
          {mention && candidates.length > 0 && renderMention()}
        </div>

        <div className="row" style={{ marginTop: 8, flexWrap: "wrap", gap: 6 }}>
          <button className="btn ghost sm" onClick={() => setShowExpanded((v) => !v)}>
            {showExpanded ? "收起合并预览" : "看合并后的提示词"}
          </button>
          {referenced.map((a) => (
            <span key={a.id} className="tag accent">
              {a.name}
            </span>
          ))}
        </div>

        {showExpanded && (
          <div className="expanded-hint">
            {expanded ? highlightExpanded(expanded, assets, pictureChips, audioChips) : "（空）"}
          </div>
        )}
      </div>

      {/* 英文版：占右侧三分之一，和上面中文一样高 */}
      <div className="insp-section third">
        <div className="row" style={{ marginBottom: 8 }}>
          <span className="label">英文版</span>
          <div className="spacer" />
          <label className="check-row" title="把上面的中文提示词翻成英文（标记与段名原样保留）">
            <input type="checkbox" checked={Boolean(shot.useEnglish)} onChange={(e) => void patch({ useEnglish: e.target.checked })} />
            出片用英文
          </label>
          <button className="btn ghost sm" disabled={enBusy} onClick={() => void translateToEn()}>
            {enBusy ? "翻译中…" : shot.promptEn ? "重译成英文" : "一键翻译成英文"}
          </button>
        </div>
        {enStale && shot.promptEn ? (
          <div className="hint">中文改过了，英文还是旧译文 — 点「重译成英文」才跟上</div>
        ) : null}
        <div className="prompt-wrap">
          <textarea
            className="prompt-area en"
            value={enText}
            onChange={(e) => {
              const next = e.target.value;
              setEnText(next);
              later(() => api.patchShot(project.id, shot.id, { promptEn: next, promptEnSrc: text }));
            }}
            placeholder="英文版（可直接填写或修改）"
          />
        </div>
      </div>

      <div className="insp-rest">
      <div className="insp-section">
        <div className="field">
          <label>首帧参考（图生视频用）</label>
          <select
            className="select"
            value={shot.firstFrame?.type === "asset" ? `${shot.firstFrame.assetId}:${shot.firstFrame.variantId || ""}` : ""}
            onChange={(e) => {
              const value = e.target.value;
              if (!value) return void patch({ firstFrame: null });
              const [assetId, variantId] = value.split(":");
              void patch({ firstFrame: { type: "asset", assetId, variantId: variantId || undefined } });
            }}
          >
            <option value="">不用首帧（纯文生视频）</option>
            {assets.map((a) =>
              a.variants.map((v) => (
                <option key={`${a.id}:${v.id}`} value={`${a.id}:${v.id}`}>
                  {a.name} / {v.label || "变体"}
                </option>
              ))
            )}
          </select>
        </div>
        {(() => {
          const ff = shot.firstFrame;
          if (ff?.type !== "asset") return null;
          const asset = assets.find((a) => a.id === ff.assetId);
          const variant = asset?.variants.find((v) => v.id === (ff.variantId || asset.cover));
          return (
            <div className="first-frame" style={{ marginTop: 8 }}>
              {variant?.url ? <img src={variant.url} alt="" /> : <div className="ff-empty">缺图</div>}
              <span style={{ fontSize: 11, color: "var(--faint)" }}>{asset?.name}</span>
            </div>
          );
        })()}
      </div>

      <div className="insp-section">
        <div className="row">
          <span className="label">尾帧承接</span>
          <div className="spacer" />
          {tailBusy ? <span className="label">抽帧中…</span> : null}
          {(shot.preview?.rel || shot.final?.rel) && (
            <button
              className="btn tiny"
              disabled={tailBusy}
              onClick={async () => {
                setTailBusy(true);
                try {
                  await api.captureTail(project.id, shot.id);
                  toast("尾帧抽好了");
                  await onRefresh();
                } catch (error) {
                  toastError(error);
                } finally {
                  setTailBusy(false);
                }
              }}
            >
              {shot.tail?.rel ? "重抽尾帧" : "现在抽尾帧"}
            </button>
          )}
        </div>

        <label className={`check-row${prevTail ? "" : " off"}`}>
          <input
            type="checkbox"
            checked={Boolean(shot.useTail)}
            disabled={!prevTail}
            onChange={(e) => void patch({ useTail: e.target.checked })}
          />
          <span>采用上一镜尾帧当首帧</span>
          <em>{prevTail ? `上一镜「${prevTitle}」有尾帧` : `上一镜「${prevTitle}」还没尾帧`}</em>
        </label>

        <label className="check-row">
          <input
            type="checkbox"
            checked={Boolean(shot.exportTail)}
            onChange={(e) => void patch({ exportTail: e.target.checked })}
          />
          <span>本镜出完自动抽尾帧给下一镜</span>
        </label>

        {shot.tail?.rel ? (
          <div className="tail-card">
            <img src={mediaUrl(project.id, shot.tail.rel)} alt="尾帧" />
            <div>
              <div className="label">本镜尾帧 · {shot.tail.source === "final" ? "成品" : "预览"}</div>
              <button className="btn tiny ghost" onClick={async () => {
                try {
                  await api.clearTail(project.id, shot.id);
                  await onRefresh();
                } catch (error) {
                  toastError(error);
                }
              }}>删掉尾帧</button>
            </div>
          </div>
        ) : (
          <p className="hint">本镜还没抽过尾帧。勾上先面两项，下一镜才能「首帧承接」。</p>
        )}

        {shot.useTail && prevTail ? (
          <p className="hint ok">预览/生产时会自动把上一镜尾帧当首帧，并在提示词末尾追加一行：「{tailLineText}」</p>
        ) : null}
      </div>

      <div className="insp-section">
        <div className="row">
          <span className="label">分段重抽</span>
          <div className="spacer" />
          <span className="label">{segments.length} 段 · 共 {segTotal.toFixed(1)}s</span>
          <button
            className="btn tiny"
            title="按提示词里 detailed_description 的 [Shot N]（…，起-止秒）自动切段"
            onClick={async () => {
              try {
                await api.splitSegments(project.id, shot.id, { force: true });
                toast("按提示词切好了，每段自带自己那条 [Shot N]");
                await onRefresh();
              } catch (error) {
                toastError(error);
              }
            }}
          >
            按提示词切段
          </button>
          <button
            className="btn tiny ghost"
            disabled={segments.length >= 12}
            onClick={async () => {
              try {
                await api.addSegment(project.id, shot.id, { seconds: 5 });
                await onRefresh();
              } catch (error) {
                toastError(error);
              }
            }}
          >
            + 加一段
          </button>
        </div>
        {segments.length === 0 ? (
          <p className="hint">把不满意的那几秒单独切一段出来抽：抽的时候会拿上一段的末帧当本段第一帧，接得上。</p>
        ) : (
          <div className="seg-list">
            {segments.map((seg, index) => {
              const busy = jobs.some((j) => j.status === "running" && j.segmentId === seg.id) ||
                jobs.some((j) => j.status === "queued" && j.segmentId === seg.id);
              // 老数据没有 from/to：按前面各段时长累加推
              const segStart = seg.from ?? segments.slice(0, index).reduce((sum, item) => sum + (Number(item.seconds) || 0), 0);
              const segEnd = seg.to ?? segStart + (Number(seg.seconds) || 0);
              return (
                <div className="seg-block" key={seg.id}>
                <div className="seg-row">
                  <span className="mono">{String(index + 1).padStart(2, "0")}</span>
                  <input
                    className="inp num"
                    type="number"
                    min={0}
                    max={60}
                    step={0.5}
                    value={segStart}
                    title="从第几秒开始"
                    onChange={(e) => {
                      const next = Math.max(0, Number(e.target.value) || 0);
                      void api.patchSegment(project.id, shot.id, seg.id, { from: next, to: segEnd }).then(onRefresh).catch(toastError);
                    }}
                  />
                  <span className="label">–</span>
                  <input
                    className="inp num"
                    type="number"
                    min={0.5}
                    max={60}
                    step={0.5}
                    value={segEnd}
                    title="到第几秒结束"
                    onChange={(e) => {
                      const next = Math.max(0.5, Number(e.target.value) || 0.5);
                      void api.patchSegment(project.id, shot.id, seg.id, { from: segStart, to: next }).then(onRefresh).catch(toastError);
                    }}
                  />
                  <span className="label">s · {(Number(seg.seconds) || 0).toFixed(1)}s</span>
                  <input
                    className="inp mono seg-seed"
                    value={seg.seed}
                    onChange={(e) => {
                      const next = Number(e.target.value.replace(/[^0-9]/g, "")) || 0;
                      void api.patchSegment(project.id, shot.id, seg.id, { seed: next }).then(onRefresh).catch(toastError);
                    }}
                    title="这一段的种子，换一个就是重抽"
                  />
                  {seg.media?.rel ? (
                    <a className="tag ok" href={mediaUrl(project.id, seg.media.rel)} target="_blank" rel="noreferrer">
                      {seg.media.width}×{seg.media.height}
                    </a>
                  ) : (
                    <span className="tag">未抽</span>
                  )}
                  <button
                    className="btn tiny"
                    disabled={busy}
                    onClick={async () => {
                      try {
                        await api.previewSegment(project.id, shot.id, seg.id, { seed: seg.seed + 1 });
                        toast(`第 ${index + 1} 段已排队`);
                      } catch (error) {
                        toastError(error);
                      }
                    }}
                  >
                    {busy ? "抽卡中…" : seg.media?.rel ? "重抽" : "抽这段"}
                  </button>
                  <button
                    className="btn tiny ghost"
                    disabled={!seg.media?.rel}
                    title="把这一段原位替换回原片，出一版新的整镜"
                    onClick={async () => {
                      try {
                        await api.replaceSegment(project.id, shot.id, seg.id);
                        toast("替换好了，已作为新一版预览");
                        await onRefresh();
                      } catch (error) {
                        toastError(error);
                      }
                    }}
                  >
                    在线替换
                  </button>
                  <button
                    className={`btn tiny ghost${openSeg === seg.id ? " on" : ""}`}
                    onClick={() => setOpenSeg(openSeg === seg.id ? null : seg.id)}
                    title={seg.prompt ? "这一段有自己的提示词" : "这一段用整镜的提示词"}
                  >
                    {seg.prompt ? "改词·有" : "改词"}
                  </button>
                  <button
                    className="btn tiny ghost"
                    onClick={async () => {
                      try {
                        await api.deleteSegment(project.id, shot.id, seg.id);
                        await onRefresh();
                      } catch (error) {
                        toastError(error);
                      }
                    }}
                  >
                    ×
                  </button>
                </div>
                {openSeg === seg.id ? (
                  <textarea
                    className="prompt-area seg-prompt"
                    value={segPromptDraft[seg.id] ?? seg.prompt ?? ""}
                    placeholder="留空 = 用整镜的提示词；写东西 = 这一段单独用这段提示词"
                    onChange={(e) => {
                      const value = e.target.value;
                      setSegPromptDraft((prev) => ({ ...prev, [seg.id]: value }));
                      window.clearTimeout(segTimer.current);
                      segTimer.current = window.setTimeout(() => {
                        void api.patchSegment(project.id, shot.id, seg.id, { prompt: value }).then(onRefresh).catch(toastError);
                      }, 600);
                    }}
                  />
                ) : null}
                </div>
              );
            })}
          </div>
        )}
        {segments.length > 0 ? (
          <div className="row">
            <button
              className="btn tiny"
              disabled={segments.some((seg) => !seg.media?.rel)}
              onClick={async () => {
                try {
                  await api.concatSegments(project.id, shot.id);
                  toast("拼好了，已作为新一版预览");
                  await onRefresh();
                } catch (error) {
                  toastError(error);
                }
              }}
            >
              拼成整镜
            </button>
            <span className="label">
              {segments.some((seg) => !seg.media?.rel) ? "还有段没抽" : "按顺序拼接，结果进版本列表"}
            </span>
          </div>
        ) : null}
      </div>

      {shot.from3d && (
        <div className="insp-section">
          <div className="row">
            <IconCamera size={14} />
            <strong style={{ fontSize: 12.5 }}>3D 机位回存</strong>
            <div className="spacer" />
            <button className="btn sm" onClick={onGoDirector}>
              打开 3D 台
            </button>
          </div>
          {shot.from3d.cameraText && (
            <div className="expanded-hint" style={{ maxHeight: 150 }}>
              {shot.from3d.cameraText}
            </div>
          )}
          <div className="row" style={{ marginTop: 8 }}>
            <button
              className="btn ghost sm"
              onClick={() => {
                const line = shot.from3d?.cameraText || "";
                if (!line) return;
                if (text.includes("镜头：")) {
                  toast("已经追加过了");
                  return;
                }
                const next = `${text}\n镜头：${line}`.trim();
                setText(next);
                later(() => api.patchShot(project.id, shot.id, { prompt: next }));
                toast("已追加到提示词末尾");
              }}
            >
              把机位语言追加到提示词
            </button>
            {shot.from3d?.scene ? <span className="tag ok">场号可恢复</span> : null}
          </div>
        </div>
      )}
      </div>
    </div>
  );
}

function highlightExpanded(
  text: string,
  assets: Asset[],
  pics: Map<number, { url?: string; label: string }> = new Map(),
  audios: Map<number, string> = new Map()
) {
  const out: (string | JSX.Element)[] = [];
  const re = /<(Picture|Audio)\s*(\d+)>/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    if (match.index > last) out.push(...boldNames(text.slice(last, match.index), assets));
    const no = Number(match[2]);
    if (match[1] === "Picture") {
      const info = pics.get(no);
      out.push(
        <span className="tok-chip" key={`hp-${no}-${match.index}`} title={info?.label || `图${no}`}>
          {info?.url ? <img src={info.url} alt="" loading="lazy" /> : <em className="mono">图</em>}
          <b className="mono">图{no}</b>
          {info?.label ? <em>{info.label}</em> : null}
        </span>
      );
    } else {
      out.push(
        <span className="tok-chip audio" key={`ha-${no}-${match.index}`}>
          <b className="mono">A{no}</b>
          <em>{audios.get(no) || ""}</em>
        </span>
      );
    }
    last = match.index + match[0].length;
  }
  if (last < text.length) out.push(...boldNames(text.slice(last), assets));
  return out;
}

/** 把「资产名：」加粗（合并预览里认名字用） */
function boldNames(text: string, assets: Asset[]) {
  const parts: (string | JSX.Element)[] = [];
  const names = assets.map((a) => a.name).filter(Boolean).sort((a, b) => b.length - a.length);
  if (!names.length) return [text] as (string | JSX.Element)[];
  const re = new RegExp(`(${names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})：(?=[^\\n]*?)`, "g");
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    if (match.index > last) parts.push(text.slice(last, match.index));
    parts.push(<b key={`bn-${match.index}-${match[1]}`}>{match[0]}</b>);
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}
