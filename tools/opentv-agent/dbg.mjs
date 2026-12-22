import fs from "node:fs";
const p = "D:/opentv/resources/app-server/web/dist/assets/CanvasPage-BPXLRc08-j1-p051736.js";
const t = fs.readFileSync(p, "utf8");
const s = t.indexOf(";(function(){try{\nif(window.__otvTitleCopy");
const e = t.lastIndexOf("})()}();");
console.log({ s, e, len: t.length, hasOldClean: t.includes('lastIndexOf(" · ")') });
console.log(JSON.stringify(t.slice(s, s + 60)));
