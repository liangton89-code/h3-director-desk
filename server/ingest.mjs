// 项目文件 → 互动影游骨架
//
// 支持：.txt / .md / .fountain（剧本）、.srt / .vtt（字幕）、.csv / .tsv（分镜表）、
//       .docx（Word 剧本）、.xlsx（Excel 分镜表）、.json（story 或 project 导出）
// 不依赖第三方解析库：docx/xlsx 都是 zip，这里用一个最小的 zip 读取器 + zlib 解开。
import zlib from "node:zlib";

const uid = (p) => `${p}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

/* ---------------- 最小 zip 读取 ---------------- */

export function unzip(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const min = Math.max(0, buf.length - 66000);
  let eocd = -1;
  for (let i = buf.length - 22; i >= min; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("这不是一个 zip/office 文件（找不到目录尾部）");
  const count = buf.readUInt16LE(eocd + 10);
  let ptr = buf.readUInt32LE(eocd + 16);
  const files = new Map();
  for (let i = 0; i < count; i += 1) {
    if (buf.readUInt32LE(ptr) !== 0x02014b50) break;
    const method = buf.readUInt16LE(ptr + 10);
    const compSize = buf.readUInt32LE(ptr + 20);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const localOff = buf.readUInt32LE(ptr + 42);
    const name = buf.slice(ptr + 46, ptr + 46 + nameLen).toString("utf8");
    ptr += 46 + nameLen + extraLen + commentLen;
    if (!name || name.endsWith("/")) continue;
    const localNameLen = buf.readUInt16LE(localOff + 26);
    const localExtraLen = buf.readUInt16LE(localOff + 28);
    const start = localOff + 30 + localNameLen + localExtraLen;
    const raw = buf.slice(start, start + compSize);
    try {
      files.set(name, method === 0 ? raw : zlib.inflateRawSync(raw));
    } catch {
      /* 个别条目坏了就跳过，不影响整体 */
    }
  }
  return files;
}

const decodeEntities = (text) =>
  text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&amp;/g, "&");

/* ---------------- docx ---------------- */

export function docxToText(buffer) {
  const files = unzip(buffer);
  const xml = files.get("word/document.xml");
  if (!xml) throw new Error("docx 里找不到 word/document.xml");
  const text = xml
    .toString("utf8")
    .replace(/<w:tab\/>/g, "\t")
    .replace(/<w:br\/>/g, "\n")
    .replace(/<\/w:p>/g, "\n</w:p>")
    .replace(/<[^>]+>/g, "");
  return decodeEntities(text)
    .split("\n")
    .map((line) => line.replace(/\s+$/g, ""))
    .join("\n");
}

/* ---------------- xlsx ---------------- */

function xlsxShared(files) {
  const xml = files.get("xl/sharedStrings.xml");
  if (!xml) return [];
  const out = [];
  for (const si of xml.toString("utf8").match(/<si[\s\S]*?<\/si>/g) || []) {
    const parts = si.match(/<t[^>]*>[\s\S]*?<\/t>/g) || [];
    out.push(decodeEntities(parts.map((p) => p.replace(/<[^>]+>/g, "")).join("")));
  }
  return out;
}

function colIndex(ref) {
  const letters = String(ref || "").match(/^[A-Z]+/i)?.[0]?.toUpperCase() || "A";
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export function xlsxToRows(buffer) {
  const files = unzip(buffer);
  const shared = xlsxShared(files);
  const sheets = [...files.keys()]
    .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name))
    .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));
  if (!sheets.length) throw new Error("xlsx 里没有工作表");
  const rows = [];
  for (const sheet of sheets) {
    const xml = files.get(sheet).toString("utf8");
    for (const rowXml of xml.match(/<row[\s\S]*?<\/row>/g) || []) {
      const cells = [];
      for (const cellXml of rowXml.match(/<c[\s\S]*?(?:\/>|<\/c>)/g) || []) {
        const ref = (cellXml.match(/r="([A-Z]+\d+)"/) || [])[1] || "";
        const type = (cellXml.match(/t="([^"]+)"/) || [])[1] || "";
        const inside = cellXml.replace(/^<c[^>]*>/, "").replace(/<\/c>$/, "");
        let value = "";
        if (type === "s") {
          const idx = Number((inside.match(/<v>([\s\S]*?)<\/v>/) || [])[1]);
          value = shared[idx] ?? "";
        } else if (type === "inlineStr") {
          value = decodeEntities((inside.match(/<t[^>]*>([\s\S]*?)<\/t>/) || [])[1] || "");
        } else {
          value = decodeEntities((inside.match(/<v>([\s\S]*?)<\/v>/) || [])[1] || "");
        }
        cells[colIndex(ref)] = String(value).trim();
      }
      if (cells.some((cell) => cell && String(cell).trim())) rows.push(cells.map((cell) => cell || ""));
      if (rows.length > 4000) break;
    }
    if (rows.length) break;
  }
  return rows;
}

/* ---------------- csv / srt / 文本 ---------------- */

export function csvToRows(text) {
  const firstLine = text.split(/\r?\n/).find((line) => line.trim()) || "";
  const delim = ["\t", ",", ";", "|"].sort(
    (a, b) => firstLine.split(b).length - firstLine.split(a).length
  )[0];
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        quoted = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === delim) {
      row.push(cell.trim());
      cell = "";
    } else if (ch === "\n") {
      row.push(cell.trim());
      if (row.some((c) => c)) rows.push(row);
      row = [];
      cell = "";
    } else if (ch !== "\r") {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some((c) => c)) rows.push(row);
  return rows;
}

export function srtToText(text) {
  const lines = [];
  for (const block of text.split(/\r?\n\r?\n+/)) {
    for (const line of block.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      if (/^\d+$/.test(trimmed)) continue; // 序号
      if (/-->/.test(trimmed)) continue; // 时间码
      if (/^WEBVTT/i.test(trimmed)) continue;
      lines.push(trimmed.replace(/<[^>]+>/g, ""));
    }
  }
  return lines.join("\n");
}

/** txt 可能是 GBK：UTF-8 解出大量替换符就换 gb18030 再试 */
export function decodeText(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (buf.slice(0, 3).toString("hex") === "efbbbf") return buf.slice(3).toString("utf8");
  const utf8 = buf.toString("utf8");
  const bad = (utf8.match(/\uFFFD/g) || []).length;
  if (bad > Math.max(3, utf8.length * 0.002)) {
    try {
      return new TextDecoder("gb18030").decode(buf);
    } catch {
      return utf8;
    }
  }
  return utf8;
}

/* ---------------- 剧本结构分析 ---------------- */

const SCENE_RE = /^(?:第\s*[0-9零一二三四五六七八九十百]+\s*[集场幕章回]|场\s*[0-9]+|场景\s*[0-9]*|SCENE\s*\d+|INT[.．\s]|EXT[.．\s]|#{1,3}\s|\d{1,3}[.、]\s*[^\d\s])/i;
const META_RE = /^(时间|地点|景别|镜头|画面|美术|道具|服装|音效|音乐|备注|注|提示|字幕|标题|片名|人物|角色|大纲|梗概|集数|时长|日期|编号|名称|金额|价格|单价|数量|合计|总计|联系人|电话|地址|账号|开户|邮箱|工期|周期|期限|版本|单位|品牌|型号|客户|甲方|乙方|供应商|负责人|签名|盖章|审批|报价)\s*[：:]/;
const NARRATOR_RE = /^(旁白|画外音|画外|内心|独白|OS|VO|V\.O\.|字幕|解说)$/i;
const SPEAKER_RE = /^([^\s：:，。！？、；（）()「」“”"']{1,14})\s*[：:]\s*(.+)$/;
const CHOICE_RE = /^(?:[A-Da-d]|[①②③④]|选项\s*[0-9一二三四五六七八九十]|分支\s*[A-Da-d0-9一二三四五六七八九十])\s*[.、:：)）]\s*(\S.{0,40})$/;

function cleanLine(line) {
  return line.replace(/\u00a0/g, " ").replace(/[ \t]+$/g, "").trimEnd();
}

/** 把剧本文本切成分场 + 场内的行（台词/动作） */
export function parseScript(raw) {
  const text = String(raw || "").replace(/\r\n?/g, "\n");
  const lines = text.split("\n").map(cleanLine);
  const scenes = [];
  let current = null;
  let pendingTitleMarked = false;
  const warnings = [];

  const openScene = (title, marked) => {
    current = { title: title.slice(0, 40), marked, lines: [], choices: [] };
    scenes.push(current);
    pendingTitleMarked = marked;
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (current) current.lines.push({ kind: "blank", text: "" });
      continue;
    }
    if (SCENE_RE.test(trimmed) && trimmed.length <= 48) {
      openScene(trimmed.replace(/^#{1,3}\s*/, ""), true);
      continue;
    }
    if (!current) openScene("开场", false);
    if (META_RE.test(trimmed)) {
      current.lines.push({ kind: "meta", text: trimmed });
      continue;
    }
    const choice = trimmed.match(CHOICE_RE);
    if (choice) {
      current.choices.push(choice[1].trim());
      current.lines.push({ kind: "choice", text: choice[1].trim() });
      continue;
    }
    const speaker = trimmed.match(SPEAKER_RE);
    if (speaker && !/^[0-9]/.test(speaker[1]) && speaker[2].length <= 400) {
      const who = speaker[1].trim();
      const say = speaker[2].trim();
      current.lines.push({
        kind: NARRATOR_RE.test(who) ? "narration" : "dialogue",
        speaker: NARRATOR_RE.test(who) ? "" : who,
        text: say
      });
      continue;
    }
    current.lines.push({ kind: "action", text: trimmed });
  }

  // 没有场标记的大段文本：按空行成段，太长再切
  if (scenes.length === 1 && !scenes[0].marked) {
    const only = scenes[0];
    const chunks = [];
    let bucket = [];
    for (const line of only.lines) {
      if (line.kind === "blank") {
        if (bucket.length >= 3) {
          chunks.push(bucket);
          bucket = [];
        }
        continue;
      }
      bucket.push(line);
      if (bucket.length >= 14) {
        chunks.push(bucket);
        bucket = [];
      }
    }
    if (bucket.length) chunks.push(bucket);
    if (chunks.length > 1) {
      scenes.length = 0;
      chunks.forEach((chunk, index) => {
        scenes.push({
          title: (chunk.find((l) => l.text)?.text || `第 ${index + 1} 段`).slice(0, 22),
          marked: false,
          lines: chunk,
          choices: []
        });
      });
      warnings.push("没找到场次标记，按空行和长度自动切成了 %d 段".replace("%d", String(scenes.length)));
    }
  }

  const cleaned = scenes
    .map((scene) => ({
      ...scene,
      lines: scene.lines.filter((line) => line.kind !== "blank")
    }))
    .filter((scene) => scene.lines.some((line) => line.text));
  return { scenes: cleaned, warnings };
}

/* ---------------- 分镜表（表格）分析 ---------------- */

const TABLE_MAP = [
  { keys: ["镜号", "镜头号", "编号", "序号", "shot"], field: "code" },
  { keys: ["场次", "场号", "场景", "章节", "集"], field: "scene" },
  { keys: ["时长", "秒", "duration"], field: "duration" },
  { keys: ["画面", "镜头描述", "描述", "内容", "动作", "视觉", "分镜", "prompt", "提示词"], field: "action" },
  { keys: ["台词", "对白", "字幕", "旁白", "文案", "声音", "audio"], field: "line" },
  { keys: ["角色", "人物", "说话人", "speaker"], field: "speaker" },
  { keys: ["景别", "机位", "运镜"], field: "shot" },
  { keys: ["标题", "镜头名", "名字"], field: "title" }
];

function detectHeader(row) {
  const map = {};
  row.forEach((cell, index) => {
    const text = String(cell || "").toLowerCase().replace(/\s/g, "");
    if (!text) return;
    for (const entry of TABLE_MAP) {
      if (map[entry.field] !== undefined) continue;
      if (entry.keys.some((key) => text.includes(key.toLowerCase()))) {
        map[entry.field] = index;
        return;
      }
    }
  });
  return map;
}

export function parseTable(rows) {
  const warnings = [];
  if (!rows.length) return { scenes: [], warnings: ["表格是空的"] };
  let headerIndex = 0;
  let map = detectHeader(rows[0]);
  if (!map.action && !map.line) {
    // 首行不像表头，再试第二行；都不像就按「第一列编号、第二列画面」硬解
    const second = rows[1] ? detectHeader(rows[1]) : {};
    if (second.action || second.line) {
      headerIndex = 1;
      map = second;
    } else {
      map = { code: 0, action: 1, line: 2 };
      warnings.push("没认出表头，按「镜号 / 画面 / 台词」三列读取");
    }
  }
  const scenes = [];
  const body = rows.slice(headerIndex + 1);
  body.forEach((row, index) => {
    const pick = (field) => (map[field] === undefined ? "" : String(row[map[field]] ?? "").trim());
    const action = pick("action");
    let line = pick("line");
    let speaker = pick("speaker");
    // 台词列里常自带「角色：台词」前缀，和「角色」列同时存在时会把前缀拼两遍
    const inline = line.match(SPEAKER_RE);
    if (inline && inline[2].trim()) {
      const inlineWho = inline[1].trim();
      if (!speaker) speaker = inlineWho;
      if (!speaker || speaker === inlineWho || speaker.includes(inlineWho) || inlineWho.includes(speaker)) {
        line = inline[2].trim();
        speaker = inlineWho;
      }
    }
    if (!action && !line && !pick("title")) return;
    const code = pick("code") || String(index + 1).padStart(2, "0");
    const title = pick("title") || action.slice(0, 22) || line.slice(0, 22) || `镜头 ${code}`;
    const lines = [];
    if (action) lines.push({ kind: "action", text: action });
    if (line) {
      const isNarrator = NARRATOR_RE.test(speaker);
      lines.push({
        kind: speaker && !isNarrator ? "dialogue" : isNarrator ? "narration" : "narration",
        speaker: speaker && !isNarrator ? speaker : "",
        text: line
      });
    }
    const durationText = pick("duration");
    const duration = Number(String(durationText).replace(/[^\d.]/g, ""));
    scenes.push({
      title,
      marked: true,
      code,
      scene: pick("scene"),
      durationMs: Number.isFinite(duration) && duration > 0 ? Math.round(duration * (duration > 200 ? 1 : 1000)) : 0,
      lines,
      choices: []
    });
  });
  if (!scenes.length) warnings.push("表格里没读到有效行");
  return { scenes, warnings };
}

/* ---------------- 汇总分析 ---------------- */

export function summarize(scenes, warnings) {
  const speakers = new Set();
  let dialogues = 0;
  let choices = 0;
  for (const scene of scenes) {
    for (const line of scene.lines) {
      if (line.kind === "dialogue" && line.speaker) speakers.add(line.speaker);
      if (line.kind === "dialogue" || line.kind === "narration") dialogues += 1;
    }
    choices += scene.choices?.length || 0;
  }
  return {
    scenes: scenes.length,
    dialogues,
    choices,
    speakers: [...speakers].slice(0, 12),
    warnings
  };
}

/** 统一入口：拿到文件名 + 二进制 → { kind, text?, scenes, warnings } */
export function analyzeFile(name, buffer) {
  const lower = String(name || "").toLowerCase();
  if (lower.endsWith(".docx")) {
    const text = docxToText(buffer);
    const { scenes, warnings } = parseScript(text);
    return { kind: "docx", text, scenes, warnings };
  }
  if (lower.endsWith(".xlsx")) {
    const rows = xlsxToRows(buffer);
    const { scenes, warnings } = parseTable(rows);
    return { kind: "xlsx", scenes, warnings };
  }
  const text = decodeText(buffer);
  if (lower.endsWith(".srt") || lower.endsWith(".vtt")) {
    const plain = srtToText(text);
    const { scenes, warnings } = parseScript(plain);
    return { kind: "srt", text: plain, scenes, warnings };
  }
  if (lower.endsWith(".csv") || lower.endsWith(".tsv")) {
    const { scenes, warnings } = parseTable(csvToRows(text));
    return { kind: "csv", scenes, warnings };
  }
  if (lower.endsWith(".json")) {
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error("这个 json 解析不了");
    }
    if (Array.isArray(data?.nodes) && data.startNodeId) return { kind: "story", story: data, scenes: [], warnings: [] };
    if (Array.isArray(data?.chapters)) return { kind: "project", project: data, scenes: [], warnings: [] };
    throw new Error("json 既不是互动 story 也不是 H3 项目");
  }
  // 兜底都当剧本文本
  const { scenes, warnings } = parseScript(text);
  return { kind: "txt", text, scenes, warnings };
}

/* ---------------- 生成互动影游骨架 ---------------- */

const pad = (n) => String(n).padStart(2, "0");

/**
 * branch:
 *  linear     纯线性（一场一节点）
 *  auto       按文本里识别到的选项块生成分支（默认）
 *  checkpoint 每隔 interval 个节点埋一个「待补选择点」
 */
export function buildStory({ title, aspect = "16:9", intro = "", scenes, branch = "auto", interval = 4 }) {
  const nodes = [];
  const endings = [];
  const anchors = [];

  const pushEnding = (label) => {
    const node = {
      id: uid("n"),
      code: pad(scenes.length + endings.length + 1),
      title: label,
      kind: "ending",
      dialogue: "",
      speaker: "",
      media: { kind: "none", rel: "", posterRel: "", audioRel: "", durationMs: 0 },
      next: "",
      choices: [],
      events: [],
      position: { x: 0, y: 0 },
      ending: { kind: "good", title: label, text: "" }
    };
    endings.push(node);
    return node;
  };

  scenes.forEach((scene, index) => {
    const dialogues = scene.lines.filter((line) => line.kind === "dialogue" || line.kind === "narration");
    const actions = scene.lines.filter((line) => line.kind === "action");
    const metas = scene.lines.filter((line) => line.kind === "meta");
    const speaker = dialogues.find((line) => line.speaker)?.speaker || "";
    const dialogueText = dialogues
      .map((line) => {
        if (!line.speaker) return line.text;
        // 台词正文里如果已经写了同一句说话人前缀，就不再重复加一遍
        const already = line.text.match(/^([^\s：:]{1,14})\s*[：:]/);
        return already && (already[1] === line.speaker || line.speaker.includes(already[1])) ? line.text : `${line.speaker}：${line.text}`;
      })
      .join("\n");
    const noteText = [...metas, ...actions].map((line) => line.text).join("\n").slice(0, 600);
    const node = {
      id: uid("n"),
      code: scene.code || pad(index + 1),
      title: scene.title || `第 ${index + 1} 段`,
      kind: "scene",
      dialogue: dialogueText || actions.map((line) => line.text).join("\n"),
      speaker,
      note: noteText,
      media: {
        kind: "none",
        rel: "",
        posterRel: "",
        audioRel: "",
        durationMs: scene.durationMs || Math.min(15000, Math.max(3000, Math.round((dialogueText.length || 60) * 120)))
      },
      next: "",
      choices: [],
      events: [],
      position: { x: 0, y: 0 }
    };
    nodes.push(node);
    anchors.push({ node, scene });
  });

  const mainEnding = pushEnding("结局 · 未命名");

  // 串主线
  for (let i = 0; i < nodes.length; i += 1) nodes[i].next = nodes[i + 1]?.id || mainEnding.id;

  // 文本里的选项块 → 真分支（选项各带一个分支节点，出口接回主线）
  if (branch === "auto") {
    for (const { node, scene } of anchors) {
      if (!scene.choices?.length || scene.choices.length < 2) continue;
      const options = scene.choices.slice(0, 4);
      const after = node.next;
      const insertAt = nodes.indexOf(node) + 1;
      node.choices = options.map((label, optionIndex) => {
        const branchNode = {
          id: uid("n"),
          code: `${node.code}-${optionIndex + 1}`,
          title: `〈待补分支〉${label.slice(0, 16)}`,
          kind: "scene",
          dialogue: label,
          speaker: "",
          media: { kind: "none", rel: "", posterRel: "", audioRel: "", durationMs: 4000 },
          next: after,
          choices: [],
          events: [],
          position: { x: 0, y: 0 }
        };
        nodes.splice(insertAt + optionIndex, 0, branchNode);
        return {
          label: label.slice(0, 40),
          targetNodeId: branchNode.id,
          conditions: [],
          effects: [],
          hidden: false,
          once: false,
          note: "从文件里识别出的选项，分支内容待补"
        };
      });
      node.next = "";
    }
  }

  // 每隔 N 个节点埋一个待补选择点
  if (branch === "checkpoint") {
    const step = Math.max(2, Math.min(12, Number(interval) || 4));
    let count = 0;
    for (const node of [...nodes]) {
      if (node.kind !== "scene" || node.choices.length) continue;
      count += 1;
      if (count % step !== 0) continue;
      const after = node.next;
      if (!after) continue;
      const altTarget = nodes.find((candidate) => candidate.id === after)?.next || mainEnding.id;
      const sideNode = {
        id: uid("n"),
        code: `${node.code}-b`,
        title: "〈待补支线〉",
        kind: "scene",
        dialogue: "（这里写另一条路：给这个选项配一段画面和台词）",
        speaker: "",
        media: { kind: "none", rel: "", posterRel: "", audioRel: "", durationMs: 4000 },
        next: altTarget,
        choices: [],
        events: [],
        position: { x: 0, y: 0 }
      };
      nodes.splice(nodes.indexOf(node) + 1, 0, sideNode);
      node.choices = [
        { label: "继续（原主线）", targetNodeId: after, conditions: [], effects: [], hidden: false, once: false },
        { label: "另一条路（待补）", targetNodeId: sideNode.id, conditions: [], effects: [], hidden: false, once: true }
      ];
      node.next = "";
    }
  }

  const all = [...nodes, ...endings];
  return {
    version: 2,
    id: uid("story"),
    title: title || "未命名互动影游",
    intro,
    aspect,
    cover: "",
    source: "file",
    startNodeId: all[0]?.id || "",
    variables: [],
    items: [],
    nodes: all,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
}
