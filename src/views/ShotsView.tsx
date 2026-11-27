import { useEffect, useMemo, useRef, useState } from "react";
import { api, mediaUrl } from "../api";
import { toast, toastError } from "../toast";
import type { Aspect, Asset, Job, Project, Shot } from "../types";
import type { Selection } from "../App";
import { IconCamera, IconPlay, IconPlus, IconCopy, IconTrash, IconSpark, IconFilm } from "../icons";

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
            onGoDirector={onGoDirector}
            onGoStudio={onGoStudio}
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
          <ShotInspector project={project} shot={shot} onRefresh={refresh} onGoDirector={onGoDirector} setSelection={setSelection} chapterId={chapter.id} />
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
  onGoDirector,
  onGoStudio
}: {
  project: Project;
  chapterTitle: string;
  shot: Shot;
  jobs: Job[];
  onRefresh: () => Promise<Project>;
  onGoDirector: () => void;
  onGoStudio: () => void;
}) {
  const [title, setTitle] = useState(shot.title);
  const [aspect, setAspect] = useState<Aspect>(shot.aspect || project.aspect);
  const [length, setLength] = useState(shot.length || 124);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setTitle(shot.title);
    setAspect(shot.aspect || project.aspect);
    setLength(shot.length || 124);
  }, [shot.id, shot.title, shot.aspect, shot.length, project.aspect]);

  const previewJob = jobs.find(
    (j) => j.shotId === shot.id && j.kind === "preview" && (j.status === "running" || j.status === "queued")
  );
  const finalJob = jobs.find(
    (j) => j.shotId === shot.id && j.kind === "final" && (j.status === "running" || j.status === "queued")
  );

  const patch = async (body: Partial<Shot>) => {
    try {
      await api.patchShot(project.id, shot.id, body);
      await onRefresh();
    } catch (error) {
      toastError(error);
    }
  };

  const runPreview = async () => {
    setBusy(true);
    try {
      await api.previewShot(project.id, shot.id);
      toast("预览已排队（4 步 / 5 秒）");
    } catch (error) {
      toastError(error);
    } finally {
      setBusy(false);
    }
  };

  const videoSrc = shot.preview?.rel
    ? mediaUrl(project.id, shot.preview.rel)
    : shot.final?.rel
      ? mediaUrl(project.id, shot.final.rel)
      : "";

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
        <select
          className="select"
          style={{ width: 84, height: 28, padding: "0 8px" }}
          value={aspect}
          onChange={(e) => {
            const next = e.target.value as Aspect;
            setAspect(next);
            void patch({ aspect: next });
          }}
        >
          {ASPECTS.map((a) => (
            <option key={a} value={a}>
              {a}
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
            value={length}
            onChange={(e) => setLength(Number(e.target.value))}
            onBlur={() => length !== shot.length && void patch({ length })}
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

        {!previewJob && !finalJob && videoSrc && (
          <div className="frame" style={{ aspectRatio: aspect.replace(":", " / ") }}>
            <video key={videoSrc} src={videoSrc} controls autoPlay loop muted playsInline poster={posterSrc || undefined} />
          </div>
        )}

        {!previewJob && !finalJob && !videoSrc && (
          <div className="frame" style={{ aspectRatio: aspect.replace(":", " / "), minWidth: 300 }}>
            {posterSrc ? (
              <img src={posterSrc} alt="3D 机位" />
            ) : (
              <div className="placeholder">
                <IconFilm size={24} />
                <div>这个镜头还没出片</div>
                <div style={{ fontSize: 11.5 }}>写提示词 → 一键预览（4 步，约 5 秒）</div>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="stage-foot">
        <button className="btn primary" onClick={() => void runPreview()} disabled={busy || !!previewJob}>
          <IconPlay size={13} /> {previewJob ? "预览中…" : "一键预览"}
        </button>
        <button className="btn" onClick={onGoDirector}>
          <IconCamera size={14} /> 去 3D 台调整
        </button>
        <button className="btn" onClick={onGoStudio}>
          去生产台
        </button>
        <div className="spacer" />
        <span className="meta-chip mono">{shot.preview?.at ? `预览 ${new Date(shot.preview.at).toLocaleTimeString("zh-CN")}` : "无预览"}</span>
        <span className="meta-chip mono">{shot.final?.at ? "已有成品" : "无成品"}</span>
        {shot.from3d && <span className="tag accent">3D 场号已存</span>}
      </div>
    </div>
  );
}

function ShotInspector({
  project,
  shot,
  onRefresh,
  onGoDirector,
  setSelection,
  chapterId
}: {
  project: Project;
  shot: Shot;
  onRefresh: () => Promise<Project>;
  onGoDirector: () => void;
  setSelection: (s: Selection) => void;
  chapterId: string;
}) {
  const [text, setText] = useState(shot.prompt);
  const [showExpanded, setShowExpanded] = useState(true);
  const [mention, setMention] = useState<{ query: string; start: number; index: number } | null>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const timer = useRef<number>(0);

  useEffect(() => {
    setText(shot.prompt);
    setMention(null);
  }, [shot.id]);

  // 停止输入 600ms 落盘
  useEffect(() => {
    if (text === shot.prompt) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      void api.patchShot(project.id, shot.id, { prompt: text }).catch(toastError);
    }, 600);
    return () => window.clearTimeout(timer.current);
  }, [text]);

  const assets = project.assets;
  const candidates = useMemo(() => {
    if (!mention) return [];
    const q = mention.query.toLowerCase();
    return assets.filter((a) => !q || a.name.toLowerCase().includes(q) || a.type.toLowerCase().includes(q)).slice(0, 8);
  }, [mention, assets]);

  const onInput = (value: string, caret: number) => {
    setText(value);
    const before = value.slice(0, caret);
    const m = /@([\u4e00-\u9fa5A-Za-z0-9_\-]*)$/.exec(before);
    if (m) setMention({ query: m[1], start: caret - m[0].length, index: 0 });
    else setMention(null);
  };

  const insertMention = (asset: Asset) => {
    if (!mention) return;
    const area = areaRef.current;
    const caret = area?.selectionStart ?? text.length;
    const next = text.slice(0, mention.start) + `@${asset.name} ` + text.slice(caret);
    setText(next);
    setMention(null);
    requestAnimationFrame(() => {
      area?.focus();
      const pos = mention.start + asset.name.length + 2;
      area?.setSelectionRange(pos, pos);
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

  const expanded = expandPrompt(project, text);
  const referenced = assets.filter((a) => new RegExp(`@${a.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`).test(text));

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
        <div className="prompt-wrap">
          <textarea
            ref={areaRef}
            className="prompt-area"
            value={text}
            placeholder="画面：… 人物：@角色名 动作：… 镜头：… 光线：… 声音：…"
            onChange={(e) => onInput(e.target.value, e.target.selectionStart ?? 0)}
            onKeyDown={(e) => {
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
            }}
            onBlur={() => window.setTimeout(() => setMention(null), 160)}
          />
          {mention && candidates.length > 0 && (
            <div className="mention-pop">
              <div className="mp-head">引用资产（↑↓ 选择，Enter 插入）</div>
              {candidates.map((a, i) => {
                const cover = a.variants.find((v) => v.id === a.cover) || a.variants[0];
                return (
                  <div
                    key={a.id}
                    className={`mention-item${i === mention.index ? " on" : ""}`}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      insertMention(a);
                    }}
                  >
                    {cover?.url ? <img className="thumb" src={cover.url} alt="" /> : <span className="thumb" />}
                    <span className="nm">@{a.name}</span>
                    <span className="ty">{a.type === "character" ? "角色" : a.type === "scene" ? "场景" : "道具"}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="row" style={{ marginTop: 8 }}>
          <button className="btn ghost sm" onClick={() => setShowExpanded((v) => !v)}>
            {showExpanded ? "收起展开预览" : "展开预览"}
          </button>
          <span className="mono" style={{ fontSize: 11, color: "var(--faint)" }}>
            {text.length} 字 → 投递 {expanded.length} 字
          </span>
          <div className="spacer" />
          {referenced.map((a) => (
            <span key={a.id} className="tag accent">
              @{a.name}
            </span>
          ))}
        </div>

        {showExpanded && (
          <div className="expanded-hint">
            {expanded ? highlightExpanded(expanded, assets) : "（空）"}
          </div>
        )}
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
                const line = shot.from3d?.cameraText ? `\n镜头：${shot.from3d.cameraText}` : "";
                setText((prev) => (prev.includes("镜头：") ? prev : prev + line));
                toast("已追加到提示词");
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
