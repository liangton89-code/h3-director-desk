import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { toast, toastError } from "../toast";
import type { Asset, Job, Project, Variant, WorkflowInfo } from "../types";
import { IconPlus, IconSpark, IconTrash, IconUpload, IconRefresh } from "../icons";

const TYPE_LABEL: Record<string, string> = { character: "角色", scene: "场景", prop: "道具" };
const TYPES = ["all", "character", "scene", "prop"] as const;

function coverOf(asset: Asset): Variant | null {
  return asset.variants.find((v) => v.id === asset.cover) || asset.variants[0] || null;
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
    </div>
  );
}

function AssetInspector({
  project,
  asset,
  activeVariant,
  jobs,
  onRefresh,
  onDeleted
}: {
  project: Project;
  asset: Asset;
  activeVariant: string;
  jobs: Job[];
  onRefresh: () => Promise<Project>;
  onDeleted: () => void;
}) {
  const [name, setName] = useState(asset.name);
  const [desc, setDesc] = useState(asset.desc);
  const [type, setType] = useState(asset.type);

  const [workflows, setWorkflows] = useState<WorkflowInfo[]>([]);
  const [wfKey, setWfKey] = useState(project.workflows.portrait || "h3-sixview-16step");
  const [stateJson, setStateJson] = useState("");
  const [label, setLabel] = useState("造型室出图");
  const [genBusy, setGenBusy] = useState(false);

  useEffect(() => {
    setName(asset.name);
    setDesc(asset.desc);
    setType(asset.type);
  }, [asset.id, asset.name, asset.desc, asset.type]);

  useEffect(() => {
    void api.listWorkflows().then((d) => setWorkflows(d.workflows)).catch(() => {});
  }, []);

  useEffect(() => {
    if (!wfKey) return;
    void api
      .getWorkflow(wfKey)
      .then((d) => {
        const sheet = d.workflow.sheet || {};
        const first = Object.values(sheet)[0];
        if (first) setStateJson((prev) => prev || first);
      })
      .catch(() => {});
  }, [wfKey]);

  const activeJob = jobs.find(
    (j) => j.assetId === asset.id && (j.status === "running" || j.status === "queued")
  );

  const save = async (patch: Partial<Asset>) => {
    try {
      await api.patchAsset(project.id, asset.id, patch);
      await onRefresh();
      toast("已保存");
    } catch (error) {
      toastError(error);
    }
  };

  const generate = async () => {
    setGenBusy(true);
    try {
      const form = new FormData();
      form.append("workflowKey", wfKey);
      form.append("label", label);
      if (stateJson.trim()) form.append("stateJson", stateJson);
      if (activeVariant) form.append("imageVariantId", activeVariant);
      await api.generatePortrait(project.id, asset.id, form);
      toast("已排进队列，出图后自动出现在变体里");
    } catch (error) {
      toastError(error);
    } finally {
      setGenBusy(false);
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

      <div className="insp-section" style={{ display: "grid", gap: 10 }}>
        <div className="row">
          <IconSpark size={14} />
          <strong style={{ fontSize: 12.5 }}>角色造型室</strong>
          {activeJob && <span className="tag accent">{activeJob.status === "running" ? "生成中" : "排队中"}</span>}
        </div>
        <div className="field">
          <label>工作流</label>
          <select className="select" value={wfKey} onChange={(e) => setWfKey(e.target.value)}>
            {workflows.map((w) => (
              <option key={w.key} value={w.key}>
                {w.name}
                {w.builtin ? "（内置）" : ""}
              </option>
            ))}
            {!workflows.length && <option value="h3-sixview-16step">h3-sixview-16step</option>}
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
        <div className="field">
          <label>造型参数（state_json，可改手/服装/场景等）</label>
          <textarea
            className="textarea mono"
            rows={7}
            style={{ fontSize: 11 }}
            value={stateJson}
            placeholder="选中六视图工作流会自动带出模板"
            onChange={(e) => setStateJson(e.target.value)}
          />
        </div>
        <div className="row">
          <input className="input" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="变体标签" />
          <button className="btn primary" disabled={genBusy || !!activeJob} onClick={() => void generate()}>
            {genBusy ? "提交中…" : "生成"}
          </button>
        </div>
        <div style={{ fontSize: 11, color: "var(--faint)", lineHeight: 1.6 }}>
          造型室跑的是 ComfyUI 上已装好的 H3 图工作流；出图会存成这个资产的新变体，不会覆盖母版。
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
            <span>{v.label || "变体"}</span>
            <span className="spacer" />
            <span className="mono" style={{ color: "var(--faint)" }}>
              {v.source}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
