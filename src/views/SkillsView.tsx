import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { toast, toastError } from "../toast";
import type { SkillCatalog, SkillGroup } from "../types";
import "../skills-story.css";

const STAGE_LABEL: Record<string, string> = {
  topic: "选题",
  "01-outline": "01 大纲",
  "02-character": "02 角色",
  "03-scene": "03 场景",
  "03-prop": "03 道具",
  "03-standing": "03 站位",
  "04-script": "04 剧本",
  "05-board": "05 分镜表",
  "06-prompt": "06 提示词",
  swap: "角色替换 / 动作迁移",
  watermark: "去水印",
  "": "出图与其它"
};

const GROUP_ORDER = ["topic", "01-outline", "02-character", "03-scene", "03-prop", "03-standing", "04-script", "05-board", "06-prompt", "swap", "watermark", ""];

type Picked = { group: SkillGroup; key: string };

export function SkillsView() {
  const [catalog, setCatalog] = useState<SkillCatalog | null>(null);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [content, setContent] = useState("");
  const [dirty, setDirty] = useState(false);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [bindSlot, setBindSlot] = useState("");

  const load = async (keepPicked = true) => {
    try {
      const data = await api.skills();
      setCatalog({ slots: data.slots, groups: data.groups, pack: data.pack, chain: data.chain, bindings: data.bindings });
      setPicked((prev) => {
        if (keepPicked && prev) return prev;
        const first = data.slots[0]?.effective;
        return first ? { group: first.group, key: first.key } : { group: "pack", key: data.pack[0]?.key || "" };
      });
      return data;
    } catch (error) {
      toastError(error);
      return null;
    }
  };

  useEffect(() => {
    void load(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!picked?.key) return;
    let alive = true;
    setDirty(false);
    void api
      .skillRead(picked.group, picked.key)
      .then((res) => {
        if (alive) setContent(res.content);
      })
      .catch((error) => alive && toastError(error));
    return () => {
      alive = false;
    };
  }, [picked]);

  const slots = catalog?.slots || [];
  const usedBy = (group: SkillGroup, key: string) =>
    slots.filter((slot) => slot.effective.group === group && slot.effective.key === key).map((slot) => slot.label);

  const slotGroups = useMemo(() => {
    const groups = catalog?.groups || [];
    const map = new Map<string, typeof slots>();
    for (const slot of slots) {
      const list = map.get(slot.group) || [];
      list.push(slot);
      map.set(slot.group, list);
    }
    const order = [...groups.filter((g) => map.has(g)), ...[...map.keys()].filter((g) => !groups.includes(g))];
    return order.map((group) => ({ group, items: map.get(group) || [] }));
  }, [catalog, slots]);

  const packGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const hits = (catalog?.pack || []).filter((item) =>
      q ? `${item.name} ${item.key} ${item.description} ${item.stage}`.toLowerCase().includes(q) : true
    );
    const map = new Map<string, typeof hits>();
    for (const item of hits) {
      const list = map.get(item.stage) || [];
      list.push(item);
      map.set(item.stage, list);
    }
    const order = [...GROUP_ORDER.filter((stage) => map.has(stage)), ...[...map.keys()].filter((stage) => !GROUP_ORDER.includes(stage))];
    return order.map((stage) => ({ stage, items: map.get(stage) || [] }));
  }, [catalog, query]);

  const item = picked
    ? picked.group === "pack"
      ? catalog?.pack.find((p) => p.key === picked.key)
      : catalog?.chain.find((c) => c.key === picked.key)
    : null;
  const slotFor = picked ? slots.find((slot) => slot.effective.group === picked.group && slot.effective.key === picked.key) : undefined;
  const title =
    picked?.group === "chain"
      ? slotFor?.label || picked.key
      : catalog?.pack.find((p) => p.key === picked?.key)?.name || picked?.key || "";
  const using = picked ? usedBy(picked.group, picked.key) : [];
  const boundCount = slots.filter((slot) => slot.effective.bound).length;

  const save = async () => {
    if (!picked) return;
    setBusy(true);
    try {
      await api.skillSave(picked.group, picked.key, content);
      setDirty(false);
      toast("已保存，下一步跑的时候生效");
      await load();
    } catch (error) {
      toastError(error);
    } finally {
      setBusy(false);
    }
  };

  const bind = async (slot: string) => {
    if (!picked || !slot) return;
    setBusy(true);
    try {
      await api.skillBind({ slot, group: picked.group, key: picked.key });
      toast("已换绑");
      setBindSlot("");
      await load();
    } catch (error) {
      toastError(error);
    } finally {
      setBusy(false);
    }
  };

  const unbind = async (slot: string) => {
    setBusy(true);
    try {
      await api.skillBind({ slot });
      toast("已还原默认");
      await load();
    } catch (error) {
      toastError(error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="sk-wrap">
      <div className="sk-side">
        <div className="sk-search">
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜技能包：角色 / 分镜 / H3 …" />
        </div>

        <div className="sk-sidehead">
          工作台环节 <b>{slots.length}</b>
          {boundCount ? <span className="sk-pill bound">换绑 {boundCount}</span> : null}
        </div>
        {slotGroups.map(({ group, items }) => (
          <div key={group}>
            <div className="sk-grouphead">{group}</div>
            {items.map((slot) => {
              const isThis = picked?.group === slot.effective.group && picked?.key === slot.effective.key;
              return (
                <button
                  key={slot.slot}
                  className={"sk-slot" + (isThis ? " active" : "")}
                  onClick={() => setPicked({ group: slot.effective.group, key: slot.effective.key })}
                  title={`实际使用：${slot.effective.group} / ${slot.effective.key}`}
                >
                  <span className="sk-slot-label">
                    {slot.label}
                    {slot.effective.bound ? <span className="sk-pill bound" style={{ marginLeft: 6 }}>换绑</span> : null}
                  </span>
                  <span className="sk-slot-meta">
                    {slot.effective.key} · {slot.chars} 字
                  </span>
                </button>
              );
            })}
          </div>
        ))}

        <div className="sk-sidehead">
          导演大师技能包 <b>{catalog?.pack.length || 0}</b>
        </div>
        {packGroups.map(({ stage, items }) => (
          <div key={stage}>
            <div className="sk-grouphead">{STAGE_LABEL[stage] ?? stage}</div>
            {items.map((it) => {
              const isPicked = picked?.group === "pack" && picked?.key === it.key;
              const used = usedBy("pack", it.key);
              return (
                <button
                  key={it.key}
                  className={"sk-packitem" + (isPicked ? " active" : "")}
                  onClick={() => setPicked({ group: "pack", key: it.key })}
                  title={it.description}
                >
                  {it.name}
                  {used.length ? <small> · {used.join("/")}</small> : null}
                </button>
              );
            })}
          </div>
        ))}
      </div>

      <div className="sk-main">
        {item || picked ? (
          <>
            <div className="sk-editor-head">
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="sk-title">{title}</div>
                <div className="sk-key">{picked!.group} / {picked!.key}</div>
              </div>
              <div className="sk-meta-row">
                <span>{content.length} 字</span>
                {using.length ? <span className="sk-pill bound">正在给 {using.join(" / ")} 用</span> : null}
                {dirty ? <span className="sk-dirty">· 未保存</span> : null}
              </div>
            </div>

            <div className="sk-bind-row">
              <span>把这个技能绑到：</span>
              <select value={bindSlot} onChange={(e) => setBindSlot(e.target.value)}>
                <option value="">选一个环节…</option>
                {slots.map((slot) => (
                  <option key={slot.slot} value={slot.slot}>
                    {slot.group} / {slot.label}
                  </option>
                ))}
              </select>
              <button className="btn sm" onClick={() => bind(bindSlot)} disabled={!bindSlot || busy}>
                换绑
              </button>
              <span style={{ flex: 1 }} />
              {using.map((label) => {
                const slot = slots.find((s) => s.label === label);
                return slot ? (
                  <button key={slot.slot} className="btn sm" onClick={() => unbind(slot.slot)} disabled={busy} title="还原这个环节的默认技能">
                    {label} ✕
                  </button>
                ) : null;
              })}
            </div>

            <textarea
              className="sk-textarea"
              value={content}
              onChange={(e) => {
                setContent(e.target.value);
                setDirty(true);
              }}
              spellCheck={false}
            />

            <div className="sk-meta-row" style={{ justifyContent: "space-between" }}>
              <span>
                {picked!.group === "chain"
                  ? "链路模板本体：保存后下一次运行立即生效；可在上方换绑任意导演大师技能。"
                  : "导演大师技能包原文：改完只影响本机；绑到某个环节后，那一环就用它。"}
              </span>
              <button className="btn sm primary" onClick={save} disabled={!dirty || busy}>
                {busy ? "保存中…" : "保存"}
              </button>
            </div>
          </>
        ) : (
          <div className="st-empty">左边挑一个技能。</div>
        )}
      </div>
    </div>
  );
}
