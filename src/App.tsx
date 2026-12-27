import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, agent as agentApi, appUpdate, interactiveGames, tela as telaApi } from "./api";
import { subscribeToast, toast, toastError } from "./toast";
import type { AgentLinkStatus, InteractiveGame, Job, PrecheckResult, Project, ProjectSummary, TelaStatus } from "./types";
import { ProjectsView } from "./views/ProjectsView";
import { InteractiveMediaShelf } from "./views/InteractiveMediaShelf";
import { NewProjectModal } from "./views/NewProjectModal";
import { StoryView } from "./views/StoryView";
import { SkillsView } from "./views/SkillsView";
import { AssetsView } from "./views/AssetsView";
import { ShotsView } from "./views/ShotsView";
import { Director3DView } from "./views/Director3DView";
import { InteractiveView } from "./views/InteractiveView";
import { GameProjectJump } from "./views/GameProjectJump";
import { ShotTargetSelect } from "./views/ShotTargetSelect";
import { InteractiveHubView } from "./views/InteractiveHubView";
import { StudioView } from "./views/StudioView";
import { PrecheckDialog } from "./views/PrecheckDialog";
import { ImageView } from "./views/ImageView";
import TimelineView from "./views/TimelineView";
import { SettingsDialog, OnboardingGate } from "./views/SettingsDialog";
import { CopilotDock } from "./views/CopilotDock";
import { IconFolder, IconLayers, IconFilm, IconCube, IconFactory, IconDownload, IconImage, IconSpark, IconSettings, IconBranch } from "./icons";

export type Tab = "projects" | "story" | "skills" | "assets" | "images" | "timeline" | "shots" | "director" | "interactive" | "studio";

/** 不依赖当前项目的栏目：项目管理、创作流程、技能包、图像视图、互动影游都能单独用 */
const STANDALONE: Tab[] = ["projects", "story", "skills", "images", "interactive"];

const TABS: { key: Tab; label: string; icon: (p: { size?: number }) => JSX.Element }[] = [
  { key: "story", label: "创作流程", icon: IconSpark },
  { key: "projects", label: "项目管理", icon: IconFolder },
  { key: "assets", label: "资产库", icon: IconLayers },
  { key: "images", label: "图像视图", icon: IconImage },
  { key: "shots", label: "分镜编辑台", icon: IconFilm },
  { key: "director", label: "3D 导演台", icon: IconCube },
  { key: "interactive", label: "互动影游", icon: IconBranch },
  { key: "studio", label: "生产台", icon: IconFactory }
];

const TAB_TITLE: Record<Tab, string> = {
  projects: "项目管理",
  story: "创作流程（选题 → 大纲 → 剧本 → 审核）",
  skills: "技能包与提示词模板",
  assets: "资产库",
  images: "图像视图（出图 / 修图 / 图生视频）",
  timeline: "剪辑时间线",
  shots: "分镜编辑台与预览",
  director: "3D 导演台",
  interactive: "互动影游（分支剧情 / 多结局 / 离线网页包）",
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

export default function App() {
  const [tab, setTab] = useState<Tab>("projects");
  const [precheck, setPrecheck] = useState<PrecheckResult | null>(null);
  const [showPrecheck, setShowPrecheck] = useState(false);
  const [copilotOpen, setCopilotOpen] = useState(true);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [project, setProject] = useState<Project | null>(null);
  // 互动影游是独立作品，不挂在短剧项目下
  const [game, setGame] = useState<InteractiveGame | null>(null);
  /** 从作品的分镜表 / 资产库点进编辑器时要定位的节点 */
  const [gameFocus, setGameFocus] = useState("");
  /** 作品列表：项目管理里也要能看到这些作品（和它们的素材），不然建完不知道去哪儿找 */
  const [games, setGames] = useState<InteractiveGame[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  // 服务端还活着吗：进程一死，SSE 只是静默断开，本地状态不会自己变，界面会一直挂着「运行中」
  const [serverAlive, setServerAlive] = useState(true);
  const [has3d, setHas3d] = useState(true);
  const [selection, setSelection] = useState<Selection>({ chapterId: "", shotId: "" });
  const [toastMsg, setToastMsg] = useState<{ text: string; error: boolean } | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  // 有新版就在设置按钮上点个亮：不主动弹窗，免得打断干活
  const [updateReady, setUpdateReady] = useState(false);
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [newStoryMode, setNewStoryMode] = useState<"idea" | "script" | null>(null);
  const [gateClosed, setGateClosed] = useState(false);
  const [link, setLink] = useState<AgentLinkStatus | null>(null);
  const [telaInfo, setTelaInfo] = useState<TelaStatus | null>(null);
  const [pageScope, setPageScope] = useState<{
    kind: "asset" | "story_topic" | "story_outline" | "story_episode" | "story_review";
    id: string;
    view?: string;
  } | null>(null);
  const [tick, setTick] = useState(0);
  const lastProject = useRef<string>("");

  const notify = useCallback((text: string, error = false) => {
    setToastMsg({ text, error });
    window.clearTimeout((notify as any)._t);
    (notify as any)._t = window.setTimeout(() => setToastMsg(null), 3200);
  }, []);

  // 启动时对一次 GitHub，有新版只点个亮；打开设置面板时那边会重新查一次
  useEffect(() => {
    let alive = true;
    const check = () => {
      void appUpdate
        .info()
        .then((res) => {
          if (alive) setUpdateReady(Boolean(res.updateAvailable));
        })
        .catch(() => {
          /* 没网 / 后端还没起好，静默跳过 */
        });
    };
    check();
    const timer = window.setInterval(check, 30 * 60 * 1000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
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

  const reloadGames = useCallback(async () => {
    try {
      const data = await interactiveGames.list();
      setGames(data.games);
      return data.games;
    } catch {
      return [];
    }
  }, []);

  const reloadProject = useCallback(    async (id: string) => {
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
      void reloadGames();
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

  // AI 副驾接入状态：未连通时引导层挡住后面的操作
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
    const timer = window.setInterval(read, 8000);
    return () => {
      alive = false;
      window.clearInterval(timer);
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
      setNewStoryMode(null);
      const loaded = await reloadProject(id);
      if (!loaded) return null;
      const chapter = loaded.chapters[0];
      setSelection({ chapterId: chapter?.id || "", shotId: chapter?.shots[0]?.id || "" });
      setTab("shots");
      return loaded;
    },
    [reloadProject]
  );

  /** 分镜编辑台的「产出目标」：短剧项目 / 互动影游都从这里换，选哪个就产哪个的素材和片 */
  /** 分镜编辑台只产短剧项目：顶上「产出目标」换项目就是换短剧项目 */
  const pickShotTarget = useCallback(
    (id: string) => {
      if (!id) return;
      setGame(null);
      setGameFocus("");
      void openProject(id);
    },
    [openProject]
  );

  /** 作品的「生产项目」拿到手之后：清掉作品上下文，落到短剧那套分镜编辑台 / 资产库 */
  const openGameProject = useCallback(
    async (projectId: string, mode: "shots" | "assets") => {
      if (!projectId) return;
      setGame(null);
      setGameFocus("");
      /* 先刷项目列表：分镜台顶上的「产出目标」要能认出这件作品的项目，不然看着像没切过去 */
      await reloadProjects();
      const loaded = await openProject(projectId);
      if (!loaded) {
        notify("这件作品的生产项目没找到，可能在项目管理里被删了", true);
        return;
      }
      setTab(mode);
      notify(`已切到「${loaded.title}」的${mode === "assets" ? "资产库" : "分镜编辑台"}`);
    },
    [notify, openProject, reloadProjects]
  );

  const shotTarget = () => (
    <ShotTargetSelect projects={projects} projectId={project?.id || ""} onPickProject={pickShotTarget} />
  );

  const newProjectCreated = useCallback(
    async (id: string, mode: "idea" | "script") => {
      setNewProjectOpen(false);
      setNewStoryMode(mode);
      await reloadProjects();
      const loaded = await reloadProject(id);
      if (!loaded) return;
      const chapter = loaded.chapters[0];
      setSelection({ chapterId: chapter?.id || "", shotId: chapter?.shots[0]?.id || "" });
      setTab("story");
    },
    [reloadProject, reloadProjects]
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

  const copilotScope = useMemo(() => {
    if (!project) return null;
    if (tab === "shots" || tab === "director") {
      if (!selection.shotId) return null;
      return { kind: "shot" as const, id: selection.shotId, view: tab };
    }
    if (tab === "story" || tab === "assets") return pageScope;
    return null;
  }, [project, tab, selection.shotId, pageScope]);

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

  const telaOn = Boolean(telaInfo?.ready);

  return (
    <div className={`shell${copilotOpen ? " docked" : ""}`}>
      <nav className="rail">
        <div className="rail-brand" title="MiniMax H3 导演工作台">H3</div>
        {TABS.map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            className={`rail-btn${tab === key ? " active" : ""}`}
            onClick={() => setTab(key)}
            disabled={!project && !game && !STANDALONE.includes(key)}
          >
            <Icon size={19} />
            <span className="tip">{label}</span>
          </button>
        ))}
        <div className="rail-spacer" />
        {runningJob && <span className="tag accent mono" title="正在跑">·</span>}
        <span className={`rail-dot ${telaOn ? "on" : "off"}`} title={telaOn ? `tela 在线 · 显存剩 ${telaInfo?.vramFreeGb ?? "-"} GB` : "tela 待命"} />
        <button className="rail-btn rail-btn-settings" title={updateReady ? "设置（有新版本可更新）" : "设置"} onClick={() => setShowSettings(true)}>
          <IconSettings size={18} />
          {updateReady && <i className="rail-badge" />}
          <span className="rail-btn-label">设置</span>
        </button>
      </nav>

      <div className="main">
        <header className="topbar">
          <h2>{TAB_TITLE[tab]}</h2>
          {game ? (
            <span className="sub">/ 互动影游 / {game.title}</span>
          ) : (
            project && <span className="sub">/ {project.title}</span>
          )}
          {game && (
            <button
              className="btn ghost sm"
              title="回到短剧项目的上下文：资产库、分镜编辑台跟着切回去"
              onClick={() => {
                setGame(null);
                setGameFocus("");
              }}
            >
              回短剧项目
            </button>
          )}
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
            {project && !game && (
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
            {project && !game && (
              <a className="btn ghost sm" href={`/api/projects/${project.id}/export`} title="打包导出整个项目（含素材与视频）">
                <IconDownload size={14} /> 导出 zip
              </a>
            )}
            <button
              className={`btn ghost sm${copilotOpen ? " active" : ""}`}
              title="打开/收起右侧 AI 副驾（对话交给当前接入的 agent 执行）"
              onClick={() => setCopilotOpen((v) => !v)}
            >
              <IconSpark size={14} /> AI 副驾
            </button>
            <button
              className={`engine-pill${telaInfo?.ready ? " on" : " wait"}`}
              title={
                telaInfo?.ready
                  ? `tela 在跑（H3 视频专用引擎）· 显存剩 ${telaInfo.vramFreeGb ?? "-"} / ${telaInfo.vramTotalGb ?? "-"} GB · 已渲染 ${telaInfo.renders ?? 0} 次\n点一下释放显存`
                  : `tela 没在跑${telaInfo?.error ? `：${telaInfo.error}` : ""}\n出片时会自动拉起`
              }
              onClick={() => void freeTela()}
            >
              <span className="engine-dot" />
              {telaInfo?.ready ? `tela · ${telaInfo.vramFreeGb ?? "-"}G` : "tela · 待命"}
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
          </div>
        </header>

        <div className="view">
          {tab === "projects" && (
            <ProjectsView
              projects={projects}
              currentId={project?.id || ""}
              games={games}
              onRefresh={async () => {
                const list = await reloadProjects();
                void reloadGames();
                return list;
              }}
              onOpen={openProject}
              onOpenGame={(gid) => {
                setGameFocus("");
                setGame(games.find((item) => item.id === gid) || null);
                setTab("interactive");
                void reloadGames().then((list) => {
                  const hit = list.find((item) => item.id === gid);
                  if (hit) setGame(hit);
                });
              }}
              onNewGame={() => {
                setGame(null);
                setGameFocus("");
                setTab("interactive");
              }}
            />
          )}

          {tab === "images" && <ImageView />}

          {tab === "timeline" && <TimelineView />}

          {tab === "story" && !project && (
            <div className="empty">
              <p>还没有选项目。</p>
              <button className="btn primary" onClick={() => setNewProjectOpen(true)}>
                新建项目
              </button>
            </div>
          )}

          {tab !== "projects" && tab !== "story" && tab !== "skills" && tab !== "images" && tab !== "timeline" && tab !== "assets" && !project && (
            <div className="empty">还没有选项目</div>
          )}

          {tab === "assets" && !project && !game && (
            <div className="shelf" style={{ padding: 18 }}>
              <div className="shelf-head">
                <div>
                  <h2 className="shelf-title">素材</h2>
                  <div className="shelf-sub">没选短剧项目时，这里列互动影游作品的素材（作品自己的 media 目录）</div>
                </div>
              </div>
              <InteractiveMediaShelf />
            </div>
          )}

          {tab === "skills" && <SkillsView />}

          {project && !game && tab === "story" && (
            <StoryView
              project={project}
              setProject={setProject}
              onScopeChange={setPageScope}
              onNewProject={() => setNewProjectOpen(true)}
              initialMode={newStoryMode || undefined}
              onInitialModeConsumed={() => setNewStoryMode(null)}
            />
          )}

          {tab === "assets" && game && (
            <GameProjectJump
              game={game}
              mode="assets"
              onReady={(projectId) => openGameProject(projectId, "assets")}
              onBack={() => {
                setGameFocus("");
                setTab("interactive");
              }}
            />
          )}

          {project && !game && tab === "assets" && (
            <AssetsView
              project={project}
              setProject={setProject}
              jobs={jobs}
              patchProject={patchProject}
              onGoShots={() => setTab("shots")}
              onScopeChange={setPageScope}
            />
          )}

          {tab === "shots" && game && (
            <GameProjectJump
              game={game}
              mode="shots"
              onReady={(projectId) => openGameProject(projectId, "shots")}
              onBack={() => {
                setGameFocus("");
                setTab("interactive");
              }}
            />
          )}

          {project && !game && tab === "shots" && (
            <ShotsView
              project={project}
              setProject={setProject}
              patchProject={patchProject}
              jobs={jobs}
              selection={selection}
              setSelection={setSelection}
              onGoDirector={() => setTab("director")}
              onGoStudio={() => setTab("studio")}
              targetBar={shotTarget()}
            />
          )}

          {project && !game && tab === "director" && (
            <Director3DView
              project={project}
              setProject={setProject}
              selection={selection}
              has3d={has3d}
              onBack={() => setTab("shots")}
            />
          )}

          {tab === "interactive" &&
            (game ? (
              <InteractiveView
                game={game}
                focusNodeId={gameFocus}
                onBack={() => {
                  setGame(null);
                  setGameFocus("");
                }}
                onOpenShorts={(_projectId, mode) => setTab(mode)}
              />
            ) : (
              <InteractiveHubView onOpen={(next) => { setGameFocus(""); setGame(next); }} />
            ))}

          {project && !game && tab === "studio" && (
            <StudioView project={project} setProject={setProject} jobs={jobs} />
          )}

          {game && (tab === "story" || tab === "director" || tab === "studio") && (
            <div className="empty">
              <p>
                现在打开的是互动影游作品「{game.title}」，{TAB_TITLE[tab]} 属于短剧项目。
              </p>
              <div className="row" style={{ display: "flex", gap: 8, justifyContent: "center" }}>
                <button className="btn primary" onClick={() => setTab("interactive")}>
                  回作品编辑器
                </button>
                <button
                  className="btn ghost"
                  onClick={() => {
                    setGame(null);
                    setGameFocus("");
                  }}
                >
                  回短剧项目{project ? ` · ${project.title}` : ""}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      <CopilotDock
        open={copilotOpen}
        onClose={() => setCopilotOpen(false)}
        project={project}
        scope={copilotScope}
        onApplied={() => {
          if (project) void reloadProject(project.id);
        }}
      />

      {link && link.state !== "online" && !gateClosed && (
        <OnboardingGate link={link} onOpenSettings={() => setShowSettings(true)} onClose={() => setGateClosed(true)} />
      )}
      {showPrecheck && <PrecheckDialog onClose={() => setShowPrecheck(false)} />}
      {showSettings && (
        <SettingsDialog link={link} onLinkChange={setLink} onClose={() => setShowSettings(false)} />
      )}
      {newProjectOpen && (
        <NewProjectModal onClose={() => setNewProjectOpen(false)} onCreated={newProjectCreated} />
      )}

      {toastMsg && <div className={`toast${toastMsg.error ? " err" : ""}`}>{toastMsg.text}</div>}
    </div>
  );
}

