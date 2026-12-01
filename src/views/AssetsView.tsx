import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { CastPhotoDialog } from "./CastPhotoDialog";
import { toast, toastError } from "../toast";
import type { Asset, AssetSound, AssetVoice, Job, Project, Variant, WorkflowInfo } from "../types";
import { IconPlus, IconSpark, IconTrash, IconUpload, IconRefresh } from "../icons";

const TYPE_LABEL: Record<string, string> = { character: "角色", scene: "场景", prop: "道具" };
const TYPES = ["all", "character", "scene", "prop"] as const;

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
function AssetStage({ asset, variantId }: { asset: Asset; variantId: string }) {
  const v = asset.variants.find((x) => x.id === variantId) || coverOf(asset);
  if (!v) return null;
  const isVideo = /\.(mp4|webm)$/i.test(v.file || "");
  return (
    <div className="asset-stage">
      {isVideo ? (
        <video src={v.url} muted loop autoPlay playsInline />
      ) : (
        <img src={v.url} alt={v.label} />
      )}
      <div className="stage-cap">
        <span>{v.label || "变体"}</span>
        <div className="spacer" />
        {v.id === asset.cover && <span className="tag accent">封面</span>}
      </div>
    </div>
  );
}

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
  jobs
}: {
  project: Project;
  setProject: (p: Project) => void;
  jobs: Job[];
}) {
  const [filter, setFilter] = useState<(typeof TYPES)[number]>("all");
  const [activeId, setActiveId] = useState<string>(project.assets[0]?.id || "");
  const [activeVariant, setActiveVariant] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [castOpen, setCastOpen] = useState(false);
  const newFileRef = useRef<HTMLInputElement>(null);
  const variantFileRef = useRef<HTMLInputElement>(null);

  const assets = useMemo(
    () => project.assets.filter((a) => filter === "all" || a.type === filter),
    [project.assets, filter]
  );
  const active = project.assets.find((a) => a.id === activeId) || assets[0] || null;

  useEffect(() => {
    if (!project.assets.some((a) => a.id === activeId)) setActiveId(project.assets[0]?.id || "");
  }, [project.assets, activeId]);

  useEffect(() => {
    setActiveVariant(active ? coverOf(active)?.id || "" : "");
  }, [active?.id]);

  const refresh = async () => {
    const data = await api.getProject(project.id);
    setProject(data.project);
    return data.project;
  };

  const createAsset = async (file: File) => {
    setBusy(true);
    try {
      const form = new FormData();
      const base = file.name.replace(/\.[a-z0-9]+$/i, "");
      form.append("type", filter === "all" ? "character" : filter);
      form.append("name", base.slice(0, 24) || "新资产");
      form.append("desc", "");
      form.append("file", file);
      const data = await api.addAsset(project.id, form);
      const next = await refresh();
      setActiveId(data.asset.id);
      void next;
      toast(`已建资产「${data.asset.name}」`);
    } catch (error) {
      toastError(error);
    } finally {
      setBusy(false);
    }
  };

  const uploadVariant = async (file: File) => {
    if (!active) return;
    setBusy(true);
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("label", "豆包导入");
      await api.addVariant(project.id, active.id, form);
      await refresh();
      toast("已加入变体");
    } catch (error) {
      toastError(error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="assets-layout">
      <div className="col">
        <div className="side-head">
          <div className="side-title">资产库</div>
        </div>
        <div className="filter-row">
          {TYPES.map((t) => (
            <button key={t} className={`seg${filter === t ? " on" : ""}`} onClick={() => setFilter(t)}>
              {t === "all" ? "全部" : TYPE_LABEL[t]}
            </button>
          ))}
        </div>
        <div className="pane-body">
          {assets.map((asset) => {
            const cover = coverOf(asset);
            return (
              <div
                key={asset.id}
                className={`asset-item${asset.id === active?.id ? " active" : ""}`}
                onClick={() => setActiveId(asset.id)}
              >
                {cover?.url ? <img src={cover.url} alt="" /> : <div className="ph">无图</div>}
                <div style={{ minWidth: 0 }}>
                  <div className="nm">{asset.name}</div>
                  <div className="ty">
                    {TYPE_LABEL[asset.type] || asset.type} · {asset.variants.length} 图
                  </div>
                </div>
              </div>
            );
          })}
          {!assets.length && (
            <div style={{ padding: "18px 14px", color: "var(--faint)", fontSize: 12 }}>
              这里还没有资产。把豆包出的角色/场景图拖进来，或者点下面的按钮。
            </div>
          )}
        </div>
        <div style={{ padding: 10, borderTop: "1px solid var(--line-soft)" }}>
          <button className="btn" style={{ width: "100%" }} disabled={busy} onClick={() => newFileRef.current?.click()}>
            <IconPlus size={14} /> 导入资产图
          </button>
          <input
            ref={newFileRef}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void createAsset(f);
              e.target.value = "";
            }}
          />
          <button className="btn" style={{ width: "100%", marginTop: 8 }} disabled={busy} onClick={() => setCastOpen(true)}>
            <IconSpark size={14} /> 从照片建角色
          </button>
        </div>
      </div>

      <div className="col">
        <div className="pane-head">
          <h3>{active ? active.name : "资产"}</h3>
          {active && <span className="tag">{TYPE_LABEL[active.type] || active.type}</span>}
          <div className="spacer" />
          <button className="btn sm" disabled={!active || busy} onClick={() => variantFileRef.current?.click()}>
            <IconUpload size={13} /> 加一张变体
          </button>
          <input
            ref={variantFileRef}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void uploadVariant(f);
              e.target.value = "";
            }}
          />
        </div>
        <div
          className="pane-body"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const f = e.dataTransfer.files?.[0];
            if (f) void (active ? uploadVariant(f) : createAsset(f));
          }}
        >
          {!active && (
            <div className="empty">
              <strong>还没有选中资产</strong>
              <span>左边先导入一张角色或场景图</span>
            </div>
          )}
          {active && (
            <div className="asset-body">
              <AssetStage asset={active} variantId={activeVariant} />
              <div className="variants">
              {active.variants.map((v) => {
                const isVideo = /\.(mp4|webm)$/i.test(v.file || "");
                return (
                  <div
                    key={v.id}
                    className={`vcard${v.id === active.cover ? " is-cover" : ""}`}
                    onClick={() => setActiveVariant(v.id)}
                  >
                    {v.id === active.cover && <span className="badge">封面</span>}
                    <div className="imgbox">
                      {isVideo ? (
                        <video src={v.url} muted loop playsInline />
                      ) : (
                        <img src={v.url} alt={v.label} loading="lazy" />
                      )}
                    </div>
                    <div className="cap">
                      <span title={v.label}>{v.label || "变体"}</span>
                      <div className="spacer" />
                      {v.id !== active.cover && (
                        <button
                          className="btn ghost sm"
                          title="设为封面"
                          onClick={async (e) => {
                            e.stopPropagation();
                            try {
                              await api.setCover(project.id, active.id, v.id);
                              await refresh();
                            } catch (error) {
                              toastError(error);
                            }
                          }}
                        >
                          ★
                        </button>
                      )}
                      <button
                        className="btn danger sm"
                        title="删除这张"
                        onClick={async (e) => {
                          e.stopPropagation();
                          if (!window.confirm("删掉这张图？")) return;
                          try {
                            await api.deleteVariant(project.id, active.id, v.id);
                            await refresh();
                          } catch (error) {
                            toastError(error);
                          }
                        }}
                      >
                        <IconTrash size={12} />
                      </button>
                    </div>
                  </div>
                );
              })}
                <div className="dropzone" onClick={() => variantFileRef.current?.click()}>
                  <IconUpload size={17} />
                  <span>拖图进来 / 点击上传</span>
                  <span style={{ fontSize: 10.5 }}>豆包出图直接拖</span>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="col">
        {active ? (
          <AssetInspector
            project={project}
            asset={active}
            activeVariant={activeVariant}
            jobs={jobs}
            onRefresh={refresh}
            onPickVariant={setActiveVariant}
            onDeleted={() => {
              setActiveId("");
              void refresh();
            }}
          />
        ) : (
          <div className="empty">
            <strong>右侧是资产详情</strong>
            <span>选中资产后可以改描述、跑造型室</span>
          </div>
        )}
      </div>

      {castOpen && (
        <CastPhotoDialog
          projectId={project.id}
          onClose={() => setCastOpen(false)}
          onSaved={(assetId) => {
            setActiveId(assetId);
            void refresh();
          }}
        />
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
  onDeleted
}: {
  project: Project;
  asset: Asset;
  activeVariant: string;
  jobs: Job[];
  onRefresh: () => Promise<Project>;
  onPickVariant: (id: string) => void;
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
  const [viewsBusy, setViewsBusy] = useState(false);
  const [viewsStep, setViewsStep] = useState("");

  const [workflows, setWorkflows] = useState<WorkflowInfo[]>([]);
  const [wfKey, setWfKey] = useState(project.workflows.portrait || "charcard-fourref");
  const [stateJson, setStateJson] = useState("");
  const [sheetViews, setSheetViews] = useState<"four" | "five" | "six">("four");
  const [cardSize, setCardSize] = useState({ width: 2048, height: 2880 });
  const [sheet, setSheet] = useState<{ views: string[]; prompt: string } | null>(null);
  const [showSheet, setShowSheet] = useState(false);
  const [label, setLabel] = useState("造型室出图");
  const [genBusy, setGenBusy] = useState(false);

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
  }, [asset.id, asset.name, asset.desc, asset.type, asset.voice]);

  useEffect(() => {
    void api.listWorkflows().then((d) => setWorkflows(d.workflows)).catch(() => {});
  }, []);

  // 换资产时把手填的 state_json 清掉，回到「自动按角色介绍生成」
  useEffect(() => {
    setStateJson("");
  }, [asset.id]);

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

  const wfInfo = workflows.find((w) => w.key === wfKey);
  const isCard = Boolean(wfInfo?.card);
  // 四视图角色卡走自己的接口（/fourview），不跑通用「生成」
  const fourOnly = wfKey === "charcard-fourref";
  // 造型室只列造型类工作流，别把分段/超分/试音那些一堆都塞进下拉
  const portraitWorkflows = workflows.filter((w) => w.key === "charcard-fourref" || /charcard|sixview|photoviews/.test(w.key));

  const fourViews = async () => {
    setViewsBusy(true);
    setViewsStep("排队…");
    try {
      const form = new FormData();
      if (activeVariant) form.append("variantId", activeVariant);
      const tick = window.setInterval(() => {
        setViewsStep((prev) => (prev === "生成四格…" ? "还在采样…" : "生成四格…"));
      }, 40000);
      const result = await api.fourView(project.id, asset.id, form);
      window.clearInterval(tick);
      toast(`四视图出完了（${result.seconds} 秒），已存成新变体`);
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

  const saveVoice = async (patch: AssetVoice) => {
    const next = { ...voice, ...patch };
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
      await api.generateSound(project.id, asset.id, { text, label: text.slice(0, 14), count: soundCount });
      toast(`已排进队列，出音后出现在下面的素材库里（${soundCount} 段，种子不同）`);
    } catch (error) {
      toastError(error);
    } finally {
      setSoundBusy(false);
    }
  };

  const setReference = async (sid: string) => {
    try {
      await api.setVoiceReference(project.id, asset.id, sid);
      await onRefresh();
      toast("已设为参考音色，之后出片会按这段的音色配音");
    } catch (error) {
      toastError(error);
    }
  };

  const clearReference = async (sid: string) => {
    try {
      await api.clearVoiceReference(project.id, asset.id, sid);
      await onRefresh();
      toast("已取消参考音色，回到只用文字描述");
    } catch (error) {
      toastError(error);
    }
  };

  /* 上传一段自己的录音当参考音色：存进资产、同时传进 ComfyUI，出片时直接克隆 */
  const uploadVoice = async (file: File) => {
    if (!file) return;
    setVoiceBusy(true);
    try {
      const form = new FormData();
      form.append("file", file);
      const out = await api.uploadVoice(project.id, asset.id, form);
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
    <div className="inspector">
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
              <label>性别</label>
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
          <div className="row">
            <input
              className="input"
              value={sampleText}
              placeholder="输入一句台词做样音"
              onChange={(e) => setSampleText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void generateSound();
              }}
            />
            <select
              className="select"
              style={{ width: 96, flex: "0 0 auto" }}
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
              {soundBusy ? "提交中…" : "生成"}
            </button>
          </div>
          <div style={{ fontSize: 11, color: "var(--faint)", lineHeight: 1.6 }}>
            走 SparkTTS，按上面四个档位合成；一次可出 1–4 段（每段换种子），听完挑一段点「设为参考音」，之后出片 H3
            就照那段克隆音色。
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

      <div className="insp-section" style={{ display: "grid", gap: 10 }}>
        <div className="row">
          <IconSpark size={14} />
          <strong style={{ fontSize: 12.5 }}>角色造型室</strong>
          {activeJob && <span className="tag accent">{activeJob.status === "running" ? "生成中" : "排队中"}</span>}
        </div>
        <div className="field">
          <label>工作流</label>
          <select className="select" value={wfKey} onChange={(e) => setWfKey(e.target.value)}>
            {portraitWorkflows.map((w) => (
              <option key={w.key} value={w.key}>
                {w.name}
                {w.builtin ? "（内置）" : ""}
              </option>
            ))}
            {!portraitWorkflows.length && <option value="charcard-fourref">四视图角色卡（一张图四格）</option>}
          </select>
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
              <label>角色卡（Qwen-Image 2.1 · 四格双帧 · 去头身体）</label>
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
        <div className="field">
          <label>用原图出四视图角色卡（一张图四格）</label>
          <div style={{ fontSize: 11.5, color: "var(--dim)", lineHeight: 1.7 }}>
            拿左中栏选中的那张图当 &lt;Picture 1&gt;，直接出一张 2×2 的角色卡：
            左上正脸头肩、右上后脑头肩、左下无头身体正面、右下无头身体背面（下面两格故意不画头，用来定身长比例）。
            一张图存成一个变体，约 1–3 分钟。
          </div>
          <div className="row">
            <button className="btn" disabled={viewsBusy || !asset.variants.length} onClick={() => void fourViews()}>
              {viewsBusy ? "出图中…" : "用原图出四视图"}
            </button>            {viewsBusy && <span className="tag accent">{viewsStep}</span>}
          </div>
        </div>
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
        <div style={{ fontSize: 11, color: "var(--faint)", lineHeight: 1.6 }}>
          出图会存成这个资产的新变体，不会覆盖母版。
        </div>
      </div>

      <div className="insp-section" style={{ display: "grid", gap: 6 }}>
        <div className="row">
          <span className="label">变体清单</span>
          <div className="spacer" />
          <button className="btn ghost sm" onClick={() => void onRefresh()}>
            <IconRefresh size={12} /> 刷新
          </button>
        </div>
        {asset.variants.map((v) => (
          <div key={v.id} className="row" style={{ fontSize: 11.5, color: "var(--dim)" }}>
            <span style={{ width: 6, height: 6, borderRadius: 3, background: v.source === "comfy" ? "var(--accent)" : "#3a3f49" }} />
            <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={v.label}>
              {v.label || "变体"}
              {v.id === asset.cover ? " · 封面" : ""}
            </span>
            <span className="spacer" />
            <span className="mono" style={{ color: "var(--faint)" }}>
              {v.source}
            </span>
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
