import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { CastPhotoDialog } from "./CastPhotoDialog";
import { InteractiveMediaShelf } from "./InteractiveMediaShelf";
import { toast, toastError } from "../toast";
import { StyleSelect } from "../StyleSelect";
import type { Asset, AssetSound, AssetVoice, Job, Project, Variant } from "../types";
import {
  IconCheck,
  IconClock,
  IconCopy,
  IconEye,
  IconFilm,
  IconImage,
  IconLayers,
  IconLock,
  IconPlus,
  IconCamera,
  IconPlay,
  IconRefresh,
  IconSearch,
  IconSpark,
  IconTrash,
  IconUnlock,
  IconUpload
} from "../icons";

const TYPE_LABEL: Record<string, string> = { character: "角色", scene: "场景", prop: "道具" };
/** 三视图的尺寸档位（和 server/portrait.mjs 的 THREE_VIEW_SIZES 对齐，宽高都要能被 8 整除） */
const THREE_VIEW_SIZES = [
  { width: 3072, height: 2048, label: "3072×2048（默认，6MP）" },
  { width: 3840, height: 2560, label: "3840×2560（10MP）" },
  { width: 4608, height: 3072, label: "4608×3072（14MP，右格容易铺不满）" },
  { width: 2304, height: 1536, label: "2304×1536（最省）" }
];
/** 「定妆 · 人设卡」页的标签页：角色 / 场景 / 道具 / 站位 / 视频 / 音频 / 其它 */
type ShelfKey = "character" | "scene" | "prop" | "stage" | "video" | "audio" | "other";
const SHELF_TABS: ShelfKey[] = ["character", "scene", "prop", "stage", "video", "audio", "other"];
const SHELF_LABEL: Record<string, string> = { character: "角色", scene: "场景", prop: "道具", stage: "站位", video: "视频", audio: "音频", other: "其它" };
/** 声音资产：有音色描述、参考音色或样音的资产（旁白与角色都算） */
const hasVoice = (a: Asset) =>
  a.type === "character" &&
  Boolean(String(a.voice?.desc || "").trim() || String(a.voice?.referenceFile || "").trim() || (a.sounds || []).length);
/** 只出声不出图：旁白 / 画外音这类资产不计入待出图 */
const voiceOnly = (a: Asset) =>
  a.type === "character" &&
  ((a.tags || []).includes("旁白") || (/旁白|画外音/.test(a.name || "") && !String(a.prompt || "").trim()));
const SHELF_SUB: Record<string, string> = {
  character: "定妆 · 人设卡",
  scene: "空镜 · 场景卡",
  prop: "道具 · 特写卡",
  stage: "站位 · 走位卡",
  video: "视频素材",
  audio: "音频素材",
  other: "其它素材"
};

function coverOf(asset: Asset): Variant | null {
  return asset.variants.find((v) => v.id === asset.cover) || asset.variants[0] || null;
}

const VOICE_AGES: { value: NonNullable<AssetVoice["age"]>; label: string }[] = [
  { value: "child", label: "儿童" },
  { value: "teenager", label: "少年" },
  { value: "young_adult", label: "青年" },
  { value: "adult", label: "成年" },
  { value: "middle_age", label: "中年" },
  { value: "elder", label: "老年" }
];
const VOICE_PITCHES: { value: NonNullable<AssetVoice["pitch"]>; label: string }[] = [
  { value: "very_low", label: "很低" },
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
  { value: "very_high", label: "很高" }
];
const VOICE_PACES: { value: NonNullable<AssetVoice["pace"]>; label: string }[] = [
  { value: "slow", label: "慢" },
  { value: "natural", label: "自然" },
  { value: "fast", label: "快" }
];

/** 从「音色：…」这句中文里猜档位，猜错可以手改。 */
function guessVoice(line: string): AssetVoice {
  const text = String(line || "");
  const out: AssetVoice = {};
  if (/女/.test(text)) out.gender = "female";
  else if (/男/.test(text)) out.gender = "male";
  if (/儿童|童声|小孩/.test(text)) out.age = "child";
  else if (/少年|少女/.test(text)) out.age = "teenager";
  else if (/中年/.test(text)) out.age = "middle_age";
  else if (/老年|苍老|年长|老人/.test(text)) out.age = "elder";
  else if (/青年|年轻/.test(text)) out.age = "young_adult";
  else if (/成年/.test(text)) out.age = "adult";
  if (/很低|极低/.test(text)) out.pitch = "very_low";
  else if (/低沉|低音|厚实|沙哑|哑/.test(text)) out.pitch = "low";
  else if (/很高|尖/.test(text)) out.pitch = "very_high";
  else if (/高亢|清亮|明亮/.test(text)) out.pitch = "high";
  else out.pitch = "medium";
  if (/语速慢|缓慢|慢/.test(text)) out.pace = "slow";
  else if (/语速快|急促|快而/.test(text)) out.pace = "fast";
  else out.pace = "natural";
  return out;
}

export function AssetsView({
  project,
  setProject,
  jobs,
  patchProject,
  onGoShots,
  onScopeChange
}: {
  project: Project;
  setProject: (p: Project) => void;
  jobs: Job[];
  patchProject: (body: Partial<Project>) => Promise<void>;
  onGoShots: () => void;
  onScopeChange?: (scope: { kind: "asset"; id: string; view: "assets" } | null) => void;
}) {
  const [tab, setTab] = useState<ShelfKey>("character");
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [drawerId, setDrawerId] = useState("");
  useEffect(() => {
    onScopeChange?.(drawerId ? { kind: "asset", id: drawerId, view: "assets" } : null);
  }, [drawerId, onScopeChange]);
  useEffect(() => () => onScopeChange?.(null), [onScopeChange]);
  const [busy, setBusy] = useState(false);
  const [batch, setBatch] = useState<{ total: number; done: number; name: string } | null>(null);
  const [clearingImages, setClearingImages] = useState(false);
  const [carding, setCarding] = useState("");
  // 出图画风：默认继承项目选题风格，可临时改，只影响本次生成
  const topicStyle = String(project.story?.topic?.style || "").trim();
  const [style, setStyle] = useState(topicStyle);
  useEffect(() => {
    setStyle(topicStyle);
  }, [project.id, topicStyle]);
  const [castOpen, setCastOpen] = useState(false);
  /** 右键菜单：选这个资产的哪张变体当默认封面 */
  const [coverMenu, setCoverMenu] = useState<{ x: number; y: number; asset: Asset; variantId?: string } | null>(null);
  const importRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!coverMenu) return;
    const close = () => setCoverMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setCoverMenu(null);
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("scroll", close, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [coverMenu]);

  const all = project.assets || [];
  const counts = useMemo(() => {
    const out: Record<string, number> = {};
    for (const key of SHELF_TABS) {
      out[key] =
        key === "audio"
          ? all.filter(hasVoice).length
          : key === "other"
            ? all.filter((a) => !["character", "scene", "prop"].includes(a.type)).length
            : all.filter((a) => a.type === key).length;
    }
    return out;
  }, [all]);

  const list = useMemo(() => {
    const key = query.trim().toLowerCase();
    return all.filter((a) => {
      const matchTab =
        tab === "audio"
          ? hasVoice(a)
          : tab === "other"
            ? !["character", "scene", "prop"].includes(a.type)
            : a.type === tab;
      if (!matchTab) return false;
      if (!key) return true;
      return `${a.name} ${a.desc || ""} ${a.prompt || ""}`.toLowerCase().includes(key);
    });
  }, [all, tab, query]);

  const drawerAsset = all.find((a) => a.id === drawerId) || null;
  const dressed = all.filter((a) => (a.variants || []).some((v) => v.url)).length;
  const imageAssets = all.filter((a) => !voiceOnly(a));
  const pendingCount = imageAssets.filter((a) => !(a.variants || []).some((v) => v.url)).length;

  const refresh = async () => {
    const data = await api.getProject(project.id);
    setProject(data.project);
    return data.project;
  };

  const createEmpty = async () => {
    const name = window.prompt("新资产的名称（提示词里 @ 的就是它）", "");
    if (!name || !name.trim()) return;
    setBusy(true);
    try {
      const form = new FormData();
      form.append("type", tab === "audio" || tab === "other" || tab === "stage" || tab === "video" ? "character" : tab);
      form.append("name", name.trim().slice(0, 24));
      form.append("desc", "");
      const data = await api.addAsset(project.id, form);
      await refresh();
      setDrawerId(data.asset.id);
      toast(`已新建「${data.asset.name}」，补上描述再出图`);
    } catch (error) {
      toastError(error);
    } finally {
      setBusy(false);
    }
  };

  const createFromFile = async (file: File) => {
    setBusy(true);
    try {
      const form = new FormData();
      const base = file.name.replace(/\.[a-z0-9]+$/i, "");
      form.append("type", tab === "audio" || tab === "other" || tab === "stage" || tab === "video" ? "character" : tab);
      form.append("name", base.slice(0, 24) || "新资产");
      form.append("desc", "");
      form.append("file", file);
      const data = await api.addAsset(project.id, form);
      await refresh();
      setDrawerId(data.asset.id);
      toast(`已建资产「${data.asset.name}」`);
    } catch (error) {
      toastError(error);
    } finally {
      setBusy(false);
    }
  };

  const generateAll = async () => {
    try {
      const { pending } = await api.assetPending(project.id);
      if (!pending.length) {
        toast("每条资产都有定妆图了");
        return;
      }
      if (pending.length > 1 && !window.confirm(`要给 ${pending.length} 条资产依次出定妆图，一条约 30 秒，合计约 ${Math.ceil((pending.length * 30) / 60)} 分钟。现在开始？`)) return;
      setBatch({ total: pending.length, done: 0, name: "" });
      for (const item of pending) {
        setBatch((b) => (b ? { ...b, name: item.name } : b));
        try {
          await api.makeCard(project.id, item.id, style);
        } catch (error) {
          toastError(error);
        }
        setBatch((b) => (b ? { ...b, done: b.done + 1 } : b));
        await refresh();
      }
      toast("全部出图完成");
    } catch (error) {
      toastError(error);
    } finally {
      setBatch(null);
    }
  };

  const deleteAllImages = async () => {
    const targets = all.flatMap((a) => (a.variants || []).map((v) => ({ aid: a.id, vid: v.id })));
    if (!targets.length) {
      toast("没有可删除的素材图");
      return;
    }
    if (!window.confirm(`删除所有资产的 ${targets.length} 张素材图？文件也一起删，资产条目保留。`)) return;
    setClearingImages(true);
    let n = 0;
    try {
      for (const t of targets) {
        try {
          await api.deleteVariant(project.id, t.aid, t.vid);
          n += 1;
        } catch {
          /* 单张失败继续删其余 */
        }
      }
      await refresh();
      toast(`已删除 ${n} 张素材图`);
    } catch (error) {
      toastError(error);
    } finally {
      setClearingImages(false);
    }
  };

  const toggleLockAll = async () => {
    const anyUnlocked = all.some((a) => !a.locked);
    setBusy(true);
    try {
      for (const asset of all) {
        if (anyUnlocked && !asset.locked) await api.patchAsset(project.id, asset.id, { locked: true });
        if (!anyUnlocked && asset.locked) await api.patchAsset(project.id, asset.id, { locked: false });
      }
      await refresh();
      toast(anyUnlocked ? "已全部锁住" : "已全部解锁");
    } catch (error) {
      toastError(error);
    } finally {
      setBusy(false);
    }
  };

  const markDone = async () => {
    try {
      const next = project.assetsDone ? "" : new Date().toISOString();
      await patchProject({ assetsDone: next });
      toast(next ? "已标记完成，可以进入分镜了" : "已取消完成标记");
    } catch (error) {
      toastError(error);
    }
  };

  const finish = async () => {
    if (!project.assetsDone) {
      try {
        await patchProject({ assetsDone: new Date().toISOString() });
      } catch (error) {
        toastError(error);
        return;
      }
    }
    onGoShots();
  };

  return (
    <div className="shelf">
      <InteractiveMediaShelf compact />
      <div className="shelf-head">
        <div>
          <h2 className="shelf-title">{SHELF_LABEL[tab]}</h2>
          <div className="shelf-sub">{SHELF_SUB[tab] || "素材"}</div>
        </div>
        <div className="spacer" />
        <button className={`btn sm${project.assetsDone ? " primary" : ""}`} onClick={() => void markDone()} title="标记这一阶段做完">
          <IconCheck size={13} /> {project.assetsDone ? "已完成" : "标记完成"}
        </button>
      </div>

      <div className="shelf-tabs">
        {SHELF_TABS.map((key) => (
          <button key={key} className={`shelf-tab${tab === key ? " on" : ""}`} onClick={() => setTab(key)}>
            {SHELF_LABEL[key]} <span className="shelf-count">{counts[key] || 0}</span>
          </button>
        ))}
      </div>

      <div className="shelf-tools">
        <div className="shelf-tools-left">
          <button className="icon-btn" title="全部锁住 / 全部解锁" onClick={() => void toggleLockAll()} disabled={busy}>
            {all.some((a) => !a.locked) ? <IconLock size={15} /> : <IconUnlock size={15} />}
          </button>
          <button className={`icon-btn${searchOpen ? " on" : ""}`} title="搜名称 / 描述 / 提示词" onClick={() => setSearchOpen((v) => !v)}>
            <IconSearch size={15} />
          </button>
          {searchOpen && (
            <input
              className="input shelf-search"
              autoFocus
              placeholder="搜资产…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setQuery("");
                  setSearchOpen(false);
                }
              }}
            />
          )}
          <div className="shelf-new">
            <button className="btn sm" disabled={busy} onClick={() => void createEmpty()}>
              <IconPlus size={13} /> 新建
            </button>
            <button className="btn ghost sm" disabled={busy} title="用一张图建资产" onClick={() => importRef.current?.click()}>
              <IconImage size={13} /> 从图建
            </button>
            <button className="btn ghost sm" disabled={busy} title="用一张照片出一套角色卡再建资产" onClick={() => setCastOpen(true)}>
              <IconCamera size={13} /> 从照片建
            </button>
            <input
              ref={importRef}
              type="file"
              accept="image/*"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void createFromFile(file);
              }}
            />
          </div>
        </div>
        <div className="shelf-tools-right">
          <label title="出图画风：默认继承选题风格，改了只影响本次生成" style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11.5, color: "var(--dim)" }}>
            画风
            <StyleSelect
              className="select"
              value={style}
              onChange={(v) => setStyle(v)}
              placeholder="继承选题"
              style={{ width: 130 }}
            />
          </label>
          <button className="btn sm" disabled={!!batch || clearingImages} onClick={() => void generateAll()} title="给还没有图的资产依次出定妆图">
            <IconImage size={13} /> {batch ? `${batch.done}/${batch.total} 出图中` : "生成全部图"}
          </button>
          <button
            className="btn danger sm"
            disabled={clearingImages || !!batch}
            onClick={() => void deleteAllImages()}
            title="删除所有资产的素材图（文件一起删，资产条目保留）"
          >
            <IconTrash size={13} /> {clearingImages ? "删除中…" : "一键删除素材图"}
          </button>
        </div>
      </div>

      <div className="shelf-list">
        {list.map((asset) => {
          const images = (asset.variants || []).filter((v) => v.url);
          const cover = coverOf(asset);
          const reference = (asset.sounds || []).find((s) => s.id === asset.voice?.referenceSoundId) || (asset.sounds || [])[0] || null;
          const job = jobs.find((j) => j.assetId === asset.id && (j.status === "running" || j.status === "queued"));
          return (
            <div key={asset.id} className={`shelf-row${asset.locked ? " locked" : ""}`}>
              <div className="shelf-media">
                {images.length ? (
                  <div className="shelf-shots">
                    {images.map((v) => (
                      <img
                        key={v.id}
                        src={v.url}
                        alt={v.label}
                        title={`${v.label}（点击看大图，右键设封面或删除）`}
                        onClick={() => window.open(v.url, "_blank")}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setCoverMenu({ x: e.clientX, y: e.clientY, asset, variantId: v.id });
                        }}
                      />
                    ))}
                  </div>
                ) : (
                  <div className="shelf-shots-empty">
                    {job ? (job.status === "running" ? "出图中…" : "排队中…") : "暂无设定图"}
                  </div>
                )}
                <div className="shelf-media-foot">
                  <button className="btn ghost sm" disabled={busy} onClick={() => document.getElementById(`rep-${asset.id}`)?.click()} title="上传一张替换定妆图">
                    <IconRefresh size={12} /> 替换{asset.type === "character" ? "角色" : "素材"}图
                  </button>
                  <input
                    id={`rep-${asset.id}`}
                    type="file"
                    accept="image/*"
                    hidden
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      e.target.value = "";
                      if (!file) return;
                      try {
                        const form = new FormData();
                        form.append("file", file);
                        form.append("label", "替换");
                        form.append("source", "upload");
                        const out = await api.addVariant(project.id, asset.id, form);
                        const added = out.asset.variants[out.asset.variants.length - 1];
                        if (added) await api.setCover(project.id, asset.id, added.id);
                        await refresh();
                        toast("已替换封面图");
                      } catch (error) {
                        toastError(error);
                      }
                    }}
                  />
                  <button className="btn ghost sm" onClick={() => setDrawerId(asset.id)} title="所有历史版本">
                    <IconClock size={12} /> 历史
                  </button>
                  {cover?.url ? (
                    <button
                      className="btn ghost sm"
                      disabled={!!job}
                      onClick={async () => {
                        setCarding(asset.id);
                        try {
                          const form = new FormData();
                          form.append("layout", "three");
                          if (cover) form.append("variantId", cover.id);
                          const out = await api.cardViews(project.id, asset.id, form);
                          await refresh();
                          toast(`三视图出完了（${out.seconds} 秒），已存成新变体`);
                        } catch (error) {
                          toastError(error);
                        } finally {
                          setCarding("");
                        }
                      }}
                      title="用当前封面图重出一张三视图"
                    >
                      {carding === asset.id ? "生成中…" : "重新生成"}
                    </button>
                  ) : (
                    <button
                      className="btn primary sm"
                      disabled={!!job || asset.locked || carding === asset.id}
                      onClick={async () => {
                        setCarding(asset.id);
                        try {
                          await api.makeCard(project.id, asset.id, style);
                          await refresh();
                          toast("设定图已生成");
                        } catch (error) {
                          toastError(error);
                        } finally {
                          setCarding("");
                        }
                      }}
                      title={asset.locked ? "资产已锁定，先解锁" : "按描述和提示词生成一张设定图（约 30 秒）"}
                    >
                      <IconImage size={12} /> {carding === asset.id ? "生成中…" : "生成设定图"}
                    </button>
                  )}
                </div>
              </div>

              <div className="shelf-info">
                <div className="shelf-info-head">
                  <div className="shelf-name">
                    <strong>{asset.name}</strong>
                    <span className="tag">{TYPE_LABEL[asset.type] || asset.type}</span>
                    {(asset.tags || [])[0] && <span className="tag accent">{asset.tags[0]}</span>}
                    {asset.locked && <span className="tag warn">锁定</span>}
                    {job && <span className="tag accent">{job.status === "running" ? "生成中" : "排队中"}</span>}
                  </div>
                  <div className="shelf-actions">
                    <button className="act" onClick={() => setDrawerId(asset.id)}>
                      <IconEye size={12} /> 查看详情
                    </button>
                    <button className="act" onClick={() => setDrawerId(asset.id)}>
                      <IconClock size={12} /> 历史版本
                    </button>
                    <button
                      className="act"
                      onClick={async () => {
                        try {
                          await api.patchAsset(project.id, asset.id, { locked: !asset.locked });
                          await refresh();
                          toast(asset.locked ? "已解锁" : "已锁住，不会再被批量改动");
                        } catch (error) {
                          toastError(error);
                        }
                      }}
                    >
                      {asset.locked ? <IconUnlock size={12} /> : <IconLock size={12} />} {asset.locked ? "解锁" : "锁定"}
                    </button>
                    <button
                      className="act"
                      onClick={async () => {
                        try {
                          await api.duplicateAsset(project.id, asset.id);
                          await refresh();
                          toast("已复制一条");
                        } catch (error) {
                          toastError(error);
                        }
                      }}
                    >
                      <IconCopy size={12} /> 复制
                    </button>
                    <button
                      className="act danger"
                      onClick={async () => {
                        if (asset.locked) {
                          toast("这条资产锁着，先解锁再删");
                          return;
                        }
                        if (!window.confirm(`删除资产「${asset.name}」及其所有图？`)) return;
                        try {
                          await api.deleteAsset(project.id, asset.id);
                          if (drawerId === asset.id) setDrawerId("");
                          await refresh();
                        } catch (error) {
                          toastError(error);
                        }
                      }}
                    >
                      <IconTrash size={12} /> 删除
                    </button>
                  </div>
                </div>

                <div className={`shelf-desc${asset.desc ? "" : " empty"}`} title={asset.desc || ""}>
                  {asset.desc || "还没有一致性描述 —— 打开详情手写"}
                </div>
                <div className={`shelf-prompt mono${asset.prompt ? "" : " empty"}`} title={asset.prompt || ""}>
                  {asset.prompt || "（还没有出图提示词）"}
                </div>

                <div className="shelf-voice">
                  <button
                    className="chip"
                    disabled={!reference?.url}
                    title={reference?.url ? "试听参考音色" : "还没有声音素材"}
                    onClick={() => {
                      if (!reference?.url) return;
                      void new Audio(reference.url).play().catch(() => toast("这段声音放不出来"));
                    }}
                  >
                    <IconPlay size={12} /> 播放
                  </button>
                  <span className={`chip plain${asset.voice?.desc ? "" : " faint"}`} title={asset.voice?.desc || ""}>
                    {asset.voice?.desc || "暂无音色"}
                  </span>
                  <button className="chip" disabled={busy} onClick={() => document.getElementById(`voice-${asset.id}`)?.click()}>
                    <IconUpload size={12} /> 上传音色
                  </button>
                  <input
                    id={`voice-${asset.id}`}
                    type="file"
                    accept="audio/*,.mp3,.wav,.flac,.m4a,.aac,.ogg,.opus"
                    hidden
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      e.target.value = "";
                      if (!file) return;
                      try {
                        const form = new FormData();
                        form.append("file", file);
                        await api.uploadVoice(project.id, asset.id, form);
                        await refresh();
                        toast("已上传，并设为参考音色");
                      } catch (error) {
                        toastError(error);
                      }
                    }}
                  />
                  <button className="chip" onClick={() => setDrawerId(asset.id)}>
                    <IconLayers size={12} /> 音频库{(asset.sounds || []).length ? ` · ${(asset.sounds || []).length}` : ""}
                  </button>
                  {(asset.variants || []).length > 0 && <span className="chip plain faint">{asset.variants.length} 张图</span>}
                </div>
              </div>
            </div>
          );
        })}

        {!list.length && (
          <div className="shelf-empty">
            <div>{query ? `没搜到「${query}」` : `还没有${SHELF_LABEL[tab]}`}</div>
            <div className="shelf-empty-hint">
              点「新建」手加一条；也可以直接用图建。
            </div>
            <div className="row" style={{ justifyContent: "center" }}>
              <button className="btn sm" disabled={busy} onClick={() => void createEmpty()}>
                <IconPlus size={13} /> 新建
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="shelf-foot">
        <div className="shelf-progress">
          已定妆 <strong>{dressed}</strong>/{imageAssets.length}
          {pendingCount > 0 && <span className="faint"> · 缺图 {pendingCount}</span>}
          {batch && (
            <span className="tag accent">
              出图中 {batch.done}/{batch.total} · {batch.name}
            </span>
          )}
          {project.assetsDone && <span className="tag ok">本阶段已完成</span>}
        </div>
        <div className="spacer" />
        <button className="btn ghost sm" onClick={onGoShots}>
          跳过，直接进分镜
        </button>
        <button className="btn primary" onClick={() => void finish()}>
          确认完成 进入分镜 <IconFilm size={13} />
        </button>
      </div>

      {castOpen && (
        <CastPhotoDialog
          projectId={project.id}
          onClose={() => setCastOpen(false)}
          onSaved={(assetId) => {
            setDrawerId(assetId);
            void refresh();
          }}
        />
      )}

      {drawerAsset && <div className="shelf-drawer-mask" onClick={() => setDrawerId("")} />}
      {drawerAsset && (
        <div className="cv-drawer shelf-drawer">
          <button className="cv-drawer-close" title="收起" onClick={() => setDrawerId("")}>
            ×
          </button>
          <AssetInspector
            key={drawerAsset.id}
            project={project}
            asset={drawerAsset}
            activeVariant={coverOf(drawerAsset)?.id || ""}
            jobs={jobs}
            onRefresh={refresh}
            onPickVariant={() => undefined}
            onCoverMenu={(x, y, variantId) => setCoverMenu({ x, y, asset: drawerAsset, variantId })}
            onDeleted={() => {
              setDrawerId("");
              void refresh();
            }}
          />
        </div>
      )}

      {coverMenu && (
        <div
          style={{
            position: "fixed",
            left: coverMenu.x,
            top: coverMenu.y,
            zIndex: 9999,
            minWidth: 168,
            background: "var(--panel, #1b1e24)",
            border: "1px solid var(--line, #2c313a)",
            borderRadius: 8,
            boxShadow: "0 8px 24px rgba(0,0,0,.45)",
            padding: 4
          }}
          onPointerDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
        >
          {(() => {
            const picked = coverMenu.variantId ? coverMenu.asset.variants.find((v) => v.id === coverMenu.variantId) : null;
            if (!picked) return null;
            return (
              <>
                <div style={{ padding: "6px 10px", fontSize: 11.5, color: "var(--dim)" }}>
                  图片操作 · {picked.label || "变体"}
                </div>
                {picked.id !== coverMenu.asset.cover && (
                  <button
                    className="btn ghost sm"
                    style={{ width: "100%", justifyContent: "flex-start" }}
                    onClick={async () => {
                      const { asset } = coverMenu;
                      setCoverMenu(null);
                      try {
                        await api.setCover(project.id, asset.id, picked.id);
                        await refresh();
                        toast(`已把「${picked.label || "变体"}」设为默认封面`);
                      } catch (error) {
                        toastError(error);
                      }
                    }}
                  >
                    设为默认封面
                  </button>
                )}
                <button
                  className="btn danger sm"
                  style={{ width: "100%", justifyContent: "flex-start" }}
                  onClick={async () => {
                    const { asset } = coverMenu;
                    setCoverMenu(null);
                    if (!window.confirm(`删掉图片「${picked.label || "变体"}」？文件也一起删。`)) return;
                    try {
                      await api.deleteVariant(project.id, asset.id, picked.id);
                      await refresh();
                      toast("已删除这张图");
                    } catch (error) {
                      toastError(error);
                    }
                  }}
                >
                  删除这张图
                </button>
                <div style={{ height: 1, background: "var(--line, #2c313a)", margin: "4px 0" }} />
              </>
            );
          })()}
          <div style={{ padding: "6px 10px", fontSize: 11.5, color: "var(--dim)" }}>
            设为默认封面 · {coverMenu.asset.name}
          </div>
          {coverMenu.asset.variants.map((v) => (
            <button
              key={v.id}
              className="btn ghost sm"
              style={{ width: "100%", justifyContent: "flex-start" }}
              onClick={async () => {
                const { asset } = coverMenu;
                setCoverMenu(null);
                if (v.id === asset.cover) return;
                try {
                  await api.setCover(project.id, asset.id, v.id);
                  await refresh();
                  toast(`已把「${v.label || "变体"}」设为默认封面`);
                } catch (error) {
                  toastError(error);
                }
              }}
            >
              {v.id === coverMenu.asset.cover ? "✓ " : ""}
              {v.label || "变体"}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function AssetInspector({
  project,
  asset,
  activeVariant,
  jobs,
  onRefresh,
  onPickVariant,
  onCoverMenu,
  onDeleted
}: {
  project: Project;
  asset: Asset;
  activeVariant: string;
  jobs: Job[];
  onRefresh: () => Promise<Project>;
  onPickVariant: (id: string) => void;
  onCoverMenu: (x: number, y: number, variantId?: string) => void;
  onDeleted: () => void;
}) {
  const [name, setName] = useState(asset.name);
  const [desc, setDesc] = useState(asset.desc);
  const [type, setType] = useState(asset.type);
  const [voice, setVoice] = useState<AssetVoice>(asset.voice || {});
  const [sampleText, setSampleText] = useState("");
  const [soundBusy, setSoundBusy] = useState(false);
  const [voiceBusy, setVoiceBusy] = useState(false);
  const voiceInput = useRef<HTMLInputElement | null>(null);
  const [soundCount, setSoundCount] = useState(3);
  // 声音生成引擎：voicestudio = 直接调 VoiceStudio 服务；cosy = 本机 CosyVoice3；spark = 本机 Spark-TTS
  const [soundEngine, setSoundEngine] = useState<"voicestudio" | "cosy" | "spark">("voicestudio");
  const [cosy, setCosy] = useState<{ ok: boolean; device: string; model: string; python: boolean; weights: boolean } | null>(null);
  const [vs, setVs] = useState<{ ok: boolean; baseUrl: string; engine?: string; engineName?: string; device?: string; error?: string } | null>(null);
  const [vsVoices, setVsVoices] = useState<{ id: string; name: string; type: string }[]>([]);
  const [vsVoice, setVsVoice] = useState(asset.voice?.vsVoice || "default");
  const [viewsBusy, setViewsBusy] = useState(false);
  const [viewsStep, setViewsStep] = useState("");

  const wfKey = "charcard-fourref";
  const [stateJson, setStateJson] = useState("");
  const [sheetViews, setSheetViews] = useState<"four" | "five" | "six">("four");
  const [cardLayout, setCardLayout] = useState<"three" | "four">("three");
  const [threeSize, setThreeSize] = useState(0);
  const [cardSize, setCardSize] = useState({ width: 2048, height: 2880 });
  const [sheet, setSheet] = useState<{ views: string[]; prompt: string } | null>(null);
  const [showSheet, setShowSheet] = useState(false);
  const [label, setLabel] = useState("造型室出图");
  const [genBusy, setGenBusy] = useState(false);
  // 参考图生图：垫一张图 + 一句要求，出成新变体（不给图就用当前选中的变体）
  const [i2iPrompt, setI2iPrompt] = useState("");
  const [i2iFile, setI2iFile] = useState<File | null>(null);
  const [i2iPreview, setI2iPreview] = useState("");
  const [i2iBusy, setI2iBusy] = useState(false);
  const i2iInput = useRef<HTMLInputElement | null>(null);
  const pickI2iFile = (file?: File | null) => {
    if (!file) return;
    if (!String(file.type || "").startsWith("image/")) {
      toast("只能传图片（PNG / JPG）");
      return;
    }
    setI2iFile(file);
  };
  useEffect(() => {
    if (!i2iFile) {
      setI2iPreview("");
      return;
    }
    const url = URL.createObjectURL(i2iFile);
    setI2iPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [i2iFile]);

  // 造型提示词永远由「这个角色自己的介绍」现拼，不再沿用工作流里内置的别的人物词
  useEffect(() => {
    if (!asset.id) return;
    let alive = true;
    void api
      .getSheet(project.id, asset.id, sheetViews)
      .then((d) => { if (alive) setSheet({ views: d.views, prompt: d.prompt }); })
      .catch(() => { if (alive) setSheet(null); });
    return () => { alive = false; };
  }, [asset.id, asset.desc, sheetViews, project.id]);

  useEffect(() => {
    setName(asset.name);
    setDesc(asset.desc);
    setType(asset.type);
    setVoice(asset.voice || {});
    setVsVoice(asset.voice?.vsVoice || "default");
  }, [asset.id, asset.name, asset.desc, asset.type, asset.voice]);

  // 换资产时把手填的 state_json 清掉，回到「自动按角色介绍生成」
  useEffect(() => {
    setStateJson("");
  }, [asset.id]);

  // 摸一遍配音引擎：VoiceStudio 服务开着就用它，否则退 CosyVoice，再不行 Spark
  useEffect(() => {
    let alive = true;
    void (async () => {
      const vsRes = await api.voicestudioStatus().catch(() => null);
      if (!alive) return;
      const info = vsRes?.voicestudio || null;
      setVs(info);
      if (info?.ok) {
        setSoundEngine("voicestudio");
        const list = await api.voicestudioVoices().catch(() => null);
        if (alive && list?.ok) setVsVoices(list.voices.filter((v) => v.type === "profile"));
        return;
      }
      const cosyRes = await api.cosyStatus().catch(() => null);
      if (!alive) return;
      setCosy(cosyRes?.voice || null);
      setSoundEngine(cosyRes?.voice?.ok ? "cosy" : "spark");
    })();
    return () => { alive = false; };
  }, []);

  const activeJob = jobs.find(
    (j) => j.assetId === asset.id && j.kind !== "sound" && (j.status === "running" || j.status === "queued")
  );
  const soundJob = jobs.find(
    (j) => j.assetId === asset.id && j.kind === "sound" && (j.status === "running" || j.status === "queued")
  );
  const sounds: AssetSound[] = asset.sounds || [];

  const save = async (patch: Partial<Asset>) => {
    try {
      await api.patchAsset(project.id, asset.id, patch);
      await onRefresh();
      toast("已保存");
    } catch (error) {
      toastError(error);
    }
  };

  // 造型室只出角色卡（三视图 / 四视图），没别的模板可选
  const isCard: boolean = false;
  const fourOnly: boolean = true;

  const cardSheet = async () => {
    setViewsBusy(true);
    setViewsStep("排队…");
    try {
      const form = new FormData();
      if (activeVariant) form.append("variantId", activeVariant);
      form.append("layout", cardLayout);
      if (cardLayout === "three") {
        const s = THREE_VIEW_SIZES[threeSize];
        form.append("width", String(s.width));
        form.append("height", String(s.height));
      }
      const tick = window.setInterval(() => {
        setViewsStep((prev) => (prev === "出图中…" ? "还在采样…" : "出图中…"));
      }, 40000);
      const result = await api.cardViews(project.id, asset.id, form);
      window.clearInterval(tick);
      toast(`${cardLayout === "three" ? "三视图" : "四视图"}出完了（${result.seconds} 秒），已存成新变体`);
      await onRefresh();
    } catch (error) {
      toastError(error);
    } finally {
      setViewsBusy(false);
      setViewsStep("");
    }
  };

  const generate = async () => {
    setGenBusy(true);
    try {
      const form = new FormData();
      form.append("workflowKey", wfKey);
      form.append("label", label);
      if (stateJson.trim()) form.append("stateJson", stateJson);
      if (!stateJson.trim()) form.append("views", sheetViews);
      if (isCard) {
        form.append("cardWidth", String(cardSize.width));
        form.append("cardHeight", String(cardSize.height));
      }
      if (activeVariant) form.append("imageVariantId", activeVariant);
      await api.generatePortrait(project.id, asset.id, form);
      toast("已排进队列，出图后自动出现在变体里");
    } catch (error) {
      toastError(error);
    } finally {
      setGenBusy(false);
    }
  };

  // 参考图生图：给了图就用这张当 <Picture 1>，没给就用当前选中的变体当底图
  const runImg2img = async () => {
    const prompt = i2iPrompt.trim();
    if (!prompt) {
      toast("先写一句要把这张图改成什么样");
      return;
    }
    setI2iBusy(true);
    try {
      if (i2iFile) {
        const form = new FormData();
        form.append("image", i2iFile);
        form.append("prompt", prompt);
        if (activeVariant) form.append("variantId", activeVariant);
        const out = await api.img2imgUpload(project.id, asset.id, form);
        toast(`参考图生图完成（${out.seconds} 秒），已存成新变体`);
      } else {
        const out = await api.img2img(project.id, asset.id, { prompt, variantId: activeVariant || undefined });
        toast(`参考图生图完成（${out.seconds} 秒），已存成新变体`);
      }
      setI2iPrompt("");
      setI2iFile(null);
      await onRefresh();
    } catch (error) {
      toastError(error);
    } finally {
      setI2iBusy(false);
    }
  };

  // 出图性别：独立于配音性别，选了就写进提示词当硬约束
  const saveSex = async (sex: "male" | "female" | "") => {
    try {
      await api.patchAsset(project.id, asset.id, { sex });
      await onRefresh();
    } catch (error) {
      toastError(error);
    }
  };

  const saveVoice = async (patch: AssetVoice) => {    const next = { ...voice, ...patch };
    setVoice(next);
    try {
      await api.patchAsset(project.id, asset.id, { voice: next });
      await onRefresh();
    } catch (error) {
      toastError(error);
    }
  };

  const extractVoice = () => {
    const hit = String(desc || "").match(/音色[：:]\s*([^\n]+)/);
    const line = hit ? hit[1].trim() : "";
    if (!line) {
      toast("一致性描述里没找到「音色：」这一行");
      return;
    }
    void saveVoice({ ...guessVoice(line), desc: line });
    toast("已提取音色，档位可手改");
  };

  const generateSound = async () => {
    const text = sampleText.trim();
    if (!text) return;
    setSoundBusy(true);
    try {
      const result = await api.generateSound(project.id, asset.id, {
        text,
        label: text.slice(0, 14),
        count: soundCount,
        engine: soundEngine,
        voice: soundEngine === "voicestudio" ? vsVoice : undefined
      });
      await onRefresh();
      const via = result.engine === "voicestudio" ? "VoiceStudio" : result.engine === "cosy" ? "CosyVoice" : "SparkTTS";
      const cloned = result.sounds.some((s) => s.cloned);
      toast(
        `${via} 合成了 ${result.sounds.length} 段试音${cloned ? "（已按参考音克隆音色）" : ""}，听一遍挑最喜欢的点「设为参考音」`
      );
    } catch (error) {
      toastError(error);
    } finally {
      setSoundBusy(false);
    }
  };

  const setReference = async (sid: string) => {
    try {
      const out = await api.setVoiceReference(project.id, asset.id, sid);
      if (out.asset?.voice) setVoice(out.asset.voice);
      await onRefresh();
      toast("已设为参考音色，之后出片会按这段的音色配音");
    } catch (error) {
      toastError(error);
    }
  };

  const clearReference = async (sid: string) => {
    try {
      const out = await api.clearVoiceReference(project.id, asset.id, sid);
      if (out.asset?.voice) setVoice(out.asset.voice);
      await onRefresh();
      toast("已取消参考音色，回到只用文字描述");
    } catch (error) {
      toastError(error);
    }
  };

  /* 上传一段自己的录音当参考音色：存进资产，出片时直接克隆 */
  const uploadVoice = async (file: File) => {
    if (!file) return;
    setVoiceBusy(true);
    try {
      const form = new FormData();
      form.append("file", file);
      const out = await api.uploadVoice(project.id, asset.id, form);
      if (out.asset?.voice) setVoice(out.asset.voice);
      await onRefresh();
      const seconds = out.seconds ? `${out.seconds.toFixed(1)} 秒` : "";
      toast(seconds ? `已上传（${seconds}），已经设为参考音色` : "已上传，已经设为参考音色");
    } catch (error) {
      toastError(error);
    } finally {
      setVoiceBusy(false);
    }
  };

  return (
    <div className="inspector scroll">
      <div className="pane-head">
        <h3>资产详情</h3>
        <div className="spacer" />
        <button
          className="btn danger sm"
          onClick={async () => {
            if (!window.confirm(`删除资产「${asset.name}」及其所有图？`)) return;
            try {
              await api.deleteAsset(project.id, asset.id);
              onDeleted();
            } catch (error) {
              toastError(error);
            }
          }}
        >
          <IconTrash size={13} />
        </button>
      </div>

      <div className="insp-section" style={{ display: "grid", gap: 10 }}>
        <div className="field">
          <label>名称（提示词里 @ 的就是它）</label>
          <input
            className="input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => name !== asset.name && void save({ name })}
          />
        </div>
        <div className="field">
          <label>类型</label>
          <div className="row">
            {Object.entries(TYPE_LABEL).map(([k, v]) => (
              <button
                key={k}
                className={`btn sm${type === k ? " primary" : ""}`}
                onClick={() => {
                  setType(k);
                  void save({ type: k });
                }}
              >
                {v}
              </button>
            ))}
          </div>
        </div>
        <div className="field">
          <label>一致性描述（投递时 @名称 会展开成这段）</label>
          <textarea
            className="textarea"
            rows={5}
            value={desc}
            placeholder="例如：三十岁男性，刀疤在左眉，深灰棉袍，束发，面朝光侧。"
            onChange={(e) => setDesc(e.target.value)}
            onBlur={() => desc !== asset.desc && void save({ desc })}
          />
        </div>
      </div>

      <div className="insp-section" style={{ display: "grid", gap: 10 }}>
        <div className="row">
          <IconSpark size={14} />
          <strong style={{ fontSize: 12.5 }}>角色造型室</strong>
          {activeJob && <span className="tag accent">{activeJob.status === "running" ? "生成中" : "排队中"}</span>}
        </div>
        <div className="field">
          <label>出角色卡（用原图 · 三视图是 tela 同款方案）</label>
          <div className="row" style={{ marginBottom: 6 }}>
            {([["three", "三视图 · tela 同款（横排：正/背去头身体 + 脸特写）"], ["four", "四视图（2×2：正脸/后脑/去头正背）"]] as const).map(([key, text]) => (
              <button
                key={key}
                className={"btn sm " + (cardLayout === key ? "primary" : "ghost")}
                disabled={viewsBusy}
                onClick={() => setCardLayout(key)}
              >
                {text}
              </button>
            ))}
          </div>
          {cardLayout === "three" && (
            <div className="row" style={{ marginBottom: 6 }}>
              {THREE_VIEW_SIZES.map((s, i) => (
                <button
                  key={s.width}
                  className={"btn ghost sm" + (threeSize === i ? " on" : "")}
                  disabled={viewsBusy}
                  onClick={() => setThreeSize(i)}
                >
                  {s.label}
                </button>
              ))}
            </div>
          )}
          <div style={{ fontSize: 11.5, color: "var(--dim)", lineHeight: 1.7, marginBottom: 6 }}>
            {cardLayout === "three"
              ? "走 tela 的 H3 Image（主引擎，3072×2048 约 28 秒）。拿左中栏选中的那张图当 <Picture 1>，出一张横排三联：正面去头身体 / 180° 背面去头身体 / 正面脸特写（左右两格没头，只定比例和衣服）。三格等宽、同一套服装与光线，一张卡就能当整部片 Ref2VA 的人物参考；默认 3072×2048（约 28 秒），想要更细可以往上调档，但 4608×3072 时右格容易铺不满。"
              : `拿左中栏选中的那张图当 <Picture 1>，出一张 2×2 角色卡：左上正脸头肩、右上后脑头肩、左下无头身体正面、右下无头身体背面（下排故意不画头，用来定身长比例）；约 1–3 分钟。走 tela 的 H3 Image。`}
          </div>
          <div className="row">
            <button className="btn primary" disabled={viewsBusy || !asset.variants.length} onClick={() => void cardSheet()}>
              {viewsBusy ? "出图中…" : cardLayout === "three" ? "用原图出三视图（tela 同款）" : "用原图出四视图"}
            </button>
            {viewsBusy && <span className="tag accent">{viewsStep}</span>}
          </div>
        </div>
        <div className="field">
          <label>参考图（用当前选中的变体）</label>
          <div className="first-frame">
            {(() => {
              const v = asset.variants.find((x) => x.id === (activeVariant || asset.cover));
              return v?.url ? <img src={v.url} alt="" /> : <div className="ff-empty">未选</div>;
            })()}
            <span style={{ fontSize: 11.5, color: "var(--faint)" }}>
              左中栏点哪张，就用哪张当造型参考。
            </span>
          </div>
        </div>
        {!isCard && !fourOnly && (
          <>
        <div className="field">
          <label>出图张数</label>
          <div className="row">
            {([["four", "四视图（大头正/背 + 去头全身正/背）"], ["five", "五视图"], ["six", "六视图"]] as const).map(([key, text]) => (
              <button
                key={key}
                className={"btn sm " + (sheetViews === key ? "primary" : "ghost")}
                disabled={!!stateJson.trim()}
                title={stateJson.trim() ? "已经手填了 state_json，以手填的为准" : ""}
                onClick={() => setSheetViews(key)}
              >
                {text}
              </button>
            ))}
          </div>
        </div>
        <div className="field">
          <label>造型提示词（样貌只认参考图）</label>
          <div style={{ fontSize: 11.5, color: "var(--dim)", lineHeight: 1.7 }}>
            身份与样貌只认参考图（&lt;Picture 1&gt;）：角色介绍不再写进提示词，免得模型照着文字重画一张脸。
            四视图取景：头部正面大头照 / 头部背面 / 去头全身正面 / 去头全身背面。
          </div>
          <div className="row">
            <button className="btn ghost sm" onClick={() => setShowSheet((v) => !v)}>
              {showSheet ? "收起提示词" : "看这次送的提示词"}
            </button>
            <span className="mono" style={{ fontSize: 10.5, color: "var(--faint)" }}>
              {(sheet?.views || []).join(" / ")}
            </span>
          </div>
          {showSheet && (
            <textarea className="textarea mono" rows={8} style={{ fontSize: 11 }} readOnly value={sheet?.prompt || ""} />
          )}
        </div>
        <div className="field">
          <label>高级：手填 state_json（留空 = 自动生成）</label>
          <textarea
            className="textarea mono"
            rows={4}
            style={{ fontSize: 11 }}
            value={stateJson}
            placeholder="留空就行。需要精细控制手部/服装/鞋履时再填。"
            onChange={(e) => setStateJson(e.target.value)}
          />
        </div>
          </>
        )}
        {isCard && (
          <>
            <div className="field">
              <label>角色卡（MiniMax H3 Image · 四格双帧 · 去头身体）</label>
              <div style={{ fontSize: 11.5, color: "var(--dim)", lineHeight: 1.7 }}>
                标题 = {asset.name}；外貌锁定 / 服装锁定 = 这个角色的一致性描述；四格拍法（正面头肩 / 90° 侧头肩 / 正面去头身体 / 90° 侧去头身体）沿用模板。
                <br />
                这张不读参考图，所以描述要写全：年龄、发型、脸型、身材、服装、配饰。
              </div>
            </div>
            <div className="field">
              <label>卡面尺寸</label>
              <div className="row">
                <input
                  className="input mono"
                  style={{ width: 96 }}
                  value={cardSize.width}
                  onChange={(e) => setCardSize((s) => ({ ...s, width: Math.max(512, Math.min(4096, Number(e.target.value.replace(/[^0-9]/g, "")) || 0)) }))}
                />
                <span style={{ color: "var(--faint)" }}>×</span>
                <input
                  className="input mono"
                  style={{ width: 96 }}
                  value={cardSize.height}
                  onChange={(e) => setCardSize((s) => ({ ...s, height: Math.max(512, Math.min(4096, Number(e.target.value.replace(/[^0-9]/g, "")) || 0)) }))}
                />
                {([[2048, 2880], [1536, 2160], [1024, 1440]] as const).map(([w, h]) => (
                  <button key={w} className="btn ghost sm" onClick={() => setCardSize({ width: w, height: h })}>
                    {w}×{h}
                  </button>
                ))}
              </div>
            </div>
          </>
        )}
        <div className="row">
          {!fourOnly && (
            <input className="input" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="变体标签" />
          )}
          {!fourOnly && (
            <button className="btn primary" disabled={genBusy || !!activeJob} onClick={() => void generate()}>
              {genBusy ? "提交中…" : "生成"}
            </button>
          )}
        </div>
        {type === "character" && (
          <div className="field">
            <label>出图性别（只管画面，不管配音）</label>
            <div className="row">
              <select
                className="select"
                style={{ width: 120 }}
                value={asset.sex || ""}
                onChange={(e) => void saveSex((e.target.value || "") as "male" | "female" | "")}
              >
                <option value="">按描述来</option>
                <option value="male">男</option>
                <option value="female">女</option>
              </select>
              <span style={{ fontSize: 11, color: "var(--faint)" }}>
                选了就写进提示词做硬约束，压过描述里残留的另一种性别
              </span>
            </div>
          </div>
        )}
        <div style={{ fontSize: 11, color: "var(--faint)", lineHeight: 1.6 }}>
          出图会存成这个资产的新变体，不会覆盖母版。
        </div>
      </div>

      {/* 参考图生图：垫图 + 一句要求 -> 新变体（素材里直接出图，不用去造型室来回切） */}
      <div className="insp-section" style={{ display: "grid", gap: 10 }}>
        <div className="row">
          <strong style={{ fontSize: 12.5 }}>参考图生图</strong>
          <div className="spacer" />
          <span className="tag">{i2iFile ? i2iFile.name : activeVariant ? "底图：当前选中的变体" : "底图：封面图"}</span>
        </div>
        <div className="field">
          <label>参考图（可选：点一下选图，或把图拖进来、Ctrl+V 粘贴。不给就用上面那张底图）</label>
          <div
            role="button"
            tabIndex={0}
            onClick={() => i2iInput.current?.click()}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                i2iInput.current?.click();
              }
            }}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              pickI2iFile(e.dataTransfer.files?.[0]);
            }}
            onPaste={(e) => {
              const file = Array.from(e.clipboardData?.files || [])[0];
              if (file) pickI2iFile(file);
            }}
            style={{
              border: "1px dashed var(--line)",
              borderRadius: 10,
              padding: 10,
              display: "grid",
              gap: 8,
              cursor: "pointer",
              justifyItems: "center",
              textAlign: "center"
            }}
          >
            <input
              ref={i2iInput}
              type="file"
              accept="image/*"
              style={{ display: "none" }}
              onChange={(e) => pickI2iFile(e.target.files?.[0])}
            />
            {i2iPreview ? (
              <img src={i2iPreview} alt="参考图" style={{ maxWidth: "100%", maxHeight: 200, borderRadius: 8 }} />
            ) : (
              <span style={{ fontSize: 11.5, color: "var(--dim)", lineHeight: 1.8 }}>
                点这里选一张图，或把图片拖进来 / Ctrl+V 粘贴
                <br />
                （PNG、JPG 都行）
              </span>
            )}
            {i2iFile && (
              <span style={{ fontSize: 11, color: "var(--faint)" }}>
                {i2iFile.name} · {Math.round(i2iFile.size / 1024)} KB
              </span>
            )}
          </div>
          {i2iFile && (
            <div className="row">
              <button
                className="btn ghost sm"
                onClick={(e) => {
                  e.stopPropagation();
                  setI2iFile(null);
                }}
              >
                清掉参考图
              </button>
            </div>
          )}
        </div>
        <div className="field">
          <label>要改成什么样（写画法：姿势 / 服装 / 光线 / 景别）</label>
          <textarea
            className="textarea"
            rows={4}
            value={i2iPrompt}
            placeholder="例如：换成正面半身，浅灰无缝背景，右后侧边缘光，写实电影感，保留脸和纹身"
            onChange={(e) => setI2iPrompt(e.target.value)}
          />
        </div>
        <div className="row">
          <button className="btn primary" disabled={i2iBusy || !i2iPrompt.trim()} onClick={() => void runImg2img()}>
            {i2iBusy ? "出图中…" : "按参考图出图"}
          </button>
          <span style={{ fontSize: 11, color: "var(--faint)" }}>结果进变体，不覆盖母版</span>
        </div>
      </div>

      {type === "character" && (
        <div className="insp-section" style={{ display: "grid", gap: 10 }}>
          <div className="row">
            <strong style={{ fontSize: 12.5 }}>音色</strong>
            <div className="spacer" />
            <button className="btn ghost sm" onClick={extractVoice}>
              从描述里提取
            </button>
          </div>
          <div className="field">
            <label>音色描述（出片时写进 H3 的 voice_state）</label>
            <textarea
              className="textarea"
              rows={3}
              value={voice.desc || ""}
              placeholder="例如：女、低沉清冷、青年偏熟、语速偏快而稳、克制中偶有波动"
              onChange={(e) => setVoice({ ...voice, desc: e.target.value })}
              onBlur={() => voice.desc !== (asset.voice?.desc || "") && void saveVoice({ desc: voice.desc })}
            />
          </div>
          <div className="voice-grid">
            <div className="field">
              <label>性别（只管配音）</label>
              <select
                className="select"
                value={voice.gender || "female"}
                onChange={(e) => void saveVoice({ gender: e.target.value as AssetVoice["gender"] })}
              >
                <option value="female">女</option>
                <option value="male">男</option>
              </select>
            </div>
            <div className="field">
              <label>年龄</label>
              <select
                className="select"
                value={voice.age || "adult"}
                onChange={(e) => void saveVoice({ age: e.target.value as AssetVoice["age"] })}
              >
                {VOICE_AGES.map((a) => (
                  <option key={a.value} value={a.value}>
                    {a.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>音高</label>
              <select
                className="select"
                value={voice.pitch || "medium"}
                onChange={(e) => void saveVoice({ pitch: e.target.value as AssetVoice["pitch"] })}
              >
                {VOICE_PITCHES.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>语速</label>
              <select
                className="select"
                value={voice.pace || "natural"}
                onChange={(e) => void saveVoice({ pace: e.target.value as AssetVoice["pace"] })}
              >
                {VOICE_PACES.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="row" style={{ marginTop: 2 }}>
            <strong style={{ fontSize: 12.5 }}>声音素材库</strong>
            {soundJob && <span className="tag accent">{soundJob.status === "running" ? "生成中" : "排队中"}</span>}
            <div className="spacer" />
            <span className="label">{sounds.length} 条</span>
          </div>
          <div className="row" style={{ flexWrap: "wrap", rowGap: 6 }}>
            <input
              className="input"
              style={{ flex: "1 1 150px", minWidth: 130 }}
              value={sampleText}
              placeholder="输入一句台词做样音"
              onChange={(e) => setSampleText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void generateSound();
              }}
            />
            <select
              className="select"
              style={{ flex: "1 1 110px", minWidth: 90 }}
              title={
                vs?.ok
                  ? `VoiceStudio 服务 ${vs.baseUrl}｜引擎 ${vs.engineName || vs.engine || ""}｜${vs.device || ""}`
                  : `VoiceStudio 服务没连上（${vs?.baseUrl || "127.0.0.1:3900"}）`
              }
              value={soundEngine}
              onChange={(e) => setSoundEngine(e.target.value as "voicestudio" | "cosy" | "spark")}
            >
              <option value="voicestudio">VoiceStudio 服务{vs && !vs.ok ? "（未连上）" : ""}</option>
              <option value="cosy" disabled={cosy ? !cosy.ok : false}>
                CosyVoice{cosy && !cosy.ok ? "（不可用）" : ""}
              </option>
              <option value="spark">SparkTTS</option>
            </select>
            {soundEngine === "voicestudio" && (
              <select
                className="select"
                style={{ flex: "1 1 110px", minWidth: 90 }}
                title="VoiceStudio 里建好的音色档案；选「引擎默认音」就用它当前的默认嗓音"
                value={vsVoice}
                onChange={(e) => setVsVoice(e.target.value)}
              >
                <option value="default">引擎默认音</option>
                {vsVoices.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
            )}
            <select
              className="select"
              style={{ flex: "0 0 auto", width: 96 }}
              value={soundCount}
              onChange={(e) => setSoundCount(Number(e.target.value))}
            >
              {[1, 2, 3, 4].map((n) => (
                <option key={n} value={n}>
                  生成 {n} 段
                </option>
              ))}
            </select>
            <button className="btn primary" disabled={!sampleText.trim() || soundBusy || !!soundJob} onClick={() => void generateSound()}>
              {soundBusy ? "合成中…" : "生成"}
            </button>
          </div>
          <div style={{ fontSize: 11, color: "var(--faint)", lineHeight: 1.6 }}>
            {soundEngine === "voicestudio" ? (
              <>
                直接调 VoiceStudio 服务（{vs?.baseUrl || "127.0.0.1:3900"
                }{vs?.engine ? `，引擎 ${vs.engineName || vs.engine}` : ""}）：音色用 VoiceStudio
                里建的档案，语速跟上面的档位走；一次可出 1–4 段。VoiceStudio 关掉就连不上，记得让它开着。
              </>
            ) : soundEngine === "cosy" ? (
              <>
                CosyVoice3-0.5B（跑 {cosy?.device || "cpu"}）：按音色描述转成指令，一次可出 1–4
                段（每段换种子）；没设参考音时按上面的性别 / 年龄 / 音高先造一段底声再克隆（男声不会跑成女声），
                设了参考音就直接垫那段 wav。
              </>
            ) : (
              <>
                SparkTTS：按上面四个档位合成；一次可出 1–4 段（每段换种子）。听完挑一段点「设为参考音」，
                之后出片就拿那段音频当音色引用。
              </>
            )}
          </div>
          <div className="row">
            <button className="btn ghost sm" disabled={voiceBusy} onClick={() => voiceInput.current?.click()}>
              <IconUpload size={12} /> {voiceBusy ? "上传中…" : "上传声音"}
            </button>
            <span style={{ fontSize: 11, color: "var(--faint)", lineHeight: 1.5 }}>
              自己的录音（mp3 / wav / flac / m4a，3–30 秒最稳），传完直接当参考音色
            </span>
            <input
              ref={voiceInput}
              type="file"
              accept="audio/*,.mp3,.wav,.flac,.m4a,.aac,.ogg,.opus"
              style={{ display: "none" }}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void uploadVoice(file);
              }}
            />
          </div>
          {sounds.map((s) => (
            <div key={s.id} className="sound-row">
              <div className="sound-meta">
                <span className="nm" title={s.text || s.label}>
                  {s.label || "试音"}
                </span>
                {s.source === "upload" && <span className="tag">上传</span>}
                {s.engine === "voicestudio" && (
                  <span className="tag accent" title={`VoiceStudio 音色：${s.vsVoice || "default"}`}>
                    VoiceStudio{s.vsVoice && s.vsVoice !== "default" ? ` · ${s.vsVoice}` : ""}
                  </span>
                )}
                {s.engine === "cosy" || s.source === "cosyvoice3" ? <span className="tag accent">CosyVoice</span> : null}
                {s.refSource === "reference" && <span className="tag ok" title="用角色自己的参考音克隆">克隆</span>}
                {s.refSource === "base" && <span className="tag" title={`按档位造的底声：${s.baseVoice || ""}`}>底声</span>}
                {s.refSource === "default-clip" && <span className="tag" title="Spark 缺失，退回权重自带提示音">示例音</span>}
                {s.seconds ? <span className="tag">{s.seconds.toFixed(1)}s</span> : null}
                <span className="mono">
                  {new Date(s.createdAt).toLocaleString("zh-CN", { hour12: false })}
                </span>
              </div>
              <audio controls preload="auto" src={s.url} />
              {voice.referenceSoundId === s.id ? (
                <>
                  <span className="tag ok" title="出片就用这一段做音色克隆">
                    ★ 参考音
                  </span>
                  <button className="btn sm" title="不再用这段做参考音（回到文字描述）" onClick={() => void clearReference(s.id)}>
                    取消
                  </button>
                </>
              ) : (
                <button className="btn sm" title="用这段当这个角色的音色参考" onClick={() => void setReference(s.id)}>
                  设为参考音
                </button>
              )}
              <button
                className="btn danger sm"
                title="删掉这条"
                onClick={async () => {
                  if (!window.confirm("删掉这条声音？")) return;
                  try {
                    await api.deleteSound(project.id, asset.id, s.id);
                    await onRefresh();
                  } catch (error) {
                    toastError(error);
                  }
                }}
              >
                <IconTrash size={12} />
              </button>
            </div>
          ))}
        </div>
      )}


      <div className="insp-section" style={{ display: "grid", gap: 6 }}>
        <div className="row">
          <span className="label">变体清单</span>
          <div className="spacer" />
          <button className="btn ghost sm" onClick={() => void onRefresh()}>
            <IconRefresh size={12} /> 刷新
          </button>
        </div>
        {asset.variants.map((v) => (
          <div
            key={v.id}
            className="row"
            style={{ fontSize: 11.5, color: "var(--dim)" }}
            onContextMenu={(e) => {
              e.preventDefault();
              onCoverMenu(e.clientX, e.clientY, v.id);
            }}
          >
            <span style={{ width: 6, height: 6, borderRadius: 3, background: v.source === "comfy" || v.source === "tela" ? "var(--accent)" : "#3a3f49" }} />
            <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={v.label}>
              {v.label || "变体"}
              {v.id === asset.cover ? " · 封面" : ""}
            </span>
            <span className="spacer" />
            <span className="mono" style={{ color: "var(--faint)" }}>
              {v.source}
            </span>
            {v.id !== asset.cover ? (
              <button
                className="btn ghost sm"
                title="设为默认封面（参考图、列表缩略图都用这张）"
                onClick={async () => {
                  try {
                    await api.setCover(project.id, asset.id, v.id);
                    await onRefresh();
                    toast("已设为默认封面");
                  } catch (error) {
                    toastError(error);
                  }
                }}
              >
                设为封面
              </button>
            ) : null}
            <button
              className="btn ghost sm"
              title="预览这张"
              onClick={() => onPickVariant(v.id)}
            >
              看
            </button>
            <button
              className="btn danger sm"
              title="删除这个变体（文件一起删）"
              onClick={async () => {
                if (!window.confirm(`删掉变体「${v.label || "变体"}」？文件也一起删。`)) return;
                try {
                  await api.deleteVariant(project.id, asset.id, v.id);
                  if (activeVariant === v.id) onPickVariant("");
                  await onRefresh();
                  toast("已删除");
                } catch (error) {
                  toastError(error);
                }
              }}
            >
              <IconTrash size={12} />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
