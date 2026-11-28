import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api";
import { subscribeToast, toast, toastError } from "./toast";
import type { ComfyStatus, Job, Project, ProjectSummary } from "./types";
import { ProjectsView } from "./views/ProjectsView";
import { AssetsView } from "./views/AssetsView";
import { ShotsView } from "./views/ShotsView";
import { Director3DView } from "./views/Director3DView";
import { StudioView } from "./views/StudioView";
import { IconFolder, IconLayers, IconFilm, IconCube, IconFactory, IconDownload } from "./icons";

export type Tab = "projects" | "assets" | "shots" | "director" | "studio";

const TABS: { key: Tab; label: string; icon: (p: { size?: number }) => JSX.Element }[] = [
  { key: "projects", label: "项目管理", icon: IconFolder },
  { key: "assets", label: "资产库", icon: IconLayers },
  { key: "shots", label: "分镜编辑台", icon: IconFilm },
  { key: "director", label: "3D 导演台", icon: IconCube },
  { key: "studio", label: "生产台", icon: IconFactory }
];

const TAB_TITLE: Record<Tab, string> = {
  projects: "项目管理",
  assets: "资产库",
  shots: "分镜编辑台与预览",
  director: "3D 导演台",
  studio: "生产台"
};

export interface Selection {
  chapterId: string;
  shotId: string;
}

/** 秒数转 m:ss，顶栏计时用 */
function fmtClock(seconds: number) {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function SettingsDialog({ onClose }: { onClose: () => void }) {
  const [form, setForm] = useState({ baseUrl: "", model: "", apiKey: "" });
  const [info, setInfo] = useState<{ hasKey: boolean; keyTail: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void api
      .getSettings()
      .then(({ settings }) => {
        setForm({ baseUrl: settings.translate.baseUrl, model: settings.translate.model, apiKey: "" });
        setInfo({ hasKey: settings.translate.hasKey, keyTail: settings.translate.keyTail });
      })
      .catch(toastError);
  }, []);

  const save = async () => {
    setBusy(true);
    try {
      const { settings } = await api.patchSettings({
        translate: { baseUrl: form.baseUrl, model: form.model, apiKey: form.apiKey }
      });
      setInfo({ hasKey: settings.translate.hasKey, keyTail: settings.translate.keyTail });
      setForm((f) => ({ ...f, apiKey: "" }));
      toast("设置已保存");
      onClose();
    } catch (error) {
      toastError(error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal" style={{ width: 560 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>设置 · 翻译接口</h3>
        </div>
        <div className="modal-body">
          <p className="dialog-hint">
            一键翻译分镜提示词用。填 OpenAI 兼容的地址即可（DeepSeek 就是 https://api.deepseek.com/v1，模型 deepseek-chat）。
            也可以用环境变量 TRANSLATE_API_KEY / TRANSLATE_BASE_URL / TRANSLATE_MODEL。
          </p>
        <div className="field">
          <label>接口地址</label>
          <input
            className="input"
            value={form.baseUrl}
            onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
            placeholder="https://api.deepseek.com/v1"
          />
        </div>
        <div className="field">
          <label>模型</label>
          <input
            className="input"
            value={form.model}
            onChange={(e) => setForm({ ...form, model: e.target.value })}
            placeholder="deepseek-chat"
          />
        </div>
        <div className="field">
          <label>API Key{info?.hasKey ? `（已存：…${info.keyTail}，留空表示不改）` : "（还没填）"}</label>
          <input
            className="input"
            type="password"
            value={form.apiKey}
            onChange={(e) => setForm({ ...form, apiKey: e.target.value })}
            placeholder={info?.hasKey ? "留空表示不改" : "sk-..."}
          />
        </div>
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" disabled={busy} onClick={() => void save()}>
            {busy ? "保存中…" : "保存"}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function App() {
  const [tab, setTab] = useState<Tab>("projects");
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [project, setProject] = useState<Project | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [comfy, setComfy] = useState<ComfyStatus | null>(null);
  const [has3d, setHas3d] = useState(true);
  const [selection, setSelection] = useState<Selection>({ chapterId: "", shotId: "" });
  const [toastMsg, setToastMsg] = useState<{ text: string; error: boolean } | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [tick, setTick] = useState(0);
  const lastProject = useRef<string>("");

  const notify = useCallback((text: string, error = false) => {
    setToastMsg({ text, error });
    window.clearTimeout((notify as any)._t);
    (notify as any)._t = window.setTimeout(() => setToastMsg(null), 3200);
  }, []);

  useEffect(
    () =>
      subscribeToast((m) => {
        notify(m.text, m.error);
      }),
    [notify]
  );

  const reloadProjects = useCallback(async () => {
    try {
      const data = await api.listProjects();
      setProjects(data.projects);
      return data.projects;
    } catch (error) {
      toastError(error);
      return [];
    }
  }, []);

  const reloadProject = useCallback(
    async (id: string) => {
      try {
        const data = await api.getProject(id);
        setProject(data.project);
        lastProject.current = id;
        localStorage.setItem("h3desk:last", id);
        return data.project;
      } catch (error) {
        toastError(error);
        setProject(null);
        return null;
      }
    },
    []
  );

  // 启动：健康检查 + 项目列表 + 恢复上次项目
  useEffect(() => {
    void (async () => {
      try {
        const health = await api.health();
        setHas3d(health.has3d);
      } catch (error) {
        toastError(error);
      }
      const list = await reloadProjects();
      const last = localStorage.getItem("h3desk:last");
      const target = list.find((p) => p.id === last) || list[0];
      if (target) {
        const loaded = await reloadProject(target.id);
        if (loaded && loaded.chapters[0]) {
          setSelection({ chapterId: loaded.chapters[0].id, shotId: loaded.chapters[0].shots[0]?.id || "" });
        }
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ComfyUI 状态
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const status = await api.comfyStatus();
        if (alive) setComfy(status);
      } catch (error) {
        if (alive) setComfy({ error: error instanceof Error ? error.message : String(error) });
      }
    };
    void tick();
    const timer = window.setInterval(tick, 8000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  // 任务队列走 SSE
  useEffect(() => {
    void api.listJobs().then((d) => setJobs(Array.isArray(d.jobs) ? d.jobs : [])).catch(() => {});
    const es = new EventSource("/api/events");
    es.addEventListener("job", (event) => {
      try {
        const job = JSON.parse((event as MessageEvent).data) as Job;
        setJobs((prev) => {
          const next = prev.filter((j) => j.id !== job.id);
          return [job, ...next].slice(0, 80);
        });
        if (job.status === "done" && job.projectId === lastProject.current) {
          void api.getProject(job.projectId).then((d) => setProject(d.project)).catch(() => {});
        }
      } catch {
        /* 忽略坏消息 */
      }
    });
    return () => es.close();
  }, []);

  // 有任务在跑/排队时每秒推进一次，顶栏计时才走
  const busy = jobs.some((j) => j.status === "running" || j.status === "queued");
  useEffect(() => {
    if (!busy) return;
    const timer = window.setInterval(() => setTick((v) => v + 1), 1000);
    return () => window.clearInterval(timer);
  }, [busy]);

  const openProject = useCallback(
    async (id: string) => {
      const loaded = await reloadProject(id);
      if (!loaded) return;
      const chapter = loaded.chapters[0];
      setSelection({ chapterId: chapter?.id || "", shotId: chapter?.shots[0]?.id || "" });
      setTab("shots");
    },
    [reloadProject]
  );

  const patchProject = useCallback(async (body: Partial<Project>) => {
    if (!project) return;
    try {
      const data = await api.patchProject(project.id, body as any);
      setProject(data.project);
    } catch (error) {
      toastError(error);
    }
  }, [project]);

  const runningJob = useMemo(
    () => (jobs || []).find((j) => j.status === "running" && j.projectId === project?.id),
    [jobs, project?.id]
  );

  // 顶栏任务状态：全局找，不限于当前项目
  const runningTask = jobs.find((j) => j.status === "running") || null;
  const queuedCount = jobs.filter((j) => j.status === "queued").length;
  const liveElapsed = runningTask?.startedAt
    ? Math.max(0, Math.floor((Date.now() - Date.parse(runningTask.startedAt)) / 1000))
    : 0;
  const etaSamples = runningTask
    ? jobs.filter((j) => j.status === "done" && j.workflowKey === runningTask.workflowKey && j.elapsed > 3)
    : [];
  const eta = etaSamples.length
    ? Math.round(etaSamples.reduce((sum, j) => sum + j.elapsed, 0) / etaSamples.length)
    : 0;
  const pct = eta ? Math.max(2, Math.min(99, Math.round((liveElapsed / eta) * 100))) : 0;
  void tick;

  const comfyOn = !!comfy && !comfy.error;

  return (
    <div className="shell">
      <nav className="rail">
        <div className="rail-brand" title="MiniMax H3 导演工作台">H3</div>
        {TABS.map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            className={`rail-btn${tab === key ? " active" : ""}`}
            onClick={() => setTab(key)}
            disabled={!project && key !== "projects"}
          >
            <Icon size={19} />
            <span className="tip">{label}</span>
          </button>
        ))}
        <div className="rail-spacer" />
        {runningJob && <span className="tag accent mono" title="正在跑">·</span>}
        <span className={`rail-dot ${comfyOn ? "on" : "off"}`} title={comfyOn ? `ComfyUI 在线 · ${comfy?.gpu || ""}` : "ComfyUI 离线"} />
      </nav>

      <div className="main">
        <header className="topbar">
          <h2>{TAB_TITLE[tab]}</h2>
          {project && <span className="sub">/ {project.title}</span>}
          <div className="topbar-right">
            {runningTask ? (
              <div className="task-chip" title={`${runningTask.label || runningTask.kind} · ${runningTask.projectTitle || ""}`}>
                <span className="dot" />
                <span className="tt">运行中 · {runningTask.label || runningTask.kind}</span>
                {runningTask.projectId !== project?.id && runningTask.projectTitle && (
                  <span className="sub">{runningTask.projectTitle}</span>
                )}
                <span className="mono">
                  {fmtClock(liveElapsed)}
                  {eta ? ` / ~${fmtClock(eta)}` : ""}
                </span>
                {eta ? (
                  <span className="progress">
                    <i style={{ width: `${pct}%`, animation: "none" }} />
                  </span>
                ) : (
                  <span className="progress">
                    <i />
                  </span>
                )}
                {eta > 0 && <span className="mono">{pct}%</span>}
                {queuedCount > 0 && <span className="mono queued">+{queuedCount}</span>}
              </div>
            ) : (
              <span className="tag">{queuedCount > 0 ? `${queuedCount} 个排队` : "空闲"}</span>
            )}
            {comfy && (
              <span className={`tag ${comfyOn ? "ok" : "err"}`} title={comfy.error || ""}>
                {comfyOn ? `ComfyUI · ${comfy.gpu || "GPU"}` : "ComfyUI 离线"}
              </span>
            )}
            {project && (
              <button
                className="btn ghost sm"
                title="在资源管理器里打开这个项目的文件夹（素材、预览、成品都在里面）"
                onClick={() => {
                  void api
                    .reveal(project.id)
                    .then(() => toast("已在资源管理器里打开项目文件夹"))
                    .catch(toastError);
                }}
              >
                <IconFolder size={14} /> 打开文件夹
              </button>
            )}
            {project && (
              <a className="btn ghost sm" href={`/api/projects/${project.id}/export`} title="打包导出整个项目（含素材与视频）">
                <IconDownload size={14} /> 导出 zip
              </a>
            )}
            <button className="btn ghost sm" title="设置（翻译接口）" onClick={() => setShowSettings(true)}>
              设置
            </button>
          </div>
        </header>

        <div className="view">
          {tab === "projects" && (
            <ProjectsView
              projects={projects}
              currentId={project?.id || ""}
              onRefresh={reloadProjects}
              onOpen={openProject}
            />
          )}

          {tab !== "projects" && !project && <div className="empty">还没有选项目</div>}

          {project && tab === "assets" && (
            <AssetsView project={project} setProject={setProject} jobs={jobs} />
          )}

          {project && tab === "shots" && (
            <ShotsView
              project={project}
              setProject={setProject}
              patchProject={patchProject}
              jobs={jobs}
              selection={selection}
              setSelection={setSelection}
              onGoDirector={() => setTab("director")}
              onGoStudio={() => setTab("studio")}
            />
          )}

          {project && tab === "director" && (
            <Director3DView
              project={project}
              setProject={setProject}
              selection={selection}
              has3d={has3d}
              onBack={() => setTab("shots")}
            />
          )}

          {project && tab === "studio" && (
            <StudioView project={project} setProject={setProject} patchProject={patchProject} jobs={jobs} />
          )}
        </div>
      </div>

      {showSettings && <SettingsDialog onClose={() => setShowSettings(false)} />}

      {toastMsg && <div className={`toast${toastMsg.error ? " err" : ""}`}>{toastMsg.text}</div>}
    </div>
  );
}
