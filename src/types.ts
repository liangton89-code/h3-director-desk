export type Aspect = "16:9" | "9:16" | "1:1" | "4:3";

export interface Variant {
  id: string;
  label: string;
  note?: string;
  source: "upload" | "comfy" | string;
  workflowKey?: string;
  prompt?: string;
  /** 画布上「从哪张图延伸出来的」：父变体 id，用来画连线 */
  parent?: string;
  file?: string;
  url?: string;
  createdAt: string;
}

export type AssetType = "character" | "scene" | "prop";

export interface AssetVoice {
  desc?: string;
  gender?: "female" | "male";
  age?: "child" | "teenager" | "young_adult" | "adult" | "middle_age" | "elder";
  pitch?: "very_low" | "low" | "medium" | "high" | "very_high";
  pace?: "slow" | "natural" | "fast";
  /** 被选为参考音色的那段样音（出片时写进 H3 voice_state.reference） */
  referenceSoundId?: string;
  referenceFile?: string;
  referenceStart?: number;
  referenceDuration?: number;
}

export interface AssetSound {
  id: string;
  label: string;
  text?: string;
  file?: string;
  url?: string;
  bytes?: number;
  seconds?: number;
  source?: "comfy" | "upload";
  workflowKey?: string;
  seed?: number;
  createdAt: string;
}

export interface Asset {
  id: string;
  type: AssetType | string;
  name: string;
  desc: string;
  tags: string[];
  cover: string;
  variants: Variant[];
  voice?: AssetVoice | null;
  sounds?: AssetSound[];
  /** 资产库画布上每张图的位置（按变体 id 存），拖动即保存 */
  canvas?: AssetCanvas | null;
  createdAt: string;
}

export interface CanvasNode {
  x: number;
  y: number;
  /** 这张图上绑的声音（asset.sounds 里的 id） */
  soundId?: string;
}

export interface AssetCanvas {
  nodes: Record<string, CanvasNode>;
}

export interface MediaRef {
  jobId?: string;
  rel: string;
  file: string;
  workflowKey: string;
  /** 出片引擎：不填按 comfy 算（老数据没有这个字段） */
  engine?: string;
  at: string;
  bytes?: number;
  length?: number;
  width?: number;
  height?: number;
}

export interface From3D {
  rel?: string;
  cameraText?: string;
  cameraName?: string;
  scene?: unknown;
  at: string;
}

/** 从视频里抽出的一帧，当这个镜头在 3D 台的背景板。 */
export interface ShotBackground {
  rel: string;
  at: number;
  source: "preview" | "final";
  atAt: string;
}

export interface ShotFields {
  /** H3 官方提示词六段（顺序即投递顺序） */
  subject_definitions?: string;
  summary?: string;
  retention_analysis?: string;
  detailed_description?: string;
  overall_soundscape?: string;
  non_diegetic_music?: string;
  /** 旧版六面（主体/场景/景别/运镜/光线/风格），读到就并进 detailed_description */
  subject?: string;
  scene?: string;
  framing?: string;
  movement?: string;
  light?: string;
  style?: string;
  /** 不属六段：段头与参考图清单，原样放在最前面 */
  preamble?: string;
}

export interface ShotTail {
  rel: string;
  source: "preview" | "final";
  atAt: string;
}

export interface ShotSegment {
  id: string;
  seconds: number;
  seed: number;
  /** 只给这一段写的提示词；空就用整镜的 */
  prompt?: string;
  /** gen = 重新生成（吃 GPU）；cut = 直接从原片截这一段（不跑模型） */
  source?: "gen" | "cut";
  /** 截取段的起点（原片里的秒数） */
  from?: number;
  /** 这一段的终点（原片里第几秒结束）；时长 = to - from */
  to?: number;
  label?: string;
  media: MediaRef | null;
  at: string | null;
}

export interface ShotEditClip {
  src: string;
  from: number;
  to: number;
}

export interface ShotEdit {
  clips: ShotEditClip[];
  fade: number;
  result?: MediaRef | null;
  at?: string | null;
}

export interface Shot {
  id: string;
  no: number;
  title: string;
  prompt: string;
  fields?: ShotFields | null;
  aspect: Aspect | null;
  length: number;
  firstFrame: null | { type: "asset"; assetId: string; variantId?: string } | { type: "file"; file: string };
  from3d: From3D | null;
  background?: ShotBackground | null;
  /** 本镜抽出的尾帧（给下一镜当首帧） */
  tail?: ShotTail | null;
  /** 本镜是否采用上一镜尾帧当首帧 */
  useTail?: boolean;
  /** 本镜出片后是否自动抽尾帧 */
  exportTail?: boolean;
  preview: MediaRef | null;
  /** 历次预览（新的在前，最多 12 个），旧的不会被覆盖，方便前后对比 */
  previews?: MediaRef[];
  /** 英文版提示词（一键翻译产物，预览/生产可以直接用它） */
  promptEn?: string;
  /** 译文对应的中文原文（原文改了就对不上，提醒重译） */
  promptEnSrc?: string;
  /** 出片时用英文版 */
  useEnglish?: boolean;
  final: MediaRef | null;
  /** 超分 / 修复产物（RelayVSR 2×） */
  upscale?: MediaRef | null;
  /** 分段：只重抽不满意的某几秒，抽完可以拼回整镜 */
  segments?: ShotSegment[];
  /** 剪辑台：从多版里各取一段拼起来 */
  edit?: ShotEdit | null;
  createdAt: string;
  updatedAt: string;
}

export interface Chapter {
  id: string;
  title: string;
  shots: Shot[];
  concat?: MediaRef | null;
}

/** 生产台勾选的产物类型：预览 / 成品 / 二采放大 */
export type MergeSource = "preview" | "final" | "upscale";

/** 生产台把若干产物按勾选顺序合成的项目级片 */
export interface MergeRecord {
  id: string;
  rel: string;
  file: string;
  at: string;
  seconds: number;
  width: number;
  height: number;
  shots: number;
  items: { shotId: string; shotTitle: string; source: MergeSource }[];
}

export interface Project {
  version: number;
  id: string;
  title: string;
  intro: string;
  aspect: Aspect;
  /** 出片画布分辨率（360P…1080P），预览与分段都跟着它 */
  resolution?: string;
  createdAt: string;
  updatedAt: string;
  workflows: { preview: string; production: string; portrait?: string; voice?: string; upscale?: string };
  chapters: Chapter[];
  /** 生产台合成出来的片子（新的在前，最多 30 条） */
  merges?: MergeRecord[];
  assets: Asset[];
}

export interface ProjectSummary {
  id: string;
  title: string;
  intro: string;
  aspect: Aspect;
  createdAt: string;
  updatedAt: string;
  chapters: number;
  shots: number;
  done: number;
  assets: number;
}

export interface Job {
  id: string;
  kind: "preview" | "final" | "asset" | "sound" | "upscale" | "segment" | string;
  status: "queued" | "running" | "done" | "error" | "canceled";
  projectId: string;
  projectTitle: string;
  shotId: string;
  shotLabel: string;
  /** 分段抽卡时带上段 id */
  segmentId?: string;
  assetId: string;
  chapterTitle: string;
  workflowKey: string;
  /** 出片引擎：不填按 comfy 算（老数据没有这个字段） */
  engine?: "comfy" | "tela";
  queuedAt: string;
  startedAt?: string;
  finishedAt?: string;
  elapsed: number;
  url: string;
  file: string;
  error: string;
  promptId: string;
  label: string;
}

export interface WorkflowInfo {
  key: string;
  name: string;
  builtin?: boolean;
  nodeCount?: number;
  map?: Record<string, { node: string; field: string }>;
  note?: string;
  /** 角色卡类工作流：靠 card_state 吃角色信息，造型室要按这种模式填 */
  card?: boolean;
}

export interface ComfyStatus {
  ok?: boolean;
  gpu?: string;
  vramTotalGb?: number;
  vramFreeGb?: number;
  queueRunning?: number;
  queuePending?: number;
  error?: string;
}















export interface FvClipSource {
  kind: string;
  id: string;
  [key: string]: unknown;
}











/* ---------------- 工作台自己的出图 / 剪辑（/api/gen、/api/edits） ---------------- */

/** 本机 ComfyUI 的状态（/api/gen/status 里的 comfy 字段） */
export interface GenStatus {
  ok: boolean;
  base?: string;
  error?: string;
  gpu?: string;
  vramTotalGb?: number;
  vramFreeGb?: number;
  queueRunning?: number;
  queuePending?: number;
}

/** 一张原生出的图（POST /api/gen/image 的返回） */
export interface GenImage {
  file: string;
  abs?: string;
  url: string;
  width: number;
  height: number;
  seconds: number;
}

/** 出图历史里的一条（GET /api/gen/library） */
export interface GenLibraryItem {
  file: string;
  url: string;
  bytes?: number;
  mtime?: string;
}

/** 时间线上的一个片段：source 是素材文件名，不是对象 */
export interface OwnClip {
  id: string;
  start: number;
  frames: number;
  source: string;
  note?: string;
}

export interface OwnTrack {
  id: string;
  kind: string;
  clips: OwnClip[];
}

/** 工作台自己的剪辑时间线 */
export interface OwnEdit {
  id: string;
  name: string;
  fps: number;
  width: number;
  height: number;
  revision: number;
  updated_at: string;
  tracks: OwnTrack[];
}

/** 时间线引用的素材：图片走 /api/gen/file，导入素材走 /api/media */
export interface OwnSource {
  file?: string;
  url: string;
  image: boolean;
  bytes?: number;
}

/** GET /api/edits/:id 的返回：时间线 + 它用到的素材 */
export interface OwnEditDoc {
  edit: OwnEdit;
  sources: Record<string, OwnSource>;
}

/** 时间线列表里的一条（GET /api/edits） */
export interface OwnEditItem {
  id: string;
  name: string;
  fps: number;
  width: number;
  height: number;
  frames: number;
  clips: number;
  updated_at: string;
}

/** 导出成的 MP4 */
export interface OwnExport {
  file: string;
  url: string;
  bytes: number;
}



/* ---------------- 工作流栏目（自己的 workflows/*.json） ---------------- */

export interface FlowParam {
  path: string;
  node: string;
  key: string;
  label: string;
  kind: "text" | "number" | "seed" | "string";
  value: string | number;
  class: string;
}

export interface FlowItem {
  file: string;
  name: string;
  nodes: number;
  params: FlowParam[];
  outputs: string[];
}

export interface FlowRunFile {
  file: string;
  url: string;
  kind: string;
  bytes: number;
}

export interface FlowRun {
  promptId: string;
  files: FlowRunFile[];
  seconds: number;
}
/* ---------------- 引擎托管（工作台顺手拉起 ComfyUI） ---------------- */

export interface EngineStatus {
  ok: boolean;
  managed: boolean;
  owner: "self" | "external" | null;
  pid: number | null;
  starting: boolean;
  disabled: boolean;
  dir: string;
  python: string;
  port: number;
  log: string;
  gpu: string;
  vramTotalGb: number;
  vramFreeGb: number;
  error: string;
}/* ---------------- tela（第二引擎：H3 视频专用，独占显存） ---------------- */

export interface TelaStatus {
  ok: boolean;
  base: string;
  ready?: boolean;
  gpu?: string;
  vramFreeGb?: number;
  vramTotalGb?: number;
  renders?: number;
  abi?: number | null;
  models?: string;
  checkpoint?: string;
  error?: string;
}/* ---------------- 接入任意 agent ---------------- */

export interface AgentInfo {
  name: string;
  version: string;
  transport: string;
  command: string;
  args: string[];
  cwd: string;
  workbench: string;
  doc: string;
  tools: { name: string; description: string }[];
}

/** 外部 agent 的接入状态：未配置 / 断开 / 正常 */
export type AgentLinkState = "unconfigured" | "offline" | "online";

export interface AgentLinkClient {
  pid: number;
  name: string;
  tools: number;
  lastSeen: number;
  ageSec: number;
  online: boolean;
}

export interface AgentLinkStatus {
  state: AgentLinkState;
  online: number;
  clients: AgentLinkClient[];
  lastSeen: number;
  offlineMs: number;
}

/** 启动自检的一项 */
export interface PrecheckCheck {
  id: string;
  level: "ok" | "warn" | "error";
  label: string;
  detail: string;
  fix?: string;
}

/** GET /api/precheck 的结果 */
export interface PrecheckResult {
  ok: boolean;
  /** 全部必需项都通过了吗（ok 只表示接口成功） */
  passed: boolean;
  checkedAt: string;
  summary: string;
  errors: number;
  warns: number;
  checks: PrecheckCheck[];
}
