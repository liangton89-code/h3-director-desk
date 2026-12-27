import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { StyleSelect } from "../StyleSelect";
import { api } from "../api";
import { toast, toastError } from "../toast";
import type { Project, StoryAutoStatus, StoryData, StoryEpisode, StoryLine, StoryReview, StoryScene, StorySource, StoryTopic } from "../types";
import { IconPlus } from "../icons";
import "../skills-story.css";

/** 空故事壳：接口没回来之前也能渲染 */
const EMPTY: StoryData = { topic: null, outline: null, episodes: {}, updatedAt: "" };

function TopicGrid({ topic, seconds, styleEditor }: { topic: StoryTopic; seconds: number; styleEditor?: ReactNode }) {
  return (
    <div className="st-grid">
      <span className="k">剧名</span>
      <span>{topic.title || "-"}</span>
      <span className="k">题材</span>
      <span>{(topic.genres || []).join(" / ") || "-"}</span>
      <span className="k">受众</span>
      <span>{topic.audience || "-"}</span>
      <span className="k">调性 / 结局</span>
      <span>
        {topic.tone || "-"} · {topic.ending || "-"}
      </span>
      <span className="k">画风</span>
      <span>{styleEditor ?? (topic.style || "-")}</span>
      <span className="k">集数 / 每集</span>
      <span>
        {topic.totalEpisodes || "-"} 集 · {topic.episodeDuration || "模型决定"}（按 {seconds} 秒写）
      </span>
      <span className="k">语言</span>
      <span>{topic.language || "zh-CN"}</span>
      <span className="k">创作方向</span>
      <span style={{ whiteSpace: "pre-wrap" }}>{topic.notes || "-"}</span>
      {(topic.supplements || []).map((s, i) => (
        <span key={i} style={{ display: "contents" }}>
          <span className="k">{s.title}</span>
          <span>{s.body}</span>
        </span>
      ))}
    </div>
  );
}

type Mode = "idea" | "script";
type Busy = "" | "import" | "topic" | "apply" | "auto";

type FlowIconKind = "upload" | "analyze" | "outline" | "script" | "review" | "board";

const FLOW_ITEMS: { icon: FlowIconKind; label: string; hint: string }[] = [
  { icon: "upload", label: "上传剧本", hint: "拖入或选择文件" },
  { icon: "analyze", label: "分析选题", hint: "确认草稿" },
  { icon: "outline", label: "创作大纲", hint: "分集目录" },
  { icon: "script", label: "分集剧本", hint: "按集扩写" },
  { icon: "review", label: "审核落章", hint: "去分镜" },
  { icon: "board", label: "分镜提示词", hint: "拆分镜·逐镜出词" },
];

const FLOW_PATHS: Record<FlowIconKind, string> = {
  upload: "M12 16V4m0 0L7.5 8.5M12 4l4.5 4.5M4.5 15v3.5A1.5 1.5 0 0 0 6 20h12a1.5 1.5 0 0 0 1.5-1.5V15",
  analyze: "M11 3l1.6 4.4L17 9l-4.4 1.6L11 15l-1.6-4.4L5 9l4.4-1.6L11 3zM18 14l.9 2.4L21 17l-2.1.6L18 20l-.9-2.4L15 17l2.1-.6L18 14z",
  outline: "M4 6h16M4 12h16M4 18h10",
  script: "M5 4h14v16H5zM8 8h8M8 12h8M8 16h5",
  review: "M5 12.5l4.5 4.5L19 7",
  board: "M4 5h16v14H4zM4 9h16M8 5v4M16 5v4",
};

const IDEA_STEPS = ["故事想法", "题材调性", "成片规格", "确认选题"];
const IDEA_PROMPTS = [
  "先说说你想拍什么故事，哪怕只有一句话。也可以带上主角和核心冲突，我们慢慢聊。",
  "收到。想做成什么题材（最多两个）？整体调性偏哪种？",
  "明白。接下来定成片规格：画风、集数、每集时长，以及受众和结局。",
  "好的，我把刚才聊的整理成一份选题草稿，你看看，没问题就生成。"
];
const GENRE_PRESETS = ["霸道总裁", "甜宠", "复仇", "穿越", "重生", "悬疑", "宫斗", "都市", "玄幻", "末日", "校园", "职场", "古装言情"];
const TONE_PRESETS = ["甜", "虐", "甜虐", "爽", "燃", "搞笑", "暗黑", "温情"];
const ENDING_PRESETS = ["HE", "BE", "OE"];
const AUDIENCE_GENDERS = ["不限", "女性", "男性"];
const AUDIENCE_AGES = ["全龄", "幼儿", "儿童", "少年", "青年", "中年", "老年"];
const DURATION_PRESETS = ["30秒", "60秒", "90秒", "2分钟", "3分钟"];

type IdeaForm = {
  title: string;
  idea: string;
  lead: string;
  conflict: string;
  genres: string[];
  tone: string;
  gender: string;
  age: string;
  style: string;
  ending: string;
  episodes: number;
  duration: string;
};

const EMPTY_IDEA: IdeaForm = {
  title: "",
  idea: "",
  lead: "",
  conflict: "",
  genres: [],
  tone: "",
  gender: "不限",
  age: "青年",
  style: "",
  ending: "HE",
  episodes: 10,
  duration: "90秒"
};

function StepIcon({ kind }: { kind: FlowIconKind }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={FLOW_PATHS[kind]} />
    </svg>
  );
}

type StorySection = "topic" | "outline" | "episode" | "review";
const SECTION_SCOPE = {
  topic: "story_topic",
  outline: "story_outline",
  episode: "story_episode",
  review: "story_review"
} as const;

export function StoryView({
  project,
  setProject,
  onScopeChange,
  onNewProject,
  initialMode,
  onInitialModeConsumed
}: {
  project: Project;
  setProject: (p: Project) => void;
  onScopeChange?: (
    scope: { kind: "story_topic" | "story_outline" | "story_episode" | "story_review"; id: string; view: "story" } | null
  ) => void;
  onNewProject?: () => void;
  initialMode?: "idea" | "script";
  onInitialModeConsumed?: () => void;
}) {
  const [data, setData] = useState<StoryData>(project.story || EMPTY);
  const [sourceInfo, setSourceInfo] = useState<StorySource | null>(null);
  const [mode, setMode] = useState<Mode>(project.story?.source ? "script" : "idea");
  const [seconds, setSeconds] = useState(90);
  const [busy, setBusy] = useState<Busy>("");
  const [no, setNo] = useState(1);
  const [activeSection, setActiveSection] = useState<StorySection>("topic");
  const sectionTouched = useRef(false);
  const [review, setReview] = useState<StoryReview | null>(null);
  const [editingScript, setEditingScript] = useState(false);
  const [draft, setDraft] = useState<StoryScene[]>([]);
  const [rechooseOpen, setRechooseOpen] = useState(false);
  const [sourceDraft, setSourceDraft] = useState("");
  const [sourceName, setSourceName] = useState("");
  const [topicDraft, setTopicDraft] = useState<StoryTopic | null>(null);
  const [ideaOpen, setIdeaOpen] = useState(false);
  const [ideaStep, setIdeaStep] = useState(0);
  const [ideaForm, setIdeaForm] = useState<IdeaForm>(EMPTY_IDEA);
  const [ideaChat, setIdeaChat] = useState<{ role: "assistant" | "user"; text: string }[]>([
    { role: "assistant", text: IDEA_PROMPTS[0] }
  ]);
  const [dragOver, setDragOver] = useState(false);
  const [readingFile, setReadingFile] = useState(false);
  const [sourceFiles, setSourceFiles] = useState<{ name: string; size: number }[]>([]);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [reimport, setReimport] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [styleInput, setStyleInput] = useState("");
  const [auto, setAuto] = useState<StoryAutoStatus | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let alive = true;
    void api
      .story(project.id)
      .then((res) => {
        if (!alive) return;
        setData(res.story);
        setSourceInfo(res.source || null);
        setSeconds(res.episodeSeconds || 90);
        if (!sectionTouched.current) {
          if (!res.story?.topic) setActiveSection("topic");
          else if (!res.story?.outline) setActiveSection("outline");
          else setActiveSection("episode");
        }
        const first = Object.values(res.story.episodes)[0];
        setReview(first?.review || null);
        if (initialMode === "script") {
          setMode("script");
          setIdeaOpen(false);
        } else if (res.source && !project.story?.source) {
          setMode("script");
        } else if (!res.source) {
          setMode("idea");
          if (!res.story?.topic && !res.story?.outline) setIdeaOpen(true);
        }
        if (initialMode) onInitialModeConsumed?.();
      })
      .catch((error) => alive && toastError(error));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id]);

  const topic = data.topic;
  const outline = data.outline;
  const episode: StoryEpisode | undefined = data.episodes[String(no)];
  const totalEpisodes = Math.max(
    1,
    Number(topic?.totalEpisodes) || outline?.episodes?.length || sourceInfo?.sections.length || 1
  );
  const episodeList = useMemo(
    () =>
      outline?.episodes?.length
        ? outline.episodes
        : Array.from({ length: totalEpisodes }, (_, i) => ({ number: i + 1, title: `第${i + 1}集`, synopsis: "", logline: "" })),
    [outline, totalEpisodes]
  );
  const sceneSeconds = (episode?.scenes || []).reduce((n, scene) => n + scene.durationSec, 0);
  const isScript = mode === "script";
  useEffect(() => {
    setStyleInput(topic?.style || "");
  }, [topic?.style, project.id]);
  const analyzing = busy === "import";
  const autoRunning = Boolean(auto?.running);
  useEffect(() => {
    setReview(episode?.review || null);
  }, [episode?.review]);

  // 切集就退出编辑态，免得把上一集的草稿存到别的集
  useEffect(() => {
    setEditingScript(false);
  }, [no, project.id]);

  useEffect(() => {
    const kind = SECTION_SCOPE[activeSection];
    const id = activeSection === "episode" || activeSection === "review" ? String(no) : project.id;
    onScopeChange?.({ kind, id, view: "story" });
  }, [activeSection, no, project.id, onScopeChange]);

  useEffect(() => () => onScopeChange?.(null), [onScopeChange]);

  const markSection = (section: StorySection) => {
    sectionTouched.current = true;
    setActiveSection(section);
  };

  // 接管正在运行的自动流水线（例如从别的页面切回来）
  useEffect(() => {
    let alive = true;
    void api
      .storyAutoStatus(project.id)
      .then((st) => {
        if (!alive || !st.running) return;
        setAuto(st);
        setBusy("auto");
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [project.id]);

  // 自动流水线运行期间轮询进度并刷新流程数据
  useEffect(() => {
    if (!autoRunning) return;
    let alive = true;
    const tick = async () => {
      try {
        const st = await api.storyAutoStatus(project.id);
        if (!alive) return;
        setAuto(st);
        const res = await api.story(project.id);
        if (!alive) return;
        setData(res.story);
        setSourceInfo(res.source || null);
        setSeconds(res.episodeSeconds || 90);
        const fresh = (res as { project?: Project }).project;
        if (fresh) setProject(fresh);
        if (st.episode) setNo(st.episode);
        if (!st.running) {
          setBusy("");
          if (st.error) toastError(`自动生成已停止：${st.error}`);
          else toast(st.message || "自动生成完成");
        }
      } catch {
        /* 单次轮询失败，下次再试 */
      }
    };
    const timer = window.setInterval(() => void tick(), 3000);
    void tick();
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [autoRunning, project.id]);

  const scriptedChapters = project.chapters.filter((ch) => String(ch.script || "").trim());
  const boardDone =
    scriptedChapters.length > 0 &&
    scriptedChapters.every(
      (ch) => (ch.shots || []).length > 0 && (ch.shots || []).every((shot) => Boolean(String(shot.prompt || "").trim()))
    );
  const doneFlags = [Boolean(sourceInfo), Boolean(topic), Boolean(outline), Boolean(episode), Boolean(review), boardDone];
  const autoIncomplete =
    Boolean(topic) &&
    !autoRunning &&
    (!outline ||
      Array.from({ length: totalEpisodes }, (_, i) => data.episodes[String(i + 1)]).some(
        (ep) => !ep?.scenes?.length || !ep?.review || ep.review.needsRevision
      ) ||
      !boardDone);
  const activeIdx =
    !sourceInfo
      ? 0
      : !topic
        ? 1
        : !outline
          ? 2
          : !episode
            ? 3
            : !review
              ? 4
              : !boardDone
                ? 5
                : -1;
  const analysisName =
    sourceInfo?.name ||
    sourceName ||
    (sourceFiles[0] ? sourceFiles[0].name.replace(/\.[^.]+$/, "") : "") ||
    "剧本";
  const analysisChars = sourceInfo?.chars || sourceDraft.length;

  useEffect(() => {
    if (!analyzing) {
      setElapsed(0);
      return;
    }
    const started = Date.now();
    const tick = window.setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 500);
    return () => window.clearInterval(tick);
  }, [analyzing]);

  const run = async (kind: Busy, fn: () => Promise<Project>) => {
    setBusy(kind);
    try {
      const next = await fn();
      setProject(next);
      setData(next.story || EMPTY);
      if (next.story?.topic) {
        const raw = String(next.story.topic.episodeDuration || "");
        const num = Number(raw.match(/\d+/)?.[0]);
        if (num > 0) setSeconds(/分钟|min/i.test(raw) ? num * 60 : num);
      }
    } catch (error) {
      toastError(error);
    } finally {
      setBusy("");
    }
  };

  const doImport = async (givenText?: string, givenName?: string) => {
    const text = (givenText ?? sourceDraft).trim();
    if (!text || busy) return;
    setBusy("import");
    setTopicDraft(null);
    try {
      const res = await api.storySource(project.id, { text, name: givenName ?? sourceName });
      setSourceInfo(res.source);
      setProject(res.project);
      setData(res.project.story || EMPTY);
      setSourceDraft("");
      setSourceFiles([]);
      setReimport(false);
      try {
        const auto = await api.storyTopicAuto(project.id, {
          agentKey: "api"
        });
        setTopicDraft(auto.topic);
        if (auto.fallback) {
          toast(`已导入《${res.source.name}》，已生成基础选题草稿（${auto.note || "AI 副驾未接入"}），请补全字段后保存`);
        } else {
          toast(`已导入《${res.source.name}》${res.source.chars} 字，已分析出选题草稿，确认后点「保存为正式选题」`);
        }
      } catch (error) {
        toastError(error);
      }
    } catch (error) {
      toastError(error);
    } finally {
      setBusy("");
    }
  };

  const onPickFiles = async (picked: File[]) => {
    const files = picked.filter(Boolean);
    if (!files.length) return;
    const bad = files.find((f) => !/\.(md|txt)$/i.test(f.name));
    if (bad) {
      toastError(`${bad.name} 不是 .md / .txt 文本剧本`);
      return;
    }
    setReadingFile(true);
    let read: { name: string; size: number; text: string }[] = [];
    try {
      read = await Promise.all(
        files.map(async (f) => ({ name: f.name, size: f.size, text: await f.text() }))
      );
    } catch (error) {
      setReadingFile(false);
      toastError(error);
      return;
    }
    setReadingFile(false);
    const empty = read.find((r) => !r.text.trim());
    if (empty) {
      toastError(`${empty.name} 里没有文字`);
      return;
    }
    const MARK = /^\s*(第\s*[0-9一二三四五六七八九十百千]+\s*集|EP\s*\d+|第\s*[0-9一二三四五六七八九十]+\s*章)/im;
    const combined = read
      .map((r, i) => {
        let body = r.text.replace(/\r\n/g, "\n").trim();
        // 多文件时，没有分集标记的文件按一个文件一集补上集头
        if (read.length > 1 && !MARK.test(body)) body = `第${i + 1}集\n${body}`;
        return body;
      })
      .join("\n\n");
    const baseName = files[0].name.replace(/\.[^.]+$/, "");
    const combinedName = files.length > 1 ? `${baseName} 等 ${files.length} 个文件` : baseName;
    setSourceName(combinedName);
    setSourceFiles(read.map((r) => ({ name: r.name, size: r.size })));
    setSourceDraft(combined);
    await doImport(combined, combinedName);
  };

  /** 停止卡住的自动流程：服务端下一处就抛「已取消」，面板立刻不再显示“写剧本中” */
  const stopAuto = async () => {
    try {
      const st = await api.storyAutoStop(project.id);
      setAuto(st);
      setBusy("");
      toast("已停止自动生成");
    } catch (error) {
      toastError(error);
    }
  };

  const startAuto = async () => {
    try {
      const st = await api.storyAuto(project.id, {
        agentKey: "api"
      });
      setAuto(st);
      if (st.running) {
        setBusy("auto");
        toast("已开始自动生成：素材 → 大纲 → 分集剧本 → 审核 → 落章 → 分镜提示词");
      } else if (st.error) {
        toastError(`自动生成未启动：${st.error}`);
      }
    } catch (error) {
      toastError(error);
    }
  };

  // 分步生成：哪一步还空着就点那一步的按钮；除大纲外，点下去会从这一步一直跑到分镜提示词
  const startStage = async (stage: "outline" | "episode" | "review", fromEpisode = 0) => {
    if (busy) return;
    setBusy("auto");
    try {
      const st = await api.storyAuto(project.id, {
        agentKey: "api",
        only: stage,
        fromEpisode
      });
      setAuto(st);
      if (st.running) {
        toast(
          stage === "outline"
            ? "已开始生成大纲"
            : stage === "episode"
              ? `已开始写第 ${fromEpisode} 集剧本，接着自动审核、落章、拆分镜出词`
              : `已开始审核第 ${fromEpisode} 集，接着自动落章、拆分镜出词`
        );
      } else {
        setBusy("");
        if (st.error) toastError(`没启动：${st.error}`);
        else toast(st.message || "这一步已经完成，不用再生成");
      }
    } catch (error) {
      setBusy("");
      toastError(error);
    }
  };

  /** 只补分镜表与逐镜提示词（落章之后用） */
  const startBoard = async (episodeNo: number) => {
    if (busy) return;
    setBusy("auto");
    try {
      const st = await api.storyAuto(project.id, { only: "storyboard", fromEpisode: episodeNo, agentKey: "" });
      setAuto(st);
      if (st.running) toast(`已开始拆分镜并生成第 ${episodeNo} 集提示词`);
      else {
        setBusy("");
        if (st.error) toastError(`没启动：${st.error}`);
        else toast(st.message || "这一步不用再生成");
      }
    } catch (error) {
      setBusy("");
      toastError(error);
    }
  };

  const confirmDraft = async () => {
    if (!topicDraft || busy) return;
    setBusy("topic");
    try {
      const res = await api.storyTopicSave(project.id, { topic: topicDraft });
      setTopicDraft(null);
      setProject(res.project);
      setData(res.project.story || EMPTY);
      if (res.project.story?.topic) {
        const raw = String(res.project.story.topic.episodeDuration || "");
        const num = Number(raw.match(/\d+/)?.[0]);
        if (num > 0) setSeconds(/分钟|min/i.test(raw) ? num * 60 : num);
      }
      toast("已写入正式选题，开始自动生成后续步骤");
      try {
        const st = await api.storyAuto(project.id, {
          agentKey: "api"
        });
        setAuto(st);
        if (st.running) setBusy("auto");
        else {
          setBusy("");
          if (st.error) toastError(`自动生成未启动：${st.error}`);
        }
      } catch (error) {
        setBusy("");
        toastError(error);
      }
    } catch (error) {
      setBusy("");
      toastError(error);
    }
  };

  const saveStyle = () =>
    run("topic", async () => {
      if (!topic) return project;
      const style = styleInput.trim();
      if (!style || style === (topic.style || "").trim()) return project;
      const res = await api.storyTopicSave(project.id, { topic: { ...topic, style } });
      toast(`画风已改为「${style}」`);
      return res.project;
    });

  const apply = () =>
    run("apply", async () => {
      const res = await api.storyApply(project.id, { number: no });
      // 落章只带正文；分镜表与逐镜提示词在这里立刻接着补，别让分镜台空着等
      try {
        const st = await api.storyAuto(project.id, { only: "storyboard", fromEpisode: no, agentKey: "" });
        setAuto(st);
        toast(`${res.chapters.length} 场已落章，正在拆分镜并生成提示词…`);
      } catch (error) {
        toastError(error);
      }
      return res.project;
    });

  // 「下一步」提示：自动跑完或中途停下后，永远告诉用户现在该点哪一步，
  // 免得第三步分集剧本写完后就停在那儿、既没自动动作也没有可点的按钮。
  const nextStep: { label: string; run: () => void } | null = (() => {
    if (!topic) return null;
    if (!outline) return { label: "生成分集大纲", run: () => void startStage("outline") };
    if (!episode) return { label: `写第 ${no} 集剧本`, run: () => void startStage("episode", no) };
    if (!review) return { label: `审核第 ${no} 集`, run: () => void startStage("review", no) };
    if (review.needsRevision) return { label: `修正第 ${no} 集问题并复审`, run: () => void startStage("review", no) };
    const chapter = project.chapters.find((ch) => String(ch.title || "").startsWith(`第${no}集`));
    if (!chapter) return { label: `把第 ${no} 集落成章节`, run: () => void apply() };
    const shots = chapter.shots || [];
    if (!shots.length || shots.some((shot) => !String(shot.prompt || "").trim())) {
      return { label: `拆分镜并生成第 ${no} 集提示词`, run: () => void startBoard(no) };
    }
    return null;
  })();

  const autoBar = (
    <>
      {auto?.running ? (
        <div className="st-auto" role="status" aria-live="polite">
          <span className="st-spinner" aria-hidden="true" />
          <b>{auto.message || "正在自动生成…"}</b>
          <span className="st-auto__count">
            {Math.min(auto.done, auto.total)}/{auto.total}
          </span>
        </div>
      ) : null}
      {auto && !auto.running && auto.error ? (
        <div className="st-auto st-auto--err" role="alert">
          <b>自动生成已停止：</b>
          <span>{auto.error}</span>
        </div>
      ) : null}
      {auto && !auto.running && !auto.error && auto.message && auto.stage === "done" ? (
        <div className="st-auto" role="status">
          <b>上一步：</b>
          <span>{auto.message}</span>
        </div>
      ) : null}
      {!autoRunning && !busy && (nextStep || autoIncomplete) ? (
        <div className="st-actions" style={{ marginTop: 10 }}>
          {nextStep ? (
            <button className="btn sm primary" onClick={nextStep.run}>
              继续：{nextStep.label}
            </button>
          ) : null}
          {autoIncomplete ? (
            <button className="btn sm" onClick={() => void startAuto()}>
              从当前进度全自动跑完
            </button>
          ) : null}
        </div>
      ) : null}
    </>
  );

  const beginEditScript = () => {
    if (!episode) return;
    setDraft(episode.scenes.map((scene) => ({ ...scene, lines: scene.lines.map((line) => ({ ...line })) })));
    setEditingScript(true);
  };

  const patchScene = (index: number, patch: Partial<StoryScene>) =>
    setDraft((list) => list.map((scene, i) => (i === index ? { ...scene, ...patch } : scene)));

  const patchLine = (sceneIndex: number, lineIndex: number, patch: Partial<StoryLine>) =>
    setDraft((list) =>
      list.map((scene, i) =>
        i === sceneIndex
          ? { ...scene, lines: scene.lines.map((line, j) => (j === lineIndex ? { ...line, ...patch } : line)) }
          : scene
      )
    );

  const addLine = (sceneIndex: number) =>
    setDraft((list) =>
      list.map((scene, i) =>
        i === sceneIndex
          ? { ...scene, lines: [...scene.lines, { type: "action", speaker: "", text: "", emotion: "" }] }
          : scene
      )
    );

  const removeLine = (sceneIndex: number, lineIndex: number) =>
    setDraft((list) =>
      list.map((scene, i) =>
        i === sceneIndex ? { ...scene, lines: scene.lines.filter((_, j) => j !== lineIndex) } : scene
      )
    );

  const addScene = () =>
    setDraft((list) => [
      ...list,
      {
        number: list.length + 1,
        heading: "",
        durationSec: 10,
        lines: [{ type: "action", speaker: "", text: "", emotion: "" }]
      }
    ]);

  const removeScene = (index: number) =>
    setDraft((list) => list.filter((_, i) => i !== index).map((scene, i) => ({ ...scene, number: i + 1 })));

  const saveScript = () =>
    run("apply", async () => {
      const res = await api.storyEpisodeSave(project.id, {
        number: no,
        scenes: draft.map((scene, i) => ({ ...scene, number: i + 1 }))
      });
      setEditingScript(false);
      toast(`第 ${no} 集剧本已保存，可以点「落成章节」`);
      return res.project;
    });

  const openIdea = (reset = false) => {
    if (reset) {
      setIdeaForm({ ...EMPTY_IDEA, genres: [] });
      setIdeaChat([{ role: "assistant", text: IDEA_PROMPTS[0] }]);
    }
    setIdeaStep(0);
    setIdeaOpen(true);
  };

  const chooseMode = (next: Mode) => {
    setMode(next);
    if (next === "idea" && !topic && !topicDraft) openIdea();
  };

  /** 重选创作方式：清四步结果，从剧本时保留已导入原文 */
  const rechoose = (next: Mode) =>
    run("apply", async () => {
      const res = await api.storyReset(project.id, { keepSource: next === "script" });
      setMode(next);
      setRechooseOpen(false);
      setEditingScript(false);
      setReview(null);
      setNo(1);
      if (next === "idea") openIdea();
      toast(
        next === "script"
          ? "已清空选题 / 大纲 / 剧本 / 审核，原文保留，可以重新分析"
          : "已清空原文和四步结果，可以重新聊想法"
      );
      return res.project;
    });

  const patchIdea = (patch: Partial<IdeaForm>) => setIdeaForm((f) => ({ ...f, ...patch }));

  const toggleGenre = (g: string) =>
    setIdeaForm((f) => {
      if (f.genres.includes(g)) return { ...f, genres: f.genres.filter((x) => x !== g) };
      if (f.genres.length >= 2) {
        toast("题材最多选 2 个");
        return f;
      }
      return { ...f, genres: [...f.genres, g] };
    });

  const ideaDraft = (): StoryTopic => {
    const idea = ideaForm.idea.trim();
    const title = ideaForm.title.trim() || idea.split(/[。！？\n]/)[0].trim().slice(0, 14) || "未命名选题";
    const supplements = [
      ideaForm.lead.trim() ? { title: "主角", body: ideaForm.lead.trim() } : null,
      ideaForm.conflict.trim() ? { title: "核心冲突", body: ideaForm.conflict.trim() } : null
    ].filter(Boolean) as { title: string; body: string }[];
    return {
      title,
      genres: ideaForm.genres.slice(0, 2),
      audience: `${ideaForm.gender} · ${ideaForm.age}`,
      tone: ideaForm.tone,
      style: ideaForm.style,
      ending: ideaForm.ending,
      totalEpisodes: Math.max(1, Math.min(200, Math.round(Number(ideaForm.episodes) || 1))),
      episodeDuration: ideaForm.duration,
      language: "zh-CN",
      notes: idea,
      supplements
    };
  };

  const ideaStepOk =
    ideaStep === 0
      ? Boolean(ideaForm.idea.trim())
      : ideaStep === 1
        ? ideaForm.genres.length > 0 && Boolean(ideaForm.tone)
        : ideaStep === 2
          ? Boolean(ideaForm.style) && Number(ideaForm.episodes) >= 1 && Number(ideaForm.episodes) <= 200 && Boolean(ideaForm.duration)
          : true;

  const finishIdea = () => {
    if (!ideaStepOk) return;
    setTopicDraft(ideaDraft());
    setIdeaOpen(false);
    setIdeaStep(0);
    toast("选题草稿已生成，确认后点「保存为正式选题」");
  };

  const ideaSend = () => {
    if (!ideaStepOk) return;
    if (ideaStep >= IDEA_STEPS.length - 1) {
      finishIdea();
      return;
    }
    let answer = "";
    if (ideaStep === 0) {
      const parts = [
        ideaForm.title.trim() ? `《${ideaForm.title.trim()}》` : "",
        ideaForm.idea.trim(),
        ideaForm.lead.trim() ? `主角：${ideaForm.lead.trim()}` : "",
        ideaForm.conflict.trim() ? `核心冲突：${ideaForm.conflict.trim()}` : ""
      ].filter(Boolean);
      answer = parts.join("\n");
    } else if (ideaStep === 1) {
      answer = `题材：${ideaForm.genres.join(" / ")}；调性：${ideaForm.tone}`;
    } else if (ideaStep === 2) {
      answer = `画风：${ideaForm.style}；${ideaForm.episodes} 集；每集 ${ideaForm.duration}；受众：${ideaForm.gender} · ${ideaForm.age}；结局：${ideaForm.ending}`;
    }
    const next = ideaStep + 1;
    setIdeaChat((log) => [
      ...log,
      { role: "user", text: answer },
      ...(next < IDEA_STEPS.length ? [{ role: "assistant" as const, text: IDEA_PROMPTS[next] }] : [])
    ]);
    setIdeaStep(next);
  };

  const ideaBack = () => {
    if (ideaStep <= 0) return;
    setIdeaStep((s) => Math.max(0, s - 1));
    setIdeaChat((log) => {
      const next = [...log];
      while (next.length > 1 && next[next.length - 1].role === "assistant") next.pop();
      if (next.length > 1 && next[next.length - 1].role === "user") next.pop();
      return next;
    });
  };

  return (
    <div className="st-page">
      <div className="st-inner">
        <div className="st-head">
          <div style={{ flex: 1, minWidth: 220 }}>
            <div className="st-title">创作流程</div>
            <div className="st-sub">从想法或现成剧本出发，四步走完选题 → 大纲 → 剧本 → 审核，每一步都落在项目里，随时可以接着改。</div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", justifyContent: "flex-end" }}>
            {onNewProject && (
              <button className="btn primary sm" onClick={onNewProject}>
                <IconPlus size={14} /> 新建项目
              </button>
            )}
            <div className="st-toggle" role="tablist" aria-label="创作模式">
              <button className={!isScript ? "on" : ""} onClick={() => chooseMode("idea")}>
                从想法创作
              </button>
              <button className={isScript ? "on" : ""} onClick={() => setMode("script")}>
                从剧本创作
              </button>
            </div>
            <button className="btn sm" onClick={() => setRechooseOpen(true)} disabled={Boolean(busy)}>
              重选创作方式
            </button>
            {autoRunning ? (
              <button className="btn sm" onClick={() => void stopAuto()}>
                停止生成
              </button>
            ) : null}
          </div>
        </div>

        <div>
          {isScript ? (
            <div
              className={"st-card import" + (dragOver ? " is-drag" : "")}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={(e) => {
                if (e.currentTarget.contains(e.relatedTarget as Node)) return;
                setDragOver(false);
              }}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                void onPickFiles(Array.from(e.dataTransfer.files || []));
              }}
            >
              <input
                ref={fileRef}
                className="st-file"
                type="file"
                multiple
                accept=".md,.txt,text/plain"
                style={{ display: "none" }}
                onChange={(e) => {
                  const fs = Array.from(e.target.files || []);
                  e.currentTarget.value = "";
                  void onPickFiles(fs);
                }}
              />
              <div className="st-card-head">
                <span className="st-card-title">导入剧本</span>
                {sourceInfo ? (
                  <span className="st-chip ok">
                    《{sourceInfo.name}》· {sourceInfo.chars} 字 · {sourceInfo.sections.length} 集
                  </span>
                ) : (
                  <span className="st-chip warn">还没导入</span>
                )}
                <span style={{ flex: 1 }} />
                {sourceInfo && !reimport ? (
                  <button className="btn sm" onClick={() => setReimport(true)} disabled={Boolean(busy)}>
                    换一份剧本
                  </button>
                ) : null}
              </div>

              <div className="st-flow" aria-label="创作流程">
                {FLOW_ITEMS.map((item, i) => (
                  <div key={item.label} style={{ display: "contents" }}>
                    {i > 0 ? <span className="st-flow__bridge" aria-hidden="true" /> : null}
                    <div className={"st-flow__item" + (doneFlags[i] ? " done" : "") + (i === activeIdx ? " on" : "")}>
                      <span className="st-flow__icon">
                        <StepIcon kind={item.icon} />
                      </span>
                      <strong>{item.label}</strong>
                      <em>{doneFlags[i] ? "已完成" : item.hint}</em>
                    </div>
                  </div>
                ))}
              </div>

              {autoBar}

              {analyzing ? (
                <div className="st-analysis" role="status" aria-live="polite">
                  <div className="st-analysis__head">
                    <span className="st-spinner" aria-hidden="true" />
                    <b>
                      正在读取《{analysisName}》并自动切集…
                    </b>
                    <span className="st-analysis__time">{elapsed}s</span>
                  </div>
                  <div className="st-scan" aria-hidden="true">
                    <i />
                  </div>
                  <ul className="st-asteps">
                    <li className="run">
                      读取原文、按集切分
                      <em>{analysisChars ? `${analysisChars} 字` : ""}</em>
                    </li>
                    <li>
                      提炼人物、剧情与调性
                      <em />
                    </li>
                  </ul>
                  <div className="st-skel" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </div>
                </div>
              ) : sourceDraft ? (
                <div>
                  {sourceFiles.length ? (
                    <div className="st-filechips">
                      {sourceFiles.map((f) => (
                        <div key={f.name + f.size} className="st-filechip">
                          <svg className="st-filechip__glyph" viewBox="0 0 16 20" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
                            <path d="M3 2h6.2L13 5.6V17.5a.5.5 0 0 1-.5.5h-9.5a.5.5 0 0 1-.5-.5V2.5A.5.5 0 0 1 3 2z" />
                            <path d="M9 2v3.8h3.8M5 9.5h6M5 12.5h4" />
                          </svg>
                          <span className="st-filechip__body">
                            <b>{f.name}</b>
                            <span>{(f.size / 1024).toFixed(1)} KB</span>
                          </span>
                        </div>
                      ))}
                      <div className="st-actions">
                        <span className="st-label" style={{ margin: 0 }}>
                          共 {sourceFiles.length} 个文件 · 已读入 {sourceDraft.length} 字
                        </span>
                        <button
                          className="btn sm ghost"
                          onClick={() => {
                            setSourceDraft("");
                            setSourceFiles([]);
                            setSourceName("");
                          }}
                        >
                          清空
                        </button>
                      </div>
                    </div>
                  ) : null}
                  <label className="st-label" htmlFor="st-source">
                    确认原文无误后开始分析：按「第N集 / EP01」自动切集，并给出选题草稿。
                  </label>
                  <textarea
                    id="st-source"
                    className="st-textarea"
                    rows={6}
                    value={sourceDraft}
                    onChange={(e) => {
                      setSourceDraft(e.target.value);
                      if (sourceFiles.length) setSourceFiles([]);
                    }}
                    placeholder="把《酉阳夜话》这样的完整剧本贴进来…"
                  />
                  <div className="st-actions">
                    <button
                      className="btn sm primary"
                      onClick={() => void doImport()}
                      disabled={!sourceDraft.trim() || Boolean(busy)}
                    >
                      开始分析剧本
                    </button>
                  </div>
                </div>
              ) : sourceInfo && !reimport ? (
                <div className="st-tags" style={{ marginTop: 0, marginBottom: 4 }}>
                  {sourceInfo.sections.map((s) => (
                    <span key={s.number} className="st-tag" title={`${s.chars} 字`}>
                      第{s.number}集 · {s.title.length > 18 ? s.title.slice(0, 18) + "…" : s.title}
                    </span>
                  ))}
                </div>
              ) : (
                <div>
                  <div
                    className="st-drop"
                    role="button"
                    tabIndex={0}
                    onClick={() => fileRef.current?.click()}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        fileRef.current?.click();
                      }
                    }}
                  >
                    <svg className="st-drop__icon" viewBox="0 0 64 78" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
                      <path d="M12 4h27l13 14v56H12z" />
                      <path d="M39 4v14h13" />
                      <path d="M21 34h22M21 44h22M21 54h14" />
                    </svg>
                    <b>{readingFile ? "正在读取文件…" : "把剧本拖到这里，或点击上传"}</b>
                    <span>支持 .md / .txt，可一次选择多个文件或把多个文件拖到此处。</span>
                    <span className="st-drop__tip">
                      温馨提示：模型处理能力有限，建议剧本正文不超过 5 万字。字数越多，消耗 token 越多，耗时越长，准确率越低。
                    </span>
                    <span className="st-drop__btn">选择文件</span>
                  </div>
                  <div className="st-actions">
                    <button className="btn sm" onClick={() => setPasteOpen((v) => !v)} disabled={Boolean(busy)}>
                      {pasteOpen ? "收起粘贴框" : "或者直接粘贴正文"}
                    </button>
                  </div>
                  {pasteOpen ? (
                    <div>
                      <label className="st-label" htmlFor="st-source">
                        粘贴剧本正文，按「第N集 / EP01」自动切集。
                      </label>
                      <textarea
                        id="st-source"
                        className="st-textarea"
                        rows={6}
                        value={sourceDraft}
                        onChange={(e) => setSourceDraft(e.target.value)}
                        placeholder="把完整剧本贴进来…"
                      />
                      <div className="st-actions">
                        <button
                          className="btn sm primary"
                          onClick={() => void doImport()}
                          disabled={!sourceDraft.trim() || Boolean(busy)}
                        >
                          开始分析剧本
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>
              )}
            </div>
          ) : null}

          {/* 从想法创作没有流程图，进度、报错与「下一步」也照样给出来 */}
          {!isScript && (auto?.running || auto?.error || auto?.message || nextStep) ? (
            <div className="st-card">{autoBar}</div>
          ) : null}

          {/* ① 选题 */}
          {topicDraft ? (
            <div className="st-card st-draft" onClickCapture={() => markSection("topic")} onFocusCapture={() => markSection("topic")}>
              <div className="st-card-head">
                <span className="st-chip warn">待确认 · 草稿</span>
                <span className="st-card-title">选题草稿</span>
                <span className="st-chip ok">分析完成</span>
                <span style={{ flex: 1 }} />
                <button className="btn sm" onClick={() => setTopicDraft(null)} disabled={Boolean(busy)}>
                  放弃
                </button>
                <button className="btn sm primary" onClick={confirmDraft} disabled={Boolean(busy)}>
                  {busy === "topic" ? "保存中…" : "保存为正式选题"}
                </button>
              </div>
              <div className="st-sub" style={{ marginBottom: 10 }}>
                选题草稿已生成。检查下面的字段，确认无误后点「保存为正式选题」写入选题页。
              </div>
              <TopicGrid
                topic={topicDraft}
                seconds={seconds}
                styleEditor={
                  <StyleSelect
                    className="st-input"
                    value={topicDraft.style || ""}
                    onChange={(v) => setTopicDraft({ ...topicDraft, style: v })}
                    placeholder="选择画风"
                  />
                }
              />
            </div>
          ) : null}
          <div className="st-card" onClickCapture={() => markSection("topic")} onFocusCapture={() => markSection("topic")}>
            <div className="st-card-head">
              <span className="st-num">1</span>
              <span className="st-card-title">选题</span>
              <span className={"st-chip " + (topic ? "ok" : "")}>{topic ? "已定" : "还没定"}</span>
              {!isScript && topic ? (
                <button className="btn ghost sm" onClick={() => openIdea(true)}>
                  重新收集想法
                </button>
              ) : null}
              <span style={{ flex: 1 }} />
            </div>
            {topic ? (
              <TopicGrid
                topic={topic}
                seconds={seconds}
                styleEditor={
                  <span className="st-style-row">
                    <StyleSelect
                      className="st-input"
                      value={styleInput}
                      onChange={(v) => setStyleInput(v)}
                      placeholder="选择画风"
                    />
                    <button
                      className="btn sm primary"
                      onClick={() => void saveStyle()}
                      disabled={Boolean(busy) || !styleInput.trim() || styleInput.trim() === (topic.style || "").trim()}
                    >
                      {busy === "topic" ? "保存中…" : "保存画风"}
                    </button>
                  </span>
                }
              />
            ) : (
              <div className="st-empty st-idea-empty">
                <span>{isScript ? "还没有选题。可以让 AI 副驾生成后写入。" : "还没有选题。回答几个问题，马上生成一份选题草稿。"}</span>
                {!isScript ? (
                  <button className="btn sm primary" onClick={() => openIdea()}>
                    一步步定选题
                  </button>
                ) : null}
              </div>
            )}
          </div>

          {/* ② 大纲 */}
          <div className="st-card" onClickCapture={() => markSection("outline")} onFocusCapture={() => markSection("outline")}>
            <div className="st-card-head">
              <span className="st-num">2</span>
              <span className="st-card-title">创作大纲</span>
              <span className={"st-chip " + (outline ? "ok" : "")}>
                {outline ? `${outline.episodes?.length || 0} 集 · ${outline.characters?.length || 0} 个角色` : "还没生成"}
              </span>
              <span style={{ flex: 1 }} />
              {topic && !outline ? (
                <button
                  className="btn sm primary"
                  onClick={() => void startStage("outline")}
                  disabled={Boolean(busy)}
                >
                  {autoRunning && auto?.stage === "outline" ? "生成中…" : "开始生成大纲"}
                </button>
              ) : !topic ? (
                <span className="st-sub">先完成①选题</span>
              ) : null}
            </div>
            {outline ? (
              <>
                <div className="st-grid">
                  <span className="k">一句话</span>
                  <span>{outline.logline || "-"}</span>
                  <span className="k">核心冲突</span>
                  <span>{outline.coreConflict || "-"}</span>
                  <span className="k">故事线</span>
                  <span>{outline.synopsis || "-"}</span>
                  <span className="k">爽点配比</span>
                  <span>{outline.satisfaction || "-"}</span>
                  <span className="k">情绪锚点</span>
                  <span>{outline.emotionAnchor || "-"}</span>
                </div>
                <div className="st-tags">
                  {(outline.characters || []).map((ch, i) => (
                    <span key={i} className="st-tag" title={ch.description}>
                      {ch.name} · {ch.role}
                    </span>
                  ))}
                </div>
                {outline.acts ? (
                  <div className="st-sub" style={{ marginTop: 8 }}>
                    三幕：{Object.entries(outline.acts).map(([k, v]) => `${k} ${v.range || ""} ${v.events || ""}`).join(" ｜ ")}
                  </div>
                ) : null}
                <div className="st-episodes">
                  {(outline.episodes || []).map((ep) => (
                    <div key={ep.number} className={"st-ep-row" + (ep.number === no ? " on" : "")} onClick={() => setNo(ep.number)}>
                      <span className="n">{String(ep.number).padStart(2, "0")}</span>
                      <span className="t">{ep.title}</span>
                      <span className="s">{ep.synopsis}</span>
                      <span className="l">{ep.logline}</span>
                    </div>
                  ))}
                </div>
                {(outline.paywalls || []).length ? (
                  <div className="st-sub" style={{ marginTop: 8 }}>
                    付费卡点：{outline.paywalls.map((p) => `${p.episode} ${p.type}（${p.suspense}）`).join("；")}
                  </div>
                ) : null}
              </>
            ) : (
              <div className="st-empty">
                分集目录会出现在这里，点任意一集可以切到那集。
              </div>
            )}
          </div>

          {/* ③ 剧本 */}
          <div className="st-card" onClickCapture={() => markSection("episode")} onFocusCapture={() => markSection("episode")}>
            <div className="st-card-head">
              <span className="st-num">3</span>
              <span className="st-card-title">分集剧本</span>
              <select className="st-select" value={no} onChange={(e) => setNo(Number(e.target.value))}>
                {episodeList.map((ep) => (
                  <option key={ep.number} value={ep.number}>
                    第{ep.number}集 {ep.title}
                    {data.episodes[String(ep.number)] ? " ✓" : ""}
                  </option>
                ))}
              </select>
              <span className="st-chip">{episode ? `${episode.scenes.length} 场 · ${sceneSeconds}/${seconds} 秒` : "还没写"}</span>
              {episode?.editedAt ? <span className="st-chip">已手改</span> : null}
              {isScript && sourceInfo ? <span className="st-chip">原文 {sourceInfo.sections[no - 1]?.chars || 0} 字</span> : null}
              <span style={{ flex: 1 }} />
              {outline && !episode ? (
                <button
                  className="btn sm primary"
                  onClick={() => void startStage("episode", no)}
                  disabled={Boolean(busy)}
                  title="写完本集剧本会接着自动审核、落章、拆分镜出词"
                >
                  {autoRunning && auto?.stage === "script" && auto?.episode === no ? "写剧本中…" : "写本集剧本"}
                </button>
              ) : null}
              {editingScript ? (
                <>
                  <button className="btn sm primary" onClick={saveScript} disabled={Boolean(busy)}>
                    {busy === "apply" ? "在存…" : "保存剧本"}
                  </button>
                  <button className="btn sm" onClick={() => setEditingScript(false)} disabled={Boolean(busy)}>
                    取消
                  </button>
                </>
              ) : episode ? (
                <button className="btn sm" onClick={beginEditScript} disabled={Boolean(busy)}>
                  改剧本
                </button>
              ) : null}
              <button className="btn sm" onClick={apply} disabled={!episode || Boolean(busy) || editingScript}>
                {busy === "apply" ? "在落…" : "落成章节"}
              </button>
            </div>
            {editingScript ? (
              <div className="st-scroll">
                {draft.map((scene, si) => (
                  <div key={si} className="st-scene">
                    <div className="st-scene-head" style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      <span style={{ flex: "none" }}>{si + 1}.</span>
                      <input
                        className="st-textarea"
                        style={{ flex: 1, height: 28, minHeight: 28, padding: "2px 6px" }}
                        value={scene.heading}
                        placeholder="场次标题：地点 · 时间 · 内外"
                        onChange={(e) => patchScene(si, { heading: e.target.value })}
                      />
                      <input
                        type="number"
                        min={1}
                        max={600}
                        style={{ width: 64, height: 28 }}
                        value={scene.durationSec}
                        onChange={(e) => patchScene(si, { durationSec: Math.max(1, Number(e.target.value) || 1) })}
                      />
                      <span className="hint">秒</span>
                      <button className="btn sm" onClick={() => removeScene(si)}>
                        删场
                      </button>
                    </div>
                    {scene.lines.map((line, li) => (
                      <div key={li} style={{ display: "flex", gap: 6, marginTop: 4, alignItems: "flex-start" }}>
                        <select
                          className="st-select"
                          style={{ width: 74, flex: "none" }}
                          value={line.type}
                          onChange={(e) =>
                            patchLine(si, li, { type: e.target.value as StoryLine["type"] })
                          }
                        >
                          <option value="action">动作</option>
                          <option value="dialogue">对白</option>
                          <option value="voiceover">旁白</option>
                        </select>
                        {line.type === "dialogue" ? (
                          <>
                            <input
                              style={{ width: 70, height: 28, flex: "none" }}
                              value={line.speaker}
                              placeholder="角色"
                              onChange={(e) => patchLine(si, li, { speaker: e.target.value })}
                            />
                            <input
                              style={{ width: 70, height: 28, flex: "none" }}
                              value={line.emotion}
                              placeholder="情绪"
                              onChange={(e) => patchLine(si, li, { emotion: e.target.value })}
                            />
                          </>
                        ) : null}
                        <textarea
                          className="st-textarea"
                          style={{ flex: 1, minHeight: 28 }}
                          rows={2}
                          value={line.text}
                          placeholder={line.type === "dialogue" ? "台词原句" : "画面动作 / 描述"}
                          onChange={(e) => patchLine(si, li, { text: e.target.value })}
                        />
                        <button className="btn sm" onClick={() => removeLine(si, li)}>
                          ×
                        </button>
                      </div>
                    ))}
                    <button className="btn sm" style={{ marginTop: 4 }} onClick={() => addLine(si)}>
                      + 一行
                    </button>
                  </div>
                ))}
                <button className="btn sm" style={{ marginTop: 6 }} onClick={addScene}>
                  + 一场
                </button>
                <div className="st-sub" style={{ marginTop: 6 }}>
                  改完点「保存剧本」，再点「落成章节」，这几场才会进分镜台。
                </div>
              </div>
            ) : episode ? (
              <>
                <div className="st-scroll">
                  {episode.scenes.map((scene) => (
                    <div key={scene.number} className="st-scene">
                      <div className="st-scene-head">
                        {scene.number}. {scene.heading}
                        <span className="hint"> · {scene.durationSec} 秒</span>
                      </div>
                      {scene.lines.map((line, i) => (
                        <div key={i} className="st-line">
                          <span className="who">
                            {line.type === "dialogue"
                              ? `${line.speaker}${line.emotion ? `（${line.emotion}）` : ""}：`
                              : line.type === "voiceover"
                                ? "旁白："
                                : ""}
                          </span>
                          {line.text}
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
                {episode.places.length || episode.props.length ? (
                  <div className="st-sub" style={{ marginTop: 6 }}>
                    {episode.places.length ? `场景卡：${episode.places.map((p) => p.name).join("、")}` : ""}
                    {episode.places.length && episode.props.length ? " ｜ " : ""}
                    {episode.props.length ? `道具卡：${episode.props.map((p) => p.name).join("、")}` : ""}
                  </div>
                ) : null}
              </>
            ) : (
              <div className="st-empty">选一集查看本集剧本。</div>
            )}
          </div>

          {/* ④ 审核 */}
          <div className="st-card" onClickCapture={() => markSection("review")} onFocusCapture={() => markSection("review")}>
            <div className="st-card-head">
              <span className="st-num">4</span>
              <span className="st-card-title">审核</span>
              <span className="st-chip">{review ? (review.needsRevision ? "要改" : "通过") : "还没查"}</span>
              <span style={{ flex: 1 }} />
              {episode && (!review || review.needsRevision) ? (
                <button
                  className="btn sm primary"
                  onClick={() => void startStage("review", no)}
                  disabled={Boolean(busy)}
                >
                  {autoRunning && auto?.stage === "review" && auto?.episode === no
                    ? "审核中…"
                    : review?.needsRevision
                      ? "修正并复审"
                      : "审核本集"}
                </button>
              ) : null}
            </div>
            {isScript ? (
              <div className="st-sub" style={{ marginBottom: 8 }}>
                从剧本模式会带上该集原文做对照。
              </div>
            ) : (
              <div className="st-sub" style={{ marginBottom: 8 }}>
                从想法模式按大纲的分集摘要与角色名单核对；原文对照请用「从剧本创作」。
              </div>
            )}
            {review ? (
              <div className="st-sub" style={{ marginBottom: 8 }}>
                {review.summary}
              </div>
            ) : null}
            {review?.issues?.length ? (
              <div>
                {review.issues.map((issue, i) => (
                  <div key={i} className="st-issue">
                    <div>
                      <b>{issue.where}</b> · {issue.item}
                    </div>
                    <div>{issue.problem}</div>
                    <div className="st-sub">依据：{issue.evidence}</div>
                    <div className="st-sub">建议：{issue.suggestion}</div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="st-empty">
                {review ? review.summary : "审核结果会列在这里。"}
              </div>
            )}
          </div>
        </div>

        <aside className="st-rail">
          <div className="st-railbox">
            <h4>项目速览</h4>
            <div className="st-railrow">
              <span>剧名</span>
              <b>{topic?.title || project.title || "未命名"}</b>
            </div>
            <div className="st-railrow">
              <span>模式</span>
              <b>{isScript ? "从剧本创作" : "从想法创作"}</b>
            </div>
            <div className="st-railrow">
              <span>总集数</span>
              <b>{totalEpisodes} 集</b>
            </div>
            <div className="st-railrow">
              <span>当前集</span>
              <b>第 {no} 集</b>
            </div>
            <div className="st-railrow">
              <span>本集剧本</span>
              <b>{episode ? `${episode.scenes.length} 场 · ${sceneSeconds} 秒` : "未生成"}</b>
            </div>
            <div className="st-railrow">
              <span>目标时长</span>
              <b>{seconds} 秒</b>
            </div>
            {isScript ? (
              <div className="st-railrow">
                <span>导入原文</span>
                <b>{sourceInfo ? `${sourceInfo.chars} 字` : "未导入"}</b>
              </div>
            ) : null}
            <div className="st-actions">
              <button className="btn sm primary" onClick={apply} disabled={!episode || Boolean(busy)}>
                {busy === "apply" ? "在落…" : "落成章节 →"}
              </button>
            </div>
          </div>
          <div className="st-railbox">
            <h4>怎么走</h4>
            <div className="st-sub" style={{ lineHeight: 1.75 }}>
              {isScript
                ? "① 导入剧本原文并切集 → ② 让 AI 副驾生成并写入选题、大纲、剧本 → ③ 回到这里确认 → ④ 落成章节去分镜台。"
                : "① 让 AI 副驾生成并写入选题、大纲、剧本 → ② 回到这里确认 → ③ 落成章节去分镜台。想换某一步的提示词，去「技能台」换绑。"}
            </div>
          </div>
        </aside>
      </div>
      {rechooseOpen ? (
        <div className="overlay" onClick={() => setRechooseOpen(false)}>
          <div className="modal st-idea-dialog" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="重选创作方式">
            <div className="modal-head">
              <h3>重选创作方式</h3>
              <span style={{ flex: 1 }} />
              <button className="st-filechip__x" title="关闭" onClick={() => setRechooseOpen(false)}>
                ×
              </button>
            </div>
            <div className="modal-body">
              <div className="st-sub" style={{ marginBottom: 10, lineHeight: 1.75 }}>
                当前走的是{isScript ? "「从剧本创作」" : "「从想法创作」"}。重选会清空这次的选题、大纲、剧本和审核结果，分镜台里已经落成的章节不动。
              </div>
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                <button className="btn sm primary" onClick={() => void rechoose("script")} disabled={Boolean(busy)}>
                  从剧本创作{sourceInfo ? "（保留已导入原文）" : ""}
                </button>
                <button className="btn sm" onClick={() => void rechoose("idea")} disabled={Boolean(busy)}>
                  从想法创作（原文一起清空）
                </button>
              </div>
              <div className="st-sub" style={{ marginTop: 10, lineHeight: 1.7 }}>
                要留哪一集的剧本，先复制出来；清空后不可恢复。只想换一下集数或时长，用①选题卡里的编辑，不用重选。
              </div>
            </div>
          </div>
        </div>
      ) : null}
      {ideaOpen ? (
        <div className="overlay" onClick={() => setIdeaOpen(false)}>
          <div className="modal st-idea-dialog" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="从想法创作引导">
            <div className="modal-head">
              <h3>从想法创作 · 聊想法</h3>
              <span className="st-chip">
                {ideaStep + 1} / {IDEA_STEPS.length}
              </span>
              <span style={{ flex: 1 }} />
              <button className="st-filechip__x" title="关闭" onClick={() => setIdeaOpen(false)}>
                ×
              </button>
            </div>
            <div className="modal-body">
              <div className="st-chat-log" aria-live="polite">
                {ideaChat.map((m, i) => (
                  <div key={i} className={`st-chat-msg ${m.role}`}>
                    {m.text}
                  </div>
                ))}
              </div>
              <div className="st-chat-compose">
              {ideaStep === 0 ? (
                <div className="st-idea-step">
                  <div className="st-idea-lead">先说说你想拍什么，哪怕只有一句话；我会接着问题材、调性和规格。</div>
                  <label className="st-label" htmlFor="idea-title">
                    剧名（可选）
                  </label>
                  <input
                    id="idea-title"
                    className="st-input st-idea-input"
                    value={ideaForm.title}
                    onChange={(e) => patchIdea({ title: e.target.value })}
                    placeholder="留空则从故事想法里取"
                  />
                  <label className="st-label" htmlFor="idea-idea">
                    故事想法 *
                  </label>
                  <textarea
                    id="idea-idea"
                    className="st-textarea"
                    rows={5}
                    value={ideaForm.idea}
                    onChange={(e) => patchIdea({ idea: e.target.value })}
                    placeholder="例：酉阳有个女孩叫叶限，被后母虐待，她偷偷养了一条金眼鱼；鱼被后母吃掉后，鱼骨给了她神力……"
                  />
                  <div className="st-idea-two">
                    <div>
                      <label className="st-label" htmlFor="idea-lead">
                        主角（可选）
                      </label>
                      <input
                        id="idea-lead"
                        className="st-input st-idea-input"
                        value={ideaForm.lead}
                        onChange={(e) => patchIdea({ lead: e.target.value })}
                        placeholder="例：叶限，善良隐忍的孤女"
                      />
                    </div>
                    <div>
                      <label className="st-label" htmlFor="idea-conflict">
                        核心冲突（可选）
                      </label>
                      <input
                        id="idea-conflict"
                        className="st-input st-idea-input"
                        value={ideaForm.conflict}
                        onChange={(e) => patchIdea({ conflict: e.target.value })}
                        placeholder="例：后母夺鱼，叶限靠鱼骨神力逆转"
                      />
                    </div>
                  </div>
                </div>
              ) : null}
              {ideaStep === 1 ? (
                <div className="st-idea-step">
                  <label className="st-label">题材（最多 2 个）*</label>
                  <div className="st-idea-chips">
                    {GENRE_PRESETS.map((g) => (
                      <button
                        type="button"
                        key={g}
                        className={"st-idea-chip" + (ideaForm.genres.includes(g) ? " on" : "")}
                        onClick={() => toggleGenre(g)}
                      >
                        {g}
                      </button>
                    ))}
                  </div>
                  <label className="st-label">调性（单选）*</label>
                  <div className="st-idea-chips">
                    {TONE_PRESETS.map((t) => (
                      <button
                        type="button"
                        key={t}
                        className={"st-idea-chip" + (ideaForm.tone === t ? " on" : "")}
                        onClick={() => patchIdea({ tone: t })}
                      >
                        {t}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
              {ideaStep === 2 ? (
                <div className="st-idea-step">
                  <div className="st-idea-two">
                    <div>
                      <label className="st-label" htmlFor="idea-episodes">
                        集数（1–200）*
                      </label>
                      <input
                        id="idea-episodes"
                        className="st-input st-idea-input"
                        type="number"
                        min={1}
                        max={200}
                        value={ideaForm.episodes}
                        onChange={(e) => patchIdea({ episodes: Number(e.target.value) })}
                      />
                    </div>
                    <div>
                      <label className="st-label">画风 *</label>
                      <StyleSelect
                        className="st-input st-idea-input"
                        value={ideaForm.style}
                        onChange={(v) => patchIdea({ style: v })}
                        placeholder="选择画风"
                      />
                    </div>
                  </div>
                  <label className="st-label">每集时长 *</label>
                  <div className="st-idea-chips">
                    {DURATION_PRESETS.map((d) => (
                      <button
                        type="button"
                        key={d}
                        className={"st-idea-chip" + (ideaForm.duration === d ? " on" : "")}
                        onClick={() => patchIdea({ duration: d })}
                      >
                        {d}
                      </button>
                    ))}
                  </div>
                  <div className="st-idea-two">
                    <div>
                      <label className="st-label" htmlFor="idea-gender">
                        受众性别
                      </label>
                      <select id="idea-gender" className="st-select" value={ideaForm.gender} onChange={(e) => patchIdea({ gender: e.target.value })}>
                        {AUDIENCE_GENDERS.map((g) => (
                          <option key={g}>{g}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="st-label" htmlFor="idea-age">
                        受众年龄
                      </label>
                      <select id="idea-age" className="st-select" value={ideaForm.age} onChange={(e) => patchIdea({ age: e.target.value })}>
                        {AUDIENCE_AGES.map((a) => (
                          <option key={a}>{a}</option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <label className="st-label">结局</label>
                  <div className="st-idea-chips">
                    {ENDING_PRESETS.map((e) => (
                      <button
                        type="button"
                        key={e}
                        className={"st-idea-chip" + (ideaForm.ending === e ? " on" : "")}
                        onClick={() => patchIdea({ ending: e })}
                      >
                        {e}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
              {ideaStep === 3 ? (
                <div className="st-idea-step">
                  <div className="st-idea-lead">确认下面这些，没问题就生成选题草稿。</div>
                  {(() => {
                    const d = ideaDraft();
                    return (
                      <div className="st-idea-summary">
                        <div>
                          <span>剧名</span>
                          <b>{d.title || "-"}</b>
                        </div>
                        <div>
                          <span>题材</span>
                          <b>{(d.genres || []).join(" / ") || "-"}</b>
                        </div>
                        <div>
                          <span>受众</span>
                          <b>{d.audience}</b>
                        </div>
                        <div>
                          <span>调性</span>
                          <b>{d.tone}</b>
                        </div>
                        <div>
                          <span>画风</span>
                          <b>{d.style}</b>
                        </div>
                        <div>
                          <span>结局</span>
                          <b>{d.ending}</b>
                        </div>
                        <div>
                          <span>规格</span>
                          <b>
                            {d.totalEpisodes} 集 · 每集 {d.episodeDuration}
                          </b>
                        </div>
                        <div>
                          <span>创作方向</span>
                          <b style={{ whiteSpace: "pre-wrap", fontWeight: 400 }}>{d.notes}</b>
                        </div>
                      </div>
                    );
                  })()}
                </div>
              ) : null}
              </div>
            </div>
            <div className="modal-foot">
              {ideaStep > 0 ? (
                <button className="btn ghost sm" onClick={ideaBack}>
                  上一步
                </button>
              ) : null}
              <span style={{ flex: 1 }} />
              <button className="btn ghost sm" onClick={() => setIdeaOpen(false)}>
                先不填
              </button>
              {ideaStep < IDEA_STEPS.length - 1 ? (
                <button className="btn primary sm" disabled={!ideaStepOk} onClick={ideaSend}>
                  发送
                </button>
              ) : (
                <button className="btn primary sm" disabled={!ideaStepOk} onClick={ideaSend}>
                  生成选题草稿
                </button>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
