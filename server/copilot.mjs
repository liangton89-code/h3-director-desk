// 全局右侧「AI 副驾」：模型通过 tools.mjs 里的工具真正干活。
// 工具表与外部 agent 的 MCP 服务共用同一份，能力永远一致。
import { TOOLS, runTool } from "./tools.mjs";
import * as refs from "./refs.mjs";
import * as store from "./store.mjs";
import { resolveTranslateConfig } from "./settings.mjs";

const MAX_ROUNDS = 8;

const SYSTEM = `你是「H3 导演工作台」右侧的 AI 副驾。用户用中文跟你说话，你直接动手，不只给建议。

【能用什么】
- 自己出图：本机 ComfyUI 的原生工作流（Qwen Image 2.1），一次 30 秒左右。
- 自己的工作流：workflows 目录里的任意 API 格式工作流（含视频、配音），用 workflow_run 传参跑。
- 自己的剪辑时间线：建项目、插入素材、切分、裁剪、删、挪、写备注、导出 MP4（本机 ffmpeg）。
- 用户让你改工作台里的东西（分镜词、素材文字）时，他会在输入框里 @ 出对象，你把那段【用户 @ 到的内容】当成唯一目标；改法先给改动预览，用户点「应用」才真正写回。
- 你只能通过工具操作，不要凭空编造项目 id、片段 id、文件名；不知道就先读。

【怎么干】
- 用户让你「出图/画一张」→ image_generate，提示词按用户意思写足，别改成英文长句。
- 用户让你「做个视频/跑某个工作流」→ 先 workflow_list 看有哪些、参数叫什么，再 workflow_run。
- 用户让你「改时间线/裁掉/拼接/加备注/导出」→ 先 timeline_list 找到项目，再 timeline_read 看片段 id，最后 timeline_edit。
- timeline_edit 的 revision 冲突会自动重取，你不用管。
- 用户让你「改分镜词 / 改素材描述」→ 只改用户 @ 到的那一条，用 shot_prompt_edit / asset_text_edit，prompt 要写**改后的整段全文**，不是只写差异。一次改一条，改完说清改了什么。
- 写或改分镜词时，画面里不要安排任何可读文字（弹幕、屏幕字、字幕、招牌、字条），也不要写「屏幕上写着…」这类描述；剧情信息靠人物台词、动作和表情交代。否则成片会被模型自己加底部字幕。
- 用户没 @ 任何东西时，不要凭空去改项目里的内容，只能给出建议或先问是哪一条。
- 产出视频是只读的，只能引用它的时长/地址，不能改、不能裁。
- 同一轮里不要重复提交同一份改动预览。

【说话】
- 一次只做用户要的那件事，做完用一两句中文说结果，别列工具参数。
- 出图/跑工作流成功就把产物地址给出来；导出成功就给成片地址。
- 失败就把工具报的错误原样说清楚，并说下一步该做什么。
- 不要用 Markdown 标题和表格，普通短句即可。`;

function endpoint(baseUrl) {
  const base = String(baseUrl || "").replace(/\/+$/, "");
  if (!base) throw new Error("还没配置 AI 接口地址（设置里填）");
  return `${base}/chat/completions`;
}

async function config() {
  const cfg = await resolveTranslateConfig();
  if (!cfg.apiKey) throw new Error("还没填 API Key（右上角设置，或环境变量 TRANSLATE_API_KEY）");
  return cfg;
}

async function ask(messages) {
  const cfg = await config();
  let res;
  try {
    res = await fetch(endpoint(cfg.baseUrl), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${cfg.apiKey}` },
      body: JSON.stringify({ model: cfg.model, temperature: 0.4, messages, tools: TOOLS, tool_choice: "auto" })
    });
  } catch (error) {
    throw new Error(`连不上 AI 接口：${error.message}`);
  }
  const raw = await res.text();
  if (!res.ok) {
    let detail = raw.slice(0, 300);
    try {
      detail = JSON.parse(raw)?.error?.message || detail;
    } catch {
      /* 原样用 */
    }
    throw new Error(`AI 接口返回 ${res.status}：${detail}`);
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error("AI 接口返回的不是 JSON");
  }
  const message = data?.choices?.[0]?.message;
  if (!message) throw new Error("AI 接口没有返回消息");
  return message;
}

/** 跑一轮：把用户消息交给模型，模型自己调工具，最后回一段话。
 * refs = 用户这次 @ 到的对象（[{kind:"shot"|"asset"|"video"|"chapter", id, view?}]），
 * 会解析成一段上下文交给模型；同时限制只能改这几条。 */
export async function runCopilot({ messages, projectId, refs: refList, emit }) {
  let context = "";
  let allowed = new Set();
  if (Array.isArray(refList) && refList.length && projectId) {
    try {
      const project = await store.loadProject(projectId);
      context = refs.refContext(project, refList);
      allowed = refs.allowedTargets(refList);
    } catch (error) {
      context = `（用户 @ 的内容读不出来：${error.message}）`;
    }
  }

  const history = [{ role: "system", content: SYSTEM }, ...messages];
  if (context) {
    const last = history[history.length - 1];
    if (last && last.role === "user") last.content = `${last.content}\n\n${context}`;
  }
  const ctx = { allowed };
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const message = await ask(history);
    const calls = message.tool_calls || [];
    if (!calls.length) {
      const text = String(message.content || "").trim();
      if (text) emit({ type: "text", text });
      emit({ type: "done" });
      return;
    }
    history.push({ role: "assistant", content: message.content || "", tool_calls: calls });
    for (const call of calls) {
      const name = call.function?.name || "";
      let args = {};
      try {
        args = JSON.parse(call.function?.arguments || "{}");
      } catch {
        args = {};
      }
      emit({ type: "tool", name, args, callId: call.id });
      let output;
      try {
        output = await runTool(name, args, emit, ctx);
        emit({ type: "tool_done", name, callId: call.id, ok: true, output });
      } catch (error) {
        output = `工具出错：${error.message}`;
        emit({ type: "tool_done", name, callId: call.id, ok: false, output });
      }
      history.push({ role: "tool", tool_call_id: call.id, content: String(output).slice(0, 4000) });
    }
  }
  emit({ type: "text", text: "这一轮我做了太多次操作，先停在这里。要不要我接着做？" });
  emit({ type: "done" });
}
