import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api, mediaUrl } from "../api";
import { toast, toastError } from "../toast";
import type { Aspect, Asset, Job, Project, Shot, ShotEditClip, ShotFields } from "../types";
import type { Selection } from "../App";
import { IconCamera, IconPlay, IconPlus, IconCopy, IconTrash, IconSpark, IconFilm, IconLayers, IconFolder } from "../icons";

const ASPECTS: Aspect[] = ["9:16", "16:9", "1:1", "4:3"];
const SHOOT_FPS = 24;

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
  onGoStudio
}: {
  project: Project;
  setProject: (p: Project) => void;
  patchProject: (body: Partial<Project>) => Promise<void>;
  jobs: Job[];
  selection: Selection;
  setSelection: (s: Selection) => void;
  onGoDirector: () => void;
  onGoStudio: () => void;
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
          <ShotInspector project={project} shot={shot} onRefresh={refresh} onGoDirector={onGoDirector} setSelection={setSelection} chapterId={chapter.id} flushRef={promptFlush} jobs={jobs} />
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
  const [bgBusy, setBgBusy] = useState(false);
  const [upBusy, setUpBusy] = useState(false);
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

  const runUpscale = async () => {
    if (!videoSrc) return;
    setUpBusy(true);
    try {
      const source = shot.preview?.rel ? "preview" : "final";
      await api.upscaleShot(project.id, shot.id, { source });
      toast("已排上超分（RelayVSR 2×），出好会填进这一镜");
      await onRefresh();
    } catch (error) {
      toastError(error);
    } finally {
      setUpBusy(false);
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
      await api.previewShot(project.id, shot.id);
      toast(`预览已排队（${project.workflows?.preview || "h3-sequence-api"}）`);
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
          title="出片画布分辨率（预览、分段重抽都跟着它；越往右越慢）"
          style={{ width: 78, height: 28, padding: "0 8px" }}
          value={project.resolution || "360P"}
          onChange={(e) => {
            const next = e.target.value;
            void onProjectPatch({ resolution: next }).then(() => toast(`分辨率改为 ${next}`));
          }}
        >
          {["360P", "416P", "480P", "540P", "640P", "720P", "768P", "832P", "928P", "1024P", "1080P"].map((r) => (
            <option key={r} value={r}>
              {r}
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
        {(previewJob || finalJob) && (
          <div style={{ width: "100%", maxWidth: 900 }}>
            <div className="row" style={{ marginBottom: 10 }}>
              <span className="tag warn">
                {previewJob ? "预览" : "生产"} {previewJob?.status === "queued" || finalJob?.status === "queued" ? "排队中" : "渲染中"}
              </span>
              <span className="mono" style={{ fontSize: 11.5, color: "var(--faint)" }}>
                {(previewJob || finalJob)!.elapsed}s · {(previewJob || finalJob)!.workflowKey}
              </span>
              <div className="progress">
                <i />
              </div>
            </div>
            <div className="frame">
              <div className="placeholder">
                <IconSpark size={22} />
                <div>ComfyUI 正在跑，出片后自动播放</div>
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
                    <span className="mono">{v.workflowKey}</span>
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
                写提示词 → 一键预览（{project.workflows?.preview || "h3-sequence-api"}）
              </div>
              </div>
            )}
          </div>
        )}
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
        <button
          className="btn"
          onClick={() => void runUpscale()}
          disabled={!videoSrc || upBusy || !!upscaleJob}
          title="把这条片子拉到 RelayVSR 做成 2 倍分辨率（检查完再交付）"
        >
          <IconSpark size={13} /> {upscaleJob ? "超分中…" : "2× 超分"}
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
        {shot.from3d && <span className="tag accent">3D 场号已存</span>}
        {shot.useEnglish && shot.promptEn ? <span className="tag ok" title="预览/生产投给 ComfyUI 的是英文版">用英文版</span> : null}
      </div>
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
    const l = lines[idx].replace(/[。.]\s*$/, "");
    lines[idx] = /[；;]\s*$/.test(l) ? `${l}${line}。` : `${l}；${line}。`;
    return lines.join("\n");
  }
  const head = lines.findIndex((l) => l.trim().startsWith("【"));
  lines.splice(head >= 0 ? head + 1 : 0, 0, `参考图清单：${line}。`);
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
  out = out.replace(new RegExp(`[；;]?\\s*图\\s*${no}\\s*[=＝:：][^；;。\\n]*[；;。]?`, "g"), "");
  out = out.replace(new RegExp(`[；;]?\\s*<Picture\\s*${no}>\\s*[=＝:：][^；;。\\n]*[；;。]?`, "g"), "");
  out = out.replace(new RegExp(`\\s*<Picture\\s*${no}>`, "g"), "");
  out = out.replace(new RegExp(`\\s*@${esc}(?![\\w-])`, "g"), "");
  // 清单分隔符清理：连续分号、行尾悬空分号
  out = out.replace(/[；;]{2,}/g, "；").replace(/[；;]\s*(\n|$)/g, "$1");
  return out;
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
    for (const hit of line.matchAll(/<Audio\s*(\d+)>/g)) {
      const seat = Number(hit[1]);
      if (!seat) continue;
      const subjectNo = Number((line.match(/<Subject\s*(\d+)>/) || [])[1] || 0);
      const subjectAsset = subjectNo ? subjects.get(subjectNo) || null : null;
      const asset = assetOfAudioLine(line, assets) || subjectAsset;
      const declares = /<Audio\s*\d+>\s*(?:=|＝|是|:|：|is\b)/i.test(line);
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
  jobs: Job[];
}) {
  const [text, setText] = useState(shot.prompt);
  const [showExpanded, setShowExpanded] = useState(false);
  const [mention, setMention] = useState<{ query: string; start: number; index: number } | null>(null);
  const boxes = useRef<Partial<Record<string, HTMLTextAreaElement | null>>>({});
  const timer = useRef<number>(0);
  const [dirty, setDirty] = useState(false);
  const [enBusy, setEnBusy] = useState(false);
  const [showEn, setShowEn] = useState(false);
  const [enText, setEnText] = useState(shot.promptEn || "");
  /** 中文改过、英文还是旧译文 */
  const enStale = Boolean(shot.promptEn) && shot.promptEnSrc !== text;

  useEffect(() => {
    setText(shot.prompt);
    setMention(null);
    setDirty(false);
    setEnText(shot.promptEn || "");
  }, [shot.id, shot.prompt, shot.promptEn]);

  const source = text;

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

  /** 立即落盘当前文本（不等防抖）；手动保存和预览前都走它 */
  const flush = async () => {
    window.clearTimeout(timer.current);
    if (text === shot.prompt && !dirty) return;
    await api.patchShot(project.id, shot.id, { prompt: text });
    setDirty(false);
    await onRefresh();
  };
  flushRef.current = flush;

  /** 一键翻译：先把中文存好，再译，再把英文存进这一镜 */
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
      const { en } = await api.translate(src);
      await api.patchShot(project.id, shot.id, { promptEn: en, promptEnSrc: src, useEnglish: true });
      setEnText(en);
      setShowEn(true);
      setDirty(false);
      await onRefresh();
      toast("英文版好了，预览和出片都用它");
    } catch (error) {
      toastError(error);
    } finally {
      setEnBusy(false);
    }
  };

  const assets = project.assets;

  // 参考图清单（段头里的 图N=文件名）→ 资产到 <Picture N> 的映射
  const pictureIndex = assetPictureMap(
    parseSix(text)?.preamble || text.split("\n").find((l) => l.includes("参考图清单")) || "",
    assets
  );
  const pictureMap = pictureIndex.map;
  const missingPictures = pictureIndex.missing;
  const audioSlots = audioSlotsOf(text, assets);
  // 已经绑了参考音、但这镜还没写的角色：下面直接列出来一键加
  const usedVoiceIds = new Set(audioSlots.map((s) => s.asset?.id).filter(Boolean));
  const voiceReady = assets.filter((a) => a.type === "character" && a.voice?.referenceFile && !usedVoiceIds.has(a.id));
  // H3 靠提示词里的 (S1)/(S2) 说话人标记或 @角色 来锁定音色；都没有就不生效
  const hasSpeakerLabel = /\(\s*S\d+\s*\)/i.test(text);
  const pictureNo = (asset: Asset) => {
    const known = pictureMap.get(asset.id);
    if (known) return known;
    const used = [...pictureMap.values()];
    return (used.length ? Math.max(...used) : 0) + 1;
  };

  /** 把资产同步补进英文本子（出片实际用的是它）：清单条目 + 正文 <Picture N> */
  const syncEnAddPicture = (asset: Asset) => {
    if (!shot.promptEn) return;
    const items = parsePictureList(enText);
    const known = items.find((i) => matchScore(i.file, asset.name) > 0);
    const no = known ? known.no : enPictureNo(enText, asset.name);
    let next = known ? enText : ensurePictureInText(enText, no, asset.name);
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

  /** 把资产加进本镜：补一条参考图清单，并在正文末尾插 <Picture N> */
  const addMaterial = (asset: Asset) => {
    const no = pictureNo(asset);
    const already = new RegExp(`<Picture\\s*${no}>`).test(text);
    let next = ensurePictureInText(text, no, asset.name);
    if (!already) next = `${next.replace(/\s+$/, "")}\n<Picture ${no}>`;
    setText(next);
    setDirty(true);
    syncEnAddPicture(asset);
    later(() => api.patchShot(project.id, shot.id, { prompt: next }));
    toast(`已把「${asset.name}」加进本镜（<Picture ${no}>）`);
  };

  /** 从本镜摘掉：删清单条目、<Picture N> 和 @名字 */
  const removeMaterial = (asset: Asset) => {
    const no = pictureMap.get(asset.id);
    const atHit = atRegexp(asset).test(text);
    if (!no && !atHit) {
      toast("这镜只是在正文里提到了它，提示词里没有引用，不用删");
      return;
    }
    const next = dropPictureFromText(text, no || 0, asset.name);
    setText(next);
    setDirty(true);
    syncEnDropPicture(asset);
    later(() => api.patchShot(project.id, shot.id, { prompt: next }));
    // 首帧用的就是它，一起清掉，免得还挂着已删的素材
    if (shot.firstFrame?.type === "asset" && shot.firstFrame.assetId === asset.id) {
      void api.patchShot(project.id, shot.id, { firstFrame: null }).then(onRefresh).catch(toastError);
    }
    toast(`已从本镜摘掉「${asset.name}」`);
  };

  /** 把某个角色的音色参考加进本镜：subject_definitions 里补一行 <Audio N> 声明 */
  const addVoiceRef = (asset: Asset) => {
    const seat = nextAudioSeat(text);
    const next = appendToSection(text, "subject_definitions", audioLineZh(seat, asset));
    setText(next);
    setDirty(true);
    if (shot.promptEn) {
      const enSeat = nextAudioSeat(enText);
      const enNext = appendToSection(enText, "subject_definitions", audioLineEn(enSeat, asset));
      setEnText(enNext);
      later(() => api.patchShot(project.id, shot.id, { promptEn: enNext }));
    }
    later(() => api.patchShot(project.id, shot.id, { prompt: next }));
    toast(`已把「${asset.name}」的音色参考加进本镜（<Audio ${seat}>）`);
  };

  /** 从电脑选图直接加进本镜：先建成资产（一张图一个资产），再补进参考图清单 */
  const matInput = useRef<HTMLInputElement | null>(null);
  const [matBusy, setMatBusy] = useState(false);
  const guessType = (fileName: string): Asset["type"] => {
    if (/角色|人物|主角|配角|C0?\d|CHAR/i.test(fileName)) return "character";
    if (/道具|物件|PROP/i.test(fileName)) return "prop";
    return "scene";
  };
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

  const insertMention = (asset: Asset) => {
    if (!mention) return;
    const el = boxes.current.free;
    const caret = el?.selectionStart ?? text.length;
    const no = pictureNo(asset);
    const token = `<Picture ${no}>`;
    const bare = text.slice(0, mention.start) + token + text.slice(caret);
    // 清单里没有的素材，顺便补进参考图清单，编号才站得住
    let next = pictureMap.has(asset.id) ? bare : ensurePictureInText(bare, no, asset.name);
    // @ 一个有音色的角色：顺手把 <Audio N> 声明补进去，不写就只能出静音
    if (asset.type === "character" && asset.voice?.referenceFile && !audioDeclaredFor(next, asset.name)) {
      next = appendToSection(next, "subject_definitions", audioLineZh(nextAudioSeat(next), asset));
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
      const target = boxes.current.free;
      target?.focus();
      const pos = mention.start + token.length;
      target?.setSelectionRange(pos, pos);
    });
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

  const onFieldKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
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
                <span className="px">{`<Picture ${no}>`}</span>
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

      <div className="insp-section grow">
        <div className="row" style={{ marginBottom: 8 }}>
          <span className="label">提示词（H3 原文，写什么就存什么）</span>
          <div className="spacer" />
          <span className="mono" style={{ fontSize: 11, color: "var(--faint)" }}>
            {source.length} 字 → 投递 {expanded.length} 字
          </span>
        </div>

        <div className="prompt-wrap">
          <textarea
            ref={(el) => {
              boxes.current.free = el;
            }}
            className="prompt-area tall"
            value={text}
            placeholder="整段粘贴 / 手写 H3 提示词：段头＋参考图清单＋六段正文。输入 @ 可插入 <Picture N>。"
            onChange={(e) => onEdit(e.target.value, e.target.selectionStart ?? 0)}
            onKeyDown={onFieldKeyDown}
            onBlur={() => window.setTimeout(() => setMention(null), 160)}
          />
          {mention && candidates.length > 0 && renderMention()}
        </div>

        <div className="row" style={{ marginTop: 8 }}>
          <button className="btn ghost sm" onClick={() => setShowExpanded((v) => !v)}>
            {showExpanded ? "收起合并预览" : "看合并后的提示词"}
          </button>
          <div className="spacer" />
          {referenced.map((a) => (
            <span key={a.id} className="tag accent">
              {a.name}
            </span>
          ))}
        </div>

        {showExpanded && (
          <div className="expanded-hint">
            {expanded ? highlightExpanded(expanded, assets) : "（空）"}
          </div>
        )}

        {/* 英文版：一键翻译，预览/生产可以直接用英文那版 */}
        <div className="row" style={{ marginTop: 10 }}>
          <label className="check-row" title="把上面的中文提示词翻成英文（标记与段名原样保留）">
            <input type="checkbox" checked={Boolean(shot.useEnglish)} onChange={(e) => void patch({ useEnglish: e.target.checked })} />
            出片用英文版
          </label>
          <div className="spacer" />
          <button className="btn ghost sm" disabled={enBusy} onClick={() => void translateToEn()}>
            {enBusy ? "翻译中…" : shot.promptEn ? "重译成英文" : "一键翻译成英文"}
          </button>
          {shot.promptEn ? (
            <button className="btn ghost sm" onClick={() => setShowEn((v) => !v)}>
              {showEn ? "收起英文" : "看英文版"}
            </button>
          ) : null}
        </div>
        {enStale && shot.promptEn ? (
          <div className="hint">中文改过了，英文还是旧译文 — 点「重译成英文」才跟上</div>
        ) : null}
        {showEn && shot.promptEn ? (
          <textarea
            className="prompt-area en"
            value={enText}
            onChange={(e) => {
              const next = e.target.value;
              setEnText(next);
              later(() => api.patchShot(project.id, shot.id, { promptEn: next, promptEnSrc: text }));
            }}
            placeholder="英文版（可直接改）"
          />
        ) : null}
      </div>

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

      <div className="insp-section">
        <div className="row">
          <span className="label">本镜用到的素材</span>
          <div className="spacer" />
          <span className="label">{materials.length + missingPictures.length + (shot.from3d?.rel ? 1 : 0)} 个</span>
          <select
            className="select"
            style={{ width: 108, height: 26, padding: "0 7px" }}
            value=""
            title="把已有资产加进这个镜头（补进参考图清单并插入 <Picture N>）"
            onChange={(e) => {
              const hit = assets.find((a) => a.id === e.target.value);
              if (hit) addMaterial(hit);
              e.target.value = "";
            }}
          >
            <option value="">+ 加素材</option>
            {assets
              .filter((a) => !materials.some((m) => m.asset.id === a.id))
              .map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
          </select>
          <button
            className="btn ghost sm"
            title="从电脑里选图片/视频加进本镜（会同时存进资产库）"
            disabled={matBusy}
            onClick={() => matInput.current?.click()}
          >
            {matBusy ? "导入中…" : "从电脑选"}
          </button>
          <input
            ref={matInput}
            type="file"
            multiple
            accept="image/*,video/*"
            style={{ display: "none" }}
            onChange={(e) => void pickMaterials(e.target.files)}
          />
        </div>
        <div className="mat-grid">
          {materials.map(({ asset, role }) => {
            const v = asset.variants.find((x) => x.id === asset.cover) || asset.variants[0];
            return (
              <div key={asset.id} className="mat-card" title={asset.desc || asset.name}>
                <div className="mat-img">
                  {v?.url ? <img src={v.url} alt="" loading="lazy" /> : <div className="ff-empty">无图</div>}
                  <button
                    className="mat-del"
                    title="从本镜摘掉这个素材（删清单条目、<Picture N> 和 @名字）"
                    onClick={() => removeMaterial(asset)}
                  >
                    ×
                  </button>
                </div>
                <div className="mat-cap">
                  <span>{asset.name}</span>
                  <span className="mono">{role}</span>
                </div>
              </div>
            );
          })}
          {missingPictures.map((m) => (
            <div
              key={`miss-${m.no}`}
              className="mat-card missing"
              title={`参考图清单里写了 ${m.file}，但资产库里没有对应的资产。去资产库导入这张图，或者把清单里的文件名改成已有资产名。`}
            >
              <div className="mat-img">
                <div className="ff-empty">没导入</div>
              </div>
              <div className="mat-cap">
                <span>{m.file.replace(/\.[a-z0-9]{2,4}$/i, "")}</span>
                <span className="mono">图{m.no} · 缺资产</span>
              </div>
            </div>
          ))}
          {shot.from3d?.rel ? (
            <div className="mat-card" title="3D 台回存的机位截图">
              <div className="mat-img">
                <img src={mediaUrl(project.id, shot.from3d.rel)} alt="" loading="lazy" />
              </div>
              <div className="mat-cap">
                <span>机位截图</span>
                <span className="mono">3D</span>
              </div>
            </div>
          ) : null}
        </div>
        {!materials.length && !missingPictures.length && !shot.from3d?.rel && (
          <div style={{ fontSize: 11, color: "var(--faint)", marginTop: 6 }}>
            提示词里 @ 一个资产，这里就会显示它的缩略图。
          </div>
        )}
        {missingPictures.length > 0 && (
          <div style={{ fontSize: 11, color: "var(--warn, #d3a13f)", marginTop: 6 }}>
            有 {missingPictures.length} 张参考图在资产库里找不到，去资产库按文件名导入就行。
          </div>
        )}

        <div className="row" style={{ marginTop: 10 }}>
          <span className="label">本镜的声音</span>
          <div className="spacer" />
          <span className="label">
            {audioSlots.filter((s) => s.mode === "reference").length} 个克隆 / {audioSlots.length} 个
          </span>
          <select
            className="select"
            style={{ width: 118, height: 26, padding: "0 7px" }}
            value=""
            title="把某个角色的音色参考加进这个镜头（在 subject_definitions 补一行 <Audio N>）"
            onChange={(e) => {
              const hit = assets.find((a) => a.id === e.target.value);
              if (hit) addVoiceRef(hit);
              e.target.value = "";
            }}
          >
            <option value="">+ 加音色参考</option>
            {assets
              .filter((a) => a.type === "character")
              .map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                  {a.voice?.referenceFile ? "" : "（没绑参考音）"}
                </option>
              ))}
          </select>
        </div>
        {voiceReady.length > 0 && (
          <div className="row" style={{ marginTop: 6, flexWrap: "wrap", gap: 6 }}>
            <span style={{ fontSize: 11, color: "var(--faint)" }}>已绑参考音、这镜还没用：</span>
            {voiceReady.map((a) => (
              <button key={`vr-${a.id}`} className="btn ghost sm" onClick={() => addVoiceRef(a)} title="把这个角色的音色参考补进本镜">
                + {a.name}
              </button>
            ))}
          </div>
        )}
        {audioSlots.length === 0 && (
          <div style={{ fontSize: 11, color: "var(--faint)", marginTop: 6, lineHeight: 1.55 }}>
            这一镜的提示词里还没有 &lt;Audio N&gt; 配音声明，H3 会自己现编声音。
            从上面的下拉选一个角色，或者点下面带「已绑参考音」的按钮加进来。
          </div>
        )}
        {audioSlots.length > 0 ? (
          <>
            {audioSlots.map((slot) => (              <div key={`audio-${slot.seat}`} className="sound-row" style={{ marginTop: 6 }}>
                <div className="sound-meta">
                  <span className="mono">A{slot.seat}</span>
                  <span className="nm">{slot.name}</span>
                  {slot.mode === "reference" ? (
                    <span className="tag ok">
                      克隆{slot.seconds ? ` ${slot.seconds.toFixed(1)}s` : ""}
                    </span>
                  ) : (
                    <span className="tag warn">只有描述，没参考音</span>
                  )}
                </div>
                {slot.url ? (
                  <audio controls preload="none" src={slot.url} />
                ) : (
                  <div style={{ fontSize: 11, color: "var(--faint)", lineHeight: 1.5 }}>
                    {slot.asset
                      ? "去资产库给这个角色传一段录音（或生成试音后点「设为参考音」），出片才会真克隆。"
                      : "资产库里没有这个角色，先导入它。"}
                  </div>
                )}
              </div>
            ))}
            {!hasSpeakerLabel && (
              <div style={{ fontSize: 11, color: "var(--warn, #d3a13f)", marginTop: 6, lineHeight: 1.55 }}>
                提示词里没写 (S1)/(S2) 这种说话人标记，H3 不会把音色对上去。
                在台词前面加上「（S1）说：」或「@林澈 说：」这类标记再出片。
              </div>
            )}
          </>
        ) : null}
        {audioSlots.length === 0 && (
          <div style={{ fontSize: 11, color: "var(--faint)", marginTop: 6, lineHeight: 1.55 }}>
            这镜还没绑音色。点上面「+ 加音色参考」选角色，会在 subject_definitions 里补一行 &lt;Audio N&gt;，出片才按克隆音色说话。
          </div>
        )}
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
  );
}

function highlightExpanded(text: string, assets: Asset[]) {
  if (!assets.length) return text;
  const names = assets.map((a) => a.name).filter(Boolean).sort((a, b) => b.length - a.length);
  if (!names.length) return text;
  const re = new RegExp(`(${names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})：(?=[^\\n]*?)`, "g");
  const parts: (string | JSX.Element)[] = [];
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    if (match.index > last) parts.push(text.slice(last, match.index));
    parts.push(<b key={`${match.index}-${match[1]}`}>{match[0]}</b>);
    last = match.index + match[0].length;
  }
  parts.push(text.slice(last));
  return parts;
}
