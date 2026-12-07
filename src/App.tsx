import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, agent as agentApi, engine as engineApi, tela as telaApi } from "./api";
import { subscribeToast, toast, toastError } from "./toast";
import { linkDetail, linkText } from "./agentLink";
import type { AgentLinkStatus, ComfyStatus, EngineStatus, Job, PrecheckResult, Project, ProjectSummary, TelaStatus } from "./types";
import { ProjectsView } from "./views/ProjectsView";
import { AssetsView } from "./views/AssetsView";
import { ShotsView } from "./views/ShotsView";
import { Director3DView } from "./views/Director3DView";
import { StudioView } from "./views/StudioView";
import { PrecheckDialog } from "./views/PrecheckDialog";
import { ImageView } from "./views/ImageView";
import TimelineView from "./views/TimelineView";
import WorkflowsView from "./views/WorkflowsView";
import CopilotDock from "./views/CopilotDock";
import WorkflowSettings from "./views/WorkflowSettings";
import { IconFolder, IconLayers, IconFilm, IconCube, IconFactory, IconDownload, IconImage, IconClock, IconSpark, IconWand } from "./icons";

export type Tab = "projects" | "assets" | "images" | "timeline" | "flows" | "shots" | "director" | "studio";

/** 不依赖当前项目的栏目：项目管理、图像视图、剪辑时间线、工作流都能单独用 */
const STANDALONE: Tab[] = ["projects", "images", "timeline", "flows"];

const TABS: { key: Tab; label: string; icon: (p: { size?: number }) => JSX.Element }[] = [
  { key: "projects", label: "项目管理", icon: IconFolder },
  { key: "assets", label: "资产库", icon: IconLayers },
  { key: "images", label: "图像视图", icon: IconImage },
  { key: "timeline", label: "剪辑时间线", icon: IconClock },
  { key: "flows", label: "工作流", icon: IconWand },
  { key: "shots", label: "分镜编辑台", icon: IconFilm },
  { key: "director", label: "3D 导演台", icon: IconCube },
  { key: "studio", label: "生产台", icon: IconFactory }
];

const TAB_TITLE: Record<Tab, string> = {
  projects: "项目管理",
  assets: "资产库",
  images: "图像视图（出图与修图）",
  timeline: "剪辑时间线",
  flows: "工作流（自己跑 ComfyUI 工作流）",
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

function SettingsDialog({
  project,
  patchProject,
  onClose
}: {
  project: Project | null;
  patchProject: (body: Partial<Project>) => Promise<void>;
  onClose: () => void;
}) {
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
    } catch (error) {
      toastError(error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal" style={{ width: 920, maxWidth: "94vw" }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>设置</h3>
          <span className="spacer" />
          <button className="btn ghost sm" onClick={onClose}>
            关闭
          </button>
        </div>
        <div className="modal-body" style={{ maxHeight: "76vh", overflow: "auto" }}>
          <div className="pane-head" style={{ paddingLeft: 0, paddingRight: 0 }}>
            <h3>翻译接口</h3>
            <span className="spacer" />
            <button className="btn sm" disabled={busy} onClick={() => void save()}>
              {busy ? "保存中…" : "保存"}
            </button>
          </div>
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

          <div className="divider" />

          <div className="pane-head" style={{ paddingLeft: 0, paddingRight: 0 }}>
            <h3>工作流</h3>
          </div>
          <WorkflowSettings project={project} patchProject={patchProject} />
        </div>
      </div>
    </div>
  );
}

/** 把工作台接入任意 agent：展示 /api/agent/connect 的说明，可一键复制 */
function AgentDialog({ onClose }: { onClose: () => void }) {
  const [doc, setDoc] = useState("");
  const [tools, setTools] = useState<string[]>([]);
  const [link, setLink] = useState<AgentLinkStatus | null>(null);
  const [busy, setBusy] = useState(true);

  useEffect(() => {
    void (async () => {
      try {
        const [text, info] = await Promise.all([agentApi.doc(), agentApi.info()]);
        setDoc(text);
        setTools(info.agent.tools.map((tool) => tool.name));
      } catch (error) {
        toastError(error);
      } finally {
        setBusy(false);
      }
    })();
  }, []);

  // 接入状态：弹窗开着时每 10 秒问一次，agent 连上或退出会自己变
  useEffect(() => {
    let alive = true;
    const read = () =>
      agentApi
        .status()
        .then((res) => {
          if (alive) setLink(res.status);
        })
        .catch(() => {});
    void read();
    const timer = window.setInterval(read, 10000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(doc);
      toast("接入说明已复制，粘给任意 agent 就行");
    } catch {
      toast("复制失败，手动选中下面的文字复制");
    }
  };

  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal" style={{ width: 720 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>接入任意 agent</h3>
          <button className="btn ghost sm" onClick={onClose}>
            关闭
          </button>
        </div>
        <div className="modal-body">
          <p className="hint" style={{ marginTop: 0 }}>
            这段话复制给 Claude Code / Codex / 任何支持 MCP 的 agent，它就能直接操作这个工作台：
            {tools.length ? `共 ${tools.length} 个工具（${tools.join("、")}）` : "正在读取工具清单…"}
          </p>
          <div className="agent-state-row">
            <span className={`agent-state ${link?.state || ""}`} title={linkDetail(link)}>
              <i className="engine-dot" />
              {linkText(link)}
            </span>
          </div>
          <pre className="agent-doc">{busy ? "读取中…" : doc}</pre>
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={onClose}>
            知道了
          </button>
          <button className="btn primary" onClick={() => void copy()} disabled={busy || !doc}>
            复制说明
          </button>
        </div>
      </div>
    </div>
  );
}

export default function App() {
  const [tab, setTab] = useState<Tab>("projects");
  const [precheck, setPrecheck] = useState<PrecheckResult | null>(null);
  const [showPrecheck, setShowPrecheck] = useState(false);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [project, setProject] = useState<Project | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  // 服务端还活着吗：进程一死，SSE 只是静默断开，本地状态不会自己变，界面会一直挂着「运行中」
  const [serverAlive, setServerAlive] = useState(true);
  const [comfy, setComfy] = useState<ComfyStatus | null>(null);
  const [has3d, setHas3d] = useState(true);
  const [selection, setSelection] = useState<Selection>({ chapterId: "", shotId: "" });
  const [toastMsg, setToastMsg] = useState<{ text: string; error: boolean } | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [showAgent, setShowAgent] = useState(false);
  const [copilotOpen, setCopilotOpen] = useState(() => localStorage.getItem("h3desk:copilot:open") !== "0");
  const [engine, setEngine] = useState<EngineStatus | null>(null);
  const [engineBusy, setEngineBusy] = useState(false);
  // 引擎模式：一张卡同时只能跑一个引擎。tela / comfy 由实际状态推出来
  const [modeBusy, setModeBusy] = useState<"" | "comfy" | "tela">("");
  // 当前所处的引擎模式（真源是 localStorage 里的 director.engine，镜头页/生产台也写它）
  const [modeNow, setModeNow] = useState<"comfy" | "tela">(() =>
    localStorage.getItem("director.engine") === "tela" ? "tela" : "comfy"
  );
  const [telaInfo, setTelaInfo] = useState<TelaStatus | null>(null);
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
      // 启动自检：缺模型/节点就自动弹一次，别让人跑到一半才撞墙
      try {
        const result = await api.precheck(true);
        setPrecheck(result);
        if (!result.passed && sessionStorage.getItem("h3desk:precheck:shown") !== "1") {
          sessionStorage.setItem("h3desk:precheck:shown", "1");
          setShowPrecheck(true);
        }
      } catch {
        /* 自检失败不挡启动 */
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

  // 引擎托管状态（工作台会自己拉起 ComfyUI）
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const info = await engineApi.status();
        if (alive) setEngine(info);
      } catch {
        /* 后台重启时会短暂失败，下一轮就好 */
      }
    };
    void tick();
    const timer = window.setInterval(tick, 5000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  // tela 是第二引擎（H3 视频专用）：只看状态，不自动拉起，免得白占一张卡
  useEffect(() => {
    const sync = () => setModeNow(localStorage.getItem("director.engine") === "tela" ? "tela" : "comfy");
    window.addEventListener("director:engine", sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener("director:engine", sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const info = await telaApi.status();
        if (alive) setTelaInfo(info);
      } catch {
        /* 后端重启时会短暂失败，下一轮就好 */
      }
    };
    void tick();
    const timer = window.setInterval(tick, 10000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  /** 点 tela 状态点：在跑就把显存吐回来；没跑什么都不做（下次选 tela 出片会自动拉起） */
  const freeTela = useCallback(async () => {
    if (!telaInfo?.ready) {
      toast("tela 没在跑；下一次选 tela 出片时会自动拉起");
      return;
    }
    try {
      await telaApi.free();
      toast("已让 tela 释放显存");
      setTelaInfo(await telaApi.status());
    } catch (error) {
      toastError(error);
    }
  }, [telaInfo]);

  /** 一键切引擎模式：切 tela 就把 ComfyUI 进程停掉（连进程一起退）；切回就把 ComfyUI 拉起来 */
  const switchMode = useCallback(
    async (mode: "comfy" | "tela") => {
      if (modeBusy) return;
      setModeBusy(mode);
      toast(mode === "tela" ? "正在停 ComfyUI、把整张卡腾给 tela…" : "正在拉起 ComfyUI（10~30 秒）…");
      try {
        const task = engineApi.mode(mode);
        const info = await Promise.race([
          task,
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error("等太久了，刷新页面看状态（后端可能还在起）")), 200000)
          )
        ]);
        setEngine(info.comfy);
        setTelaInfo(info.tela);
        localStorage.setItem("director.engine", mode);
        setModeNow(mode);
        window.dispatchEvent(new Event("director:engine"));
        if (mode === "tela") toast(info.comfy?.ok ? "换不过去：ComfyUI 还占着 8188，看一眼日志" : "已切到 tela：ComfyUI 已退出，卡全给 tela 用");
        else toast(info.comfy?.ok ? "已切回 ComfyUI" : "ComfyUI 没起来，看一眼 data/logs/comfyui.log");
      } catch (error) {
        toastError(error);
        void engineApi.status().then(setEngine).catch(() => {});
      } finally {
        setModeBusy("");
      }
    },
    [modeBusy]
  );

  const toggleEngine = useCallback(async () => {    if (engineBusy) {
      toast("上一次操作还在跑，稍等一下");
      return;
    }
    const wasOk = Boolean(engine?.ok);
    setEngineBusy(true);
    toast(wasOk ? "正在关掉工作台起的引擎…" : "正在拉起引擎，ComfyUI 大概要 10~30 秒");
    try {
      // 拉起最长等 3 分钟（引擎首次加载模型会慢），这里给一个上限，不至于永远转
      const task = wasOk ? engineApi.stop() : engineApi.start();
      const info = await Promise.race([
        task,
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("等太久了，请刷新页面看引擎状态（后端可能还在起）")), 200000))
      ]);
      setEngine(info);
      if (info.ok) toast(info.owner === "self" ? "引擎已由工作台拉起" : "引擎本来就在跑");
      else if (wasOk) toast("已关掉工作台起的引擎");
      else toast(info.error || "引擎没起来，看一眼 data/logs/comfyui.log");
    } catch (error) {
      toastError(error);
      void engineApi.status().then(setEngine).catch(() => {});
    } finally {
      setEngineBusy(false);
    }
  }, [engine, engineBusy]);

  // 任务队列走 SSE
  useEffect(() => {
    const refresh = () => {
      void api.listJobs()
        .then((d) => {
          setJobs(Array.isArray(d.jobs) ? d.jobs : []);
          // 服务重启过、上次没跑完的任务已经被接回队列；只提示一次
          if (d.restored) toast(`上次服务重启时有 ${d.restored} 个任务没跑完，已自动接回队列`);
        })
        .catch(() => {});
      // 断线重连（服务端重启过）时，项目产物也可能在这段时间落盘了，顺手对一次账
      const id = lastProject.current;
      if (id) {
        void api
          .getProject(id)
          .then((d) => setProject(d.project))
          .catch(() => {});
      }
    };
    refresh();
    const es = new EventSource("/api/events");
    // 断线重连（比如服务端重启过）时对一次账：本地还挂着「运行中」但服务端已经没有的，直接丢掉，
    // 否则一个死掉的任务会让顶栏永远显示「运行中 · …」而实际什么都没在跑。
    es.addEventListener("open", refresh);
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

  // 心跳：服务进程没了以后 SSE 只是静默断开，不主动探一下就永远显示「运行中」
  const beatFails = useRef(0);
  useEffect(() => {
    let alive = true;
    const beat = () =>
      api
        .health()
        .then(() => {
          if (!alive) return;
          beatFails.current = 0;
          setServerAlive((was) => {
            // 刚从断开里恢复：把任务对一次账，免得还挂着死任务
            if (!was) {
              void api.listJobs().then((d) => setJobs(Array.isArray(d.jobs) ? d.jobs : [])).catch(() => {});
            }
            return true;
          });
        })
        .catch(() => {
          // 连续两次探不到才算断开，避免偶发抖动把界面刷成红色
          if (!alive) return;
          beatFails.current += 1;
          if (beatFails.current >= 2) setServerAlive(false);
        });
    const timer = window.setInterval(beat, 5000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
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

  // 顶栏任务状态：全局找，不限于当前项目
  const runningTask = jobs.find((j) => j.status === "running") || null;
  const queuedCount = jobs.filter((j) => j.status === "queued").length;
  // 服务断开时，本地那条「运行中」已经不代表真的在跑（GPU 可能早就下来了）
  const taskDead = Boolean(runningTask) && !serverAlive;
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
    <div className={`shell${copilotOpen ? " docked" : ""}`}>
      <nav className="rail">
        <div className="rail-brand" title="MiniMax H3 导演工作台">H3</div>
        {TABS.map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            className={`rail-btn${tab === key ? " active" : ""}`}
            onClick={() => setTab(key)}
            disabled={!project && !STANDALONE.includes(key)}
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
              <div
                className={`task-chip${taskDead ? " dead" : ""}`}
                title={
                  taskDead
                    ? "工作台服务已经断开，这条任务不在跑了；重启工作台后会自动接回队列"
                    : `${runningTask.label || runningTask.kind} · ${runningTask.projectTitle || ""}`
                }
              >
                <span className="dot" />
                {taskDead ? (
                  <span className="tt">已断开 · 生产已中止</span>
                ) : (
                  <>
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
                  </>
                )}
              </div>
            ) : serverAlive ? (
              <span className="tag">{queuedCount > 0 ? `${queuedCount} 个排队` : "空闲"}</span>
            ) : (
              <span className="tag err" title="工作台服务进程已经不在了，重启后任务会自动接回">
                服务已断开
              </span>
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
            <div
              className="engine-mode"
              title="引擎模式：一张卡一次只能跑一个引擎。切到 tela 会先把 ComfyUI 进程停掉（腾整张卡），切回来再把 ComfyUI 拉起"
            >
              <button
                className={`engine-mode-btn${modeNow === "comfy" ? " on" : ""}`}
                disabled={Boolean(modeBusy)}
                onClick={() => void switchMode("comfy")}
              >
                {modeBusy === "comfy" ? "拉起中…" : "ComfyUI"}
              </button>
              <button
                className={`engine-mode-btn${modeNow === "tela" ? " on" : ""}`}
                disabled={Boolean(modeBusy)}
                onClick={() => void switchMode("tela")}
              >
                {modeBusy === "tela" ? "切换中…" : "tela"}
              </button>
            </div>
            <button
              className={`engine-pill${engine?.ok ? " on" : ""}${engine?.starting || engineBusy ? " wait" : ""}`}
              title={
                engine?.ok
                  ? `引擎在跑（${engine.owner === "self" ? "工作台自己起的" : "外部已有实例"}）${engine.pid ? ` pid ${engine.pid}` : ""}\n点一下关掉`
                  : modeNow === "tela"
                    ? "ComfyUI 已停（tela 模式下整张卡给 tela）；点一下只拉起 ComfyUI，建议用顶栏「引擎模式」切回去"
                    : `引擎没起来${engine?.error ? `：${engine.error}` : ""}\n点一下拉起`
              }
              onClick={() => void toggleEngine()}
            >
              <span className="engine-dot" />
              {engineBusy
                ? "引擎 · 处理中"
                : engine?.starting
                  ? "引擎启动中"
                  : engine?.ok
                    ? engine.owner === "self"
                      ? "引擎 · 自起"
                      : "引擎 · 外部"
                    : modeNow === "tela"
                      ? "引擎 · 停（tela 模式）"
                      : "引擎 · 离线"}
            </button>
            <button
              className={`engine-pill${telaInfo?.ready ? " on" : modeNow === "tela" ? " wait" : ""}`}
              title={
                telaInfo?.ready
                  ? `tela 在跑（H3 视频专用引擎）· 显存剩 ${telaInfo.vramFreeGb ?? "-"} / ${telaInfo.vramTotalGb ?? "-"} GB · 已渲染 ${telaInfo.renders ?? 0} 次\n点一下释放显存`
                  : modeNow === "tela"
                    ? "tela 模式已开：下次选 tela 出片时会自动拉起（不预先占显存）"
                    : `tela 没在跑${telaInfo?.error ? `：${telaInfo.error}` : ""}\n选 tela 出片时会自动拉起`
              }
              onClick={() => void freeTela()}
            >
              <span className="engine-dot" />
              {telaInfo?.ready ? `tela · ${telaInfo.vramFreeGb ?? "-"}G` : modeNow === "tela" ? "tela · 待命" : "tela · 停"}
            </button>
            <button
              className={`btn ghost sm${copilotOpen ? " on" : ""}`}
              title="AI 副驾（在任何栏目都能让它直接干活）"
              onClick={() => {
                setCopilotOpen((open) => {
                  localStorage.setItem("h3desk:copilot:open", open ? "0" : "1");
                  return !open;
                });
              }}
            >
              <IconSpark size={14} /> AI 副驾
            </button>
            <button className="btn ghost sm" title="把工作台接入任意 agent（MCP 接入说明）" onClick={() => setShowAgent(true)}>
              接入
            </button>
            <button
              className={`btn ghost sm env-pill${precheck && !precheck.passed ? " bad" : precheck ? " good" : ""}`}
              title={
                precheck
                  ? `环境自检：${precheck.summary}（点开看清单与下载位置）`
                  : "环境自检：还没查过（点开检查）"
              }
              onClick={() => setShowPrecheck(true)}
            >
              环境{precheck ? (precheck.passed ? " ✓" : ` · ${precheck.errors}`) : ""}
            </button>
            <button className="btn ghost sm" title="设置（翻译接口 · 工作流）" onClick={() => setShowSettings(true)}>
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

          {tab === "images" && <ImageView />}

          {tab === "timeline" && <TimelineView />}
              {tab === "flows" && <WorkflowsView />}

          {tab !== "projects" && tab !== "images" && tab !== "timeline" && !project && (
            <div className="empty">还没有选项目</div>
          )}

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
            <StudioView project={project} setProject={setProject} jobs={jobs} />
          )}
        </div>
      </div>

      <CopilotDock
        open={copilotOpen}
        onClose={() => {
          setCopilotOpen(false);
          localStorage.setItem("h3desk:copilot:open", "0");
        }}
        project={project}
        onApplied={() => {
          if (project) void reloadProject(project.id);
        }}
      />

      {showPrecheck && <PrecheckDialog onClose={() => setShowPrecheck(false)} />}
      {showSettings && (
        <SettingsDialog
          project={project}
          patchProject={patchProject}
          onClose={() => setShowSettings(false)}
        />
      )}
      {showAgent && <AgentDialog onClose={() => setShowAgent(false)} />}

      {toastMsg && <div className={`toast${toastMsg.error ? " err" : ""}`}>{toastMsg.text}</div>}
    </div>
  );
}
