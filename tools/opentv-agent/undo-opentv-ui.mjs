// 把前端三处的 OpenTV / 风格提示词改动去掉，只删我加的那部分。
import fs from "node:fs";

const read = (p) => fs.readFileSync(p, "utf8");
const write = (p, t) => fs.writeFileSync(p, t, "utf8");
const must = (t, mark, label) => {
  if (!t.includes(mark)) throw new Error(`缺少锚点：${label}`);
};

// ---------- api.ts ----------
const apiPath = "D:\\director\\src\\api.ts";
let api = read(apiPath).replace(/\r\n/g, "\n");
const apiMark = "\n/* ---------------- OpenTV 画布（副驾直接在面板里操作） ---------------- */";
if (api.includes(apiMark)) {
  api = api.slice(0, api.indexOf(apiMark)).replace(/\s+$/, "\n");
  write(apiPath, api);
  console.log("api.ts 已清理");
} else {
  console.log("api.ts 无需清理");
}

// ---------- styles.css ----------
const cssPath = "D:\\director\\src\\styles.css";
let css = read(cssPath).replace(/\r\n/g, "\n");
const cssStart = css.indexOf(".dock-opentv {");
if (cssStart >= 0) {
  // 从 .dock-opentv 起，一直删到最后一个 .dock-style-row 规则块结束
  const tailMark = ".dock-style-row .dock-picker-sub {";
  const tailAt = css.indexOf(tailMark, cssStart);
  const closeAt = css.indexOf("}", tailAt);
  if (tailAt < 0 || closeAt < 0) throw new Error("styles.css 尾部锚点找不到");
  css = css.slice(0, cssStart).replace(/\s+$/, "\n") + css.slice(closeAt + 1);
  write(cssPath, css);
  console.log("styles.css 已清理");
} else {
  console.log("styles.css 无需清理");
}

// ---------- CopilotDock.tsx ----------
const dockPath = "D:\\director\\src\\views\\CopilotDock.tsx";
let dock = read(dockPath).replace(/\r\n/g, "\n");

const pairs = [
  // import
  [
    'import { api, agent as agentApi, opentv as opentvApi, stylePresets } from "../api";\nimport type { OpenTVStatus, PromptPreset } from "../api";\n',
    'import { api, agent as agentApi } from "../api";\n'
  ],
  // state
  [
    '  const [opentv, setOpentv] = useState<OpenTVStatus | null>(null);\n' +
      '  const [styleOpen, setStyleOpen] = useState(false);\n' +
      '  const [presets, setPresets] = useState<PromptPreset[]>([]);\n' +
      '  const [styleWords, setStyleWords] = useState<string[]>([]);\n' +
      '  const [pickedStyle, setPickedStyle] = useState("");\n',
    ""
  ]
];
for (const [from, to] of pairs) {
  must(dock, from, from.slice(0, 40));
  dock = dock.replace(from, to);
}

// 两个 effect：从「OpenTV 是不是开着」注释到第二个 effect 的结尾
const effStart = dock.indexOf("  // OpenTV 是不是开着");
const effTail = "  }, []);\n";
const effTailAt = dock.indexOf(effTail, effStart);
if (effStart >= 0 && effTailAt >= 0) {
  dock = dock.slice(0, effStart) + dock.slice(effTailAt + effTail.length);
  console.log("两个 effect 已移除");
} else {
  console.log("effect 段没找到（可能已被前面替换吃掉）");
}

// insertPreset / askOpenTV
const fnStart = dock.indexOf("  // 把风格预设模板塞进输入框");
const fnTail = "  };\n\n  return (\n";
const fnTailAt = dock.indexOf(fnTail, fnStart);
if (fnStart >= 0 && fnTailAt >= 0) {
  dock = dock.slice(0, fnStart) + "  return (\n" + dock.slice(fnTailAt + fnTail.length);
  console.log("insertPreset/askOpenTV 已移除");
} else {
  console.log("函数段没找到");
}

// OpenTV 状态灯按钮
const btnStart = dock.indexOf('        <button\n          className={`dock-opentv');
const btnTail = "        </button>\n";
if (btnStart >= 0) {
  const tailAt = dock.indexOf(btnTail, btnStart);
  dock = dock.slice(0, btnStart) + dock.slice(tailAt + btnTail.length);
  console.log("OpenTV 按钮已移除");
} else {
  console.log("OpenTV 按钮没找到");
}

// 风格提示词 bar
const barStart = dock.indexOf('        <div className="dock-style-bar">');
const barTail = '        {styleOpen && presets.length > 0 && (\n';
if (barStart >= 0 && dock.indexOf(barTail, barStart) >= 0) {
  const secondStart = dock.indexOf(barTail, barStart);
  // 找到该条件块的结尾 "        )}\n"
  const condEnd = dock.indexOf("        )}\n", secondStart);
  dock = dock.slice(0, barStart) + dock.slice(condEnd + "        )}\n".length);
  console.log("风格提示词 bar 已移除");
} else {
  console.log("风格 bar 没找到");
}

write(dockPath, dock);
for (const bad of ["opentv", "OpenTV", "stylePresets", "presets", "styleWords", "styleOpen"]) {
  if (dock.includes(bad)) console.log(`注意：CopilotDock 里仍有 ${bad}`);
}
console.log("前端清理完成");
