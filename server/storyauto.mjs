// 「创作流程」自动流水线：保存选题后依次生成 大纲 → 每集剧本 → 每集审核(必要时修正) → 每集落成章节 → 拆分镜表 → 逐镜出 H3 提示词（自动关联素材与音色）。
// 每个阶段由当前接入的 AI 副驾（DSH / 豆包）按技能规则产出 JSON，服务端校验落盘；
// 后台任务按项目记录进度，前端轮询 /story/auto-status 展示，项目数据随时可读。
import * as store from "./store.mjs";
import * as storyline from "./storyline.mjs";
import * as agentchat from "./agentchat.mjs";
import * as storyboard from "./storyboard.mjs";
import * as assetshelf from "./assetshelf.mjs";
import * as llm from "./llm.mjs";

const jobs = new Map();

function snapshot(job) {
  return {
    running: job.running,
    stage: job.stage,
    message: job.message,
    done: job.done,
    total: job.total,
    episode: job.episode,
    totalEpisodes: job.totalEpisodes,
    error: job.error,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt
  };
}

export function status(projectId) {
  const job = jobs.get(projectId);
  if (!job) {
    return {
      running: false,
      stage: "",
      message: "",
      done: 0,
      total: 0,
      episode: 0,
      totalEpisodes: 0,
      error: "",
      startedAt: "",
      finishedAt: ""
    };
  }
  return snapshot(job);
}

async function ask(job, prompt, label) {
  if (!job.running) throw new Error("已取消");
  job.message = label;
  const fullPrompt =
    prompt +
    "\n\n【回复要求】只输出一个 JSON 对象，不要解释，不要 markdown 代码块，不要调用任何工具。";
  let parsed = null;
  for (let attempt = 0; attempt < 2 && !parsed; attempt += 1) {
    const raw = await agentchat.runAgentText({
      prompt: attempt
        ? fullPrompt + "\n\n注意：上一次没有返回合法 JSON，请只输出一个 JSON 对象，不要任何其他文字。"
        : fullPrompt,
      projectId: job.projectId,
      projectTitle: job.title,
      agentKey: job.agentKey,
      sessionId: job.sessionId
    });
    parsed = agentchat.extractJsonObject(raw);
  }
  if (!parsed) throw new Error(`${label}：模型没有返回可用的 JSON`);
  return parsed;
}

async function askValid(job, prompt, label, validate) {
  let lastError = "";
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const text = attempt
      ? `${prompt}\n\n上一次的结果没有通过校验：${lastError}。请按规则修正后重新输出完整 JSON。`
      : prompt;
    const data = await ask(job, text, label);
    try {
      return await validate(data);
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
  }
  throw new Error(`${label}：${lastError}`);
}

// 收尾：only 模式跑完指定一步就停，不留半个运行中的任务
function finish(job, message) {
  job.running = false;
  job.error = "";
  job.stage = "done";
  job.done = job.total;
  job.message = message;
  job.finishedAt = new Date().toISOString();
}

/** ⑥ 分镜表 → ⑦ 逐镜 H3 提示词：只补没镜头的场、没词的镜，已有可能的不覆盖 */
async function boardAndPrompts(job, project, episodes = null) {
  const all = (project.chapters || []).filter((chapter) => String(chapter.script || "").trim());
  const picked = episodes && episodes.length
    ? all.filter((chapter) => episodes.some((no) => String(chapter.title || "").startsWith(`第${no}集`)))
    : all;
  for (const chapter of picked) {
    const shots = chapter.shots || [];
    if (!shots.length) {
      job.total += 1;
      job.message = `「${chapter.title}」：拆分镜表`;
      const ctx = await storyboard.boardContext({ project, chapter });
      await askValid(job, `${ctx.system}\n\n${ctx.input}`, job.message, async (data) => {
        const made = await storyboard.saveBoard({ project, chapter, data, replace: false });
        if (!made.length) throw new Error("没有拆出镜头");
        return made;
      });
      job.done += 1;
    }
    for (const shot of chapter.shots || []) {
      if (String(shot.prompt || "").trim()) continue;
      job.total += 1;
      job.message = `「${chapter.title}」第 ${shot.no} 镜：生成 H3 提示词`;
      const ctx = await storyboard.shotPromptContext({ project, chapter, shot });
      await askValid(job, `${ctx.system}\n\n${ctx.input}`, job.message, async (data) => {
        const result = await storyboard.writeShotPrompt({ project, chapter, shot, data });
        if (!String(result.prompt || "").trim()) throw new Error("提示词为空");
        return result;
      });
      job.done += 1;
    }
  }
  return picked.length;
}

async function runJob(job) {
  const project = await store.loadProject(job.projectId);
  const startStory = storyline.storyOf(project);
  if (!startStory.topic) throw new Error("先保存①选题，再自动生成");
  const total = job.totalEpisodes;
  const fromSource = Boolean(startStory.source?.text);
  const sectionCount = fromSource ? storyline.splitSource(startStory.source.text).length : 0;

  // 只补分镜表与逐镜提示词：给「落成章节」后面接着用，不动剧本与审核
  if (job.only === "storyboard") {
    job.stage = "storyboard";
    const count = await boardAndPrompts(job, project, job.fromEpisode ? [job.fromEpisode] : null);
    finish(job, count ? "分镜表与逐镜提示词已生成，去分镜台看词" : "没有可拆的场次：先落成章节");
    return;
  }

  // 素材导入：从剧本/选题/大纲自动分析出角色、场景、道具，后续分镜直接可用。
  // 注意不能用「项目里已经有没有素材」当条件：项目若沿用了别的剧的资产库，
  // 条件永远为假，本片的角色场景就永远建不出来，分镜自然对不上素材。
  job.stage = "assets";
  const needNames = [];
  for (const ch of startStory.outline?.characters || []) if (ch?.name) needNames.push(String(ch.name).trim());
  for (const ep of Object.values(startStory.episodes || {})) {
    for (const p of ep?.places || []) if (p?.name) needNames.push(String(p.name).trim());
    for (const p of ep?.props || []) if (p?.name) needNames.push(String(p.name).trim());
  }
  const haveNames = new Set((project.assets || []).map((a) => String(a.name || "").trim()));
  const missingNames = [...new Set(needNames.filter(Boolean))].filter((n) => !haveNames.has(n));
  const noAssetsAtAll = !(project.assets || []).some((a) => ["character", "scene", "prop"].includes(a.type));
  if (missingNames.length || noAssetsAtAll) {
    job.total += 1;
    job.message = "素材导入：从剧本分析角色、场景、道具";
    const ctx = await assetshelf.analyzeContext({ project });
    const mustList = missingNames.length
      ? `\n\n【本片缺这几个资产，必须都给出来，名称照抄】${missingNames.join("、")}`
      : "";
    await askValid(job, `${ctx.system}\n\n${ctx.input}${mustList}`, job.message, async (data) => {
      const result = await assetshelf.applyAnalyze({ project, data });
      const list = (result.assets || []).filter((a) => ["character", "scene", "prop"].includes(a.type));
      if (!list.length) throw new Error("没有分析出角色、场景或道具");
      return result;
    });
    project.assets = (await store.loadProject(job.projectId)).assets || [];
    job.done += 1;
  }

  // ② 大纲
  job.stage = "outline";
  job.episode = 0;
  if (!startStory.outline) {
    let outline;
    if (fromSource) {
      const ctx = await storyline.outlineFromScriptContext({ project });
      const briefs = [];
      for (let i = 0; i < ctx.parts.length; i += 1) {
        const part = ctx.parts[i];
        const data = await ask(
          job,
          `${part.system}\n\n${part.input}`,
          `创作大纲：提炼第 ${i + 1}/${ctx.parts.length} 集摘要`
        );
        const eps = Array.isArray(data?.episodes) ? data.episodes : [];
        briefs.push(...eps);
      }
      const aggregate = ctx.aggregate.map((item) => item.system).join("\n\n");
      outline = await ask(
        job,
        [
          ctx.guide,
          aggregate,
          `【分集摘要】\n${JSON.stringify({ episodes: briefs })}`,
          ctx.extra,
          `【输出要求】只输出一个大纲 JSON 对象，键只用 characters、setting、logline、coreConflict、synopsis、want、need、flaw、worldRules、acts、rhythm、satisfaction、endingDesign、emotionAnchor、episodes、paywalls。episodes 必须写满 ${total} 集（number 从 1 连续到 ${total}）；已有的分集摘要优先采用，缺的集按选题与故事线补齐。`
        ]
          .filter(Boolean)
          .join("\n\n"),
        "创作大纲：合并角色、故事线、结局与分集目录"
      );
    } else {
      const ctx = await storyline.outlineContext({ project });
      outline = await ask(job, `${ctx.system}\n\n${ctx.input}`, "创作大纲：生成完整大纲");
    }
    await storyline.saveOutline({ project, outline });
  }
  job.done = 1;
  if (job.only === "outline") {
    finish(job, "分集大纲已生成，接着点③生成剧本");
    return;
  }

  // ③ 分集剧本 → ④ 审核（需要则修正并复审） → ⑤ 落章
  const onlyNo = job.only && job.fromEpisode ? Math.max(1, Math.min(total, job.fromEpisode)) : 0;
  for (let no = onlyNo || 1; no <= (onlyNo || total); no += 1) {
    job.episode = no;

    let ep = storyline.storyOf(project).episodes[String(no)];
    if (!ep?.scenes?.length) {
      job.stage = "script";
      const useSource = fromSource && no <= sectionCount;
      const ctx = useSource
        ? await storyline.episodeFromScriptContext({ project, number: no })
        : await storyline.episodeContext({ project, number: no });
      const data = await ask(job, `${ctx.system}\n\n${ctx.input}`, `第 ${no}/${total} 集：生成分集剧本`);
      await storyline.saveEpisode({ project, number: no, json: data });
    }
    job.done += 1;
    if (job.only === "episode") {
      finish(job, `第 ${no} 集剧本已生成，接着点④审核`);
      return;
    }

    job.stage = "review";
    const initial = storyline.storyOf(project).episodes[String(no)];
    if (!initial?.review) {
      const ctx = await storyline.reviewContext({ project, number: no });
      const data = await ask(job, `${ctx.system}\n\n${ctx.input}`, `第 ${no}/${total} 集：审核剧本`);
      await storyline.saveReview({ project, number: no, json: data });
    }
    for (let round = 0; round < 2; round += 1) {
      const current = storyline.storyOf(project).episodes[String(no)];
      if (!current?.review?.needsRevision) break;
      job.message = `第 ${no}/${total} 集：修正剧本问题（第 ${round + 1} 轮）`;
      const fixCtx = await storyline.reviewContext({ project, number: no, fix: true });
      const fixed = await ask(job, `${fixCtx.system}\n\n${fixCtx.input}`, job.message);
      await storyline.saveReview({ project, number: no, json: fixed, fix: true });
      const reCtx = await storyline.reviewContext({ project, number: no });
      const recheck = await ask(job, `${reCtx.system}\n\n${reCtx.input}`, `第 ${no}/${total} 集：复审剧本`);
      await storyline.saveReview({ project, number: no, json: recheck });
    }
    job.done += 1;
    if (job.only === "review") {
      finish(job, `第 ${no} 集审核完成`);
      return;
    }

    job.stage = "apply";
    const prefix = `第${no}集`;
    const hasChapters = (project.chapters || []).some((chapter) => String(chapter.title || "").startsWith(prefix));
    if (!hasChapters) {
      job.message = `第 ${no}/${total} 集：落成章节`;
      await storyline.applyEpisode({ project, number: no, replace: false });
    }
    job.done += 1;

    // ⑥ 分镜表 → ⑦ 逐镜 H3 提示词（出词时自动带 refPlan 与音色）
    job.stage = "storyboard";
    await boardAndPrompts(job, project, [no]);
  }

  const finalStory = storyline.storyOf(project);
  let pending = 0;
  for (let i = 1; i <= total; i += 1) {
    if (finalStory.episodes[String(i)]?.review?.needsRevision) pending += 1;
  }
  finish(
    job,
    pending
      ? `自动生成结束，有 ${pending} 集仍有审核问题，请检查`
      : "全部完成：大纲、分集剧本、审核、落章与分镜提示词已生成"
  );
}

export async function start({ projectId, agentKey = "", sessionId = "", only = "", fromEpisode = 0 }) {
  const current = jobs.get(projectId);
  if (current?.running) return { started: false, ...snapshot(current) };
  const stage = String(only || "").trim();
  if (stage && !["outline", "episode", "review", "storyboard"].includes(stage)) {
    throw Object.assign(new Error(`不认识的阶段：${stage}`), { status: 400 });
  }
  // 没指定 pod 时优先走本机直连模型：一次 HTTP 就有结果，不抢豆包窗口，也不会卡在等窗口回复
  const wantedKey = String(agentKey || "") || (llm.status().ready ? "api" : "");
  await agentchat.pickOnlineAgent(wantedKey);
  const project = await store.loadProject(projectId);
  const topic = storyline.storyOf(project).topic;
  if (!topic) throw Object.assign(new Error("先保存①选题，再自动生成"), { status: 400 });
  const total = Math.max(1, Math.min(200, Number(topic.totalEpisodes) || 1));
  const job = {
    running: true,
    only: stage,
    fromEpisode: Math.max(0, Math.min(total, Number(fromEpisode) || 0)),
    projectId,
    agentKey: String(wantedKey || ""),
    sessionId: String(sessionId || ""),
    title: project.title || "",
    stage: "prepare",
    message: "准备自动生成…",
    done: 0,
    total: 1 + total * 3,
    episode: 0,
    totalEpisodes: total,
    error: "",
    startedAt: new Date().toISOString(),
    finishedAt: ""
  };
  jobs.set(projectId, job);
  void runJob(job).catch((error) => {
    job.running = false;
    job.error = error instanceof Error ? error.message : String(error);
    job.message = `已停止：${job.error}`;
    job.finishedAt = new Date().toISOString();
  });
  return { started: true, ...snapshot(job) };
}

/** 手动停止：下一处 ask 就会抛「已取消」，面板立刻不再显示「写剧本中」 */
export function cancel(projectId) {
  const job = jobs.get(projectId);
  if (!job) return { ok: true, running: false };
  if (job.running) {
    job.running = false;
    job.stage = "done";
    job.message = "已手动停止";
    job.error = "";
    job.finishedAt = new Date().toISOString();
  }
  return { ok: true, ...snapshot(job) };
}
