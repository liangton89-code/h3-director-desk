import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";
import { toast, toastError } from "../toast";
import type { Project, WorkflowInfo } from "../types";
import { IconRefresh, IconUpload } from "../icons";

const MAP_FIELDS: { key: string; label: string }[] = [
  { key: "prompt", label: "提示词" },
  { key: "width", label: "宽" },
  { key: "height", label: "高" },
  { key: "length", label: "帧数（时长）" },
  { key: "steps", label: "采样步数" },
  { key: "image", label: "首帧图" },
  { key: "prefix", label: "输出前缀" }
];

type Candidate = { path: string; node: string; field: string; cls: string; value: unknown };

/** 参数绑定：把「提示词/宽高/帧数/步数/首帧」指到工作流里具体的节点字段 */
function MapEditor({ wfKey, onSaved }: { wfKey: string; onSaved: () => void }) {
  const [map, setMap] = useState<Record<string, { node: string; field: string }>>({});
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const data = await api.getWorkflow(wfKey);
        if (!alive) return;
        const m = data.workflow.map || {};
        setMap(m);
        setCandidates(data.workflow.candidates || []);
        const next: Record<string, string> = {};
        for (const f of MAP_FIELDS) next[f.key] = m[f.key] ? `${m[f.key].node}.${m[f.key].field}` : "";
        setDraft(next);
      } catch (error) {
        toastError(error);
      }
    })();
    return () => {
      alive = false;
    };
  }, [wfKey]);

  const save = async () => {
    setSaving(true);
    try {
      const next: Record<string, { node: string; field: string }> = {};
      for (const f of MAP_FIELDS) {
        const raw = String(draft[f.key] || "").trim();
        if (!raw) continue;
        const at = raw.indexOf(".");
        if (at <= 0 || at === raw.length - 1) throw new Error(`「${f.label}」要写成 节点ID.字段名，例如 6.prompt`);
        next[f.key] = { node: raw.slice(0, at), field: raw.slice(at + 1) };
      }
      await api.patchWorkflow(wfKey, { map: next });
      setMap(next);
      toast("参数绑定已保存");
      onSaved();
    } catch (error) {
      toastError(error);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="map-editor">
      {MAP_FIELDS.map((f) => {
        const listId = `cand-${wfKey}-${f.key}`;
        const bound = map[f.key];
        return (
          <div className="row" key={f.key} style={{ marginTop: 6 }}>
            <span className="label" style={{ width: 84, flex: "0 0 84px" }}>
              {f.label}
            </span>
            <input
              className="input mono"
              style={{ flex: 1, minWidth: 0, fontSize: 11.5 }}
              list={listId}
              placeholder="未绑定（节点ID.字段名）"
              value={draft[f.key] ?? ""}
              onChange={(e) => setDraft((prev) => ({ ...prev, [f.key]: e.target.value }))}
            />
            <datalist id={listId}>
              {candidates.map((c) => (
                <option key={c.path} value={c.path}>
                  {c.cls} = {String(c.value).slice(0, 40)}
                </option>
              ))}
            </datalist>
            {!bound && <span className="tag">缺</span>}
          </div>
        );
      })}
      <div className="row" style={{ marginTop: 8 }}>
        <span className="label">
          共 {candidates.length} 个可绑字段；改成「节点ID.字段名」，如 6.prompt、61.width
        </span>
        <div className="spacer" />
        <button className="btn sm" disabled={saving} onClick={() => void save()}>
          {saving ? "保存中…" : "保存绑定"}
        </button>
      </div>
    </div>
  );
}

interface Props {
  project: Project | null;
  patchProject: (body: Partial<Project>) => Promise<void>;
}

/** 设置 · 工作流：列表、导入、槽位（预览/生产/超分）、参数绑定 */
export default function WorkflowSettings({ project, patchProject }: Props) {
  const [workflows, setWorkflows] = useState<WorkflowInfo[]>([]);
  const [hot, setHot] = useState(false);
  const [editing, setEditing] = useState("");
  const fileRef = useRef<HTMLInputElement | null>(null);

  const reloadWorkflows = useCallback(async () => {
    try {
      const data = await api.listWorkflows();
      setWorkflows(data.workflows);
    } catch (error) {
      toastError(error);
    }
  }, []);

  useEffect(() => {
    void reloadWorkflows();
  }, [reloadWorkflows]);

  const importFile = useCallback(
    async (file: File) => {
      const form = new FormData();
      form.append("file", file);
      try {
        const data = await api.importWorkflow(form);
        toast(`已导入：${data.workflow.name}`);
        await reloadWorkflows();
      } catch (error) {
        toastError(error);
      }
    },
    [reloadWorkflows]
  );

  const assign = useCallback(
    async (slot: "preview" | "production" | "upscale", key: string) => {
      if (!project) {
        toast("先打开一个项目，再设槽位");
        return;
      }
      // 只发改动的那一格：服务端按字段合并，避免用旧快照把另一个槽覆盖掉
      await patchProject({ workflows: { [slot]: key } as unknown as Project["workflows"] });
      toast(slot === "preview" ? "已设为预览工作流" : slot === "production" ? "已设为生产工作流" : "已设为超分工作流");
    },
    [patchProject, project]
  );

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setHot(true);
      }}
      onDragLeave={() => setHot(false)}
      onDrop={(e) => {
        e.preventDefault();
        setHot(false);
        const file = e.dataTransfer.files?.[0];
        if (file) void importFile(file);
      }}
    >
      <div className="row">
        <span className="label">
          {project
            ? `槽位属于当前项目：${project.title}`
            : "还没打开项目 —— 工作流能导入和改参数，但槽位要先开项目才能设"}
        </span>
        <span className="spacer" />
        <button className="btn ghost sm" onClick={() => void reloadWorkflows()}>
          <IconRefresh size={13} /> 刷新
        </button>
        <button className="btn sm" onClick={() => fileRef.current?.click()}>
          <IconUpload size={13} /> 导入工作流
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void importFile(file);
            e.target.value = "";
          }}
        />
      </div>

      <div className="label" style={{ marginTop: 8 }}>
        要 ComfyUI 里「导出 (API)」拿到的 json；界面版带 nodes 数组会被拒。预览槽放 4 步快档，生产槽放成品档。
      </div>
      <div className={`dropzone${hot ? " hot" : ""}`} style={{ marginTop: 10 }} onClick={() => fileRef.current?.click()}>
        把工作流 json 拖到这里，或点击选择文件
      </div>

      <div style={{ marginTop: 4 }}>
        {workflows.map((wf) => {
          const isPreview = project?.workflows.preview === wf.key;
          const isProduction = project?.workflows.production === wf.key;
          const isUpscale = project?.workflows.upscale === wf.key;
          return (
            <div className="wf-item" key={wf.key}>
              <div className="nm">
                {wf.name}
                {wf.builtin && <span className="tag">内置</span>}
                <span className="spacer" />
                <span className="label mono">{wf.nodeCount ?? "—"} 节点</span>
              </div>
              <div className="map">
                <span className="mono">{wf.key}</span>
                <span className="spacer" />
                <span className="label">已绑 {(Object.keys(wf.map || {}) as string[]).length}/7</span>
              </div>
              {editing === wf.key && <MapEditor wfKey={wf.key} onSaved={() => void reloadWorkflows()} />}
              <div className="row" style={{ marginTop: 8 }}>
                <button className={`btn sm${isPreview ? "" : " ghost"}`} onClick={() => void assign("preview", wf.key)}>
                  {isPreview ? "● 预览槽" : "设为预览"}
                </button>
                <button className={`btn sm${isProduction ? "" : " ghost"}`} onClick={() => void assign("production", wf.key)}>
                  {isProduction ? "● 生产槽" : "设为生产"}
                </button>
                <button className={`btn sm${isUpscale ? "" : " ghost"}`} onClick={() => void assign("upscale", wf.key)}>
                  {isUpscale ? "● 超分槽" : "设为超分"}
                </button>
                <button className="btn ghost sm" onClick={() => setEditing((prev) => (prev === wf.key ? "" : wf.key))}>
                  {editing === wf.key ? "收起参数" : "参数绑定"}
                </button>
              </div>
            </div>
          );
        })}
        {!workflows.length && <div className="empty">还没有工作流</div>}
      </div>
    </div>
  );
}
