import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Copy, FileText, Film, GitBranch, Loader2, Plus, Trash2 } from "lucide-react";
import { interactiveGames } from "../api";
import { toast, toastError } from "../toast";
import type { Aspect, InteractiveGame } from "../types";
import { FileIngestDialog } from "./InteractiveFileDialog";
import "../interactive-hub.css";

/**
 * 互动影游作品库：独立的入口，和短剧项目不是一套逻辑。
 * 一件作品 = 自己的剧情 + 自己的素材库，短剧只是导入素材的来源之一。
 */
export function InteractiveHubView({ onOpen }: { onOpen: (game: InteractiveGame) => void }) {
  const [games, setGames] = useState<InteractiveGame[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState("");
  const [aspect, setAspect] = useState<Aspect>("16:9");
  const [fileOpen, setFileOpen] = useState(false);
  const [busy, setBusy] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await interactiveGames.list();
      setGames(res.games);
    } catch (error) {
      toastError(error);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const create = async () => {
    try {
      setBusy("create");
      const res = await interactiveGames.create({ title: title.trim() || "未命名互动影游", aspect });
      setCreating(false);
      setTitle("");
      toast("作品已建好，开始编剧情吧");
      onOpen(res.game);
    } catch (error) {
      toastError(error);
    } finally {
      setBusy("");
    }
  };

  const duplicate = async (game: InteractiveGame) => {
    try {
      setBusy(game.id);
      await interactiveGames.duplicate(game.id);
      toast("已复制一份");
      await load();
    } catch (error) {
      toastError(error);
    } finally {
      setBusy("");
    }
  };

  const remove = async (game: InteractiveGame) => {
    if (!window.confirm(`删掉《${game.title}》？剧情和它自己的素材都会一起删掉，不可恢复。`)) return;
    try {
      setBusy(game.id);
      await interactiveGames.remove(game.id);
      toast("已删除");
      await load();
    } catch (error) {
      toastError(error);
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="ivhub">
      <div className="ivhub-head">
        <div>
          <div className="ivhub-title">互动影游</div>
          <div className="ivhub-sub">分支剧情 / 多结局 / 离线网页包 · 独立作品库，和短剧项目分开存放</div>
        </div>
        <div className="ivhub-head-btns">
          <button className="btn sm" onClick={() => setFileOpen(true)} title="上传剧本 / 分镜表，自动切成互动影游骨架">
            <FileText size={14} /> 从文件建作品
          </button>
          <button className="btn primary sm" onClick={() => setCreating(true)}>
            <Plus size={14} /> 新建作品
          </button>
        </div>
      </div>

      {creating && (
        <div className="ivhub-create">
          <label className="ivf">
            <span>作品名</span>
            <input
              autoFocus
              value={title}
              placeholder="例如：雨夜门"
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void create();
                if (e.key === "Escape") setCreating(false);
              }}
            />
          </label>
          <label className="ivf">
            <span>画幅</span>
            <select value={aspect} onChange={(e) => setAspect(e.target.value as Aspect)}>
              {(["16:9", "9:16", "1:1", "4:3"] as Aspect[]).map((a) => (
                <option key={a} value={a}>{a}</option>
              ))}
            </select>
          </label>
          <div className="ivhub-create-btns">
            <button className="btn ghost sm" onClick={() => setCreating(false)}>取消</button>
            <button className="btn primary sm" disabled={busy === "create"} onClick={() => void create()}>
              {busy === "create" ? <Loader2 size={13} className="iv-spin" /> : <Plus size={13} />} 建好并打开
            </button>
          </div>
        </div>
      )}

      {loading && !games.length ? (
        <div className="ivhub-empty">
          <Loader2 size={18} className="iv-spin" /> 正在读取作品库…
        </div>
      ) : games.length ? (
        <div className="ivhub-grid">
          {games.map((game) => (
            <div key={game.id} className="ivhub-card">
              <button className="ivhub-cover" onClick={() => onOpen(game)} title="打开编辑器">
                {game.coverUrl ? (
                  <img src={game.coverUrl} alt="" />
                ) : (
                  <span className="ivhub-cover-empty">
                    <GitBranch size={22} />
                    <em>{game.aspect}</em>
                  </span>
                )}
              </button>
              <div className="ivhub-card-body">
                <button className="ivhub-card-title" onClick={() => onOpen(game)}>{game.title}</button>
                <div className="ivhub-card-intro">{game.intro || "还没写简介"}</div>
                <div className="ivhub-card-stats">
                  {game.stats ? (
                    <>
                      <span>{game.stats.nodes} 节点</span>
                      <span>{game.stats.choices} 选项</span>
                      <span>{game.stats.endings} 结局</span>
                      <span className="mono">{fmt(stats_seconds(game))}</span>
                    </>
                  ) : (
                    <span>空工程</span>
                  )}
                </div>
                <div className="ivhub-card-time">改于 {game.updatedAt.slice(0, 16).replace("T", " ")}</div>
                <div className="ivhub-card-btns">
                  <button className="btn sm" onClick={() => onOpen(game)}>
                    <Film size={13} /> 编辑
                  </button>
                  <a className="btn ghost sm" href={interactiveGames.playUrl(game.id)} target="_blank" rel="noreferrer">
                    试玩
                  </a>
                  <button className="btn ghost sm" disabled={busy === game.id} onClick={() => void duplicate(game)} title="连素材一起复制一份">
                    <Copy size={13} />
                  </button>
                  <button className="btn danger sm" disabled={busy === game.id} onClick={() => void remove(game)}>
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="ivhub-empty">
          <AlertTriangle size={18} /> 作品库还是空的
          <div className="ivhub-empty-sub">
            新建一件空白作品开始编；或者进作品后点「导入分镜」，把短剧项目的镜头搬进来当画面。
          </div>
          <button className="btn primary sm" onClick={() => setCreating(true)}>
            <Plus size={14} /> 新建第一件作品
          </button>
        </div>
      )}

      {fileOpen && (
        <FileIngestDialog
          onClose={() => setFileOpen(false)}
          onDone={(payload) => {
            setFileOpen(false);
            void load();
            onOpen(payload.game);
          }}
        />
      )}
    </div>
  );
}

function stats_seconds(game: InteractiveGame) {
  return game.stats?.seconds || 0;
}

function fmt(seconds: number) {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
