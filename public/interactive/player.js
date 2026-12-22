/* H3 导演工作台 · 互动影游播放器
 * 在线试玩（/api/projects/:id/interactive/play）与离线导出包共用这一份。
 * 能力：视频/图片节点 · 选项 · 条件与变量 · 道具 · 隐藏路线 · QTE 限时 · 移动探索 · 拖拽 · 多结局 · 剧情树 · 本地存档。
 */
(function () {
  "use strict";

  var root = document.getElementById("iv-root");
  if (!root) return;

  var KIND_ENDING_LABEL = { good: "好结局", bad: "坏结局", true: "真结局", hidden: "隐藏结局", neutral: "普通结局" };
  var el = function (tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  };

  var S = null;

  function boot() {
    var payload = window.__INTERACTIVE__;
    if (payload && payload.story) {
      start(payload.story, payload.config || {});
      return;
    }
    root.innerHTML = '<div class="iv-boot">正在读取互动工程…</div>';
    fetch("story.json", { cache: "no-store" })
      .then(function (res) {
        if (!res.ok) throw new Error("story.json 读取失败（HTTP " + res.status + "）");
        return res.json();
      })
      .then(function (story) {
        start(story, { mode: "offline" });
      })
      .catch(function (error) {
        root.innerHTML =
          '<div class="iv-boot iv-boot-err">读不到互动工程：' +
          String(error.message || error) +
          "<br>请确认 story.json 与 index.html 在同一个文件夹里。</div>";
      });
  }

  function saveKey(story) {
    return "h3iv:" + (story.id || story.projectId || "story");
  }

  function loadLocal(story) {
    try {
      var raw = localStorage.getItem(saveKey(story));
      return raw ? JSON.parse(raw) : null;
    } catch (error) {
      return null;
    }
  }

  function writeLocal() {
    if (!S) return;
    try {
      localStorage.setItem(
        saveKey(S.story),
        JSON.stringify({
          nodeId: S.nodeId,
          vars: S.vars,
          items: S.items,
          path: S.path,
          chosen: S.chosen,
          unlockedNodes: Array.from(S.unlockedNodes),
          unlockedEndings: Array.from(S.unlockedEndings),
          at: Date.now()
        })
      );
    } catch (error) {
      /* 隐私模式里 localStorage 会炸，不影响游玩 */
    }
  }

  /* ---------------- 启动 ---------------- */

  function start(story, config) {
    S = {
      story: story,
      config: config || {},
      byId: new Map((story.nodes || []).map(function (n) {
        return [n.id, n];
      })),
      vars: {},
      items: [],
      path: [],
      chosen: [],
      nodeId: "",
      status: "title",
      unlockedNodes: new Set(),
      unlockedEndings: new Set(),
      muted: false,
      lastChoice: null,
      timerId: 0,
      rafId: 0,
      media: null,
      locked: false,
      token: { x: 0.5, y: 0.74 },
      keys: {},
      activeHotspot: null,
      selectedItem: null,
      endingKind: ""
    };
    var saved = loadLocal(story);
    if (saved) {
      (saved.unlockedNodes || []).forEach(function (id) { S.unlockedNodes.add(id); });
      (saved.unlockedEndings || []).forEach(function (id) { S.unlockedEndings.add(id); });
      if (config.mode !== "studio" && saved.nodeId && S.byId.has(saved.nodeId)) S.resume = saved;
    }
    resetVars();
    buildShell();
    showTitle();
  }

  function resetVars() {
    S.vars = {};
    (S.story.variables || []).forEach(function (v) {
      S.vars[v.id] = v.type === "bool" ? Boolean(v.initial) : Number(v.initial) || 0;
    });
    S.items = [];
  }

  /* ---------------- 外壳 ---------------- */

  function buildShell() {
    root.innerHTML = "";
    root.className = "iv-root";
    var wrap = el("div", "iv-wrap");
    wrap.setAttribute("data-aspect", S.story.aspect || "16:9");
    S.wrap = wrap;

    var stage = el("div", "iv-stage");
    S.stage = stage;
    var mediaLayer = el("div", "iv-media");
    S.mediaLayer = mediaLayer;
    var shade = el("div", "iv-shade");
    var sub = el("div", "iv-sub");
    S.sub = sub;
    var hud = el("div", "iv-hud");
    S.hud = hud;

    var bar = el("div", "iv-bar");
    var title = el("div", "iv-title", S.story.title || "互动影游");
    bar.appendChild(title);
    var actions = el("div", "iv-actions");
    S.actions = actions;
    bar.appendChild(actions);
    wrap.appendChild(bar);

    stage.appendChild(mediaLayer);
    stage.appendChild(shade);
    stage.appendChild(sub);
    stage.appendChild(hud);

    var choices = el("div", "iv-choices");
    S.choices = choices;
    stage.appendChild(choices);

    var layer = el("div", "iv-layer");
    S.layer = layer;
    stage.appendChild(layer);

    wrap.appendChild(stage);
    root.appendChild(wrap);
    ensureActions();
  }

  function actionButton(label, title, onClick, cls) {
    var btn = el("button", "iv-btn" + (cls ? " " + cls : ""), label);
    btn.type = "button";
    if (title) btn.title = title;
    btn.addEventListener("click", function (event) {
      event.stopPropagation();
      onClick();
    });
    return btn;
  }

  function ensureActions() {
    S.actions.innerHTML = "";
    S.actions.appendChild(actionButton("剧情树", "已解锁的节点与结局", toggleTree));
    S.actions.appendChild(
      actionButton(S.muted ? "静音中" : "声音开", "开关声音", function () {
        S.muted = !S.muted;
        if (S.media && S.media.tagName === "VIDEO") S.media.muted = S.muted;
        ensureActions();
      })
    );
    S.actions.appendChild(actionButton("重新开始", "从头再玩一次（保留已解锁结局）", function () { restart(); }));
  }

  function showTitle() {
    S.status = "title";
    clearTimer();
    S.mediaLayer.innerHTML = "";
    S.sub.innerHTML = "";
    S.choices.innerHTML = "";
    S.layer.innerHTML = "";
    S.hud.innerHTML = "";
    S.wrap.classList.remove("iv-playing");

    var cover = S.story.coverUrl || "";
    if (cover) {
      if (/\.(mp4|webm|mov|m4v)(\?|$)/i.test(cover)) {
        var coverVideo = document.createElement("video");
        coverVideo.className = "iv-cover";
        coverVideo.src = cover;
        coverVideo.muted = true;
        coverVideo.loop = true;
        coverVideo.autoplay = true;
        coverVideo.playsInline = true;
        S.mediaLayer.appendChild(coverVideo);
      } else {
        var img = el("img", "iv-cover");
        img.src = cover;
        img.alt = "";
        S.mediaLayer.appendChild(img);
      }
    } else {
      S.mediaLayer.appendChild(el("div", "iv-cover iv-cover-blank"));
    }

    var card = el("div", "iv-titlecard");
    card.appendChild(el("div", "iv-kicker", "互动影游 · 由 H3 导演工作台制作"));
    card.appendChild(el("h1", "iv-h1", S.story.title || "互动影游"));
    if (S.story.intro) card.appendChild(el("p", "iv-intro", S.story.intro));

    var endings = S.story.nodes.filter(function (n) { return n.kind === "ending"; });
    if (endings.length) {
      card.appendChild(
        el("p", "iv-meta", "节点 " + S.story.nodes.length + " · 结局 " + endings.length + " · 已解锁 " + S.unlockedEndings.size + "/" + endings.length)
      );
    }

    var buttons = el("div", "iv-titlebtns");
    var startBtn = el("button", "iv-primary", "开始游玩");
    startBtn.type = "button";
    startBtn.addEventListener("click", function () {
      resetVars();
      S.path = [];
      S.chosen = [];
      S.lastChoice = null;
      goto(S.story.startNodeId);
    });
    buttons.appendChild(startBtn);

    if (S.resume) {
      var resumeBtn = el("button", "iv-ghost", "继续上次（" + nodeLabel(S.resume.nodeId) + "）");
      resumeBtn.type = "button";
      resumeBtn.addEventListener("click", function () {
        var resume = S.resume;
        S.resume = null;
        S.vars = Object.assign({}, resume.vars || {});
        S.items = (resume.items || []).slice();
        S.path = (resume.path || []).slice();
        S.chosen = (resume.chosen || []).slice();
        S.lastChoice = null;
        var target = S.byId.has(resume.nodeId) ? resume.nodeId : S.story.startNodeId;
        // 续玩不重复记一遍路径
        if (S.path[S.path.length - 1] === target) S.path = S.path.slice(0, -1);
        goto(target);
      });
      buttons.appendChild(resumeBtn);
    }
    if (S.unlockedNodes.size || S.unlockedEndings.size) {
      buttons.appendChild(actionButton("看已解锁的剧情树", "", toggleTree, "iv-ghost"));
    }
    card.appendChild(buttons);
    S.layer.appendChild(card);
  }

  function nodeLabel(id) {
    var node = S.byId.get(id);
    return node ? node.code + " " + node.title : "上次进度";
  }

  function restart() {
    clearTimer();
    resetVars();
    S.path = [];
    S.chosen = [];
    S.lastChoice = null;
    S.locked = false;
    goto(S.story.startNodeId);
  }

  /* ---------------- 条件 / 效果 ---------------- */

  function condValue(cond) {
    if (cond.op === "has" || cond.op === "not") return S.items.indexOf(cond.itemId) >= 0;
    return S.vars[cond.varId];
  }

  function testCondition(cond) {
    if (cond.op === "has") return S.items.indexOf(cond.itemId) >= 0;
    if (cond.op === "not") return S.items.indexOf(cond.itemId) < 0;
    var left = Number(S.vars[cond.varId] || 0);
    var right = Number(cond.value || 0);
    switch (cond.op) {
      case ">=": return left >= right;
      case "<=": return left <= right;
      case ">": return left > right;
      case "<": return left < right;
      case "==": return left === right;
      case "!=": return left !== right;
      default: return true;
    }
  }

  function conditionsOk(list) {
    return (list || []).every(testCondition);
  }

  function condText(cond) {
    if (cond.op === "has" || cond.op === "not") {
      var item = findItem(cond.itemId);
      return (cond.op === "has" ? "需要 " : "不能持有 ") + (item ? item.name : "道具");
    }
    var v = (S.story.variables || []).find(function (x) { return x.id === cond.varId; });
    return (v ? v.name : "变量") + " " + cond.op + " " + cond.value;
  }

  function findItem(id) {
    return (S.story.items || []).find(function (i) { return i.id === id; });
  }

  function applyEffects(list, announce) {
    var notes = [];
    (list || []).forEach(function (effect) {
      if (effect.kind === "set") {
        S.vars[effect.varId] = Number(effect.value) || 0;
        notes.push(varName(effect.varId) + " → " + (Number(effect.value) || 0));
      } else if (effect.kind === "add") {
        S.vars[effect.varId] = (Number(S.vars[effect.varId]) || 0) + (Number(effect.value) || 0);
        notes.push(varName(effect.varId) + " " + (effect.value >= 0 ? "+" : "") + effect.value + "（现 " + S.vars[effect.varId] + "）");
      } else if (effect.kind === "item") {
        if (S.items.indexOf(effect.itemId) < 0) S.items.push(effect.itemId);
        var item = findItem(effect.itemId);
        notes.push("获得道具「" + (item ? item.name : "?") + "」");
      } else if (effect.kind === "dropItem") {
        var at = S.items.indexOf(effect.itemId);
        if (at >= 0) S.items.splice(at, 1);
        var dropped = findItem(effect.itemId);
        notes.push("失去道具「" + (dropped ? dropped.name : "?") + "」");
      }
    });
    if (announce && notes.length) toast(notes.join(" · "));
  }

  function varName(id) {
    var v = (S.story.variables || []).find(function (x) { return x.id === id; });
    return v ? v.name : "变量";
  }

  /* ---------------- 节点进入 ---------------- */

  function goto(nodeId) {
    var node = S.byId.get(nodeId);
    if (!node) {
      toast("节点不存在：" + nodeId);
      return;
    }
    clearTimer();
    stopWalk();
    S.selectedItem = null;
    S.media = null;
    S.nodeId = nodeId;
    S.status = "playing";
    S.unlockedNodes.add(nodeId);
    S.path.push(nodeId);
    if (S.path.length > 400) S.path = S.path.slice(-400);
    writeLocal();

    applyEffects(node.events, true);

    S.wrap.classList.add("iv-playing");
    S.choices.innerHTML = "";
    S.layer.innerHTML = "";
    S.hud.innerHTML = "";
    S.sub.innerHTML = "";
    S.sub.style.bottom = "";
    S.mediaLayer.innerHTML = "";
    S.mediaLayer.classList.remove("iv-media-explore");

    renderMedia(node, function () {
      onMediaEnd(node);
    });

    // 图片没有 ended 事件：按节点时长自动往下走，同时留一个「继续」给急性子
    if (node.media && node.media.kind === "image" && node.media.src) {
      S.mediaTimerId = window.setTimeout(function () {
        onMediaEnd(node);
      }, Math.max(1500, Number(node.media.durationMs) || 4000));
      if (node.kind !== "explore" && node.kind !== "drag") {
        var nextBtn = el("button", "iv-skip", "继续 ›");
        nextBtn.type = "button";
        nextBtn.addEventListener("click", function (event) {
          event.stopPropagation();
          if (S.mediaTimerId) window.clearTimeout(S.mediaTimerId);
          nextBtn.remove();
          onMediaEnd(node);
        });
        S.hud.appendChild(nextBtn);
      }
    }

    // 字幕
    if (node.dialogue) {
      var subInner = el("div", "iv-sub-inner");
      if (node.speaker) subInner.appendChild(el("span", "iv-speaker", node.speaker));
      subInner.appendChild(el("span", "iv-line", node.dialogue));
      S.sub.appendChild(subInner);
    }

    if (node.kind === "explore") {
      renderExplore(node);
    } else if (node.kind === "drag") {
      renderDrag(node);
    } else if (node.kind === "qte") {
      renderQTE(node);
    } else if (node.choices && node.choices.length) {
      // 有选项的普通节点：片段播完再出选项（在 onMediaEnd 里）
    } else if (node.kind === "ending") {
      // 片段播完出结局卡
    } else if (node.kind === "scene") {
      // 纯线性
    }

    if (!node.media || !node.media.src) {
      // 没有媒体：显示一个继续入口，不让玩家卡住
      if (node.kind !== "ending") {
        var cont = el("button", "iv-continue", node.next ? "继续 ›" : "继续 ›");
        cont.type = "button";
        cont.addEventListener("click", function () { onMediaEnd(node); });
        S.hud.appendChild(cont);
      } else {
        var showEnd = el("button", "iv-continue", "看结局 ›");
        showEnd.type = "button";
        showEnd.addEventListener("click", function () { showEnding(node); });
        S.hud.appendChild(showEnd);
      }
    }
  }

  function renderMedia(node, onEnded) {
    var media = node.media || {};
    if (!media.src) return;
    if (media.kind === "image") {
      var img = el("img", "iv-image");
      img.src = media.src;
      img.alt = "";
      S.mediaLayer.appendChild(img);
      return;
    }
    var video = document.createElement("video");
    video.className = "iv-video";
    video.src = media.src;
    video.playsInline = true;
    video.setAttribute("playsinline", "");
    video.preload = "auto";
    video.muted = S.muted;
    if (node.kind === "explore" || node.kind === "drag") {
      video.loop = true;
    }
    if (media.poster) video.poster = media.poster;
    S.media = video;
    var ended = false;
    video.addEventListener("ended", function () {
      if (ended) return;
      ended = true;
      onEnded();
    });
    video.addEventListener("error", function () {
      if (ended) return;
      ended = true;
      toast("这一段的视频加载失败，先按继续往下走");
      S.hud.appendChild(skipButton(node, onEnded));
    });
    S.mediaLayer.appendChild(video);
    var p = video.play();
    if (p && p.catch) {
      p.catch(function () {
        // 浏览器拦了带声音的自动播放：先静音播，点一下再开声音
        video.muted = true;
        video.play().catch(function () {});
        if (!S.tapBound) {
          S.tapBound = true;
          var unmute = function () {
            if (S.media && S.media.tagName === "VIDEO" && !S.muted) S.media.muted = false;
            document.removeEventListener("pointerdown", unmute);
            S.tapBound = false;
          };
          document.addEventListener("pointerdown", unmute);
        }
      });
    }
    // 音轨（单独挂的配音）
    if (media.audio) {
      var audio = document.createElement("audio");
      audio.className = "iv-audio";
      audio.src = media.audio;
      audio.autoplay = true;
      audio.muted = S.muted;
      S.mediaLayer.appendChild(audio);
    }
    S.video = video;
    S.skipNode = node;
    S.skipEnded = onEnded;
    S.hud.appendChild(skipButton(node, onEnded));
  }

  function skipButton(node, onEnded) {
    var btn = el("button", "iv-skip", "跳过 ›");
    btn.type = "button";
    btn.addEventListener("click", function (event) {
      event.stopPropagation();
      if (S.video) {
        try { S.video.pause(); } catch (error) {}
      }
      btn.remove();
      onEnded(node);
    });
    return btn;
  }

  function onMediaEnd(node) {
    if (S.status === "ended") return;
    if (node.kind === "ending") {
      showEnding(node);
      return;
    }
    if (node.kind === "qte") return; // QTE 由计时器与选项驱动
    if (node.kind === "explore" || node.kind === "drag") return;
    if (node.choices && node.choices.length) {
      showChoices(node);
      return;
    }
    if (node.next) {
      goto(node.next);
      return;
    }
    // 没有出口也没结局：就地提示，不白屏
    S.status = "stuck";
    var box = el("div", "iv-stuck");
    box.appendChild(el("div", "iv-stuck-t", "这一段没有后续了"));
    box.appendChild(el("div", "iv-stuck-d", "回到上一次选择，或者重新开始。"));
    var btns = el("div", "iv-titlebtns");
    if (S.lastChoice) {
      var back = el("button", "iv-primary", "回到上次选择");
      back.type = "button";
      back.addEventListener("click", rewind);
      btns.appendChild(back);
    }
    var re = el("button", "iv-ghost", "重新开始");
    re.type = "button";
    re.addEventListener("click", restart);
    btns.appendChild(re);
    box.appendChild(btns);
    S.layer.appendChild(box);
  }

  /* ---------------- 选项 ---------------- */

  function showChoices(node) {
    S.status = node.kind === "qte" ? "awaiting_qte" : "awaiting_choice";
    S.lastChoice = { nodeId: node.id, vars: Object.assign({}, S.vars), items: S.items.slice(), path: S.path.slice(0, -1) };
    S.choices.innerHTML = "";
    var visible = (node.choices || []).filter(function (choice) {
      if (choice.once && S.chosen.indexOf(choice.id) >= 0) return false;
      var ok = conditionsOk(choice.conditions);
      if (!ok && choice.hidden) return false;
      return true;
    });
    if (!visible.length) {
      // 条件全不满足：退回按 next 走，避免卡死
      if (node.next) {
        goto(node.next);
      } else {
        toast("这个节点的选项条件都不满足，也没有默认去向");
      }
      return;
    }
    visible.forEach(function (choice, index) {
      var ok = conditionsOk(choice.conditions);
      var btn = el("button", "iv-choice" + (ok ? "" : " iv-choice-locked"));
      btn.type = "button";
      btn.style.animationDelay = 60 * index + "ms";
      var label = el("span", "iv-choice-label", choice.label || "选项");
      btn.appendChild(label);
      if (!ok) {
        var why = (choice.conditions || []).map(condText).join(" · ");
        btn.appendChild(el("span", "iv-choice-cond", "🔒 " + why));
        btn.disabled = true;
      } else if (choice.note) {
        btn.appendChild(el("span", "iv-choice-cond", choice.note));
      }
      btn.addEventListener("click", function () {
        if (!ok) return;
        pickChoice(node, choice);
      });
      S.choices.appendChild(btn);
    });
    // 选项出现时暂停视频，别让画面继续跑
    if (S.video && !S.video.paused) S.video.pause();
    // 台词条抬到选项上方，别被挡住
    window.setTimeout(function () {
      if (!S || !S.choices) return;
      var h = S.choices.getBoundingClientRect().height;
      if (h > 0) S.sub.style.bottom = Math.round(h + 18) + "px";
    }, 40);
  }

  function pickChoice(node, choice) {
    S.chosen.push(choice.id);
    applyEffects(choice.effects, true);
    clearTimer();
    if (!choice.targetNodeId) {
      toast("这个选项还没连目标节点");
      return;
    }
    transition(function () { goto(choice.targetNodeId); });
  }

  function transition(fn) {
    S.wrap.classList.add("iv-fade");
    window.setTimeout(function () {
      S.wrap.classList.remove("iv-fade");
      fn();
    }, 180);
  }

  function rewind() {
    if (!S.lastChoice) {
      toast("还没有做过选择");
      return;
    }
    S.vars = Object.assign({}, S.lastChoice.vars);
    S.items = S.lastChoice.items.slice();
    S.path = S.lastChoice.path.slice();
    var target = S.lastChoice.nodeId;
    S.lastChoice = null;
    S.status = "playing";
    goto(target);
  }

  /* ---------------- QTE ---------------- */

  function renderQTE(node) {
    var limit = Math.max(1000, Number(node.qte && node.qte.timeLimitMs) || 6000);
    showChoices(node);
    var box = el("div", "iv-qte");
    var track = el("div", "iv-qte-track");
    var fill = el("div", "iv-qte-fill");
    fill.style.animationDuration = limit + "ms";
    track.appendChild(fill);
    box.appendChild(el("div", "iv-qte-label", "限时选择"));
    box.appendChild(track);
    S.hud.appendChild(box);
    S.timerId = window.setTimeout(function () {
      clearTimer();
      var timeout = node.qte && node.qte.timeoutNodeId;
      if (timeout && S.byId.has(timeout)) {
        toast("超时了");
        transition(function () { goto(timeout); });
      } else if (node.next) {
        transition(function () { goto(node.next); });
      }
    }, limit);
  }

  /* ---------------- 探索 ---------------- */

  function renderExplore(node) {
    S.status = "explore";
    S.mediaLayer.classList.add("iv-media-explore");
    var area = el("div", "iv-explore");
    S.exploreArea = area;
    var token = el("div", "iv-token");
    token.appendChild(el("div", "iv-token-dot"));
    token.appendChild(el("div", "iv-token-label", node.speaker || "你"));
    area.appendChild(token);
    S.tokenEl = token;
    placeToken();

    var list = (node.explore && node.explore.hotspots) || [];
    S.hotspots = list.map(function (hotspot) {
      var ok = conditionsOk(hotspot.conditions);
      var spot = el("button", "iv-hotspot" + (ok ? "" : " iv-hotspot-locked"));
      spot.type = "button";
      spot.style.left = hotspot.x * 100 + "%";
      spot.style.top = hotspot.y * 100 + "%";
      spot.title = hotspot.hint || hotspot.label;
      spot.appendChild(el("span", "iv-hotspot-dot"));
      spot.appendChild(el("span", "iv-hotspot-label", hotspot.label));
      spot.addEventListener("click", function (event) {
        event.stopPropagation();
        if (!ok) {
          toast((hotspot.conditions || []).map(condText).join(" · "));
          return;
        }
        walkTo(hotspot, function () { triggerHotspot(node, hotspot); });
      });
      area.appendChild(spot);
      return { hotspot: hotspot, el: spot, ok: ok, x: hotspot.x, y: hotspot.y };
    });

    area.addEventListener("pointerdown", function (event) {
      if (event.target.closest(".iv-hotspot")) return;
      var rect = area.getBoundingClientRect();
      var x = (event.clientX - rect.left) / rect.width;
      var y = (event.clientY - rect.top) / rect.height;
      S.walkTarget = { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
      startWalkLoop();
    });

    S.hud.appendChild(el("div", "iv-hint", "WASD / 方向键移动，靠近光点按空格确认；手机点画面走过去，点光点直接过去"));
    S.exploreArea = area;
    S.mediaLayer.appendChild(area);
    startWalkLoop();
    bindKeys(node);
  }

  function bindKeys(node) {
    if (S.keysBound) return;
    S.keysBound = true;
    document.addEventListener("keydown", function (event) {
      if (!S || S.status !== "explore") return;
      var k = event.key.toLowerCase();
      if (["w", "a", "s", "d", "arrowup", "arrowdown", "arrowleft", "arrowright"].indexOf(k) >= 0) {
        S.keys[k] = true;
        startWalkLoop();
        event.preventDefault();
      } else if (k === " " || k === "enter") {
        if (S.activeHotspot) {
          event.preventDefault();
          triggerHotspot(node, S.activeHotspot.hotspot);
        }
      }
    });
    document.addEventListener("keyup", function (event) {
      if (!S) return;
      S.keys[event.key.toLowerCase()] = false;
    });
  }

  function placeToken() {
    if (!S.tokenEl) return;
    S.tokenEl.style.left = S.token.x * 100 + "%";
    S.tokenEl.style.top = S.token.y * 100 + "%";
  }

  function startWalkLoop() {
    if (S.rafId || S.walkTimerId) return;
    var loop = function () {
      if (!S || S.status !== "explore") { S.rafId = 0; return; }
      tickWalk();
      S.rafId = requestAnimationFrame(loop);
    };
    S.lastTickAt = Date.now();
    S.rafId = requestAnimationFrame(loop);
    // 窗口切后台或被节流时 rAF 一帧都不跑：定时器兜底，保证还能走
    S.walkTimerId = window.setInterval(function () {
      if (!S || S.status !== "explore") { clearWalkTimer(); return; }
      if (Date.now() - (S.lastTickAt || 0) < 140) return;
      tickWalk();
    }, 100);
  }

  function clearWalkTimer() {
    if (S.walkTimerId) window.clearInterval(S.walkTimerId);
    S.walkTimerId = 0;
  }

  function tickWalk() {
    if (!S) return;
    var now = Date.now();
    var delta = Math.min(160, Math.max(1, now - (S.lastTickAt || now)));
    S.lastTickAt = now;
    var dx = 0;
    var dy = 0;
    var speed = 0.006 * (delta / 16.7);
    if (S.keys.w || S.keys.arrowup) dy -= speed;
    if (S.keys.s || S.keys.arrowdown) dy += speed;
    if (S.keys.a || S.keys.arrowleft) dx -= speed;
    if (S.keys.d || S.keys.arrowright) dx += speed;
    if (S.walkTarget) {
      var tx = S.walkTarget.x - S.token.x;
      var ty = S.walkTarget.y - S.token.y;
      var dist = Math.sqrt(tx * tx + ty * ty);
      if (dist < 0.012) {
        S.token.x = S.walkTarget.x;
        S.token.y = S.walkTarget.y;
        var cb = S.walkTarget.onArrive;
        S.walkTarget = null;
        if (cb) cb();
      } else {
        dx += (tx / dist) * speed;
        dy += (ty / dist) * speed;
      }
    }
    if (dx || dy) {
      S.token.x = Math.min(0.96, Math.max(0.04, S.token.x + dx));
      S.token.y = Math.min(0.94, Math.max(0.06, S.token.y + dy));
      placeToken();
    }
    // 靠近哪个光点
    var near = null;
    var best = 0.1;
    (S.hotspots || []).forEach(function (entry) {
      if (!entry.ok) return;
      var d = Math.sqrt(Math.pow(entry.x - S.token.x, 2) + Math.pow(entry.y - S.token.y, 2));
      if (d < best) {
        best = d;
        near = entry;
      }
    });
    if (near !== S.activeHotspot) {
      if (S.activeHotspot) S.activeHotspot.el.classList.remove("iv-hotspot-near");
      S.activeHotspot = near;
      if (near) {
        near.el.classList.add("iv-hotspot-near");
        var hintEl = S.hud.querySelector(".iv-hint");
        if (hintEl) hintEl.textContent = "到位了：按空格或再点一下「" + near.hotspot.label + "」";
      }
    }
  }

  function stopWalk() {
    if (S.rafId) cancelAnimationFrame(S.rafId);
    S.rafId = 0;
    clearWalkTimer();
    S.walkTarget = null;
    S.hotspots = null;
    S.activeHotspot = null;
  }

  function walkTo(hotspot, onArrive) {
    S.walkTarget = { x: hotspot.x, y: hotspot.y, onArrive: onArrive };
    startWalkLoop();
  }

  function triggerHotspot(node, hotspot) {
    if (!hotspot) return;
    if (S.status !== "explore") return;
    if (!conditionsOk(hotspot.conditions)) {
      toast((hotspot.conditions || []).map(condText).join(" · "));
      return;
    }
    applyEffects(hotspot.effects, true);
    if (!hotspot.targetNodeId) {
      toast("这个热点还没连目标节点");
      return;
    }
    stopWalk();
    transition(function () { goto(hotspot.targetNodeId); });
  }

  /* ---------------- 拖拽 ---------------- */

  function renderDrag(node) {
    S.status = "drag";
    var layer = el("div", "iv-drag");
    var targets = (node.drag && node.drag.targets) || [];
    var itemIds = (node.drag && node.drag.items) || [];
    layer.appendChild(el("div", "iv-drag-tip", "把道具拖到目标上（手机上先点道具，再点目标）"));

    var zone = el("div", "iv-drag-zone");
    targets.forEach(function (target) {
      var box = el("button", "iv-drop");
      box.type = "button";
      box.style.left = target.x * 100 + "%";
      box.style.top = target.y * 100 + "%";
      box.appendChild(el("span", "iv-drop-ring"));
      box.appendChild(el("span", "iv-drop-label", target.label));
      box.addEventListener("click", function (event) {
        event.stopPropagation();
        if (!S.selectedItem) {
          toast("先选下面的一个道具");
          return;
        }
        tryDrop(node, target, S.selectedItem, box);
      });
      box.addEventListener("pointerup", function (event) {
        event.stopPropagation();
        if (!S.dragItem) return;
        tryDrop(node, target, S.dragItem, box);
      });
      zone.appendChild(box);
    });
    layer.appendChild(zone);

    var tray = el("div", "iv-tray");
    itemIds.forEach(function (itemId) {
      var item = findItem(itemId);
      var chip = el("button", "iv-item");
      chip.type = "button";
      chip.appendChild(el("span", "iv-item-icon", (item && item.icon) || "🎒"));
      chip.appendChild(el("span", "iv-item-name", (item && item.name) || "道具"));
      chip.addEventListener("pointerdown", function (event) {
        S.dragItem = itemId;
        S.selectedItem = itemId;
        Array.prototype.forEach.call(tray.children, function (c) { c.classList.remove("iv-item-on"); });
        chip.classList.add("iv-item-on");
        var ghost = el("div", "iv-ghost-item", (item && item.icon) || "🎒");
        ghost.style.left = event.clientX + "px";
        ghost.style.top = event.clientY + "px";
        document.body.appendChild(ghost);
        S.ghost = ghost;
        var move = function (ev) {
          if (!S.ghost) return;
          S.ghost.style.left = ev.clientX + "px";
          S.ghost.style.top = ev.clientY + "px";
        };
        var up = function (ev) {
          document.removeEventListener("pointermove", move);
          document.removeEventListener("pointerup", up);
          if (S.ghost) S.ghost.remove();
          S.ghost = null;
          S.dragItem = null;
          var hit = document.elementFromPoint(ev.clientX, ev.clientY);
          var drop = hit && hit.closest ? hit.closest(".iv-drop") : null;
          if (!drop) return;
          var index = Array.prototype.indexOf.call(zone.children, drop);
          if (index >= 0) tryDrop(node, targets[index], itemId, drop);
        };
        document.addEventListener("pointermove", move);
        document.addEventListener("pointerup", up);
      });
      chip.addEventListener("click", function () {
        S.selectedItem = itemId;
        Array.prototype.forEach.call(tray.children, function (c) { c.classList.remove("iv-item-on"); });
        chip.classList.add("iv-item-on");
      });
      tray.appendChild(chip);
    });
    layer.appendChild(tray);

    layer.appendChild(
      el("div", "iv-drag-hint", "当前持有：" + (S.items.length ? S.items.map(function (id) { var i = findItem(id); return i ? i.name : "?"; }).join("、") : "空"))
    );
    S.layer.appendChild(layer);
  }

  function tryDrop(node, target, itemId, box) {
    if (!itemId) return;
    if (target.acceptItemId && target.acceptItemId !== itemId) {
      box.classList.add("iv-drop-bad");
      window.setTimeout(function () { box.classList.remove("iv-drop-bad"); }, 420);
      toast("这个道具不对");
      return;
    }
    box.classList.add("iv-drop-ok");
    applyEffects(target.effects, true);
    if (target.acceptItemId) S.items = S.items.filter(function (id) { return id !== itemId; });
    var next = target.targetNodeId || "";
    if (next) {
      transition(function () { goto(next); });
    } else if (target.failNodeId) {
      transition(function () { goto(target.failNodeId); });
    } else {
      toast("这个落点还没连去向");
    }
    S.status = "drag-done";
  }

  /* ---------------- 结局 ---------------- */

  function showEnding(node) {
    S.status = "ended";
    clearTimer();
    S.unlockedEndings.add(node.id);
    writeLocal();
    S.endingKind = (node.ending && node.ending.kind) || "good";
    stopWalk();
    S.layer.innerHTML = "";
    S.hud.innerHTML = "";
    S.choices.innerHTML = "";
    var card = el("div", "iv-ending iv-ending-" + S.endingKind);
    card.appendChild(el("div", "iv-ending-kicker", KIND_ENDING_LABEL[S.endingKind] || "结局"));
    card.appendChild(el("h2", "iv-ending-title", (node.ending && node.ending.title) || node.title || "结局"));
    if (node.ending && node.ending.text) card.appendChild(el("p", "iv-ending-text", node.ending.text));
    if (node.dialogue) card.appendChild(el("p", "iv-ending-text", node.dialogue));
    var endings = S.story.nodes.filter(function (n) { return n.kind === "ending"; });
    card.appendChild(el("p", "iv-ending-meta", "已解锁结局 " + S.unlockedEndings.size + " / " + endings.length));

    var btns = el("div", "iv-titlebtns");
    if (S.lastChoice) {
      var back = el("button", "iv-primary", "回到上次选择");
      back.type = "button";
      back.addEventListener("click", rewind);
      btns.appendChild(back);
    }
    var again = el("button", "iv-ghost", "从头再来");
    again.type = "button";
    again.addEventListener("click", restart);
    btns.appendChild(again);
    var tree = el("button", "iv-ghost", "看剧情树");
    tree.type = "button";
    tree.addEventListener("click", toggleTree);
    btns.appendChild(tree);
    card.appendChild(btns);
    S.layer.appendChild(card);
  }

  /* ---------------- 剧情树 ---------------- */

  function toggleTree() {
    if (S.treeEl) {
      S.treeEl.remove();
      S.treeEl = null;
      return;
    }
    var layer = el("div", "iv-tree");
    var head = el("div", "iv-tree-head");
    head.appendChild(el("div", "iv-tree-title", "剧情树"));
    var close = el("button", "iv-btn", "关闭");
    close.type = "button";
    close.addEventListener("click", toggleTree);
    head.appendChild(close);
    layer.appendChild(head);

    var legend = el("div", "iv-tree-legend");
    legend.appendChild(el("span", "iv-dot iv-dot-on", "已解锁"));
    legend.appendChild(el("span", "iv-dot iv-dot-off", "未解锁"));
    legend.appendChild(el("span", "iv-dot iv-dot-end", "结局"));
    layer.appendChild(legend);

    var body = el("div", "iv-tree-body");
    var layout = layoutTree(S.story);
    var width = layout.width;
    var height = layout.height;
    var canvas = el("div", "iv-tree-canvas");
    canvas.style.width = width + "px";
    canvas.style.height = height + "px";

    var svgNS = "http://www.w3.org/2000/svg";
    var svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("width", width);
    svg.setAttribute("height", height);
    svg.setAttribute("viewBox", "0 0 " + width + " " + height);
    layout.edges.forEach(function (edge) {
      var a = layout.pos[edge.from];
      var b = layout.pos[edge.to];
      if (!a || !b) return;
      var line = document.createElementNS(svgNS, "path");
      var x1 = a.x + 110;
      var y1 = a.y + 26;
      var x2 = b.x;
      var y2 = b.y + 26;
      var mid = (x1 + x2) / 2;
      line.setAttribute("d", "M " + x1 + " " + y1 + " C " + mid + " " + y1 + ", " + mid + " " + y2 + ", " + x2 + " " + y2);
      line.setAttribute("class", "iv-edge" + (S.unlockedNodes.has(edge.from) && S.unlockedNodes.has(edge.to) ? " iv-edge-on" : ""));
      svg.appendChild(line);
    });
    canvas.appendChild(svg);

    layout.order.forEach(function (node) {
      var p = layout.pos[node.id];
      var box = el("button", "iv-tree-node iv-kind-" + node.kind);
      box.type = "button";
      box.style.left = p.x + "px";
      box.style.top = p.y + "px";
      var unlocked = S.unlockedNodes.has(node.id);
      var ending = node.kind === "ending";
      if (unlocked) box.classList.add("iv-unlocked");
      if (S.nodeId === node.id) box.classList.add("iv-current");
      box.appendChild(el("span", "iv-tree-code", node.code || ""));
      box.appendChild(el("span", "iv-tree-name", node.title || ""));
      if (ending) box.appendChild(el("span", "iv-tree-end", KIND_ENDING_LABEL[node.ending && node.ending.kind] || "结局"));
      box.addEventListener("click", function () {
        toast(node.code + " " + node.title + (unlocked ? "" : "（未解锁）"));
      });
      canvas.appendChild(box);
    });
    body.appendChild(canvas);
    layer.appendChild(body);
    S.layer.appendChild(layer);
    S.treeEl = layer;
  }

  function layoutTree(story) {
    var byId = new Map(story.nodes.map(function (n) { return [n.id, n]; }));
    var depth = new Map();
    var queue = [[story.startNodeId, 0]];
    while (queue.length) {
      var item = queue.shift();
      var id = item[0];
      var d = item[1];
      if (!byId.has(id)) continue;
      if (depth.has(id) && depth.get(id) <= d) continue;
      depth.set(id, d);
      var node = byId.get(id);
      var next = [node.next].concat(
        (node.choices || []).map(function (c) { return c.targetNodeId; }),
        [node.qte && node.qte.timeoutNodeId],
        (node.explore && node.explore.hotspots || []).map(function (h) { return h.targetNodeId; }),
        (node.drag && node.drag.targets || []).map(function (t) { return t.targetNodeId; })
      );
      next.filter(Boolean).forEach(function (target) {
        if (!depth.has(target) || depth.get(target) > d + 1) queue.push([target, d + 1]);
      });
    }
    var maxDepth = 0;
    story.nodes.forEach(function (n) { if (!depth.has(n.id)) depth.set(n.id, 99); maxDepth = Math.max(maxDepth, depth.get(n.id)); });
    var cols = new Map();
    story.nodes.forEach(function (n) {
      var d = depth.get(n.id);
      if (!cols.has(d)) cols.set(d, []);
      cols.get(d).push(n);
    });
    var pos = {};
    var order = [];
    var rowH = 78;
    var colW = 264;
    var rows = 0;
    cols.forEach(function (list, d) { rows = Math.max(rows, list.length); });
    cols.forEach(function (list, d) {
      list.forEach(function (node, index) {
        pos[node.id] = { x: 24 + d * colW, y: 24 + index * rowH + (rows - list.length) * (rowH / 2) };
        order.push(node);
      });
    });
    var edges = [];
    story.nodes.forEach(function (node) {
      var targets = [node.next].concat(
        (node.choices || []).map(function (c) { return c.targetNodeId; }),
        [node.qte && node.qte.timeoutNodeId],
        (node.explore && node.explore.hotspots || []).map(function (h) { return h.targetNodeId; }),
        (node.drag && node.drag.targets || []).map(function (t) { return t.targetNodeId; })
      );
      targets.filter(Boolean).forEach(function (target) {
        edges.push({ from: node.id, to: target });
      });
    });
    return {
      pos: pos,
      order: order,
      edges: edges,
      width: Math.max(600, 60 + (Math.max(0, ...Array.from(cols.keys())) + 1) * colW),
      height: Math.max(320, 60 + rows * rowH)
    };
  }

  /* ---------------- 小工具 ---------------- */

  function toast(text) {
    if (!S) return;
    var old = root.querySelector(".iv-toast");
    if (old) old.remove();
    var box = el("div", "iv-toast", text);
    root.appendChild(box);
    window.setTimeout(function () { box.classList.add("iv-toast-out"); }, 1800);
    window.setTimeout(function () { box.remove(); }, 2200);
  }

  function clearTimer() {
    if (S && S.timerId) {
      window.clearTimeout(S.timerId);
      S.timerId = 0;
    }
    if (S && S.mediaTimerId) {
      window.clearTimeout(S.mediaTimerId);
      S.mediaTimerId = 0;
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
