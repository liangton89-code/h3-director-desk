import type { PrecheckResult, AgentInfo, AgentLinkStatus, AppUpdateInfo, AppUpdateState, Aspect, Asset, AssetSound, Chapter, GameAsset, GameAssetSuggestResult, GameAssetTotals, GameAssetType, GenImage, GenLibraryItem, GenVideo, InteractiveAnalysis, InteractiveGame, InteractiveGamePayload, InteractiveIssue, InteractiveMediaFile, InteractiveMediaGroup, InteractivePayload, InteractiveSource, InteractiveStats, InteractiveStory, IProductionRow, IShotBoard, IShotBoardRef, IShotBoardRow, IShotOptionChapter, IStoryNode, Job, MediaRef, MergeRecord, MergeSource, OwnEdit, OwnEditDoc, OwnEditItem, OwnExport, OwnSource, Project, ProjectSummary, Shot, ShotEditClip, ShotSegment, ShotTail, SkillCatalog, SkillGroup, StoryAutoStatus, StoryData, StoryEpisode, StorySource, StoryTopic, TelaStatus, TelaUpdateInfo, TelaUpdateState, TelaScanResult, TelaRuntimeConfig, Variant, WorkflowInfo } from "./types";

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const text = await res.text();
  let data: any = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`服务返回了非 JSON 内容（HTTP ${res.status}）：${text.slice(0, 120)}`);
  }
  if (!res.ok || data.ok === false) throw new Error(data.error || `请求失败（HTTP ${res.status}）`);
  return data as T;
}

const json = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body)
});

export const api = {
  precheck: (refresh = false) =>
    request<PrecheckResult>(`/api/precheck${refresh ? "?refresh=1" : ""}`),
  health: () => request<{ ok: boolean; dataDir: string; tela: string; has3d: boolean }>("/api/health"),

  listProjects: () => request<{ projects: ProjectSummary[] }>("/api/projects"),
  getProject: (id: string) => request<{ project: Project }>(`/api/projects/${id}`),
  createProject: (body: {
    title: string;
    intro?: string;
    aspect?: Aspect;
    resolution?: string;
    workflows?: Partial<Project["workflows"]>;
  }) =>
    request<{ project: Project }>("/api/projects", json(body)),
  patchProject: (id: string, body: Partial<Pick<Project, "title" | "intro" | "aspect" | "workflows">>) =>
    request<{ project: Project }>(`/api/projects/${id}`, { ...json(body), method: "PATCH" }),
  deleteProject: (id: string) => request<{ ok: boolean }>(`/api/projects/${id}`, { method: "DELETE" }),
  reveal: (pid: string, rel?: string) =>
    request<{ ok: boolean; path: string }>(`/api/projects/${pid}/reveal`, { ...json({ rel }), method: "POST" }),

  addChapter: (pid: string, title?: string) => request<{ chapter: Chapter }>(`/api/projects/${pid}/chapters`, json({ title })),
  patchChapter: (pid: string, cid: string, body: { title?: string }) =>
    request<{ chapter: Chapter }>(`/api/projects/${pid}/chapters/${cid}`, { ...json(body), method: "PATCH" }),
  deleteChapter: (pid: string, cid: string) => request<{ ok: boolean }>(`/api/projects/${pid}/chapters/${cid}`, { method: "DELETE" }),
  importScript: (pid: string, text: string) =>
    request<{ project: Project; added: { chapters: number; shots: number } }>(`/api/projects/${pid}/import-script`, json({ text })),

  reorder: (pid: string, layout: { chapterId: string; shotIds: string[] }[]) =>
    request<{ project: Project }>(`/api/projects/${pid}/reorder`, json({ layout })),

  addShot: (pid: string, cid: string, title?: string) => request<{ shot: Shot }>(`/api/projects/${pid}/chapters/${cid}/shots`, json({ title })),
  patchShot: (pid: string, sid: string, body: Partial<Shot>) =>
    request<{ shot: Shot }>(`/api/projects/${pid}/shots/${sid}`, { ...json(body), method: "PATCH" }),
  copilotTranslate: (body: { text: string; agentKey?: string; sessionId?: string; projectId?: string; projectTitle?: string }) =>
    request<{ ok: boolean; en: string }>("/api/copilot/translate", json(body)),
  deleteShot: (pid: string, sid: string) => request<{ ok: boolean }>(`/api/projects/${pid}/shots/${sid}`, { method: "DELETE" }),
  duplicateShot: (pid: string, sid: string) => request<{ shot: Shot }>(`/api/projects/${pid}/shots/${sid}/duplicate`, { method: "POST" }),

  /* 01–04：选题 → 大纲 → 剧本 → 审核 */  story: (pid: string) =>
    request<{ ok: boolean; story: StoryData; source: StorySource | null; episodeSeconds: number; title: string }>(`/api/projects/${pid}/story`),
  /** 从剧本创作：导入原文 → 导演大师 pack 技能定选题 / 大纲 / 分集剧本 */
  storySource: (pid: string, body: { text: string; name?: string }) =>
    request<{ ok: boolean; source: StorySource; project: Project }>(`/api/projects/${pid}/story/source`, { method: "POST", ...json(body) }),
  storyTopicSave: (pid: string, body: { topic: StoryTopic }) =>
    request<{ ok: boolean; topic: StoryTopic; project: Project }>(`/api/projects/${pid}/story/topic-save`, { method: "POST", ...json(body) }),
  storyTopicAuto: (pid: string, body: { agentKey?: string; sessionId?: string } = {}) =>
    request<{ ok: boolean; topic: StoryTopic; fallback?: boolean; note?: string }>(`/api/projects/${pid}/story/topic-auto`, { method: "POST", ...json(body) }),
  storyApply: (pid: string, body: { number: number; replace?: boolean }) =>
    request<{ ok: boolean; chapters: Chapter[]; project: Project }>(`/api/projects/${pid}/story/apply`, { method: "POST", ...json(body) }),
  storyEpisodeSave: (pid: string, body: { number: number; scenes: StoryEpisode["scenes"] }) =>
    request<{ ok: boolean; episode: StoryEpisode; project: Project }>(`/api/projects/${pid}/story/episode-save`, {
      method: "POST",
      ...json(body)
    }),
  storyReset: (pid: string, body: { keepSource?: boolean } = {}) =>
    request<{ ok: boolean; story: StoryData; project: Project }>(`/api/projects/${pid}/story/reset`, {
      method: "POST",
      ...json(body)
    }),
  storyAuto: (
    pid: string,
    body: { agentKey?: string; sessionId?: string; only?: "outline" | "episode" | "review" | "storyboard" | ""; fromEpisode?: number } = {}
  ) =>
    request<{ ok: boolean; started: boolean } & StoryAutoStatus>(`/api/projects/${pid}/story/auto`, { method: "POST", ...json(body) }),
  storyAutoStatus: (pid: string) => request<{ ok: boolean } & StoryAutoStatus>(`/api/projects/${pid}/story/auto-status`),
  storyAutoStop: (pid: string) => request<{ ok: boolean } & StoryAutoStatus>(`/api/projects/${pid}/story/auto-stop`, { method: "POST" }),

  /* 技能包仓库：80 个 skill 原文 + 六条链路模板，可改可换绑 */
  skills: () => request<{ ok: boolean } & SkillCatalog>("/api/skills"),
  skillRead: (group: SkillGroup, key: string) =>
    request<{ ok: boolean; group: SkillGroup; key: string; content: string }>(`/api/skills/${group}/${encodeURIComponent(key)}`),
  skillSave: (group: SkillGroup, key: string, content: string) =>
    request<{ ok: boolean; chars: number }>(`/api/skills/${group}/${encodeURIComponent(key)}`, { method: "PUT", ...json({ content }) }),
  skillBind: (body: { slot: string; group?: SkillGroup; key?: string }) =>
    request<{ ok: boolean; bindings: SkillCatalog["bindings"] }>("/api/skills/bind", { method: "POST", ...json(body) }),

  addAsset: (pid: string, form: FormData) => request<{ asset: Asset }>(`/api/projects/${pid}/assets`, { method: "POST", body: form }),
  patchAsset: (pid: string, aid: string, body: Partial<Asset>) =>
    request<{ asset: Asset }>(`/api/projects/${pid}/assets/${aid}`, { ...json(body), method: "PATCH" }),
  deleteAsset: (pid: string, aid: string) => request<{ ok: boolean }>(`/api/projects/${pid}/assets/${aid}`, { method: "DELETE" }),
  /* 资产页「定妆 · 人设卡」：待出图清单 / 单条出图 / 复制资产 */
  assetPending: (pid: string) =>
    request<{ pending: { id: string; name: string; type: string }[] }>(`/api/projects/${pid}/assets/pending`),
  makeCard: (pid: string, aid: string, style?: string) =>
    request<{ asset: Asset; variant: Variant; seconds: number }>(`/api/projects/${pid}/assets/${aid}/card`, { method: "POST", ...json(style ? { style } : {}) }),
  duplicateAsset: (pid: string, aid: string) =>
    request<{ asset: Asset }>(`/api/projects/${pid}/assets/${aid}/duplicate`, { method: "POST", ...json({}) }),
  addVariant: (pid: string, aid: string, form: FormData) =>
    request<{ asset: Asset }>(`/api/projects/${pid}/assets/${aid}/variants`, { method: "POST", body: form }),
  setCover: (pid: string, aid: string, vid: string) =>
    request<{ asset: Asset }>(`/api/projects/${pid}/assets/${aid}/variants/${vid}/capture`, json({ cover: true })),
  deleteVariant: (pid: string, aid: string, vid: string) =>
    request<{ asset: Asset }>(`/api/projects/${pid}/assets/${aid}/variants/${vid}`, { method: "DELETE" }),
  duplicateVariant: (pid: string, aid: string, vid: string, body?: { label?: string }) =>
    request<{ asset: Asset; variant: Variant }>(`/api/projects/${pid}/assets/${aid}/variants/${vid}/duplicate`, {
      ...json(body || {}),
      method: "POST"
    }),
  generatePortrait: (pid: string, aid: string, form: FormData) =>
    request<{ job: Job }>(`/api/projects/${pid}/assets/${aid}/generate`, { method: "POST", body: form }),
  img2img: (
    pid: string,
    aid: string,
    body: { variantId?: string; prompt: string; negative?: string; width?: number; height?: number; steps?: number; seed?: number; label?: string }
  ) =>
    request<{ asset: Asset; variant: Variant; seconds: number }>(`/api/projects/${pid}/assets/${aid}/img2img`, json(body)),
  // 位置延伸：前端先把原图垫到大画布上，作为参考图 multipart 上传
  img2imgUpload: (pid: string, aid: string, form: FormData) =>
    request<{ asset: Asset; variant: Variant; seconds: number }>(`/api/projects/${pid}/assets/${aid}/img2img`, {
      method: "POST",
      body: form
    }),
  getSheet: (pid: string, aid: string, views: string) =>
    request<{ views: string[]; prompt: string }>(`/api/projects/${pid}/assets/${aid}/sheet?views=${encodeURIComponent(views)}`),
  generateSound: (
    pid: string,
    aid: string,
    body: {
      text: string;
      label?: string;
      workflowKey?: string;
      seed?: number;
      count?: number;
      /** cosy = 本机 CosyVoice3；spark = 本机 Spark-TTS；voicestudio = 直接调 VoiceStudio 服务 */
      engine?: "voicestudio" | "cosy" | "spark";
      /** VoiceStudio 的音色档案 id / 名字 */
      voice?: string;
    }
  ) =>
    request<{ ok: boolean; engine: "voicestudio" | "cosy" | "spark"; sounds: AssetSound[]; bound: boolean; candidates: boolean }>(
      `/api/projects/${pid}/assets/${aid}/sound`,
      {
        ...json(body),
        method: "POST"
      }
    ),
  voicestudioStatus: () =>
    request<{
      ok: boolean;
      voicestudio: {
        ok: boolean;
        reachable: boolean;
        baseUrl: string;
        version?: string;
        device?: string;
        engine?: string;
        engineName?: string;
        error?: string;
      };
    }>("/api/voicestudio/status"),
  voicestudioVoices: () =>
    request<{ ok: boolean; voices: { id: string; name: string; type: string; description?: string }[]; error?: string }>(
      "/api/voicestudio/voices"
    ),
  cosyStatus: () =>
    request<{
      ok: boolean;
      voice: { ok: boolean; running: boolean; device: string; python: boolean; weights: boolean; model: string; log: string[] };
    }>("/api/cosy/status"),
  deleteSound: (pid: string, aid: string, sid: string) =>
    request<{ asset: Asset }>(`/api/projects/${pid}/assets/${aid}/sounds/${sid}`, { method: "DELETE" }),
  uploadVoice: (pid: string, aid: string, form: FormData) =>
    request<{ asset: Asset; sound: AssetSound; seconds: number }>(`/api/projects/${pid}/assets/${aid}/voice`, {
      method: "POST",
      body: form
    }),
  setVoiceReference: (pid: string, aid: string, sid: string) =>
    request<{ asset: Asset }>(`/api/projects/${pid}/assets/${aid}/sounds/${sid}/reference`, { method: "POST" }),
  clearVoiceReference: (pid: string, aid: string, sid: string) =>
    request<{ asset: Asset }>(`/api/projects/${pid}/assets/${aid}/sounds/${sid}/reference`, { method: "DELETE" }),

  listWorkflows: () => request<{ workflows: WorkflowInfo[] }>("/api/workflows"),
  getWorkflow: (key: string) =>
    request<{
      workflow: WorkflowInfo & {
        sheet?: Record<string, string>;
        loadImages?: string[];
        candidates?: { path: string; node: string; field: string; cls: string; value: unknown }[];
      };
    }>(`/api/workflows/${key}`),
  importWorkflow: (form: FormData) => request<{ workflow: WorkflowInfo }>("/api/workflows", { method: "POST", body: form }),
  patchWorkflow: (key: string, body: { name?: string; note?: string; map?: Record<string, { node: string; field: string }> }) =>
    request<{ meta: unknown }>(`/api/workflows/${key}`, { ...json(body), method: "PATCH" }),

  previewShot: (pid: string, sid: string, body: { engine?: string } = {}) =>
    request<{ job: Job }>(`/api/projects/${pid}/shots/${sid}/preview`, { method: "POST", ...json(body) }),
  /** 老数据只有一个 preview.mp4，删当前预览 */
  clearPreview: (pid: string, sid: string) =>
    request<{ ok: boolean; shot: unknown }>(`/api/projects/${pid}/shots/${sid}/preview`, { method: "DELETE" }),
  deletePreview: (pid: string, sid: string, jobId: string) =>
    request<{ ok: boolean; shot: unknown }>(`/api/projects/${pid}/shots/${sid}/previews/${jobId}`, { method: "DELETE" }),
  previewChapter: (pid: string, cid: string, body: { workflowKey?: string; onlyMissing?: boolean; engine?: string }) =>
    request<{ jobs: Job[]; skipped: number }>(`/api/projects/${pid}/chapters/${cid}/preview`, json(body)),
  produceShot: (pid: string, sid: string, body: { workflowKey?: string; params?: Record<string, unknown>; engine?: string }) =>
    request<{ job: Job }>(`/api/projects/${pid}/shots/${sid}/produce`, json(body)),
  produceChapter: (pid: string, cid: string, body: { workflowKey?: string; onlyMissing?: boolean; engine?: string }) =>
    request<{ jobs: Job[] }>(`/api/projects/${pid}/chapters/${cid}/produce`, json(body)),
  concatChapter: (pid: string, cid: string) =>
    request<{
      ok: boolean;
      url: string;
      shots: number;
      sources?: { final: number; upscale: number; preview: number };
    }>(`/api/projects/${pid}/chapters/${cid}/concat`, { method: "POST" }),

  /** 生产台：按勾选顺序把几条产物合成一条项目级片（不改章节） */
  mergeShots: (pid: string, items: { shotId: string; source: MergeSource }[]) =>
    request<{ ok: boolean; merge: MergeRecord; url: string }>(`/api/projects/${pid}/concat`, json({ items })),
  deleteMerge: (pid: string, mid: string) =>
    request<{ ok: boolean }>(`/api/projects/${pid}/merges/${mid}`, { method: "DELETE" }),

  saveCapture: (pid: string, sid: string, body: { dataUrl: string; cameraText?: string; cameraName?: string; scene?: unknown }) =>
    request<{ shot: Shot }>(`/api/projects/${pid}/shots/${sid}/capture`, json(body)),
  getScene: (pid: string, sid: string) => request<{ scene: unknown }>(`/api/projects/${pid}/shots/${sid}/scene`),
  /** 从已有视频抽一帧，当 3D 台背景板 */
  captureBackground: (pid: string, sid: string, body: { source?: "preview" | "final"; at?: number }) =>
    request<{ shot: Shot; background: { rel: string; at: number; source: "preview" | "final"; atAt: string }; url: string }>(
      `/api/projects/${pid}/shots/${sid}/background`,
      json(body)
    ),

  /** 抽尾帧：给下一镜当首帧 */
  captureTail: (pid: string, sid: string, body: { source?: "preview" | "final" } = {}) =>
    request<{ shot: Shot; tail: ShotTail; url: string }>(`/api/projects/${pid}/shots/${sid}/tail`, json(body)),
  clearTail: (pid: string, sid: string) =>
    request<{ shot: Shot }>(`/api/projects/${pid}/shots/${sid}/tail`, { method: "DELETE" }),

  /** 分段重抽：一个镜头切成几段，只重跑不满意的那几秒 */
  addSegment: (pid: string, sid: string, body: { seconds?: number; seed?: number; prompt?: string; source?: "gen" | "cut"; from?: number } = {}) =>
    request<{ segment: ShotSegment; shot: Shot }>(`/api/projects/${pid}/shots/${sid}/segments`, json(body)),
  patchSegment: (pid: string, sid: string, segId: string, body: { seconds?: number; seed?: number; prompt?: string; source?: "gen" | "cut"; from?: number; to?: number }) =>
    request<{ segment: ShotSegment; shot: Shot }>(`/api/projects/${pid}/shots/${sid}/segments/${segId}`, {
      method: "PATCH",
      body: JSON.stringify(body)
    }),
  deleteSegment: (pid: string, sid: string, segId: string) =>
    request<{ shot: Shot }>(`/api/projects/${pid}/shots/${sid}/segments/${segId}`, { method: "DELETE" }),
  previewSegment: (pid: string, sid: string, segId: string, body: { seed?: number; workflowKey?: string } = {}) =>
    request<{ job: Job; refCount: number; guided: boolean }>(
      `/api/projects/${pid}/shots/${sid}/segments/${segId}/preview`,
      json(body)
    ),
  splitSegments: (pid: string, sid: string, body: { force?: boolean } = {}) =>
    request<{ shot: Shot; segments: ShotSegment[]; total: number }>(
      `/api/projects/${pid}/shots/${sid}/segments/split`,
      json(body)
    ),
  /** 在线替换：把抽好的这一段原位替换回原片，出一版新预览 */
  replaceSegment: (pid: string, sid: string, segId: string, body: { baseJobId?: string } = {}) =>
    request<{ shot: Shot; preview: MediaRef; url: string; replaced: { from: number; to: number; seconds: number } }>(
      `/api/projects/${pid}/shots/${sid}/segments/${segId}/replace`,
      json(body)
    ),
  /** 剪辑台缩略图：截某一版某一秒的一帧 */
  makeThumb: (pid: string, sid: string, body: { src: string; at: number }) =>
    request<{ url: string; at: number }>(`/api/projects/${pid}/shots/${sid}/thumb`, json(body)),
  /** 剪辑台：保存片段列表（裁切区间 + 顺序） */
  saveEdit: (pid: string, sid: string, body: { clips: ShotEditClip[]; fade?: number }) =>
    request<{ shot: Shot }>(`/api/projects/${pid}/shots/${sid}/edit`, { ...json(body), method: "PUT" }),
  /** 剪辑台：渲染成一条新片子 */
  renderEdit: (pid: string, sid: string, body: { fade?: number } = {}) =>
    request<{ shot: Shot; preview: MediaRef; url: string; info: { seconds: number; fade: number; clips: number; width: number; height: number } }>(
      `/api/projects/${pid}/shots/${sid}/edit/render`,
      json(body)
    ),
  /** 截取段：从原片按秒数截一段，不跑模型 */
  cutSegment: (pid: string, sid: string, segId: string, body: { from?: number; seconds?: number; source?: "preview" | "final" } = {}) =>
    request<{ shot: Shot; segment: ShotSegment }>(
      `/api/projects/${pid}/shots/${sid}/segments/${segId}/cut`,
      json(body)
    ),
  concatSegments: (pid: string, sid: string) =>
    request<{ shot: Shot; preview: MediaRef; url: string; segments: number }>(
      `/api/projects/${pid}/shots/${sid}/segments/concat`,
      json({})
    ),

  /** 超分 / 修复：把这条片子的视频拉去放大（relayvsr 通用 2× / refvsr 走 TaoMate-RefVSR 2 步 2K） */
  upscaleShot: (
    pid: string,
    sid: string,
    body: {
      source?: "preview" | "final";
      detail?: number;
      workflowKey?: string;
      upscaler?: "relayvsr" | "seedvr2" | "refvsr";
      scale?: number;
    } = {}
  ) => request<{ job: Job; source: string }>(`/api/projects/${pid}/shots/${sid}/upscale`, json(body)),

  /** 换脸：把这一镜的人脸换成 faceRel 那张脸（tela FaceFix，遮罩重绘 + 羽化贴回，背景/运镜/原音不动） */
  faceswapShot: (
    pid: string,
    sid: string,
    body: { faceRel?: string; faceAbs?: string; denoise?: number; grow?: number; feather?: number; workflowKey?: string } = {}
  ) => request<{ job: Job }>(`/api/projects/${pid}/shots/${sid}/faceswap`, json(body)),

  /** 章级批量超分：把这一章还没超分的镜头一起排队 */
  upscaleChapter: (pid: string, cid: string, body: { onlyMissing?: boolean; source?: "preview" | "final"; detail?: number } = {}) =>
    request<{ jobs: Job[]; skipped: number; noVideo: number }>(`/api/projects/${pid}/chapters/${cid}/upscale`, json(body)),

  listJobs: () => request<{ jobs: Job[]; restored?: number }>("/api/jobs"),
  /** 取消还在排队、没开跑的任务 */
  cancelJob: (jobId: string) => request<{ job: Job }>(`/api/jobs/${jobId}`, { method: "DELETE" }),

  /** 造型室：拿这张资产的原图出一张四视图角色卡（一张图四格：正脸/后脑/去头正背） */
  fourView: (pid: string, aid: string, form: FormData) =>
    request<{ asset: Asset; variant: { id: string; label: string; url: string; file: string }; seconds: number }>(
      `/api/projects/${pid}/assets/${aid}/fourview`,
      { method: "POST", body: form }
    ),
  /** 造型室：用原图出一张角色卡，layout=four（2×2 四格）或 three（横排三联，默认 3072×2048） */
  cardViews: (pid: string, aid: string, form: FormData) =>
    request<{ asset: Asset; variant: { id: string; label: string; url: string; file: string }; seconds: number }>(
      `/api/projects/${pid}/assets/${aid}/cardviews`,
      { method: "POST", body: form }
    ),
  /** 旧的四张分开出图（保留接口，界面已不走） */
  viewsFromPhoto: (pid: string, aid: string, form: FormData) =>
    request<{ asset: Asset; variants: { id: string; label: string; url: string; file: string }[]; seconds: number }>(
      `/api/projects/${pid}/assets/${aid}/views`,
      { method: "POST", body: form }
    )
};

/* ---------------- 工作台自己的出图（/api/gen，tela 引擎） ---------------- */

export const gen = {
  /** tela 是否可达；没起来时 tela.error 里写着原因 */
  status: () => request<{ ok: boolean; tela: TelaStatus }>("/api/gen/status"),
  /** 出一张图：同步等落盘，约 30 秒后直接拿结果，没有任务 id 要轮询。
   *  带 refs 就是图生图：参考图顺序对应提示词里的 <Picture 1> / <Picture 2>… */
  image: (body: {
    prompt: string;
    aspect?: string;
    negative?: string;
    seed?: number;
    steps?: number;
    refs?: { name?: string; dataUrl: string }[];
  }) => request<{ ok: boolean; image: GenImage; i2i?: boolean }>("/api/gen/image", json(body)),
  /** 图生视频：第一张 refs 当首帧，出 3–15 秒的片子。
   *  同步等渲染（几分钟），回来直接拿 mp4 地址，没有任务 id 要轮询。 */
  video: (body: {
    prompt: string;
    aspect?: string;
    seconds?: number;
    seed?: number;
    steps?: number;
    sampler?: string;
    cfg?: number;
    audio?: string;
    refs: { name?: string; dataUrl: string }[];
  }) => request<{ ok: boolean; video: GenVideo }>("/api/gen/video", json(body)),
  /** 换脸：源可以是图也可以是视频，脸模一张图；同步等渲染（图约 2–3 分钟，视频按分钟算） */
  faceswap: (body: {
    source: { name?: string; dataUrl: string };
    face: { name?: string; dataUrl: string };
    denoise?: number;
    grow?: number;
    feather?: number;
  }) =>
    request<{
      ok: boolean;
      kind: "image" | "video";
      file: string;
      url: string;
      width: number;
      height: number;
      duration?: number;
      bytes?: number;
      seconds?: number;
    }>("/api/gen/faceswap", json(body)),
  /** 出图历史：data/out 目录里的图与视频，按修改时间倒序 */
  library: () => request<{ ok: boolean; items: GenLibraryItem[] }>("/api/gen/library"),
  /** 在系统文件管理器里打开 data/out；带 file 就在里面选中那个文件 */
  reveal: (body: { file?: string } = {}) => request<{ ok: boolean; path: string }>("/api/gen/reveal", json(body))
};

/* ---------------- 工作台自己的剪辑时间线（/api/edits，本机 ffmpeg 导出） ---------------- */

export const edits = {
  list: () => request<{ ok: boolean; items: OwnEditItem[] }>("/api/edits"),
  create: (body: { name: string; width?: number; height?: number }) =>
    request<{ ok: boolean; edit: OwnEdit }>("/api/edits", json(body)),
  get: (id: string) =>
    request<{ ok: boolean; edit: OwnEdit; sources: Record<string, OwnSource> }>(`/api/edits/${encodeURIComponent(id)}`),
  /**
   * 改时间线。revision 对不上时服务端返回 409（ok:false + current_revision + 最新的 edit），
   * 这里不抛错，交给页面决定「重新读一遍」，避免把 409 当成网络故障。
   */
  operations: async (id: string, revision: number, operations: Record<string, unknown>[]) => {
    const res = await fetch(`/api/edits/${encodeURIComponent(id)}/operations`, json({ revision, operations }));
    const data = await res.json().catch(() => ({}) as Record<string, unknown>);
    return data as {
      ok?: boolean;
      edit?: OwnEdit;
      results?: unknown[];
      error?: { message?: string } | string;
      current_revision?: number;
    };
  },
  /** 同步导出：几秒后直接拿到 mp4 地址，不用轮询任务 */
  exportMp4: (id: string) => request<{ ok: boolean; video: OwnExport }>(`/api/edits/${encodeURIComponent(id)}/export`, json({})),
  /** 上传素材（multipart，字段名 file），进 data/media */
  upload: (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return request<{ ok: boolean; media: { file: string; url: string } }>("/api/edits/media", { method: "POST", body: form });
  }
};

/* ---------------- tela（第二引擎，H3 视频专用） ---------------- */

export const tela = {
  status: () => request<TelaStatus>("/api/tela/status"),
  free: () => request<{ ok: boolean }>("/api/tela/free", { method: "POST" }),
  runtime: () => request<{ ok: boolean; config: TelaRuntimeConfig }>("/api/tela/runtime"),
  setRuntime: (body: Partial<TelaRuntimeConfig>) =>
    request<{ ok: boolean; applied: string[]; config: TelaRuntimeConfig }>("/api/tela/runtime", {
      method: "POST",
      ...json(body)
    }),
  updateInfo: () => request<TelaUpdateInfo>("/api/tela/update/info"),
  updateStart: () => request<{ ok: boolean; state: TelaUpdateState }>("/api/tela/update", { method: "POST", ...json({}) }),
  updateStatus: () => request<{ ok: boolean; state: TelaUpdateState }>("/api/tela/update/status"),
  scan: () => request<TelaScanResult>("/api/tela/scan", { method: "POST", ...json({}) })
};


/* ---------------- 工作台自身更新（GitHub 发布 / 远端仓库对比） ---------------- */

export const appUpdate = {
  info: (refresh = false) => request<AppUpdateInfo>(`/api/app/update/info${refresh ? "?refresh=1" : ""}`),
  status: () => request<{ ok: boolean; state: AppUpdateState; downloaded: { file: string; size: number } | null }>("/api/app/update/status"),
  download: (refresh = false) =>
    request<{ ok: boolean; state: AppUpdateState }>("/api/app/update/download", json({ refresh })),
  install: () => request<{ ok: boolean; file: string }>("/api/app/update/install", { method: "POST", ...json({}) }),
  gitUpdate: () => request<{ ok: boolean; state: AppUpdateState }>("/api/app/update/git", { method: "POST", ...json({}) })
};


/* ---------------- 从照片出四视图（/api/photoviews，本机 MiniMax H3 Image 图生图） ---------------- */

export const photoviews = {
  /** 出一张视图；photo 必带，front 还要 face，side/back 还要 face + front */
  view: (form: FormData) =>
    request<{ image: { view: string; file: string; url: string; width: number; height: number; seconds: number; prompt: string } }>(
      "/api/photoviews/view",
      { method: "POST", body: form }
    ),
  /** 四张存成新角色资产：四视图各一张变体 + 原照片，封面用正面 */
  create: (pid: string, form: FormData) =>
    request<{ asset: Asset }>(`/api/projects/${pid}/assets/from-photo`, { method: "POST", body: form })
};



export const mediaUrl = (projectId: string, rel: string) =>
  `/media/${projectId}/${String(rel).split("\\").join("/")}`;

export const exportUrl = (pid: string) => `/api/projects/${pid}/export`;

/* ---------------- 互动影游（分支剧情工程） ---------------- */

export const interactiveApi = {
  get: (pid: string) => request<InteractivePayload>(`/api/projects/${pid}/interactive`),
  save: (pid: string, story: InteractiveStory) =>
    request<InteractivePayload>(`/api/projects/${pid}/interactive`, { ...json({ story }), method: "PUT" }),
  build: (pid: string, body: { mode?: "shots" | "blank"; source?: string; chapterIds?: string[] }) =>
    request<InteractivePayload>(`/api/projects/${pid}/interactive/build`, json(body)),
  layout: (pid: string) =>
    request<{ ok: boolean; story: InteractiveStory; stats: InteractiveStats }>(`/api/projects/${pid}/interactive/layout`, json({})),
  syncMedia: (pid: string, source: string) =>
    request<{ ok: boolean; story: InteractiveStory; changed: number; stats: InteractiveStats }>(
      `/api/projects/${pid}/interactive/sync-media`,
      json({ source })
    ),
  playUrl: (pid: string, stamp = Date.now()) => `/api/projects/${pid}/interactive/play?t=${stamp}`,
  exportUrl: (pid: string) => `/api/projects/${pid}/interactive/export`
};

/* ---------------- 互动影游作品库（独立于短剧项目） ---------------- */

export const interactiveGames = {
  list: () => request<{ ok: boolean; games: InteractiveGame[] }>("/api/interactive/games"),
  create: (body: { title?: string; intro?: string; aspect?: Aspect }) =>
    request<{ ok: boolean; game: InteractiveGame }>("/api/interactive/games", json(body)),
  get: (gid: string) => request<InteractiveGamePayload>(`/api/interactive/games/${gid}`),
  save: (
    gid: string,
    body: { story?: InteractiveStory; title?: string; intro?: string; aspect?: Aspect }
  ) => request<InteractiveGamePayload>(`/api/interactive/games/${gid}`, { ...json(body), method: "PUT" }),
  rename: (gid: string, body: { title?: string; intro?: string }) =>
    request<{ ok: boolean; game: InteractiveGame }>(`/api/interactive/games/${gid}`, { ...json(body), method: "PUT" }),
  remove: (gid: string) =>
    request<{ ok: boolean }>(`/api/interactive/games/${gid}`, { method: "DELETE" }),
  duplicate: (gid: string) =>
    request<{ ok: boolean; game: InteractiveGame }>(`/api/interactive/games/${gid}/duplicate`, json({})),
  /** 这部作品的「生产项目」：素材库 / 分镜编辑台打开的就是它（没有就自动建） */
  ensureProject: (gid: string) =>
    request<{ ok: boolean; projectId: string; title: string; created: boolean }>(
      `/api/interactive/games/${gid}/ensure-project`,
      json({})
    ),
  importShots: (gid: string, body: { projectId: string; mode?: "replace" | "append"; source?: string; chapterIds?: string[] }) =>
    request<InteractiveGamePayload & { imported: number }>(`/api/interactive/games/${gid}/import`, json(body)),
  syncMedia: (gid: string, source: string) =>
    request<{ ok: boolean; story: InteractiveStory; changed: number; stats: InteractiveStats; files: InteractiveMediaFile[] }>(
      `/api/interactive/games/${gid}/sync-media`,
      json({ source })
    ),
  layout: (gid: string) =>
    request<{ ok: boolean; story: InteractiveStory; stats: InteractiveStats }>(`/api/interactive/games/${gid}/layout`, json({})),
  /** 能绑的短剧镜头（章 → 镜，标着有没有片 / 首帧图） */
  shotOptions: (gid: string, projectId: string) =>
    request<{ ok: boolean; project: { id: string; title: string; aspect: Aspect }; chapters: IShotOptionChapter[] }>(
      `/api/interactive/games/${gid}/shot-options?projectId=${encodeURIComponent(projectId)}`
    ),
  /** 绑定 / 解绑一个节点（shotId 传空 = 解绑） */
  linkNode: (gid: string, nid: string, body: { projectId: string; shotId: string }) =>
    request<{ ok: boolean; story: InteractiveStory; node: InteractiveStory["nodes"][number]; stats: InteractiveStats }>(
      `/api/interactive/games/${gid}/nodes/${nid}/link`,
      json(body)
    ),
  /** 按顺序自动绑定：互动节点依次对到短剧镜头 */
  linkAuto: (gid: string, body: { projectId: string; overwrite?: boolean }) =>
    request<{ ok: boolean; story: InteractiveStory; linked: number; nodes: number; shots: number; stats: InteractiveStats }>(
      `/api/interactive/games/${gid}/link-auto`,
      json(body)
    ),
  /** 取图 / 取片：从绑定镜头把素材拉进作品 */
  pullMedia: (gid: string, body: { what?: "image" | "video" | "both"; nodeId?: string; overwrite?: boolean }) =>
    request<{
      ok: boolean;
      story: InteractiveStory;
      pulled: { code: string; title: string; got: string[] }[];
      missing: { code: string; title: string; why: string }[];
      stats: InteractiveStats;
      files: InteractiveMediaFile[];
    }>(`/api/interactive/games/${gid}/pull-media`, json(body)),
  /** 生产清单：每个节点绑了哪条镜头、有没有图 / 片 */
  production: (gid: string) =>
    request<{ ok: boolean; rows: IProductionRow[]; totals: { nodes: number; linked: number; image: number; video: number; prompt: number } }>(
      `/api/interactive/games/${gid}/production`
    ),
  /** 分镜台：一镜一行的生产表（按播放顺序） */
  shotBoard: (gid: string) => request<IShotBoard>(`/api/interactive/games/${gid}/shotboard`),
  /** 分镜台上改这一镜：提示词 / 标题 / 台词 / 参考图 */
  patchNode: (gid: string, nid: string, body: { prompt?: string; title?: string; dialogue?: string; promptRefs?: string[] }) =>
    request<{ ok: boolean; story: InteractiveStory; node: InteractiveStory["nodes"][number] }>(
      `/api/interactive/games/${gid}/nodes/${nid}`,
      { ...json(body), method: "PATCH" }
    ),
  /** 从分镜台选一镜的画面搬过来 */
  useNodeShot: (gid: string, nid: string, fromNodeId: string) =>
    request<{
      ok: boolean;
      from: string;
      got: string;
      story: InteractiveStory;
      node: InteractiveStory["nodes"][number];
      stats: InteractiveStats;
      issues: InteractiveIssue[];
      errors: number;
      warns: number;
      files: InteractiveMediaFile[];
    }>(`/api/interactive/games/${gid}/nodes/${nid}/use-node`, json({ fromNodeId })),
  /** 按素材库给所有节点配参考图 */
  autofillRefs: (gid: string, body: { overwrite?: boolean } = {}) =>
    request<{
      ok: boolean;
      filled: number;
      nodes: { nodeId: string; code: string; title: string; assets: string[] }[];
      note?: string;
      story?: InteractiveStory;
      files: InteractiveMediaFile[];
    }>(`/api/interactive/games/${gid}/shots/autofill`, json(body)),
  /** 一键串联：按顺序绑短剧镜头 + 把图 / 片全取进作品 */
  wireShots: (gid: string, body: { projectId: string; overwrite?: boolean }) =>
    request<{
      ok: boolean;
      linked: number;
      nodes: number;
      shots: number;
      pulled: { code: string; title: string; got: string[] }[];
      missing: { code: string; title: string; why: string }[];
      story: InteractiveStory;
      stats: InteractiveStats;
      files: InteractiveMediaFile[];
    }>(`/api/interactive/games/${gid}/shots/wire`, json(body)),
  /** 节点出画面：和视频生产一个口径（提示词 + 参考图 + 首帧 + 时长） */
  generateNode: (
    gid: string,
    nid: string,
    body: { mode: "image" | "video"; prompt?: string; aspect?: Aspect; seconds?: number; negative?: string; refs?: string[]; firstFrameRel?: string; seed?: number }
  ) =>
    request<InteractiveGamePayload & { mode: string; seconds: number; node: InteractiveStory["nodes"][number]; media: { rel: string; kind: string; url: string }; poster: { rel: string; url: string } | null }>(
      `/api/interactive/games/${gid}/nodes/${nid}/generate`,
      json(body)
    ),
  /** 分段重抽：把某一小段重做再拼回整条 */
  regenerateSegment: (gid: string, nid: string, body: { start: number; end: number; prompt?: string; aspect?: Aspect }) =>
    request<InteractiveGamePayload & { range: { start: number; end: number; segSec: number }; node: InteractiveStory["nodes"][number]; media: { rel: string; kind: string; url: string } }>(
      `/api/interactive/games/${gid}/nodes/${nid}/segment`,
      json(body)
    ),
  /** 超分放大（tela RelayVSR） */
  upscaleNode: (gid: string, nid: string, body: { scale?: number }) =>
    request<InteractiveGamePayload & { scale: number; size: { width: number; height: number } | null; wallSec: number; node: InteractiveStory["nodes"][number]; media: { rel: string; kind: string; url: string } }>(
      `/api/interactive/games/${gid}/nodes/${nid}/upscale`,
      json(body)
    ),
  files: (gid: string) => request<{ ok: boolean; files: InteractiveMediaFile[] }>(`/api/interactive/games/${gid}/files`),
  /** 作品素材库：角色 / 场景 / 道具（图 + 提示词） */
  assetList: (gid: string) =>
    request<{ ok: boolean; assets: GameAsset[]; totals: GameAssetTotals }>(`/api/interactive/games/${gid}/assets`),
  assetCreate: (gid: string, body: { type?: GameAssetType; name: string; desc?: string; prompt?: string; aspect?: Aspect }) =>
    request<{ ok: boolean; asset: GameAsset; created: boolean; assets: GameAsset[]; totals: GameAssetTotals }>(
      `/api/interactive/games/${gid}/assets`,
      json(body)
    ),
  assetUpdate: (
    gid: string,
    aid: string,
    body: { name?: string; desc?: string; prompt?: string; type?: GameAssetType; aspect?: Aspect; coverRel?: string; tags?: string[] }
  ) =>
    request<{ ok: boolean; asset: GameAsset; assets: GameAsset[]; totals: GameAssetTotals }>(
      `/api/interactive/games/${gid}/assets/${aid}`,
      { ...json(body), method: "PUT" }
    ),
  assetRemove: (gid: string, aid: string) =>
    request<{ ok: boolean; removed: string; assets: GameAsset[]; totals: GameAssetTotals }>(
      `/api/interactive/games/${gid}/assets/${aid}`,
      { method: "DELETE" }
    ),
  /** 一条素材出一张图（走本机 tela） */
  assetGenerate: (gid: string, aid: string, body: { prompt?: string; aspect?: Aspect; negative?: string; refs?: string[]; seed?: number }) =>
    request<{
      ok: boolean;
      asset: GameAsset;
      variant: { rel: string; url: string };
      aspect: Aspect;
      seconds: number;
      assets: GameAsset[];
      files: InteractiveMediaFile[];
    }>(`/api/interactive/games/${gid}/assets/${aid}/generate`, json(body)),
  /** 上传一张图进这条素材 */
  assetUpload: (gid: string, aid: string, file: File) => {
    const form = new FormData();
    form.append("file", file);
    return request<{ ok: boolean; asset: GameAsset; assets: GameAsset[]; files: InteractiveMediaFile[] }>(
      `/api/interactive/games/${gid}/assets/${aid}/upload`,
      { method: "POST", body: form }
    );
  },
  /** 从作品剧情整理素材清单（直连模型，失败退回规则抽取） */
  assetSuggest: (gid: string, body: { useLlm?: boolean } = {}) =>
    request<{ ok: boolean } & GameAssetSuggestResult>(`/api/interactive/games/${gid}/assets/suggest`, json(body)),
  /** 把整理结果落成素材 */
  assetApply: (gid: string, items: { type: GameAssetType; name: string; desc?: string; prompt?: string; refs?: string[] }[]) =>
    request<{ ok: boolean; created: number; skipped: number; assets: GameAsset[]; totals: GameAssetTotals }>(
      `/api/interactive/games/${gid}/assets/apply`,
      json({ items })
    ),
  /** 所有作品的素材汇总：项目管理、素材管理里罗列用 */
  media: () => request<{ ok: boolean; total: number; games: InteractiveMediaGroup[] }>("/api/interactive/media"),
  playUrl: (gid: string, stamp = Date.now()) => `/api/interactive/games/${gid}/play?t=${stamp}`,
  exportUrl: (gid: string) => `/api/interactive/games/${gid}/export`,
  sources: () => request<{ ok: boolean; projects: InteractiveSource[] }>("/api/interactive/sources"),
  /** 只分析不落盘：先看看切成了几场、认了多少台词 */
  analyze: (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return request<{ ok: boolean; analysis: InteractiveAnalysis }>("/api/interactive/analyze", { method: "POST", body: form });
  },
  /** 上传文件直接建一件作品 */
  fromFile: (file: File, opts: { title?: string; aspect?: Aspect; branch?: string; interval?: number; intro?: string }) => {
    const form = new FormData();
    form.append("file", file);
    if (opts.title) form.append("title", opts.title);
    if (opts.aspect) form.append("aspect", opts.aspect);
    if (opts.branch) form.append("branch", opts.branch);
    if (opts.interval) form.append("interval", String(opts.interval));
    if (opts.intro) form.append("intro", opts.intro);
    return request<InteractiveGamePayload & { analysis: InteractiveAnalysis }>("/api/interactive/games/from-file", {
      method: "POST",
      body: form
    });
  },
  /** 把上传的文件并进现有作品 */
  importFile: (gid: string, file: File, opts: { mode?: "replace" | "append"; branch?: string; interval?: number }) => {
    const form = new FormData();
    form.append("file", file);
    if (opts.mode) form.append("mode", opts.mode);
    if (opts.branch) form.append("branch", opts.branch);
    if (opts.interval) form.append("interval", String(opts.interval));
    return request<InteractiveGamePayload & { imported: number; analysis: InteractiveAnalysis }>(
      `/api/interactive/games/${gid}/import-file`,
      { method: "POST", body: form }
    );
  }
};/* ---------------- 接入任意 agent（/api/agent） ---------------- */

export const agent = {
  info: () => request<{ ok: boolean; agent: AgentInfo }>("/api/agent"),
  doc: () => fetch("/api/agent/connect").then((res) => {
    if (!res.ok) throw new Error("读不到接入说明（" + res.status + "）");
    return res.text();
  }),
  status: () => request<{ ok: boolean; status: AgentLinkStatus }>("/api/agent/status"),
  /** 删掉不要的副驾（按 key + 名字一起记，下次报到也不会自己回来） */
  hide: (body: { key?: string; name?: string; label?: string }) =>
    request<{ ok: boolean; status: AgentLinkStatus }>("/api/agent/clients/hide", json(body)),
  /** 把删掉的副驾放回列表 */
  unhide: (body: { key?: string; name?: string; label?: string }) =>
    request<{ ok: boolean; status: AgentLinkStatus }>("/api/agent/clients/unhide", json(body))
};
