import { useEffect, useRef } from "react";
import { interactiveGames } from "../api";
import { toastError } from "../toast";
import type { InteractiveGame } from "../types";

/**
 * 从作品进去它的「生产项目」。
 *
 * 素材库、分镜编辑台都不另做界面：作品有自己的生产项目（关 → 章、节点 → 镜），
 * 点进去就是短剧那套一模一样的资产库 / 分镜编辑台，只是定位到这个项目。
 * 第一次进来会先把项目建出来（作品素材库的图一起搬进去），随后由 App 切过去。
 */
export function GameProjectJump({
  game,
  mode,
  onReady,
  onBack
}: {
  game: InteractiveGame;
  mode: "shots" | "assets";
  onReady: (projectId: string) => void;
  onBack: () => void;
}) {
  const started = useRef("");

  useEffect(() => {
    const key = `${game.id}:${mode}`;
    if (started.current === key) return;
    started.current = key;
    void (async () => {
      try {
        const res = await interactiveGames.ensureProject(game.id);
        onReady(res.projectId);
      } catch (error) {
        toastError(error);
      }
    })();
  }, [game.id, mode, onReady]);

  return (
    <div className="empty">
      <p>
        正在打开《{game.title}》的{mode === "shots" ? "分镜编辑台" : "素材库"}…
      </p>
      <p style={{ color: "var(--faint)", fontSize: 12 }}>
        用的是短剧那一套界面；第一次会先把这部作品的关卡建成章节、节点建成分镜。
      </p>
      <button className="btn ghost sm" onClick={onBack}>
        回作品编辑器
      </button>
    </div>
  );
}
