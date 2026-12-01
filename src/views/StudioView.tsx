import { useCallback, useEffect, useRef, useState } from "react";
import { api, mediaUrl } from "../api";
import { toast, toastError } from "../toast";
import type { Job, Project, WorkflowInfo } from "../types";
import { IconUpload, IconDownload, IconPlay, IconFactory, IconFilm, IconRefresh, IconSpark } from "../icons";

interface Props {
  project: Project;
  setProject: (project: Project) => void;
  patchProject: (body: Partial<Project>) => Promise<void>;
  jobs: Job[];
}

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

export function StudioView({ project, setProject, patchProject, jobs }: Props) {
  const [workflows, setWorkflows] = useState<WorkflowInfo[]>([]);
  const [hot, setHot] = useState(false);
  const [busy, setBusy] = useState("");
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
      // 只发改动的那一格：服务端按字段合并，避免用旧快照把另一个槽覆盖掉
      await patchProject({ workflows: { [slot]: key } as unknown as Project["workflows"] });
      toast(slot === "preview" ? "已设为预览工作流" : slot === "production" ? "已设为生产工作流" : "已设为超分工作流");
    },
    [patchProject, project.workflows]
  );

  const produceChapter = useCallback(
    async (chapterId: string, onlyMissing: boolean) => {
      setBusy(`p:${chapterId}`);
      try {
        const data = await api.produceChapter(project.id, chapterId, { onlyMissing });
        toast(
          data.jobs.length
            ? `已入队 ${data.jobs.length} 个生产任务`
            : "这一章没有需要生产的镜头"
        );
      } catch (error) {
        toastError(error);
      } finally {
        setBusy("");
      }
    },
    [project.id]
  );

  const concatChapter = useCallback(
    async (chapterId: string) => {
      setBusy(`c:${chapterId}`);
      try {
        await api.concatChapter(project.id, chapterId);
        const fresh = await api.getProject(project.id);
        setProject(fresh.project);
        toast("整集已合成");
      } catch (error) {
        toastError(error);
      } finally {
        setBusy("");
      }
    },
    [project.id, setProject]
  );

  const upscaleChapter = useCallback(
    async (chapterId: string) => {
      setBusy(`u:${chapterId}`);
      try {
        const data = await api.upscaleChapter(project.id, chapterId, { onlyMissing: true });
        toast(
          data.jobs.length
            ? `已排上 ${data.jobs.length} 个超分任务` + (data.noVideo ? `（${data.noVideo} 个还没片）` : "")
            : "这一章没有需要超分的镜头"
        );
      } catch (error) {
        toastError(error);
      } finally {
        setBusy("");
      }
    },
    [project.id]
  );

  const myJobs = jobs.filter((j) => j.projectId === project.id);
  const pending = myJobs.filter((j) => j.status === "running" || j.status === "queued").length;

  const cancelOne = async (job: Job) => {
    try {
      await api.cancelJob(job.id);
      toast(`已取消：${job.label || job.shotLabel || job.workflowKey}`);
    } catch (error) {
      toastError(error);
    }
  };
  const totalShots = project.chapters.reduce((n, c) => n + c.shots.length, 0);
  const doneShots = project.chapters.reduce((n, c) => n + c.shots.filter((s) => s.final).length, 0);

  return (
    <div
      className="produce-layout"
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
      <div className="col" style={{ overflow: "auto", minHeight: 0 }}>
        <div className="pane-head">
          <h3>
            <IconFactory size={14} /> 工作流
          </h3>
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

        <div style={{ padding: "10px 12px 0" }}>
          <div className="label">
            要 ComfyUI 里「导出 (API)」拿到的 json；界面版带 nodes 数组会被拒。预览槽放 4 步快档，生产槽放成品档。
          </div>
          <div
            className={`dropzone${hot ? " hot" : ""}`}
            style={{ marginTop: 10 }}
            onClick={() => fileRef.current?.click()}
          >
            把工作流 json 拖到这里，或点击选择文件
          </div>
        </div>

        <div style={{ paddingBottom: 12 }}>
          {workflows.map((wf) => {
            const isPreview = project.workflows.preview === wf.key;
            const isProduction = project.workflows.production === wf.key;
            const isUpscale = project.workflows.upscale === wf.key;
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
                  <span className="label">
                    已绑 {(Object.keys(wf.map || {}) as string[]).length}/7
                  </span>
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
                  <button
                    className="btn ghost sm"
                    onClick={() => setEditing((prev) => (prev === wf.key ? "" : wf.key))}
                  >
                    {editing === wf.key ? "收起参数" : "参数绑定"}
                  </button>
                </div>
              </div>
            );
          })}
          {!workflows.length && <div className="empty">还没有工作流</div>}
        </div>

        <div className="divider" />

        <div className="pane-head">
          <h3>
            <IconFilm size={14} /> 章节生产
          </h3>
          <span className="spacer" />
          <span className="label mono">
            成品 {doneShots}/{totalShots}
          </span>
        </div>

        <table className="queue-table">
          <thead>
            <tr>
              <th>章</th>
              <th>镜数</th>
              <th>成品</th>
              <th style={{ textAlign: "right" }}>操作</th>
            </tr>
          </thead>
          <tbody>
            {project.chapters.map((chapter, index) => {
              const done = chapter.shots.filter((s) => s.final).length;
              const canUp = chapter.shots.filter((s) => !s.upscale?.rel && (s.preview?.rel || s.final?.rel)).length;
              return (
                <tr key={chapter.id}>
                  <td>
                    <div style={{ color: "var(--text)" }}>
                      {index + 1}. {chapter.title}
                    </div>
                    {chapter.concat?.rel && (
                      <a className="label" href={mediaUrl(project.id, chapter.concat.rel)} target="_blank" rel="noreferrer">
                        <IconDownload size={11} /> 整集视频
                      </a>
                    )}
                  </td>
                  <td className="mono">{chapter.shots.length}</td>
                  <td className="mono">{done}</td>
                  <td>
                    <div className="row" style={{ justifyContent: "flex-end" }}>
                      <button
                        className="btn ghost sm"
                        disabled={busy === `p:${chapter.id}`}
                        onClick={() => void produceChapter(chapter.id, true)}
                        title="只为还没有成品的镜头排任务"
                      >
                        <IconPlay size={12} /> 只补缺
                      </button>
                      <button
                        className="btn ghost sm"
                        disabled={busy === `p:${chapter.id}`}
                        onClick={() => void produceChapter(chapter.id, false)}
                        title="本章全部镜头重跑"
                      >
                        全部重跑
                      </button>
                      <button
                        className="btn ghost sm"
                        disabled={busy === `c:${chapter.id}` || !done}
                        onClick={() => void concatChapter(chapter.id)}
                        title="把本章成品按顺序拼成一条"
                      >
                        合成整集
                      </button>
                      <button
                        className="btn ghost sm"
                        disabled={busy === `u:${chapter.id}` || !canUp}
                        onClick={() => void upscaleChapter(chapter.id)}
                        title={`把本章还没超分的 ${canUp} 个镜头排 2 倍放大`}
                      >
                        <IconSpark size={12} /> 2× 超分
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
            {!project.chapters.length && (
              <tr>
                <td colSpan={4} className="label" style={{ padding: 20, textAlign: "center" }}>
                  先去分镜台建章和镜头
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="col" style={{ borderLeft: "1px solid var(--line-soft)", display: "flex", flexDirection: "column", minHeight: 0 }}>
        <div className="pane-head">
          <h3>生产队列</h3>
          <span className="spacer" />
          <span className="label mono">{pending} 待办</span>
        </div>

        <div className="pane-body">
          <table className="queue-table">
            <tbody>
              {myJobs.map((job) => (
                <tr key={job.id}>
                  <td>
                    <div style={{ color: "var(--text)" }}>{job.label || job.shotLabel || job.workflowKey}</div>
                    <div className="label mono">{job.kind} · {job.workflowKey}</div>
                    {job.error && <div className="label" style={{ color: "var(--err)" }}>{job.error}</div>}
                    {job.url && (
                      <a className="label" href={job.url} target="_blank" rel="noreferrer">
                        查看产物
                      </a>
                    )}
                  </td>
                  <td style={{ width: 110, textAlign: "right" }}>
                    {job.status === "running" ? (
                      <span className="progress">
                        <i />
                      </span>
                    ) : (
                      <span
                        className={`tag ${
                          job.status === "done"
                            ? "ok"
                            : job.status === "error"
                              ? "err"
                              : job.status === "canceled"
                                ? ""
                                : "accent"
                        }`}
                      >
                        {job.status === "done"
                          ? "完成"
                          : job.status === "error"
                            ? "失败"
                            : job.status === "canceled"
                              ? "已取消"
                              : "排队"}
                      </span>
                    )}
                    <div className="label mono">{job.elapsed ? `${job.elapsed}s` : ""}</div>
                    {job.status === "queued" && (
                      <button
                        className="btn ghost sm"
                        title="从队列里撤掉这条，不会开跑"
                        style={{ marginTop: 4 }}
                        onClick={() => void cancelOne(job)}
                      >
                        取消
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {!myJobs.length && (
                <tr>
                  <td colSpan={2} className="label" style={{ padding: 20, textAlign: "center" }}>
                    还没有任务
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
