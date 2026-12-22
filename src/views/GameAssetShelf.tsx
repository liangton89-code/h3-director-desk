import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { interactiveGames } from "../api";
import { toast, toastError } from "../toast";
import type { Aspect, GameAsset, GameAssetSuggestion, GameAssetTotals, GameAssetType, InteractiveMediaFile } from "../types";
import "../interactive-hub.css";

const TYPE_LABEL: Record<GameAssetType, string> = { character: "角色", scene: "场景", prop: "道具" };
const TYPE_ORDER: GameAssetType[] = ["character", "scene", "prop"];
const TYPE_ASPECT: Record<GameAssetType, Aspect> = { character: "9:16", scene: "16:9", prop: "1:1" };
const ASPECTS: Aspect[] = ["16:9", "9:16", "1:1", "4:3"];

const EMPTY: GameAssetTotals = {
  total: 0,
  withImage: 0,
  images: 0,
  character: { total: 0, withImage: 0 },
  scene: { total: 0, withImage: 0 },
  prop: { total: 0, withImage: 0 }
};

/**
 * 作品素材库：和短剧资产库一个口径——角色 / 场景 / 道具，一条一份提示词、一张张出图。
 * 作品上下文（资产库页）和编辑器里的「素材库」弹层共用这一份。
 */
export function GameAssetShelf({
  gid,
  aspect,
  onUseAsRef,
  onFilesChanged,
  onPickPrompt
}: {
  gid: string;
  /** 作品画幅：场景图默认跟它走 */
  aspect?: Aspect;
  /** 把某张图塞给当前选中节点当参考图（编辑器里才有） */
  onUseAsRef?: (rel: string) => void;
  onFilesChanged?: (files: InteractiveMediaFile[]) => void;
  /** 把这条素材的提示词填进当前节点的分镜提示词 */
  onPickPrompt?: (prompt: string) => void;
}) {
  const [assets, setAssets] = useState<GameAsset[]>([]);
  const [totals, setTotals] = useState<GameAssetTotals>(EMPTY);
  const [filter, setFilter] = useState<"all" | GameAssetType>("all");
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState("");
  const [drafts, setDrafts] = useState<Record<string, { name: string; prompt: string }>>({});
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [suggestBusy, setSuggestBusy] = useState("");
  const [suggestions, setSuggestions] = useState<GameAssetSuggestion[]>([]);
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [suggestNote, setSuggestNote] = useState("");
  const [newType, setNewType] = useState<GameAssetType>("character");
  const [newName, setNewName] = useState("");
  const fileRefs = useRef<Record<string, HTMLInputElement | null>>({});

  const load = useCallback(async () => {
    try {
      const res = await interactiveGames.assetList(gid);
      setAssets(res.assets);
      setTotals(res.totals);
      setDrafts((prev) => {
        const next = { ...prev };
        for (const asset of res.assets) {
          if (!next[asset.id]) next[asset.id] = { name: asset.name, prompt: asset.prompt };
        }
        return next;
      });
    } catch (error) {
      toastError(error);
    }
  }, [gid]);

  useEffect(() => {
    void load();
  }, [load]);

  const shown = useMemo(
    () => (filter === "all" ? assets : assets.filter((asset) => asset.type === filter)),
    [assets, filter]
  );

  const draftOf = (asset: GameAsset) => drafts[asset.id] || { name: asset.name, prompt: asset.prompt };

  const patchDraft = (id: string, patch: Partial<{ name: string; prompt: string }>) => {
    setDrafts((prev) => {
      const base = prev[id] || { name: "", prompt: "" };
      return { ...prev, [id]: { ...base, ...patch } };
    });
  };

  const saveAsset = async (asset: GameAsset, patch: Record<string, unknown>, quiet = true) => {
    try {
      const res = await interactiveGames.assetUpdate(gid, asset.id, patch as never);
      setAssets(res.assets);
      setTotals(res.totals);
      if (!quiet) toast("素材已保存");
    } catch (error) {
      toastError(error);
    }
  };

  const createAsset = async () => {
    const name = newName.trim();
    if (!name) {
      toastError("先写个名字，比如「林澈」「雨夜工地」「纹身机」");
      return;
    }
    setBusy("create");
    try {
      const res = await interactiveGames.assetCreate(gid, {
        type: newType,
        name,
        prompt: `${name}，${TYPE_LABEL[newType]}参考图。`,
        aspect: TYPE_ASPECT[newType] === "16:9" ? aspect || "16:9" : TYPE_ASPECT[newType]
      });
      setAssets(res.assets);
      setTotals(res.totals);
      setNewName("");
      setMsg(res.created ? `已新建${TYPE_LABEL[newType]}「${name}」` : `「${name}」已经在库里了`);
      toast(res.created ? "已新建素材" : "这条素材已经有了");
    } catch (error) {
      toastError(error);
    } finally {
      setBusy("");
    }
  };

  const genImage = async (asset: GameAsset) => {
    const draft = draftOf(asset);
    const prompt = (draft.prompt || "").trim();
    if (!prompt) {
      toastError("先写提示词：这条素材长什么样");
      return;
    }
    setBusy(`gen:${asset.id}`);
    setMsg(`正在出「${asset.name}」，本机 tela 一张几十秒…`);
    const started = Date.now();
    try {
      const res = await interactiveGames.assetGenerate(gid, asset.id, { prompt, aspect: asset.aspect });
      setAssets(res.assets);
      onFilesChanged?.(res.files || []);
      setMsg(`「${res.asset.name}」出图完成：${res.aspect}，从点下到落盘 ${((Date.now() - started) / 1000).toFixed(1)}s`);
      toast("出图完成");
      await load();
    } catch (error) {
      toastError(error);
      setMsg("");
    } finally {
      setBusy("");
    }
  };

  const genAll = async () => {
    const list = shown.filter((asset) => (draftOf(asset).prompt || "").trim() && !asset.variants.length);
    if (!list.length) {
      toastError("没有待出图的素材（要么都出过了，要么还没写提示词）");
      return;
    }
    setBusy("gen-all");
    let done = 0;
    try {
      for (const asset of list) {
        setMsg(`批量出图：${done + 1}/${list.length}「${asset.name}」…`);
        const res = await interactiveGames.assetGenerate(gid, asset.id, {
          prompt: (draftOf(asset).prompt || "").trim(),
          aspect: asset.aspect
        });
        onFilesChanged?.(res.files || []);
        done += 1;
        await load();
      }
      setMsg(`批量出图完成：${done} 张`);
      toast(`出完 ${done} 张`);
    } catch (error) {
      toastError(error);
      setMsg(`批量出图中断：已经出了 ${done} 张`);
    } finally {
      setBusy("");
    }
  };

  const upload = async (asset: GameAsset, file: File) => {
    setBusy(`up:${asset.id}`);
    try {
      const res = await interactiveGames.assetUpload(gid, asset.id, file);
      setAssets(res.assets);
      onFilesChanged?.(res.files || []);
      toast("已上传进这条素材");
      await load();
    } catch (error) {
      toastError(error);
    } finally {
      setBusy("");
    }
  };

  const remove = async (asset: GameAsset) => {
    if (!window.confirm(`删掉素材「${asset.name}」？它的图也会一起删。`)) return;
    try {
      const res = await interactiveGames.assetRemove(gid, asset.id);
      setAssets(res.assets);
      setTotals(res.totals);
      toast("已删除");
    } catch (error) {
      toastError(error);
    }
  };

  const openSuggest = async (useLlm = true) => {
    setSuggestOpen(true);
    setSuggestBusy("llm");
    setSuggestNote("");
    setSuggestions([]);
    setPicked({});
    try {
      const res = await interactiveGames.assetSuggest(gid, { useLlm });
      setSuggestions(res.assets);
      setSuggestNote(
        `${res.by === "llm" ? "直连模型整理" : "规则抽取"}：角色 ${res.counts.character} · 场景 ${res.counts.scene} · 道具 ${res.counts.prop}，其中 ${res.fresh} 条是新的${res.note ? `（${res.note}）` : ""}`
      );
      const init: Record<string, boolean> = {};
      res.assets.forEach((item, index) => {
        init[`${index}`] = !item.exists;
      });
      setPicked(init);
    } catch (error) {
      toastError(error);
      setSuggestNote("");
    } finally {
      setSuggestBusy("");
    }
  };

  const applySuggest = async () => {
    const items = suggestions.filter((_, index) => picked[`${index}`]);
    if (!items.length) {
      toastError("一条都没勾");
      return;
    }
    setSuggestBusy("apply");
    try {
      const res = await interactiveGames.assetApply(gid, items);
      setAssets(res.assets);
      setTotals(res.totals);
      setSuggestOpen(false);
      toast(`已落成 ${res.created} 条素材${res.skipped ? `，跳过 ${res.skipped} 条已有的` : ""}`);
      await load();
    } catch (error) {
      toastError(error);
    } finally {
      setSuggestBusy("");
    }
  };

  return (
    <div className="gal">
      <div className="gal-bar">
        <div className="gal-chips">
          <button className={`gal-chip${filter === "all" ? " on" : ""}`} onClick={() => setFilter("all")}>
            全部 {totals.total}
          </button>
          {TYPE_ORDER.map((type) => (
            <button key={type} className={`gal-chip${filter === type ? " on" : ""}`} onClick={() => setFilter(type)}>
              {TYPE_LABEL[type]} {totals[type].total}
              <em>{totals[type].withImage}/{totals[type].total || 0}</em>
            </button>
          ))}
        </div>
        <span className="gal-gap" />
        <button className="btn primary sm" onClick={() => void openSuggest(true)} disabled={Boolean(suggestBusy)}>
          <span className="gal-ico">✦</span> 整理素材清单
        </button>
        <button className="btn ghost sm" onClick={() => void genAll()} disabled={Boolean(busy)}>
          未出图的都出
        </button>
        <button className="btn ghost sm" onClick={() => void load()}>
          刷新
        </button>
      </div>

      <div className="gal-new">
        <select value={newType} onChange={(event) => setNewType(event.target.value as GameAssetType)} className="gal-pick">
          {TYPE_ORDER.map((type) => (
            <option key={type} value={type}>
              {TYPE_LABEL[type]}
            </option>
          ))}
        </select>
        <input
          className="gal-input"
          value={newName}
          placeholder="新建素材：写名字（角色 / 地点 / 道具），回车就建"
          onChange={(event) => setNewName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") void createAsset();
          }}
        />
        <button className="btn sm" onClick={() => void createAsset()} disabled={busy === "create"}>
          新建
        </button>
        <span className="gal-dim">
          {totals.total} 条素材 · {totals.withImage} 条有图 · 共 {totals.images} 张
        </span>
      </div>

      {msg ? <div className="gal-msg">{msg}</div> : null}

      {!shown.length ? (
        <div className="gal-empty">
          <b>这件作品还没有{filter === "all" ? "素材" : TYPE_LABEL[filter]}。</b>
          <div>
            点「整理素材清单」：读整部互动影游的分镜与玩法，把角色、场景、道具连同提示词一起列出来（一关多镜的按镜读），勾完落成素材，再一条条出图。
          </div>
        </div>
      ) : (
        <div className="gal-grid">
          {shown.map((asset) => {
            const draft = draftOf(asset);
            const generating = busy === `gen:${asset.id}`;
            const uploading = busy === `up:${asset.id}`;
            return (
              <div className={`gal-card gal-t-${asset.type}`} key={asset.id}>
                <div className={`gal-thumb gal-ratio-${asset.aspect.replace(":", "-")}`}>
                  {asset.coverUrl ? (
                    <img src={asset.coverUrl} alt={asset.name} loading="lazy" />
                  ) : (
                    <div className="gal-thumb-empty">
                      <span>{TYPE_LABEL[asset.type]}</span>
                      <em>还没出图</em>
                    </div>
                  )}
                  {generating ? <div className="gal-thumb-busy">出图中…</div> : null}
                </div>

                <div className="gal-head">
                  <span className={`gal-tag gal-tag-${asset.type}`}>{TYPE_LABEL[asset.type]}</span>
                  <input
                    className="gal-name"
                    value={draft.name}
                    onChange={(event) => patchDraft(asset.id, { name: event.target.value })}
                    onBlur={() => {
                      if (draft.name.trim() && draft.name !== asset.name) void saveAsset(asset, { name: draft.name.trim() });
                    }}
                  />
                  <button className="gal-x" title="删除这条素材" onClick={() => void remove(asset)}>
                    ×
                  </button>
                </div>

                <textarea
                  className="gal-prompt"
                  rows={4}
                  value={draft.prompt}
                  placeholder="这条素材的提示词：写清长相 / 空间 / 材质，出图就用它"
                  onChange={(event) => patchDraft(asset.id, { prompt: event.target.value })}
                  onBlur={() => {
                    if (draft.prompt !== asset.prompt) void saveAsset(asset, { prompt: draft.prompt });
                  }}
                />

                <div className="gal-row">
                  <select
                    className="gal-pick"
                    value={asset.aspect}
                    onChange={(event) => void saveAsset(asset, { aspect: event.target.value })}
                    title="出图画幅"
                  >
                    {ASPECTS.map((item) => (
                      <option key={item} value={item}>
                        {item}
                      </option>
                    ))}
                  </select>
                  <button className="btn primary sm" onClick={() => void genImage(asset)} disabled={Boolean(busy)}>
                    {generating ? "出图中…" : asset.variants.length ? "再出一张" : "出图"}
                  </button>
                  <button
                    className="btn ghost sm"
                    onClick={() => fileRefs.current[asset.id]?.click()}
                    disabled={Boolean(busy)}
                    title="上传一张现成的图进这条素材"
                  >
                    {uploading ? "上传中…" : "上传"}
                  </button>
                  <input
                    ref={(node) => {
                      fileRefs.current[asset.id] = node;
                    }}
                    type="file"
                    accept="image/*"
                    style={{ display: "none" }}
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      event.target.value = "";
                      if (file) void upload(asset, file);
                    }}
                  />
                  {onUseAsRef && asset.coverRel ? (
                    <button className="btn ghost sm" onClick={() => onUseAsRef(asset.coverRel)} title="把这张图加进当前节点的参考图清单">
                      作参考图
                    </button>
                  ) : null}
                  {onPickPrompt ? (
                    <button
                      className="btn ghost sm"
                      onClick={() => onPickPrompt(draft.prompt)}
                      title="把这条提示词填进当前节点的分镜提示词"
                    >
                      填进节点
                    </button>
                  ) : null}
                </div>

                {asset.variants.length > 1 ? (
                  <div className="gal-vars">
                    {asset.variants.map((variant) => (
                      <button
                        key={variant.id}
                        className={`gal-var${variant.rel === asset.coverRel ? " on" : ""}`}
                        title={variant.label || variant.rel}
                        onClick={() => void saveAsset(asset, { coverRel: variant.rel })}
                      >
                        <img src={variant.url} alt={variant.label} loading="lazy" />
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}

      {suggestOpen ? (
        <div className="gal-mask" onPointerDown={() => setSuggestOpen(false)}>
          <div className="gal-modal" onPointerDown={(event) => event.stopPropagation()}>
            <div className="gal-modal-head">
              <span>整理素材清单 · 角色 / 场景 / 道具 + 提示词</span>
              <button className="btn ghost sm" onClick={() => setSuggestOpen(false)}>
                ×
              </button>
            </div>
            <div className="gal-modal-body">
              <div className="gal-hint">
                读整部作品的分镜、画面描述、玩法与道具，把要出图的东西列全；角色固定按「头肩大特写 · 纯浅灰无缝背景 · 正面平视 · 右后侧边缘光 · 竖版 9:16」的口径写，场景按作品画幅写，道具写单件展示。已经在库里的会标「已有」。
              </div>
              {suggestBusy === "llm" ? <div className="gal-empty">正在读整部作品整理素材…</div> : null}
              {suggestNote ? <div className="gal-msg">{suggestNote}</div> : null}
              {!!suggestions.length ? (
                <>
                  <div className="gal-sug-tools">
                    <button
                      className="btn ghost sm"
                      onClick={() => {
                        const next: Record<string, boolean> = {};
                        suggestions.forEach((item, index) => {
                          next[`${index}`] = !item.exists;
                        });
                        setPicked(next);
                      }}
                    >
                      只勾新的
                    </button>
                    <button
                      className="btn ghost sm"
                      onClick={() => {
                        const next: Record<string, boolean> = {};
                        suggestions.forEach((_, index) => {
                          next[`${index}`] = true;
                        });
                        setPicked(next);
                      }}
                    >
                      全选
                    </button>
                    <button className="btn ghost sm" onClick={() => setPicked({})}>
                      全不选
                    </button>
                    <span className="gal-gap" />
                    <span className="gal-dim">已勾 {suggestions.filter((_, index) => picked[`${index}`]).length} 条</span>
                  </div>
                  <div className="gal-sug-list">
                    {suggestions.map((item, index) => (
                      <label className={`gal-sug${item.exists ? " exists" : ""}`} key={`${item.type}-${item.name}-${index}`}>
                        <input
                          type="checkbox"
                          checked={Boolean(picked[`${index}`])}
                          onChange={(event) => setPicked((prev) => ({ ...prev, [`${index}`]: event.target.checked }))}
                        />
                        <div className="gal-sug-main">
                          <div className="gal-sug-head">
                            <span className={`gal-tag gal-tag-${item.type}`}>{TYPE_LABEL[item.type]}</span>
                            <b>{item.name}</b>
                            {item.refs?.length ? <em>出自 {item.refs.join(" / ")} 关</em> : null}
                            {item.exists ? <em className="gal-exists">已有</em> : null}
                          </div>
                          {item.desc ? <div className="gal-sug-desc">{item.desc}</div> : null}
                          <div className="gal-sug-prompt">{item.prompt}</div>
                        </div>
                      </label>
                    ))}
                  </div>
                </>
              ) : null}
            </div>
            <div className="gal-modal-foot">
              <button className="btn ghost sm" onClick={() => void openSuggest(false)} disabled={Boolean(suggestBusy)} style={{ marginRight: "auto" }}>
                {suggestBusy ? "读取中…" : "不用模型，规则再抽一遍"}
              </button>
              <button className="btn ghost sm" onClick={() => setSuggestOpen(false)}>
                取消
              </button>
              <button className="btn primary sm" onClick={() => void applySuggest()} disabled={Boolean(suggestBusy) || !suggestions.length}>
                {suggestBusy === "apply" ? "落建中…" : "落成素材"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
