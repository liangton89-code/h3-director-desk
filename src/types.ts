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
  /** VoiceStudio 里给这个角色选的音色档案 id / 名字 */
  vsVoice?: string;
}

export interface AssetSound {
  id: string;
  label: string;
  text?: string;
  file?: string;
  url?: string;
  bytes?: number;
  seconds?: number;
  /** 生成这条声音的引擎：voicestudio / cosyvoice3 / spark-tts / upload（旧数据可能记成 comfy） */
  source?: "comfy" | "upload" | "tela" | "cosyvoice3" | "spark-tts" | "voicestudio";
  /** 试音引擎：voicestudio = 直接调 VoiceStudio 服务；cosy = 本机 CosyVoice3；spark = 本机 Spark-TTS */
  engine?: "voicestudio" | "cosy" | "spark";
  /** VoiceStudio 音色档案 */
  vsVoice?: string;
  /** 这条用了资产上的参考音做克隆 */
  cloned?: boolean;
  /** 音色来源：reference = 角色自己的参考音；base = 按档位造的底声；default-clip = 权重自带示例音 */
  refSource?: "reference" | "base" | "default-clip";
  /** 底声缓存键，例如 male-middle_age-low */
  baseVoice?: string;
  tts?: Record<string, unknown>;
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
  /** 定妆出图提示词（智能分析 / 补全信息写的，出定妆图时用） */
  prompt?: string;
  /** 出图主体性别（只管画面，不管配音）：male / female，空=按描述来 */
  sex?: "male" | "female" | "";
  /** 锁住这条：不再被「补全信息 / 生成全部图」动，也不允许删 */
  locked?: boolean;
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
  /** 出片引擎：不填由服务端判定（统一走 tela） */
  engine?: string;
  at: string;
  bytes?: number;
  length?: number;
  width?: number;
  height?: number;
  /** 纯生成耗时（毫秒）：不含 tela 冷启动、参考图落盘等启动开销 */
  renderMs?: number;
  /** 这次之前 daemon 的起机耗时（毫秒），单独记，不计入 renderMs */
  startupMs?: number;
  /** true=吃的是热 daemon，没有启动开销 */
  hotServed?: boolean;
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
  /** 出词时钉死的参考图清单（no 为图号） */
  refPlan?: { no: number; assetId: string; name: string; category: string }[];
  /** 本镜选用的素材变体：assetId → variantId（不填就用资产封面） */
  pictureVariants?: Record<string, string>;
  refBase?: number;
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
  /** 换脸产物（tela FaceFix：只重绘脸部再贴回，背景与音轨沿用源片） */
  faceswap?: MediaRef | null;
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
  /** 这一场的剧本正文（01–04 落章节时写进来，拆分镜表用它当输入） */
  script?: string;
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
  /** 出片画布档位：auto=0.97 MP（16:9 落 1312×736，720p 级）/ high=1.5 MP / 2k=2.07 MP；预览与分段都跟着它 */
  resolution?: string;
  createdAt: string;
  updatedAt: string;
  workflows: { preview: string; production: string; portrait?: string; voice?: string; upscale?: string };
  chapters: Chapter[];
  /** 生产台合成出来的片子（新的在前，最多 30 条） */
  merges?: MergeRecord[];
  assets: Asset[];
  /** 01–04 四步 skill 的产物：选题 → 大纲 → 分集剧本 → 审核 */
  story?: StoryData;
  /** 资产页点过「标记完成 / 确认完成」的时间（空 = 还没确认） */
  assetsDone?: string;
}

/** ① 选题配置（字段与导演大师「选题」页一致） */
export interface StoryTopic {
  title?: string;
  genres?: string[];
  audience?: string;
  tone?: string;
  style?: string;
  ending?: string;
  totalEpisodes?: number;
  episodeDuration?: string;
  language?: string;
  notes?: string;
  supplements?: { title: string; body: string }[];
}

/** ② 创作大纲 */
export interface StoryOutline {
  characters: { name: string; role: string; description: string }[];
  setting?: Record<string, string>;
  logline?: string;
  coreConflict?: string;
  synopsis?: string;
  want?: string;
  need?: string;
  flaw?: string;
  worldRules?: string;
  acts?: Record<string, { range?: string; events?: string; relations?: string; turning?: string; ending?: string }>;
  rhythm?: Record<string, string>;
  satisfaction?: string;
  endingDesign?: { type?: string; main?: string; romance?: string; payoffs?: string };
  emotionAnchor?: string;
  episodes: { number: number; title: string; synopsis: string; logline: string }[];
  paywalls: { episode: string; type: string; suspense: string }[];
}

/** ③ 分集剧本：一行只做一件事 */
export interface StoryLine {
  type: "action" | "voiceover" | "dialogue";
  speaker: string;
  text: string;
  emotion: string;
}

export interface StoryScene {
  number: number;
  heading: string;
  durationSec: number;
  lines: StoryLine[];
}

export interface StoryPlace {
  name: string;
  description: string;
  lighting: string;
  landmarks: string;
  styleNotes: string;
}

export interface StoryProp {
  name: string;
  description: string;
  material: string;
  sizeNote: string;
  styleNotes: string;
}

/** ④ 审核：只报错，不另写情节 */
export interface StoryIssue {
  item: string;
  where: string;
  problem: string;
  evidence: string;
  suggestion: string;
}

export interface StoryReview {
  needsRevision: boolean;
  summary: string;
  issues: StoryIssue[];
  at?: string;
}

export interface StoryEpisode {
  number: number;
  title: string;
  scenes: StoryScene[];
  places: StoryPlace[];
  props: StoryProp[];
  review?: StoryReview;
  updatedAt?: string;
  /** 手动改过剧本的时间戳（有值就说明不是 AI 原稿） */
  editedAt?: string;
}

export interface StoryData {
  topic: StoryTopic | null;
  outline: StoryOutline | null;
  episodes: Record<string, StoryEpisode>;
  source?: StorySource | null;
  updatedAt: string;
}

/** 导入的剧本原文：只返回元信息，正文留在服务端 */
export interface StorySource {
  name: string;
  chars: number;
  sections: { number: number; title: string; chars: number }[];
  updatedAt: string;
}

/** 自动流水线进度：GET /api/projects/:id/story/auto-status */
export interface StoryAutoStatus {
  running: boolean;
  stage: string;
  message: string;
  done: number;
  total: number;
  episode: number;
  totalEpisodes: number;
  error: string;
  startedAt?: string;
  finishedAt?: string;
}

/** 链路槽位：每个 AI 环节一个槽位，默认吃 chain 模板或 pack 原生技能，可以换绑 */
export interface SkillSlot {
  slot: string;
  label: string;
  group: string;
  default: { group: SkillGroup; key: string } | null;
  effective: { group: SkillGroup; key: string; bound: boolean };
  chars: number;
}

/** 技能包仓库里的一条（导演大师的 80 个 skill） */
export interface SkillItem {
  key: string;
  name: string;
  stage: string;
  description: string;
  chars: number;
}

export interface SkillChainItem {
  key: string;
  slot: string;
  label: string;
  file: string;
  chars: number;
}

export type SkillGroup = "pack" | "chain";

export interface SkillCatalog {
  slots: SkillSlot[];
  groups: string[];
  pack: SkillItem[];
  chain: SkillChainItem[];
  bindings: Record<string, { group: SkillGroup; key: string }>;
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
  /** 出片引擎：只剩 tela */
  engine?: "tela";
  queuedAt: string;
  startedAt?: string;
  finishedAt?: string;
  elapsed: number;
  /** 纯生成耗时（毫秒）：从 tela 真正开始算片起算，不含启动 */
  renderMs?: number;
  /** 开始算片的时刻（epoch 毫秒，0 = 还在启动） */
  renderStartedAt?: number;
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















export interface FvClipSource {
  kind: string;
  id: string;
  [key: string]: unknown;
}











/* ---------------- 工作台自己的出图 / 剪辑（/api/gen、/api/edits） ---------------- */

/** 一张原生出的图（POST /api/gen/image 的返回） */
export interface GenImage {
  file: string;
  abs?: string;
  url: string;
  width: number;
  height: number;
  seconds: number;
}

/** 图生视频出来的一条（POST /api/gen/video） */
export interface GenVideo {
  file: string;
  abs?: string;
  url: string;
  width: number;
  height: number;
  /** 片长（秒） */
  duration?: number;
  frames?: number;
  /** 这次渲染花的时间（秒） */
  seconds: number;
  bytes?: number;
  seed?: number;
}

/** 出图历史里的一条（GET /api/gen/library） */
export interface GenLibraryItem {
  file: string;
  url: string;
  /** 图片还是视频；老数据没有这个字段，当图片 */
  kind?: "image" | "video";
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



/* ---------------- tela（第二引擎：H3 视频专用，独占显存） ---------------- */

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
  /** 0.5.24+ 的 serve 级加速开关（当前生效值） */
  stepCache?: string;
  spectral?: string;
  videoCodec?: string;
  videoPreset?: string;
  /** 0.5.26 起：空闲多少秒卸权重（0 = 不卸） */
  idleUnloadSec?: string;
  /** 本机 tela.exe 版本号 */
  version?: string;
  error?: string;
}

/** tela 运行配置（写回 .tela/config.json，改完停 daemon，下次出片按新参数重起） */
export interface TelaRuntimeConfig {
  checkpoint: string;
  lora: string;
  vramBudget: string;
  stepCache: string;
  spectral: string;
  videoCodec: string;
  videoPreset: string;
  idleUnloadSec: string;
  version?: string;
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
  key: string;
  pid: number;
  name: string;
  label: string;
  /** 虚拟通道（直连模型 / 豆包）没有工具数，也没有 pid */
  tools: number | null;
  virtual?: boolean;
  lastSeen: number;
  ageSec: number;
  online: boolean;
}

/** 设置里删掉的副驾：keys 按客户端、names 按名字（同名的一批 pid 一起删） */
export interface AgentLinkHidden {
  keys: string[];
  names: string[];
}

export interface AgentLinkStatus {
  state: AgentLinkState;
  online: number;
  clients: AgentLinkClient[];
  hidden?: AgentLinkHidden;
  /** 面板没显式选 agent 时用哪个（api / doubao） */
  defaultAgent?: string;
  lastSeen: number;
  offlineMs: number;
}

/** tela 更新与模型补齐（/api/tela/update*） */
export interface TelaUpdateModel {
  rel: string;
  repo: string;
  path: string;
  bytes: number;
  have: number;
  present: boolean;
  url: string;
  urls?: string[];
}

export interface TelaUpdateState {
  running: boolean;
  done: boolean;
  error: string;
  phase: string;
  message: string;
  percent: number;
  startedAt: number;
  finishedAt: number;
  log: string[];
}

export interface TelaUpdateInfo {
  ok: boolean;
  local: { exists: boolean; version: string; abi: number; cuda: string; gpu: string; vramGb: number; exe?: string };
  latest: { tag: string; version: string; asset: string; assetBytes: number; assetFound: boolean } | null;
  latestError: string;
  updateAvailable: boolean;
  models: TelaUpdateModel[];
  missingModels: number;
  state: TelaUpdateState;
}

/** POST /api/tela/scan：扫描本机硬件并自动匹配 tela 构建与模型权重 */
export interface TelaScanResult {
  ok: boolean;
  hardware: { gpu: string; vramGb: number; cuda: string; driver: string; source: string };
  before: { checkpoint: string; lora: string; vramBudget: string };
  after: { checkpoint: string; lora: string; vramBudget: string };
  changed: boolean;
  tela: { exists: boolean; version: string; asset: string };
  models: TelaUpdateModel[];
  missingModels: number;
  notes: string[];
}

/** 工作台自身更新（/api/app/update*）：跟 GitHub 发布 / 远端仓库对比本机 */
export interface AppUpdateState {
  running: boolean;
  done: boolean;
  error: string;
  /** download = 下载安装包；git = 源码拉取重建 */
  kind: "download" | "git" | "";
  message: string;
  percent: number;
  startedAt: number;
  finishedAt: number;
  /** 下载好的安装包绝对路径 */
  file: string;
  /** 跑完后的说明（下一步该干什么） */
  note: string;
  log: string[];
}

export interface AppUpdateRemoteCommit {
  hash: string;
  subject: string;
}

export interface AppUpdateRemote {
  branch: string;
  upstream: string;
  behind: number;
  ahead: number;
  commits: AppUpdateRemoteCommit[];
  files: string[];
  upstreamExists: boolean;
  error?: string;
}

export interface AppUpdateInfo {
  ok: boolean;
  repo: string;
  current: {
    version: string;
    /** installed = 安装版；source = git 源码版 */
    mode: "installed" | "source";
    dir: string;
    branch: string;
    head: string;
    commitAt: string;
    /** 未提交的改动（data/ dist/ 这些自动产物已排除） */
    dirty: string[];
    isRepo: boolean;
  };
  latest: {
    tag: string;
    version: string;
    name: string;
    publishedAt: string;
    notes: string;
    htmlUrl: string;
    assetName: string;
    assetSize: number;
  } | null;
  releaseError: string;
  updateAvailable: boolean;
  remote: AppUpdateRemote | null;
  state: AppUpdateState;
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

/* ---------------- 互动影游（分支剧情工程） ---------------- */

export type InteractiveNodeKind = "scene" | "qte" | "explore" | "drag" | "ending";
export type EndingKind = "good" | "bad" | "true" | "hidden" | "neutral";

export interface IStoryVariable {
  id: string;
  name: string;
  type: "number" | "bool";
  initial: number | boolean;
  desc: string;
}

export interface IStoryItem {
  id: string;
  name: string;
  icon: string;
  desc: string;
}

/** 条件：变量比较（>= <= > < == !=）或道具持有（has / not） */
export interface IStoryCondition {
  varId: string;
  itemId: string;
  op: ">=" | "<=" | ">" | "<" | "==" | "!=" | "has" | "not";
  value: number;
}

export interface IStoryEffect {
  kind: "set" | "add" | "item" | "dropItem";
  varId: string;
  itemId: string;
  value: number;
}

export interface IStoryChoice {
  id: string;
  label: string;
  targetNodeId: string;
  conditions: IStoryCondition[];
  effects: IStoryEffect[];
  hidden: boolean;
  once: boolean;
  note: string;
}

export interface IStoryHotspot {
  id: string;
  label: string;
  hint: string;
  x: number;
  y: number;
  targetNodeId: string;
  conditions: IStoryCondition[];
  effects: IStoryEffect[];
}

export interface IStoryDragTarget {
  id: string;
  label: string;
  x: number;
  y: number;
  acceptItemId: string;
  targetNodeId: string;
  failNodeId: string;
  effects: IStoryEffect[];
}

export interface IStoryMedia {
  kind: "video" | "image" | "none";
  rel: string;
  posterRel: string;
  audioRel: string;
  durationMs: number;
  shotId: string;
  chapterId: string;
  /** 这条片源来自哪个短剧项目 */
  sourceProjectId?: string;
  source: string;
  /** 播放时由服务端补齐 */
  src?: string;
  poster?: string;
  audio?: string;
}

/** 节点绑到哪条短剧镜头上（图 / 片在短剧做完，互动这边只绑 + 取） */
export interface IStoryLink {
  projectId: string;
  projectTitle: string;
  chapterId: string;
  shotId: string;
  /** 形如「01-03 雨夜工地白骨」 */
  label: string;
}

/** 绑镜头时的一条可选镜头 */
export interface IShotOption {
  shotId: string;
  code: string;
  title: string;
  no: number;
  hasPreview: boolean;
  hasFinal: boolean;
  hasUpscale: boolean;
  hasFirstImage: boolean;
  firstImageName: string;
}

export interface IShotOptionChapter {
  id: string;
  title: string;
  shots: IShotOption[];
}

/** 生产清单的一行：这一关绑了哪条镜头、齐没齐 */
export interface IProductionRow {
  nodeId: string;
  code: string;
  title: string;
  kind: InteractiveNodeKind;
  linked: boolean;
  shotLabel: string;
  projectId: string;
  hasImage: boolean;
  hasVideo: boolean;
  hasPrompt: boolean;
}

/** 分镜台里的一张参考图（能看出它是素材库里的哪条素材） */
export interface IShotBoardRef {
  rel: string;
  url: string;
  name: string;
  type: string;
  assetName: string;
}

/** 分镜台的一镜：一个剧情节点就是一条镜头，按播放顺序排 */
export interface IShotBoardRow {
  order: number;
  nodeId: string;
  code: string;
  title: string;
  kind: InteractiveNodeKind;
  /** 关号：01-1 的 stage 是 01，一关多场景时同 stage 会连着出现 */
  stage: string;
  isStart: boolean;
  prompt: string;
  note: string;
  dialogue: string;
  gameplay: string;
  refs: IShotBoardRef[];
  image: { rel: string; url: string } | null;
  video: { rel: string; url: string; durationMs: number } | null;
  mediaKind: string;
  dialogueSeconds: number;
  choices: number;
  choiceLabels: string[];
  nextTitle: string;
  linked: boolean;
  shotLabel: string;
  projectId: string;
}

export interface IShotBoardTotals {
  nodes: number;
  stages: number;
  image: number;
  video: number;
  prompt: number;
  refs: number;
  linked: number;
  endings: number;
}

export interface IShotBoard {
  ok: boolean;
  rows: IShotBoardRow[];
  totals: IShotBoardTotals;
  aspect: Aspect;
  assets: number;
  withImage: number;
}

export interface IStoryNode {
  id: string;
  code: string;
  title: string;
  kind: InteractiveNodeKind;
  dialogue: string;
  speaker: string;
  /** 拍摄/画面描述：从剧本或分镜表带进来的原文，只给编辑看 */
  note?: string;
  /** 文档里的分镜提示词：出图 / 出片用，导入时单独收，不跟画面描述混在一起 */
  prompt?: string;
  /** 文档里写的玩法原文（探索 / 解谜这类缺热点数据的，先挂在这里，到编辑器里再转类型） */
  gameplay?: string;
  /** 出画面用的参考图（作品内相对路径，顺序就是提示词里的 <Picture 1..N>） */
  promptRefs?: string[];
  /** 出片后自动抽的尾帧（作品内相对路径）：下一关「接上一关尾帧」就用它 */
  tailRel?: string;
  /** 绑的短剧镜头（绑定信息显式化，素材清单看它） */
  link?: IStoryLink | null;
  media: IStoryMedia;
  shotId?: string;
  next: string;
  choices: IStoryChoice[];
  events: IStoryEffect[];
  qte?: { timeLimitMs: number; timeoutNodeId: string };
  explore?: { walk: boolean; hotspots: IStoryHotspot[] };
  drag?: { targets: IStoryDragTarget[]; items: string[] };
  ending?: { kind: EndingKind; title: string; text: string };
  position: { x: number; y: number };
}

export interface InteractiveStory {
  version: number;
  id: string;
  projectId: string;
  title: string;
  intro: string;
  aspect: Aspect;
  cover: string;
  coverUrl?: string;
  source: string;
  startNodeId: string;
  variables: IStoryVariable[];
  items: IStoryItem[];
  nodes: IStoryNode[];
  createdAt: string;
  updatedAt: string;
}

export interface InteractiveIssue {
  level: "error" | "warn";
  message: string;
  nodeId: string;
  fix: string;
}

export interface InteractiveStats {
  nodes: number;
  choices: number;
  endings: number;
  endingKinds: Record<string, number>;
  maxDepth: number;
  variables: number;
  items: number;
  seconds: number;
}

export interface InteractivePayload {
  ok: boolean;
  story: InteractiveStory;
  stats: InteractiveStats;
  issues: InteractiveIssue[];
  errors: number;
  warns: number;
}

/** 互动影游作品（独立于短剧项目） */
export interface InteractiveGame {
  id: string;
  title: string;
  intro: string;
  aspect: Aspect;
  cover: string;
  coverUrl?: string;
  createdAt: string;
  updatedAt: string;
  stats?: InteractiveStats | null;
}

export interface InteractiveMediaFile {
  rel: string;
  size: number;
  url: string;
}

/** 作品素材汇总里的一条（多了分类，界面按这个决定缩略图还是图标） */
export interface InteractiveMediaEntry extends InteractiveMediaFile {
  kind: "video" | "image" | "audio" | "other";
}

/** 一件作品的素材清单 */
export interface InteractiveMediaGroup {
  id: string;
  title: string;
  aspect: Aspect;
  coverUrl: string;
  updatedAt: string;
  count: number;
  bytes: number;
  files: InteractiveMediaEntry[];
}

export interface InteractiveGamePayload {
  ok: boolean;
  game: InteractiveGame;
  story: InteractiveStory;
  stats: InteractiveStats;
  issues: InteractiveIssue[];
  errors: number;
  warns: number;
  files: InteractiveMediaFile[];
}

export interface InteractiveSource {
  id: string;
  title: string;
  aspect: Aspect;
  chapters: number;
  shots: number;
}

/** 上传文件的分析结果（只给界面看，不落盘） */
export interface InteractiveAnalysis {
  name: string;
  kind: string;
  kindLabel: string;
  size: number;
  title: string;
  usable: boolean;
  hint?: string;
  nodes?: number;
  design?: { levels: number; shots?: number; branches: number; endings: number };
  stats: {
    scenes: number;
    dialogues: number;
    choices: number;
    speakers: string[];
    warnings: string[];
    levels?: number;
    /** 镜数：一关写了多条分镜提示词就拆成多镜 */
    shots?: number;
    branches?: number;
    endings?: number;
    /** 写了玩法的关卡数 */
    gameplay?: number;
    /** 其中限时 QTE（能直接生效）的关卡数 */
    qte?: number;
    /** 带分镜提示词的镜数 */
    prompts?: number;
  };
  preview: {
    code: string;
    title: string;
    choices: number;
    play?: string;
    prompt?: string;
    lines: { kind: string; speaker: string; text: string }[];
  }[];
  warnings: string[];
}


/* ---------------- 作品素材库（角色 / 场景 / 道具） ---------------- */

export type GameAssetType = "character" | "scene" | "prop";

export interface GameAssetVariant {
  id: string;
  label: string;
  /** 作品内相对路径（assets/<assetId>/<file>） */
  rel: string;
  url: string;
  source: "gen" | "upload" | "shot" | "copy" | string;
  prompt?: string;
  createdAt: string;
}

export interface GameAsset {
  id: string;
  type: GameAssetType;
  name: string;
  desc: string;
  /** 出图提示词：按短剧资产库口径，一手的描述 */
  prompt: string;
  aspect: Aspect;
  /** 这一条主要出自哪几关（整理时带进来） */
  tags: string[];
  coverRel: string;
  coverUrl?: string;
  variants: GameAssetVariant[];
  createdAt: string;
  updatedAt: string;
}

export interface GameAssetTotals {
  total: number;
  withImage: number;
  images: number;
  character: { total: number; withImage: number };
  scene: { total: number; withImage: number };
  prop: { total: number; withImage: number };
}

/** 整理出来的候选项（还没落成素材） */
export interface GameAssetSuggestion {
  type: GameAssetType;
  name: string;
  desc: string;
  prompt: string;
  refs: string[];
  exists: boolean;
}

export interface GameAssetSuggestResult {
  by: "llm" | "rule" | string;
  note: string;
  aspect: Aspect;
  existing: number;
  assets: GameAssetSuggestion[];
  fresh: number;
  counts: { character: number; scene: number; prop: number };
}
