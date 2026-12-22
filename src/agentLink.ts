// 「接入」里 agent 连接状态的文案：接入弹窗和 AI 副驾顶部共用同一份，避免两处说法不一致。
import type { AgentLinkStatus } from "./types";

export const agoText = (sec: number) =>
  sec < 60 ? `${sec} 秒前` : sec < 3600 ? `${Math.round(sec / 60)} 分钟前` : `${Math.round(sec / 3600)} 小时前`;

export const linkText = (link: AgentLinkStatus | null) => {
  if (!link) return "接入状态 · 读取中";
  if (link.state === "online") return `接入正常 · ${link.online} 个 agent 在连`;
  if (link.state === "offline") {
    const last = link.clients[0];
    return `已断开 · 上次心跳 ${last ? agoText(last.ageSec) : "未知"}`;
  }
  return "未配置 · 还没有 agent 连过";
};

export const linkDetail = (link: AgentLinkStatus | null) => {
  if (!link || !link.clients.length) return "把下面的说明给一个支持 MCP 的 agent，它启动后这里会变绿";
  return link.clients
    .map(
      (row) =>
        `${row.name || "未报名 agent"} · ${row.virtual ? "内置通道" : `pid ${row.pid}`} · ${
          row.online ? "在线" : `${agoText(row.ageSec)}断开`
        }${row.tools ? ` · ${row.tools} 个工具` : ""}`
    )
    .join("\n");
};
