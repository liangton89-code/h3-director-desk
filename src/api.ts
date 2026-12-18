import type { PrecheckResult, AgentInfo, AgentLinkStatus, Aspect, Asset, AssetSound, Chapter, GenImage, GenLibraryItem, Job, MediaRef, MergeRecord, MergeSource, OwnEdit, OwnEditDoc, OwnEditItem, OwnExport, OwnSource, Project, ProjectSummary, Shot, ShotEditClip, ShotSegment, ShotTail, SkillCatalog, SkillGroup, StoryAutoStatus, StoryData, StorySource, StoryTopic, TelaStatus, TelaUpdateInfo, TelaUpdateState, TelaScanResult, Variant, WorkflowInfo } from "./types";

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
  storyAuto: (pid: string, body: { agentKey?: string; sessionId?: string } = {}) =>
    request<{ ok: boolean; started: boolean } & StoryAutoStatus>(`/api/projects/${pid}/story/auto`, { method: "POST", ...json(body) }),
  storyAutoStatus: (pid: string) => request<{ ok: boolean } & StoryAutoStatus>(`/api/projects/${pid}/story/auto-status`),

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
    body: { text: string; label?: string; workflowKey?: string; seed?: number; count?: number }
  ) =>
    request<{ ok: boolean; sounds: AssetSound[]; bound: boolean; candidates: boolean }>(
      `/api/projects/${pid}/assets/${aid}/sound`,
      {
        ...json(body),
        method: "POST"
      }
    ),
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

  /** 超分 / 修复：把这条片子的视频拉去 RelayVSR 放大（默认 2×） */
  upscaleShot: (pid: string, sid: string, body: { source?: "preview" | "final"; detail?: number; workflowKey?: string } = {}) =>
    request<{ job: Job; source: string }>(`/api/projects/${pid}/shots/${sid}/upscale`, json(body)),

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
  /** 出一张图：同步等落盘，约 30 秒后直接拿结果，没有任务 id 要轮询 */
  image: (body: { prompt: string; aspect?: string; negative?: string; seed?: number; steps?: number }) =>
    request<{ ok: boolean; image: GenImage }>("/api/gen/image", json(body)),
  /** 出图历史：data/out 目录里的图，按修改时间倒序 */
  library: () => request<{ ok: boolean; items: GenLibraryItem[] }>("/api/gen/library")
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
  updateInfo: () => request<TelaUpdateInfo>("/api/tela/update/info"),
  updateStart: () => request<{ ok: boolean; state: TelaUpdateState }>("/api/tela/update", { method: "POST", ...json({}) }),
  updateStatus: () => request<{ ok: boolean; state: TelaUpdateState }>("/api/tela/update/status"),
  scan: () => request<TelaScanResult>("/api/tela/scan", { method: "POST", ...json({}) })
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

export const exportUrl = (pid: string) => `/api/projects/${pid}/export`;/* ---------------- 接入任意 agent（/api/agent） ---------------- */

export const agent = {
  info: () => request<{ ok: boolean; agent: AgentInfo }>("/api/agent"),
  doc: () => fetch("/api/agent/connect").then((res) => {
    if (!res.ok) throw new Error("读不到接入说明（" + res.status + "）");
    return res.text();
  }),
  status: () => request<{ ok: boolean; status: AgentLinkStatus }>("/api/agent/status")
};
