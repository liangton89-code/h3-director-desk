import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api";
import { subscribeToast, toastError } from "./toast";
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

export default function App() {
  const [tab, setTab] = useState<Tab>("projects");
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [project, setProject] = useState<Project | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [comfy, setComfy] = useState<ComfyStatus | null>(null);
  const [has3d, setHas3d] = useState(true);
  const [selection, setSelection] = useState<Selection>({ chapterId: "", shotId: "" });
  const [toastMsg, setToastMsg] = useState<{ text: string; error: boolean } | null>(null);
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
            {runningJob && (
              <span className="tag accent">{runningJob.label} 运行中 {runningJob.elapsed}s</span>
            )}
            {comfy && (
              <span className={`tag ${comfyOn ? "ok" : "err"}`} title={comfy.error || ""}>
                {comfyOn ? `ComfyUI · ${comfy.gpu || "GPU"}` : "ComfyUI 离线"}
              </span>
            )}
            {project && (
              <a className="btn ghost sm" href={`/api/projects/${project.id}/export`} title="打包导出整个项目（含素材与视频）">
                <IconDownload size={14} /> 导出 zip
              </a>
            )}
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

      {toastMsg && <div className={`toast${toastMsg.error ? " err" : ""}`}>{toastMsg.text}</div>}
    </div>
  );
}
