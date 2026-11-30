import { useEffect, useMemo, useState } from "react";
import { flow } from "../api";
import type { FlowItem, FlowParam } from "../types";
import { IconPlay, IconRefresh } from "../icons";
import { toast } from "../toast";

// 工作流：把 workflows/*.json（API 格式）列出来，按参数表改值，直接交给本机 ComfyUI 跑。
// 产物落 data/out，和历史出图放在同一个目录。

type Values = Record<string, string | number>;

function initial(item: FlowItem): Values {
  const values: Values = {};
  for (const param of item.params) values[param.path] = param.value;
  return values;
}

function groupParams(params: FlowParam[]) {
  const groups = new Map<string, FlowParam[]>();
  for (const param of params) {
    const key = `${param.node} · ${param.class}`;
    const list = groups.get(key) || [];
    list.push(param);
    groups.set(key, list);
  }
  return [...groups.entries()];
}

export default function WorkflowsView() {
  const [items, setItems] = useState<FlowItem[]>([]);
  const [file, setFile] = useState("");
  const [values, setValues] = useState<Values>({});
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const [seconds, setSeconds] = useState(0);
  const [files, setFiles] = useState<{ file: string; url: string; kind: string }[]>([]);
  const [comfy, setComfy] = useState<{ ok: boolean; gpu?: string; error?: string } | null>(null);

  const current = useMemo(() => items.find((item) => item.file === file) || null, [items, file]);
  const groups = useMemo(() => (current ? groupParams(current.params) : []), [current]);

  async function load() {
    try {
      const data = await flow.list();
      setItems(data.items);
      const next = file && data.items.some((item) => item.file === file) ? file : data.items[0]?.file || "";
      setFile(next);
      const item = data.items.find((one) => one.file === next);
      if (item) setValues(initial(item));
    } catch (err) {
      setError((err as Error).message);
    }
  }

  useEffect(() => {
    void load();
    flow
      .status()
      .then((data) => setComfy(data.comfy))
      .catch(() => setComfy({ ok: false }));
  }, []);

  function pick(next: string) {
    setFile(next);
    const item = items.find((one) => one.file === next);
    if (item) setValues(initial(item));
    setFiles([]);
    setSeconds(0);
    setError("");
  }

  async function run() {
    if (!current || running) return;
    setRunning(true);
    setError("");
    setFiles([]);
    try {
      const data = await flow.run(current.file, values);
      setFiles(data.run.files);
      setSeconds(data.run.seconds);
      toast(`跑完了，${data.run.files.length} 个产物`);
    } catch (err) {
      setError((err as Error).message);
      toast((err as Error).message);
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="produce-layout">
      <section className="col">
        <div className="side-head">
          <h3>工作流</h3>
          <span className="spacer" />
          <button className="btn ghost sm" onClick={() => void load()} title="重新读 workflows 目录">
            <IconRefresh size={13} /> 刷新
          </button>
        </div>
        <div className="pane-body">
          {items.length === 0 && <p className="hint">workflows 目录里还没有 API 格式的工作流。</p>}
          {items.map((item) => (
            <button
              key={item.file}
              className={`row${item.file === file ? " on" : ""}`}
              onClick={() => pick(item.file)}
              title={item.file}
            >
              <span>{item.name}</span>
              <span className="tag mono">{item.nodes} 节点</span>
            </button>
          ))}
        </div>
      </section>

      <section className="col">
        <div className="side-head">
          <h3>{current ? current.name : "选一个工作流"}</h3>
        </div>
        <div className="pane-body">
          {comfy && (
            <p className={`hint${comfy.ok ? "" : " err"}`}>
              {comfy.ok ? `本机 ComfyUI 已连接${comfy.gpu ? ` · ${comfy.gpu}` : ""}` : `本机 ComfyUI 没连上：${comfy.error || "没有响应"}`}
            </p>
          )}
          {!current && <p className="hint">左边选一个工作流，这里会出现它的参数。</p>}
          {groups.map(([title, params]) => (
            <div className="wf-group" key={title}>
              <p className="wf-group-name">{title}</p>
              {params.map((param) => (
                <div className="field" key={param.path}>
                  <label className="label">{param.label}</label>
                  {param.kind === "text" ? (
                    <textarea
                      className="textarea"
                      rows={3}
                      value={String(values[param.path] ?? "")}
                      onChange={(event) => setValues({ ...values, [param.path]: event.target.value })}
                    />
                  ) : (
                    <div className="wf-num">
                      <input
                        className="select"
                        type="number"
                        value={String(values[param.path] ?? "")}
                        onChange={(event) =>
                          setValues({ ...values, [param.path]: Number(event.target.value) })
                        }
                      />
                      {param.kind === "seed" && (
                        <button
                          className="btn ghost sm"
                          onClick={() => setValues({ ...values, [param.path]: Math.floor(Math.random() * 1e9) })}
                        >
                          随机
                        </button>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          ))}
          {current && (
            <div className="wf-run">
              <button className="btn primary" onClick={() => void run()} disabled={running || !comfy?.ok}>
                <IconPlay size={13} /> {running ? "跑着呢…" : "开始跑"}
              </button>
              {running && <span className="hint">出图类约 30 秒，视频类可能几分钟。</span>}
            </div>
          )}
          {error && <p className="hint err">{error}</p>}
        </div>
      </section>

      <section className="col">
        <div className="side-head">
          <h3>产物</h3>
          {seconds > 0 && <span className="tag mono">{seconds}s</span>}
        </div>
        <div className="pane-body">
          {files.length === 0 && <p className="hint">跑完之后，产物会出现在这里，同时进「图像视图」的历史。</p>}
          <div className="fv-grid">
            {files.map((item) =>
              item.kind === "video" ? (
                <div className="fv-cell" key={item.file}>
                  <video src={item.url} controls playsInline />
                </div>
              ) : item.kind === "audio" ? (
                <div className="fv-cell wf-audio" key={item.file}>
                  <audio src={item.url} controls />
                </div>
              ) : (
                <a className="fv-cell" key={item.file} href={item.url} target="_blank" rel="noreferrer">
                  <img src={item.url} alt={item.file} />
                </a>
              )
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
