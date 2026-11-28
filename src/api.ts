import type { Aspect, Asset, AssetSound, Chapter, ComfyStatus, Job, MediaRef, Project, ProjectSummary, Shot, ShotEditClip, ShotSegment, ShotTail, WorkflowInfo } from "./types";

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
  health: () => request<{ ok: boolean; dataDir: string; comfy: string; has3d: boolean }>("/api/health"),
  comfyStatus: () => request<ComfyStatus>("/api/comfy/status"),
  interrupt: () => request<{ ok: boolean }>("/api/comfy/interrupt", { method: "POST" }),

  listProjects: () => request<{ projects: ProjectSummary[] }>("/api/projects"),
  getProject: (id: string) => request<{ project: Project }>(`/api/projects/${id}`),
  createProject: (body: { title: string; intro?: string; aspect?: Aspect }) =>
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
  deleteShot: (pid: string, sid: string) => request<{ ok: boolean }>(`/api/projects/${pid}/shots/${sid}`, { method: "DELETE" }),
  duplicateShot: (pid: string, sid: string) => request<{ shot: Shot }>(`/api/projects/${pid}/shots/${sid}/duplicate`, { method: "POST" }),

  addAsset: (pid: string, form: FormData) => request<{ asset: Asset }>(`/api/projects/${pid}/assets`, { method: "POST", body: form }),
  patchAsset: (pid: string, aid: string, body: Partial<Asset>) =>
    request<{ asset: Asset }>(`/api/projects/${pid}/assets/${aid}`, { ...json(body), method: "PATCH" }),
  deleteAsset: (pid: string, aid: string) => request<{ ok: boolean }>(`/api/projects/${pid}/assets/${aid}`, { method: "DELETE" }),
  addVariant: (pid: string, aid: string, form: FormData) =>
    request<{ asset: Asset }>(`/api/projects/${pid}/assets/${aid}/variants`, { method: "POST", body: form }),
  setCover: (pid: string, aid: string, vid: string) =>
    request<{ asset: Asset }>(`/api/projects/${pid}/assets/${aid}/variants/${vid}/capture`, json({ cover: true })),
  deleteVariant: (pid: string, aid: string, vid: string) =>
    request<{ asset: Asset }>(`/api/projects/${pid}/assets/${aid}/variants/${vid}`, { method: "DELETE" }),
  generatePortrait: (pid: string, aid: string, form: FormData) =>
    request<{ job: Job }>(`/api/projects/${pid}/assets/${aid}/generate`, { method: "POST", body: form }),
  getSheet: (pid: string, aid: string, views: string) =>
    request<{ views: string[]; prompt: string; descUsed: boolean }>(`/api/projects/${pid}/assets/${aid}/sheet?views=${encodeURIComponent(views)}`),
  generateSound: (
    pid: string,
    aid: string,
    body: { text: string; label?: string; workflowKey?: string; seed?: number; count?: number }
  ) =>
    request<{ job: Job; jobs: Job[]; count: number }>(`/api/projects/${pid}/assets/${aid}/sound`, {
      ...json(body),
      method: "POST"
    }),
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

  previewShot: (pid: string, sid: string) => request<{ job: Job }>(`/api/projects/${pid}/shots/${sid}/preview`, { method: "POST" }),
  /** 老数据只有一个 preview.mp4，删当前预览 */
  clearPreview: (pid: string, sid: string) =>
    request<{ ok: boolean; shot: unknown }>(`/api/projects/${pid}/shots/${sid}/preview`, { method: "DELETE" }),
  deletePreview: (pid: string, sid: string, jobId: string) =>
    request<{ ok: boolean; shot: unknown }>(`/api/projects/${pid}/shots/${sid}/previews/${jobId}`, { method: "DELETE" }),
  previewChapter: (pid: string, cid: string, body: { workflowKey?: string; onlyMissing?: boolean }) =>
    request<{ jobs: Job[]; skipped: number }>(`/api/projects/${pid}/chapters/${cid}/preview`, json(body)),
  produceShot: (pid: string, sid: string, body: { workflowKey?: string; params?: Record<string, unknown> }) =>
    request<{ job: Job }>(`/api/projects/${pid}/shots/${sid}/produce`, json(body)),
  produceChapter: (pid: string, cid: string, body: { workflowKey?: string; onlyMissing?: boolean }) =>
    request<{ jobs: Job[] }>(`/api/projects/${pid}/chapters/${cid}/produce`, json(body)),
  concatChapter: (pid: string, cid: string) =>
    request<{ ok: boolean; url: string; shots: number }>(`/api/projects/${pid}/chapters/${cid}/concat`, { method: "POST" }),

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

  listJobs: () => request<{ jobs: Job[] }>("/api/jobs"),
  /** 取消还在排队、没开跑的任务 */
  cancelJob: (jobId: string) => request<{ job: Job }>(`/api/jobs/${jobId}`, { method: "DELETE" }),

  /** 设置（翻译接口） */
  getSettings: () =>
    request<{ settings: { translate: { baseUrl: string; model: string; hasKey: boolean; keyTail: string } } }>("/api/settings"),
  patchSettings: (body: { translate?: { baseUrl?: string; model?: string; apiKey?: string } }) =>
    request<{ settings: { translate: { baseUrl: string; model: string; hasKey: boolean; keyTail: string } } }>(
      "/api/settings",
      { ...json(body), method: "PATCH" }
    ),
  /** 把分镜提示词翻成英文 */
  translate: (text: string) => request<{ en: string }>("/api/translate", json({ text }))
};

export const mediaUrl = (projectId: string, rel: string) =>
  `/media/${projectId}/${String(rel).split("\\").join("/")}`;

export const exportUrl = (pid: string) => `/api/projects/${pid}/export`;