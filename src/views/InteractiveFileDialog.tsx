import { useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, FileText, Loader2, Upload, X } from "lucide-react";
import { interactiveGames } from "../api";
import { toast, toastError } from "../toast";
import type { Aspect, InteractiveAnalysis, InteractiveGame, InteractiveGamePayload } from "../types";
import "../interactive-hub.css";

const ACCEPT = ".txt,.md,.fountain,.docx,.srt,.vtt,.csv,.tsv,.xlsx,.json";
const BRANCH_LABEL: Record<string, string> = {
  auto: "按文件里的「A/B」选项行生成分支",
  linear: "纯线性，一场一个节点",
  checkpoint: "每隔几场埋一个待补选择点"
};
const KIND_CN: Record<string, string> = { qte: "限时 QTE", explore: "移动探索", drag: "道具解谜" };

/**
 * 上传项目文件 → 自动分析 → 生成互动影游骨架。
 * 没传 game 就是新建作品；传了 game 就是并进这件作品。
 */
export function FileIngestDialog({
  game,
  onClose,
  onDone
}: {
  game?: InteractiveGame;
  onClose: () => void;
  onDone: (payload: InteractiveGamePayload) => void;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [analysis, setAnalysis] = useState<InteractiveAnalysis | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [title, setTitle] = useState("");
  const [aspect, setAspect] = useState<Aspect>("16:9");
  const [branch, setBranch] = useState("auto");
  const [interval, setGap] = useState(4);
  const [mode, setMode] = useState<"replace" | "append">("replace");

  const pick = async (next: File | null) => {
    if (!next) return;
    setFile(next);
    setAnalysis(null);
    setAnalyzing(true);
    if (!game) setTitle(next.name.replace(/\.[^.]+$/, ""));
    try {
      const res = await interactiveGames.analyze(next);
      setAnalysis(res.analysis);
      if (!res.analysis.usable && res.analysis.hint) toast(res.analysis.hint);
    } catch (error) {
      toastError(error);
    } finally {
      setAnalyzing(false);
    }
  };

  const submit = async () => {
    if (!file) return;
    try {
      setBusy(true);
      const payload = game
        ? await interactiveGames.importFile(game.id, file, { mode, branch, interval })
        : await interactiveGames.fromFile(file, { title: title.trim() || undefined, aspect, branch, interval });
      toast(
        game
          ? `已从文件导入 ${payload.story.nodes.length} 个节点`
          : `《${payload.game.title}》已建好：${payload.stats.nodes} 节点 / ${payload.stats.choices} 选项`
      );
      onDone(payload);
    } catch (error) {
      toastError(error);
    } finally {
      setBusy(false);
    }
  };

  const stats = analysis?.stats;

  return (
    <div className="iv-modal-mask" onPointerDown={onClose}>
      <div className="iv-modal iv-modal-wide" onPointerDown={(event) => event.stopPropagation()}>
        <div className="iv-modal-head">
          <span>{game ? `从文件导入 · ${game.title}` : "上传项目文件，自动生成互动影游"}</span>
          <button className="btn ghost sm" onClick={onClose}>
            <X size={13} />
          </button>
        </div>

        <div className="iv-modal-body">
          <div
            className={`iv-drop${dragging ? " on" : ""}${file ? " done" : ""}`}
            onDragOver={(event) => {
              event.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event) => {
              event.preventDefault();
              setDragging(false);
              void pick(event.dataTransfer.files?.[0] || null);
            }}
            onClick={() => inputRef.current?.click()}
          >
            {file ? (
              <>
                <FileText size={22} />
                <div className="iv-drop-main">{file.name}</div>
                <div className="iv-drop-sub">{(file.size / 1024).toFixed(0)} KB · 点一下换文件</div>
              </>
            ) : (
              <>
                <Upload size={22} />
                <div className="iv-drop-main">把剧本 / 分镜表拖进来，或点这里选文件</div>
                <div className="iv-drop-sub">
                  支持 txt、md、docx（Word 剧本）、srt / vtt（字幕稿）、csv / xlsx（分镜表）、json（已有 story）
                </div>
              </>
            )}
            <input
              ref={inputRef}
              type="file"
              accept={ACCEPT}
              hidden
              onChange={(event) => void pick(event.target.files?.[0] || null)}
            />
          </div>

          {analyzing && (
            <div className="iv-drop-sub">
              <Loader2 size={13} className="iv-spin" /> 正在分析…
            </div>
          )}

          {analysis && !analyzing && (
            <>
              <div className="iv-analyze">
                <div className="iv-analyze-head">
                  <CheckCircle2 size={14} /> 识别为 {analysis.kindLabel}
                  {analysis.usable && stats ? (
                    <span className="iv-analyze-nums">
                      {analysis.kind === "design" ? (
                        <>
                          {stats.levels ?? stats.scenes} 关 · {stats.shots ?? stats.scenes} 镜 · {stats.branches || 0} 个抉择点 · {stats.endings || 0} 个结局
                          {stats.gameplay ? ` · ${stats.gameplay} 关有玩法` : ""}
                          {stats.prompts ? ` · ${stats.prompts} 镜有提示词` : ""}
                        </>
                      ) : (
                        <>
                          {stats.scenes} 场 · {stats.dialogues} 句台词 · {stats.choices} 个选项
                          {stats.speakers.length ? ` · 角色 ${stats.speakers.slice(0, 5).join("、")}` : ""}
                        </>
                      )}
                    </span>
                  ) : null}
                </div>
                {analysis.hint && <div className="iv-hintbox">{analysis.hint}</div>}
                {!!analysis.preview.length && (
                  <div className="iv-analyze-list">
                    {analysis.preview.map((row) => (
                      <div key={`${row.code}-${row.title}`} className="iv-analyze-row">
                        <span className="iv-analyze-code">{row.code}</span>
                        <span className="iv-analyze-title">{row.title}</span>
                        {row.choices ? <span className="iv-analyze-tag">{row.choices} 选项</span> : null}
                        {row.play ? (
                          <span className="iv-analyze-tag iv-analyze-play">{KIND_CN[row.play] || row.play}</span>
                        ) : null}
                        {row.prompt ? <span className="iv-analyze-tag">提示词</span> : null}
                        <span className="iv-analyze-line">
                          {row.lines.map((line) => (line.speaker ? `${line.speaker}：${line.text}` : line.text)).join(" / ").slice(0, 70)}
                        </span>
                      </div>
                    ))}
                    {stats && stats.scenes > analysis.preview.length ? (
                      <div className="iv-analyze-more">…还有 {stats.scenes - analysis.preview.length} 场</div>                    ) : null}
                  </div>
                )}
                {!!analysis.warnings.length && (
                  <div className="iv-analyze-warn">
                    <AlertTriangle size={12} /> {analysis.warnings.join("；")}
                  </div>
                )}
              </div>

              {!game && (
                <div className="iv-row2">
                  <label className="ivf">
                    <span>作品名</span>
                    <input value={title} onChange={(event) => setTitle(event.target.value)} placeholder={analysis.title} />
                  </label>
                  <label className="ivf">
                    <span>画幅</span>
                    <select value={aspect} onChange={(event) => setAspect(event.target.value as Aspect)}>
                      {(["16:9", "9:16", "1:1", "4:3"] as Aspect[]).map((value) => (
                        <option key={value} value={value}>{value}</option>
                      ))}
                    </select>
                  </label>
                </div>
              )}

              {game && (
                <label className="ivf">
                  <span>导进口径</span>
                  <select value={mode} onChange={(event) => setMode(event.target.value as "replace" | "append")}>
                    <option value="replace">重建整部（用文件里的剧情替换当前故事）</option>
                    <option value="append">接在后面（保留现有分支）</option>
                  </select>
                </label>
              )}

              <div className="iv-row2">
                <label className="ivf">
                  <span>分支策略</span>
                  <select value={branch} onChange={(event) => setBranch(event.target.value)}>
                    <option value="auto">{BRANCH_LABEL.auto}</option>
                    <option value="linear">{BRANCH_LABEL.linear}</option>
                    <option value="checkpoint">{BRANCH_LABEL.checkpoint}</option>
                  </select>
                </label>
                {branch === "checkpoint" && (
                  <label className="ivf">
                    <span>每隔几场埋一个</span>
                    <input
                      type="number"
                      min={2}
                      max={12}
                      value={interval}
                      onChange={(event) => setGap(Math.max(2, Math.min(12, Number(event.target.value) || 4)))}
                    />
                  </label>
                )}
              </div>

              <div className="iv-hintbox">
                生成的是骨架：场次、台词、角色、画面描述都会带进去，片源先空着（标注「空画面」），之后在检查器里给每个节点挂作品素材，或从短剧分镜再补一遍片源。
              </div>
            </>
          )}
        </div>

        <div className="iv-modal-foot">
          <button className="btn ghost sm" onClick={onClose}>
            取消
          </button>
          <button className="btn primary sm" disabled={!file || busy || analyzing || !analysis?.usable} onClick={() => void submit()}>
            {busy ? <Loader2 size={13} className="iv-spin" /> : null}
            {game ? "导入到这件作品" : "分析并建作品"}
          </button>
        </div>
      </div>
    </div>
  );
}
