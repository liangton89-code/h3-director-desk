import type { CSSProperties } from "react";
import { STYLE_PRESETS } from "./styles";

/** 画风下拉：完整罗列所有预设；当前值不在预设里时也保留它，避免被清掉。 */
export function StyleSelect({
  value,
  onChange,
  placeholder = "选择画风",
  className = "select",
  style,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  className?: string;
  style?: CSSProperties;
}) {
  const current = String(value || "").trim();
  const known = STYLE_PRESETS.includes(current);
  return (
    <select className={className} value={current} onChange={(e) => onChange(e.target.value)} style={style}>
      {!current && <option value="">{placeholder}</option>}
      {current && !known && <option value={current}>{current}</option>}
      {STYLE_PRESETS.map((s) => (
        <option key={s} value={s}>
          {s}
        </option>
      ))}
    </select>
  );
}
