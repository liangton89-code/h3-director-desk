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

const SCENE_RE = /^(?:第\s*[0-9零一二三四五六七八九十百]+\s*[集场幕章回]|场\s*[0-9]+|场景\s*[0-9]*|SCENE\s*\d+|INT[.．\s]|EXT[.．\s]|\d{1,3}[.、]\s*[^\d\s])/i;
// markdown 小标题只有写了场/幕/集/章才算分场，`## 1.2 产品定位` 这种是章节，不是场
const MD_SCENE_RE = /^#{1,6}\s*(?:第\s*[0-9零一二三四五六七八九十百]+\s*[集场幕章回]|[Ee]?[Pp]\s*\d+|Scene\s*\d+|场\s*\d+|.*?(?:场|幕)\s*[0-9一二三四五六七八九十]*)/;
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
    if (MD_SCENE_RE.test(trimmed) && trimmed.length <= 48) {
      openScene(stripMd(trimmed), true);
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

/* ---------------- 策划文档（立项文档）结构分析 ---------------- */

const MD_HEAD = /^(#{1,6})\s+(.+)$/;
const CN_HEAD = /^([一二三四五六七八九十]+)、\s*(.+)$/;
const NUM_HEAD = /^(\d+(?:\.\d+)*)[.、]?\s+(.+)$/;
const LEVEL_HEAD = /^(?:关卡\s*(\d+)|第\s*(\d+)\s*[关章节幕])\s*[·:：、.\s]*(.*)$/;
const CHOICE_LINE = /^(?:核心)?(?:抉择|选择|分支|选项)\s*(?:[（(][^）)]{0,10}[）)])?\s*[:：—–\-]{1,2}\s*(.+)$/;
const HOOK_LINE = /^(钩子|画面|场景|开场|代价|后果|碎片|状态|死胡同判定|锁定条件)\s*[:：]\s*(.+)$/;
/** 关卡玩法：文档里会写「玩法：限时 QTE，8 秒内点中」这类 */
const GAMEPLAY_LINE = /^(?:关卡玩法|玩法类型|玩法|交互形式|交互玩法|核心机制|机制)\s*[:：]\s*(.+)$/;
/** 分镜 / 画面提示词：单独收，不跟画面描述一起被截断 */
const PROMPT_LINE = /^(?:分镜提示词|画面提示词|出图提示词|镜头提示词|生图提示词|图像提示词|视频提示词|提示词|prompt)\s*[:：]\s*(.*)$/i;
/** 提示词正文到哪里为止：遇到别的字段名就断 */
const FIELD_KEY_LINE = /^(钩子|碎片|核心抉择|抉择|代价|状态|死胡同判定|锁定条件|玩法|关卡玩法|交互形式|交互玩法|台词|对白|字幕|备注|说明|演出|音效|音乐|时长|画幅|镜头|场景|转场)\s*[:：]/;
/** 独立分镜稿的段标记：【段C01】/【镜1】/【镜头3-2】—— 一行就是一镜的提示词开头 */
const SHOT_TAG_LINE = /^【(?:段|镜|镜头)\s*[^】]{0,26}】/;
/** markdown 代码围栏：解析时直接跳过，不能吃进提示词正文 */
const FENCE_LINE = /^\s*```/;
/** 这些行是「字段」不是「对白」，判断是不是策划文档时不能算说话人 */
const isFieldLine = (plain) =>
  PROMPT_LINE.test(plain) ||
  HOOK_LINE.test(plain) ||
  CHOICE_LINE.test(plain) ||
  FIELD_KEY_LINE.test(plain) ||
  SHOT_TAG_LINE.test(plain) ||
  /^(参考图清单|音频参考|主体定义|声音约束|目标视频|运镜|分镜表)\s*[:：]/.test(plain) ||
  /^[a-z][a-z_]{2,30}\s*:$/.test(plain);

/** 把文档里的玩法描述认成节点类型；认不出就还是剧情 */
function detectGameplay(raw) {
  const text = String(raw || "").trim();
  if (!text) return null;
  const sec = text.match(/(\d+(?:\.\d+)?)\s*(?:秒|s\b|sec)/i);
  const timeLimitMs = sec ? Math.max(1000, Math.min(30000, Math.round(Number(sec[1]) * 1000))) : 0;
  if (/qte|限时|抢按|连点|连击|限次|反应|点中|按对/i.test(text)) {
    return { kind: "qte", label: text, timeLimitMs: timeLimitMs || 8000 };
  }
  if (/探索|移动|走动|环视|寻物|找线索|热点|点击查找|巡视|观察/i.test(text)) {
    return { kind: "explore", label: text, timeLimitMs: 0 };
  }
  if (/解谜|拖拽|拖动|组合|拼合|合成|道具|分类|连线|归位/i.test(text)) {
    return { kind: "drag", label: text, timeLimitMs: 0 };
  }
  return { kind: "scene", label: text, timeLimitMs };
}

/**
 * 从一句「核心抉择」里拆出选项标签。能认全三种写法：
 *   1) 弹幕账号是师傅的名——查 / 当重名 / 反查来源          → 3 个
 *   2) 是否在暴雨中抢回材料——抢则暴露自己在场，不抢则真相被冲走 → 抢（暴露自己在场） / 不抢（真相被冲走）
 *   3) 是否掉包——掉包则保人，但也成了伪证                  → 掉包（保人） / 不掉包
 * 只写清了一个方向时，用「不X / X」补出对偶，保证每关至少两条路。
 */
function splitChoiceLabels(text) {
  const flat = (item) => stripMd(item).replace(/[。；;，,]+$/, "").trim();
  const cut = (item, n) => {
    const s = String(item || "").trim();
    if (s.length <= n) return s;
    let out = s.slice(0, n);
    // 别把引号截成半边：「是林澈第一次"反抗一」→「是林澈第一次」
    if ((out.match(/["“”]/g) || []).length % 2 === 1) {
      out = out.slice(0, out.search(/["“”][^"“”]*$/));
    }
    out = out.replace(/[，,、；;：:—–\-（(“"'‘\s]+$/, "");
    return out || s.slice(0, n);
  };

  const explicit = flat(text)
    .split(/\s*[\/／|｜]\s*/)
    .map(flat)
    .filter((item) => item && !/^[-—–]+$/.test(item));
  if (explicit.length >= 2) {
    return [...new Set(
      explicit.map((item) => {
        const dash = item.split(/\s*[—–]{1,2}\s*/);
        const tail = dash[dash.length - 1].trim() || item;
        return cut(flat(tail), 24);
      })
    )].slice(0, 4);
  }

  // 「是否X——A则…，B则…」：破折号后面才是各个走向
  const parts = flat(text).split(/\s*[—–]{1,2}\s*/);
  const tail = (parts.length > 1 ? parts[parts.length - 1] : parts[0]) || "";
  const pairs = [];
  for (const clause of tail.split(/[，,；;]/)) {
    const item = clause.trim();
    if (!item) continue;
    const then = item.match(/^(.{1,14}?)则(.+)$/);
    if (then) {
      pairs.push({ label: then[1].trim(), hint: then[2].trim() });
      continue;
    }
    const either = item.match(/^(?:要么|要不|或者|也可以)\s*(.{1,14})$/);
    if (either) pairs.push({ label: either[1].trim(), hint: "" });
  }

  const picked = [];
  const push = (label, hint) => {
    const name = cut(flat(label), 14);
    if (!name) return;
    if (picked.some((item) => item.label === name)) return;
    picked.push({ label: name, hint: cut(flat(hint || "").replace(/^(?:是|会|就|也|则)/, ""), 12) });
  };
  pairs.forEach((pair) => push(pair.label, pair.hint));

  // 只写了一个方向（「抢则…」「掉包则…」）：补出相反的那条路
  if (picked.length === 1) {
    const only = picked[0];
    if (/^不/.test(only.label) && only.label.length > 1) {
      picked.unshift({ label: only.label.slice(1), hint: "" });
    } else if (!/^不/.test(only.label)) {
      picked.push({ label: `不${only.label}`, hint: "" });
    }
  }

  return picked.slice(0, 4).map((item) => cut(item.hint ? `${item.label}（${item.hint}）` : item.label, 24));
}

/** 去掉 markdown 装饰，留下能读的正文 */
function stripMd(line) {
  return String(line || "")
    .replace(/^>\s?/, "")
    .replace(/^[-*+]\s+/, "")
    .replace(/^\d+[.、]\s+/, "")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/`(.+?)`/g, "$1")
    .replace(/^#+\s*/, "")
    .trim();
}

function isTableRow(line) {
  return /^\|.*\|$/.test(String(line).trim());
}

/**
 * 文本像不像「立项级策划文档」：
 * 有关卡/章节标题、结局清单表、抉择机制这类策划词，而且几乎没有「角色：台词」对白。
 */
export function isDesignDoc(raw) {
  const text = String(raw || "").replace(/\r\n?/g, "\n");
  const lines = text.split("\n");
  if (lines.length < 6) return false;
  let levelHeads = 0;
  let heads = 0;
  let tables = 0;
  let dialogues = 0;
  let shotHits = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (FENCE_LINE.test(trimmed)) continue;
    if (MD_HEAD.test(trimmed) || CN_HEAD.test(trimmed) || NUM_HEAD.test(trimmed)) heads += 1;
    if (LEVEL_HEAD.test(stripMd(trimmed)) && /关|章|幕/.test(stripMd(trimmed).slice(0, 8))) levelHeads += 1;
    if (isTableRow(trimmed)) tables += 1;
    const plain = stripMd(trimmed);
    if (PROMPT_LINE.test(plain) || SHOT_TAG_LINE.test(plain)) {
      shotHits += 1;
      continue;
    }
    // 字段行（分镜提示词 / 钩子 / 抉择 / 参考图清单 / 声音约束 / 英文字段名）不是对白
    if (isFieldLine(plain)) continue;
    const speaker = trimmed.match(SPEAKER_RE);
    if (speaker && !/^[0-9]/.test(speaker[1]) && !META_RE.test(trimmed)) dialogues += 1;
  }
  // 独立分镜稿：没几关标题、全篇是提示词/段标记，也必须走策划文档解析，不能当剧本切
  if (shotHits >= 3 && dialogues < 6) return true;
  if (shotHits >= 2 && levelHeads >= 1 && dialogues < 12) return true;
  const designWords = /(关卡设计|结局清单|机制|系统|抉择|分支叙事|产品定位|核心卖点|判定逻辑|世界观|时间线|策划)/.test(text);
  // 有明显关卡/章节骨架 + 策划词，且对白很少 → 当策划文档；剧本（对白多）仍走剧本解析
  if (levelHeads >= 3 && dialogues < 6) return true;
  if (designWords && heads >= 5 && dialogues < Math.max(4, heads * 0.3) && tables >= 2) return true;
  return false;
}

/** 从策划文档里抽「关卡 / 抉择 / 结局清单」 */
export function parseDesign(raw) {
  const text = String(raw || "").replace(/\r\n?/g, "\n");
  const lines = text.split("\n");
  const blocks = [];
  let current = { level: 0, title: "", lines: [] };

  for (const rawLine of lines) {
    const line = rawLine.replace(/\u00a0/g, " ").trimEnd();
    const trimmed = line.trim();
    if (FENCE_LINE.test(trimmed)) continue;
    let head = null;
    let level = 0;
    const md = trimmed.match(MD_HEAD);
    if (md) {
      head = md[2].trim();
      level = md[1].length;
    } else {
      const cn = trimmed.match(CN_HEAD);
      if (cn) {
        head = cn[2].trim();
        level = 2;
      } else {
        const num = trimmed.match(NUM_HEAD);
        if (num && num[2].length <= 40 && !/[。；]$/.test(num[2])) {
          head = num[2].trim();
          level = num[1].split(".").length + 1;
        }
      }
    }
    // 【段C01】这类镜标记只是「一镜的开头」，不是关卡/章节边界，留在本关里当提示词
    if (head && SHOT_TAG_LINE.test(head)) {
      current.lines.push(head);
      continue;
    }
    if (head) {
      if (current.title || current.lines.length) blocks.push(current);
      current = { level, title: head, lines: [] };
      continue;
    }
    current.lines.push(line);
  }
  if (current.title || current.lines.length) blocks.push(current);

  const warnings = [];
  const levels = [];
  const endings = [];
  let branches = 0;

  const cleanLines = (arr) => arr.map((l) => l.trim()).filter((l) => l && !/^[-=*_]{3,}$/.test(l));

  for (const block of blocks) {
    const title = stripMd(block.title);
    const body = cleanLines(block.lines);
    if (!title) continue;

    // 关卡块
    if (LEVEL_HEAD.test(title) && /^(?:关卡|第\s*\d+\s*[关章节幕])/.test(title)) {
      const choices = [];
      const notes = [];
      const talks = [];
      let gameplayRaw = "";
      const promptList = [];
      const pictureLines = [];
      let inPrompt = -1;
      for (const line of body) {
        const plain = stripMd(line);
        if (!plain) continue;

        // 【段C01】/【镜2】这类标记 = 这一镜提示词的开头
        if (SHOT_TAG_LINE.test(plain)) {
          const last = promptList[promptList.length - 1];
          // 有的文件标题行和围栏内首行是同一句，别拆成两镜
          if (last && String(last).split("\n")[0].trim() === plain) {
            inPrompt = promptList.length - 1;
            continue;
          }
          promptList.push(plain);
          inPrompt = promptList.length - 1;
          continue;
        }
        // 分镜提示词：一条 = 一个场景（一关可以有多条），同一条可跨多行，直到撞上别的字段名
        const promptHit = plain.match(PROMPT_LINE);
        if (promptHit) {
          promptList.push((promptHit[1] || "").trim());
          inPrompt = promptList.length - 1;
          continue;
        }
        if (inPrompt >= 0) {
          if (!FIELD_KEY_LINE.test(plain) && !CHOICE_LINE.test(plain) && !isTableRow(line)) {
            promptList[inPrompt] = promptList[inPrompt] ? `${promptList[inPrompt]}\n${plain}` : plain;
            continue;
          }
          inPrompt = -1;
        }

        // 玩法
        const playHit = plain.match(GAMEPLAY_LINE);
        if (playHit) {
          gameplayRaw = playHit[1].trim();
          notes.push(plain);
          continue;
        }

        if (isTableRow(line)) continue;
        const choice = plain.match(CHOICE_LINE);
        if (choice) {
          const labels = splitChoiceLabels(choice[1]);
          if (labels.length >= 2) {
            choices.push(...labels);
            notes.push(plain);
            continue;
          }
        }
        const hook = plain.match(HOOK_LINE);
        if (hook) {
          notes.push(`${hook[1]}：${hook[2]}`);
          // 「画面：」「场景：」「开场：」写了几条，就是几个场景（留给没写分镜提示词的文档拆镜用）
          if (/^(画面|场景|开场)$/.test(hook[1])) pictureLines.push(hook[2].trim());
          continue;
        }
        const speaker = plain.match(SPEAKER_RE);
        if (speaker && !/^[0-9]/.test(speaker[1]) && !META_RE.test(plain) && speaker[2].length <= 400) {
          talks.push(plain);
          continue;
        }
        notes.push(plain);
      }
      // 没写分镜提示词、但把「画面 / 场景」分条写了的，也按条拆镜（拿描述当这一镜的提示词底稿）
      const shots = promptList.length ? promptList : pictureLines.length >= 2 ? pictureLines : [];
      levels.push({
        code: `关卡${levels.length + 1}`,
        title: title.slice(0, 40),
        choices: [...new Set(choices)].slice(0, 4),
        autoChoice: choices.length < 2,
        note: notes.join("\n").slice(0, 900) || body.slice(0, 3).map(stripMd).join("\n").slice(0, 900),
        dialogue: talks.join("\n"),
        gameplay: detectGameplay(gameplayRaw),
        prompts: shots.map((text) => String(text || "").trim().slice(0, 3000)).filter(Boolean),
        prompt: promptList.map((text) => String(text || "").trim()).filter(Boolean).join("\n").slice(0, 6000)
      });
      if (choices.length >= 2) branches += 1;
      continue;
    }

    // 结局清单：标题带「结局」，正文是表格或列表
    if (/结局/.test(title) && /清单|结局一览|结局列表|全部结局/.test(title)) {
      for (const line of body) {
        if (isTableRow(line)) {
          const cells = line.split("|").map((cell) => cell.trim()).filter((cell) => cell !== "");
          if (cells.length < 2) continue;
          if (/^(结局|编号|名称)$/.test(cells[0]) || /^-+$/.test(cells[0])) continue;
          const label = `${cells[0]} · ${cells[1]}`.replace(/^·\s*/, "").trim();
          if (!label || /姓名|条件/.test(label)) continue;
          endings.push({
            title: label.slice(0, 24),
            text: [cells[2], cells[3]].filter(Boolean).join(" ｜ ").slice(0, 200),
            kind: /真/.test(label) ? "true" : /悬案|死胡同|坏|失败/.test(label) ? "bad" : /隐藏/.test(label) ? "hidden" : /普通/.test(label) ? "normal" : "good"
          });
          continue;
        }
        const item = stripMd(line).match(/^(?:结局\s*)?([A-Za-z甲乙丙丁戊己庚辛0-9一二三四五])?\s*[·:：、]?\s*(.+?)(?:\s*[—–-]{1,2}\s*(.+))?$/);
        if (item && item[2] && item[2].length <= 24) {
          const label = `${item[1] ? `${item[1]} · ` : ""}${item[2]}`.trim();
          endings.push({
            title: label.slice(0, 24),
            text: (item[3] || "").slice(0, 200),
            kind: /真/.test(label) ? "true" : /悬案|死胡同|坏|失败/.test(label) ? "bad" : /隐藏/.test(label) ? "hidden" : "good"
          });
        }
      }
      continue;
    }
  }

  // 没有「关卡」标题时，退到「第N章 / 一、二、」这种大章做节点
  if (levels.length < 3) {
    const chapterBlocks = blocks.filter((block) => block.level <= 2 && block.lines.join("").length > 20);
    if (chapterBlocks.length >= 3) {
      levels.length = 0;
      chapterBlocks.forEach((block) => {
        const body = cleanLines(block.lines).map(stripMd).filter(Boolean);
        levels.push({
          code: `第${levels.length + 1}章`,
          title: stripMd(block.title).slice(0, 40),
          choices: [],
          note: body.join("\n").slice(0, 600),
          dialogue: ""
        });
      });
      warnings.push("没找到「关卡N」这类标题，按文档大章切成了 %d 段".replace("%d", String(levels.length)));
    }
  }

  if (!levels.length) warnings.push("没认出关卡或章节结构");
  const autoCount = levels.filter((level) => level.autoChoice).length;
  if (autoCount) warnings.push(`${autoCount} 关没写到「核心抉择」，已按「继续 / 另一条路」补了待补分支`);
  if (endings.length < 2) warnings.push("没读到结局清单（表格或「结局A：…」列表），只生成一个占位结局");
  // 玩法与分镜提示词
  const playLevels = levels.filter((level) => level.gameplay && level.gameplay.kind && level.gameplay.kind !== "scene");
  if (playLevels.length) {
    const qteCount = playLevels.filter((level) => level.gameplay.kind === "qte").length;
    const rest = playLevels.length - qteCount;
    warnings.push(
      `认到 ${playLevels.length} 关写了玩法：${qteCount} 关限时 QTE 已直接生效${rest ? `；${rest} 关探索 / 解谜文档里没给热点坐标，先挂在剧情节点上，到编辑器补完再切类型` : ""}`
    );
  }
  const promptCount = levels.filter((level) => level.prompt).length;
  if (!promptCount) warnings.push("没读到「分镜提示词 / 画面提示词」，节点只有画面描述原文");
  return { levels, endings, branches, warnings };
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

/** 策划文档的关卡 → buildStory 认的 scene 结构
 *  一关里写了多条「分镜提示词」= 这一关有多个场景：按顺序拆成多镜（01 / 01.2 / 01.3），
 *  玩法与核心抉择只挂在最后一镜上——那才是玩家做决定的那一刻。
 */
function levelsToScenes(levels) {
  const scenes = [];
  (levels || []).forEach((level, levelIndex) => {
    const levelCode = String(levelIndex + 1).padStart(2, "0");
    const prompts = (Array.isArray(level.prompts) && level.prompts.length ? level.prompts : [level.prompt || ""])
      .map((text) => String(text || "").trim())
      .filter(Boolean)
      .slice(0, 6);
    const shotCount = Math.max(1, prompts.length);
    const baseTitle = level.title || `关卡 ${levelIndex + 1}`;
    for (let shot = 0; shot < shotCount; shot += 1) {
      const isLast = shot === shotCount - 1;
      const lines = [];
      // 钩子 / 碎片 / 代价这类描述是一整关的，挂在第一镜；台词也放第一镜开场
      if (shot === 0) {
        if (level.note) lines.push({ kind: "meta", text: level.note });
        if (level.dialogue) lines.push({ kind: "dialogue", speaker: "", text: level.dialogue });
      }
      scenes.push({
        title: shotCount === 1 ? baseTitle : `${baseTitle} · 第 ${shot + 1}/${shotCount} 镜`,
        marked: true,
        code: shot === 0 ? levelCode : `${levelCode}.${shot + 1}`,
        levelCode,
        shotIndex: shot,
        shotCount,
        lines,
        choices: isLast ? level.choices || [] : [],
        autoChoice: isLast ? Boolean(level.autoChoice) : false,
        gameplay: isLast ? level.gameplay || null : null,
        prompt: prompts[shot] || "",
        durationMs: 0
      });
    }
  });
  return scenes;
}

/** 文本类文件：先看是不是策划文档，不是再按剧本切 */
function analyzeTextDoc(text, kind) {
  let source = text;
  // 独立分镜稿常常一个关卡标题都不写，只有【段C01】/「分镜提示词：」：先给它补一层关卡壳，才切得出关
  const shotTitles = (source.match(/^(?:#{1,6}\s*)?(?:关卡\s*\d+|第\s*\d+\s*[关章节幕])/m) || []).length;
  const shotTags =
    (source.match(/^【(?:段|镜|镜头)\s*[^】]{0,26}】/gm) || []).length +
    (source.match(/^(?:分镜提示词|画面提示词|出图提示词|镜头提示词|提示词)\s*[:：]/gm) || []).length;
  if (!shotTitles && shotTags >= 2) {
    // 文件大标题（# 标题）会切断关卡块，先降级成普通行，再把整篇收进一个关卡
    source = source.replace(/^#\s+(.+)$/gm, "$1");
    source = `# 关卡1 · 分镜\n\n${source}`;
  }
  if (isDesignDoc(source)) {
    const { levels, endings, branches, warnings } = parseDesign(source);
    return { kind: "design", text: source, scenes: levelsToScenes(levels), endings, branches, levels, warnings };
  }
  const { scenes, warnings } = parseScript(source);
  return { kind, text: source, scenes, warnings };
}

/** 统一入口：拿到文件名 + 二进制 → { kind, text?, scenes, warnings } */
export function analyzeFile(name, buffer) {
  const lower = String(name || "").toLowerCase();
  if (lower.endsWith(".docx")) {
    return analyzeTextDoc(docxToText(buffer), "docx");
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
  // 兜底都当文本：先试策划文档，再当剧本
  return analyzeTextDoc(text, "txt");
}

/* ---------------- 生成互动影游骨架 ---------------- */

const pad = (n) => String(n).padStart(2, "0");

/**
 * branch:
 *  linear     纯线性（一场一节点）
 *  auto       按文本里识别到的选项块生成分支（默认）
 *  checkpoint 每隔 interval 个节点埋一个「待补选择点」
 */
export function buildStory({ title, aspect = "16:9", intro = "", scenes, branch = "auto", interval = 4, endingSpecs = [] }) {
  const nodes = [];
  const endings = [];
  const judges = [];
  const anchors = [];

  const pushEnding = (label, spec = {}) => {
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
      ending: { kind: spec.kind || "good", title: label, text: spec.text || "" }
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
    const noteText = [...metas, ...actions].map((line) => line.text).join("\n").slice(0, 900);
    /* 文档里写了玩法：QTE 能直接生效（只要时限 + 超时去哪），探索 / 解谜缺热点坐标，
       先记在节点上，别让试玩卡在没有出口的节点里 */
    const play = scene.gameplay && scene.gameplay.kind && scene.gameplay.kind !== "scene" ? scene.gameplay : null;
    const node = {
      id: uid("n"),
      code: scene.code || pad(index + 1),
      title: scene.title || `第 ${index + 1} 段`,
      kind: play && play.kind === "qte" ? "qte" : "scene",
      dialogue: dialogueText || actions.map((line) => line.text).join("\n"),
      speaker,
      note: noteText,
      prompt: scene.prompt || "",
      gameplay: play ? play.label : "",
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

  // 结局：文档有结局清单就按清单出多结局，否则一个占位结局
  const specs = (endingSpecs || []).filter((spec) => spec && spec.title).slice(0, 8);
  if (specs.length) {
    for (const spec of specs) pushEnding(String(spec.title).slice(0, 24), { kind: spec.kind, text: spec.text });
  } else {
    pushEnding("结局 · 未命名");
  }

  // 多结局时中间夹一个「结局判定」节点，把结局挂成选项（选项最多 4 个，多出来的再挂一层）
  const makeJudge = (list, label, depth) => {
    const judge = {
      id: uid("n"),
      code: `E${judges.length + 1}`,
      title: label,
      kind: "scene",
      dialogue: list.map((item) => `${item.title}${item.ending?.text ? `：${item.ending.text}` : ""}`).join("\n").slice(0, 400),
      speaker: "",
      note: "结局按文档里的判定逻辑分流；每个选项可以再加变量 / 道具条件，做成真正的判定",
      media: { kind: "none", rel: "", posterRel: "", audioRel: "", durationMs: 3000 },
      next: "",
      choices: [],
      events: [],
      position: { x: 0, y: 0 }
    };
    judges.push(judge);
    const option = (item, text) => ({
      label: text,
      targetNodeId: item.id,
      conditions: [],
      effects: [],
      hidden: false,
      once: false,
      note: item.ending?.text || ""
    });
    if (list.length <= 4) {
      judge.choices = list.map((item) => option(item, `结局 · ${item.title}`.slice(0, 40)));
    } else {
      const rest = makeJudge(list.slice(3), depth ? `其余结局（${list.length - 3}）` : "结局判定 · 其余", depth + 1);
      judge.choices = [
        ...list.slice(0, 3).map((item) => option(item, `结局 · ${item.title}`.slice(0, 40))),
        option(rest, `还有 ${list.length - 3} 个结局`)
      ];
    }
    return judge;
  };

  const mainEnding = endings.length > 1 ? makeJudge(endings, "结局判定 · 走到哪一条", 0) : endings[0];

  // 串主线
  for (let i = 0; i < nodes.length; i += 1) nodes[i].next = nodes[i + 1]?.id || mainEnding.id;

  // 文档里的 QTE 关：超时就掉到下一个节点（或结局判定）
  for (const { node, scene } of anchors) {
    if (node.kind !== "qte") continue;
    node.qte = {
      timeLimitMs: Math.max(1000, Math.min(30000, (scene.gameplay && scene.gameplay.timeLimitMs) || 8000)),
      timeoutNodeId: node.next || mainEnding.id
    };
  }

  // 文本里的选项块 → 真分支（选项各带一个分支节点，出口接回主线）
  if (branch === "auto") {
    for (const { node, scene } of anchors) {
      if (!scene.choices?.length || scene.choices.length < 2) {
        // 策划文档里这关没写核心抉择：补一个「继续 / 另一条路」，别让整关变成直线
        if (!scene.autoChoice) continue;
        // 最后一关后面接的是「结局判定」，那里已经有选项了，不再加一层
        if (anchors[anchors.length - 1].node === node && endings.length > 1) continue;
        const after = node.next;
        if (!after) continue;
        const sideNode = {
          id: uid("n"),
          code: `${node.code}-b`,
          title: "〈待补支线〉另一条路",
          kind: "scene",
          dialogue: "（这一关文档里没写核心抉择，先留一条待补的分支）",
          speaker: "",
          media: { kind: "none", rel: "", posterRel: "", audioRel: "", durationMs: 4000 },
          next: after,
          choices: [],
          events: [],
          position: { x: 0, y: 0 }
        };
        nodes.splice(nodes.indexOf(node) + 1, 0, sideNode);
        node.choices = [
          { label: "继续（原主线）", targetNodeId: after, conditions: [], effects: [], hidden: false, once: false },
          { label: "另一条路（待补）", targetNodeId: sideNode.id, conditions: [], effects: [], hidden: false, once: true, note: "文档里这关没写核心抉择，自动补的分支" }
        ];
        node.next = "";
        continue;
      }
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

  const all = [...nodes, ...judges, ...endings];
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
