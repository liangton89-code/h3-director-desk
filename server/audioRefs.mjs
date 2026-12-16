/**
 * 从提示词里认出每个 <Audio N> 对应哪个角色（按 N 升序，同一角色只留第一条）。
 * 支持中英两种写法：
 *   <Audio 1> 是角色旁白的音色参考：…
 *   <Audio 2> 是 叶限 的音色参考
 *   <Audio 1> is the voice reference of <Subject 3>
 *   <Audio 1> is the voice reference of 主持人: …
 *   <Audio 1> is the voice reference of the narrator: …
 *   <Audio 1>=林澈
 */

const NARRATOR_NAME = /旁白|画外音|解说|narrator|voice[- ]?over/i;

function normName(value) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .replace(/^角色\s*/, "")
    .replace(/^the\s+/i, "")
    .trim();
}

export function audioRefEntries(project, promptText) {
  const text = String(promptText || "");
  const characters = (project.assets || []).filter((a) => a.type === "character");
  const nameOf = (a) => String(a?.name || "").trim();

  const narratorAsset = () => characters.find((a) => NARRATOR_NAME.test(nameOf(a))) || null;

  const findByName = (raw) => {
    const name = normName(raw).replace(/[.。,，;；:：]+$/, "");
    if (!name) return null;
    let hit =
      characters.find((a) => nameOf(a) === name) ||
      characters.find((a) => nameOf(a).toLowerCase() === name.toLowerCase());
    if (!hit) {
      hit = characters.find((a) => {
        const n = nameOf(a);
        return n && (name.includes(n) || n.includes(name));
      });
    }
    // 旁白式叫法：「叙事者“我”」「主角（画外音）」这类，按引号里 / 分隔后的片段做唯一匹配
    if (!hit) {
      const tryUnique = (token) => {
        const t = normName(token).replace(/[.。,，;；:：]+$/, "");
        if (!t || t.length < 1) return null;
        const hits = characters.filter((a) => nameOf(a).includes(t));
        return hits.length === 1 ? hits[0] : null;
      };
      for (const m of name.matchAll(/[“"「『【]([^”"」』】]{1,12})[”"」』】]/g)) {
        hit = tryUnique(m[1]);
        if (hit) break;
      }
      if (!hit) {
        const segments = name
          .split(/[“"「『【】」』”（）()\s,，、:：]+/)
          .filter(Boolean)
          .sort((a, b) => b.length - a.length);
        for (const seg of segments) {
          hit = tryUnique(seg);
          if (hit) break;
        }
      }
    }
    if (!hit && /narrator|voice[- ]?over|旁白|画外音|解说/i.test(name)) hit = narratorAsset();
    return hit || null;
  };

  const pictureNo = new Map();
  for (const hit of text.matchAll(/(?:<Picture\s*(\d+)>|图\s*(\d+))\s*=\s*([^\s；;，,、。<]+)/g)) {
    pictureNo.set(Number(hit[1] || hit[2]), hit[3]);
  }
  const assetByPicture = (no) => {
    const file = pictureNo.get(Number(no)) || "";
    if (!file) return null;
    let best = null;
    let bestLen = 0;
    for (const a of characters) {
      const n = nameOf(a);
      if (n && file.includes(n) && n.length > bestLen) {
        best = a;
        bestLen = n.length;
      }
    }
    return best;
  };

  const lines = text.split(/\r?\n/);
  // <Subject N> 定义行里通常直接写着角色名（中英文都一样），优先按这个对
  const subjectName = new Map();
  const subjectPicture = new Map();
  for (const line of lines) {
    const subject = /^\s*<Subject\s*(\d+)>/.exec(line);
    if (!subject) continue;
    const no = Number(subject[1]);
    let best = null;
    let bestLen = 0;
    for (const a of characters) {
      const n = nameOf(a);
      if (n && line.includes(n) && n.length > bestLen) {
        best = a;
        bestLen = n.length;
      }
    }
    if (best) subjectName.set(no, best);
    const pic = /<Picture\s*(\d+)>/.exec(line);
    if (pic) subjectPicture.set(no, Number(pic[1]));
  }

  const audioAsset = new Map();
  for (const line of lines) {
    const token = line.match(/<Audio\s*(\d+)>/);
    if (!token) continue;
    const no = Number(token[1]);
    if (!no || audioAsset.has(no)) continue;
    const after = line.slice((token.index || 0) + token[0].length);
    let asset = null;

    // 1) <Audio N> is the voice reference of <Subject M> / <Audio N> 是 <Subject M> 的音色参考
    const subjHead = line.match(
      /<Audio\s*\d+>\s*(?:is\s+the\s+voice\s+reference\s+of\s+|是\s*)(?:character\s+)?<Subject\s*(\d+)>/i
    );
    if (subjHead) {
      const subjectNo = Number(subjHead[1]);
      asset = subjectName.get(subjectNo) || null;
      if (!asset) {
        const pic = subjectPicture.get(subjectNo);
        if (pic) asset = assetByPicture(pic);
      }
    }

    // 2) 中文声明：是（角色）叶限 的音色参考
    if (!asset) {
      const cn = after.match(/^\s*(?:=|＝|是)\s*(?:角色\s*)?([^\s，,。:：<>]{1,20}?)\s*的?\s*音色参考/);
      if (cn) asset = findByName(cn[1]);
    }

    // 3) 英文声明：is the voice reference of 叶限 / the narrator
    if (!asset) {
      const en = after.match(/^\s*is\s+the\s+voice\s+reference\s+of\s+(?:the\s+)?([A-Za-z][A-Za-z '-]{0,30}?|[\u4e00-\u9fff]{1,20})/i);
      if (en) {
        const phrase = en[1].trim();
        asset = findByName(phrase) || findByName(phrase.split(/\s+/)[0]);
        if (!asset && /narrator|voice[- ]?over/i.test(phrase)) asset = narratorAsset();
      }
    }

    // 4) <Audio N>=名字
    if (!asset) {
      const eq = after.match(/^\s*[=＝]\s*(?:角色\s*)?([^\s，,。:：<>]{1,24})/);
      if (eq) asset = findByName(eq[1]);
    }

    if (asset) audioAsset.set(no, asset);
  }

  // 兜底：声明行没写全名时，在这一行里找资产名（<Audio N>: reference - 只取 X 的音色…）
  for (const line of lines) {
    const head = line.match(/^\s*<Audio\s*(\d+)>/);
    if (!head) continue;
    const no = Number(head[1]);
    if (!no || audioAsset.has(no)) continue;
    let hit = null;
    const cnTake = line.match(/只取\s*([^\s，,。:：<>]{1,20}?)\s*的/);
    if (cnTake) hit = findByName(cnTake[1]);
    if (!hit) {
      const enTake = line.match(/only the (?:timbre|tone|voice)[^.。]*?of\s+(?:the\s+)?([A-Za-z][A-Za-z '-]{0,30}?)(?:'s\b|\s+(?:are|is)\b|[,.;，。])/i);
      if (enTake) hit = findByName(enTake[1]) || (/narrator/i.test(enTake[1]) ? narratorAsset() : null);
    }
    if (!hit && /narrator|voice[- ]?over/i.test(line)) hit = narratorAsset();
    if (!hit) {
      let best = null;
      let bestLen = 0;
      for (const a of characters) {
        const n = nameOf(a);
        if (n && line.includes(n) && n.length > bestLen) {
          best = a;
          bestLen = n.length;
        }
      }
      hit = best;
    }
    if (hit) audioAsset.set(no, hit);
  }

  const seen = new Set();
  const entries = [];
  for (const no of [...audioAsset.keys()].sort((a, b) => a - b)) {
    const asset = audioAsset.get(no);
    if (!asset || seen.has(asset.id || asset.name)) continue;
    seen.add(asset.id || asset.name);
    entries.push({ no, name: asset.name, asset });
  }
  return entries;
}

export function audioRefNames(project, promptText) {
  return audioRefEntries(project, promptText).map((item) => item.name);
}

/**
 * 按「实际能交出去的参考音」重排提示词里的 <Audio N>：
 * 有参考音的角色按出现顺序改号成 1..k，没参考音的声明行改成文字音色描述、
 * retention 行删掉、正文里的引用换成角色名。tela 只认按顺序传入的音频 ref，
 * 编号留着缺口会让第 N 个声音对错角色（也是「有些镜头换了音色不生效」的原因）。
 */
export function rewriteAudioTags(text, mapping, names = new Map()) {
  const src = String(text || "");
  const lines = src.split(/\r?\n/);
  const out = [];
  let changed = false;
  const nameOf = (no) => names.get(no) || "该角色";
  for (const line of lines) {
    const lead = line.match(/^(\s*)<Audio\s*(\d+)>(.*)$/);
    if (lead) {
      const oldNo = Number(lead[2]);
      const newNo = mapping.has(oldNo) ? mapping.get(oldNo) : null;
      if (newNo != null) {
        if (newNo !== oldNo) changed = true;
        out.push(`${lead[1]}<Audio ${newNo}>${lead[3]}`);
        continue;
      }
      // 这个角色这次没有参考音：声明行保留音色文字描述，retention 行整行去掉
      const cnDecl = lead[3].match(/^\s*是\s*(?:角色\s*)?([^\s，,。:：<>]{1,20}?)\s*的?\s*音色参考\s*[，,：:]?\s*(.*)$/);
      if (cnDecl) {
        changed = true;
        out.push(`${lead[1]}${cnDecl[1]}（无参考音，仅按文字描述音色）${cnDecl[2] ? `：${cnDecl[2]}` : ""}`);
        continue;
      }
      const enDecl = lead[3].match(/^\s*is\s+the\s+voice\s+reference\s+of\s+(.+?)\s*[:：]\s*(.*)$/i);
      if (enDecl) {
        changed = true;
        out.push(`${lead[1]}${enDecl[1]} (no reference audio; voice described only): ${enDecl[2]}`);
        continue;
      }
      const eqDecl = lead[3].match(/^\s*[=＝]\s*(?:角色\s*)?([^\s，,。:：<>]{1,24})\s*(.*)$/);
      if (eqDecl) {
        changed = true;
        out.push(`${lead[1]}${eqDecl[1]}（无参考音，仅按文字描述音色）${eqDecl[2] ? ` ${eqDecl[2]}` : ""}`);
        continue;
      }
      if (/^\s*[:：]/.test(lead[3])) {
        changed = true;
        continue;
      }
      changed = true;
      out.push(`${lead[1]}${nameOf(oldNo)}${lead[3]}`);
      continue;
    }
    const next = line.replace(/<Audio\s*(\d+)>/g, (m, d) => {
      const oldNo = Number(d);
      const newNo = mapping.has(oldNo) ? mapping.get(oldNo) : null;
      if (newNo == null) {
        changed = true;
        return nameOf(oldNo);
      }
      if (newNo !== oldNo) changed = true;
      return `<Audio ${newNo}>`;
    });
    out.push(next);
  }
  return changed ? out.join("\n") : src;
}
