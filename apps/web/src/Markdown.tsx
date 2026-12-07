import { Fragment, type ReactNode } from "react";

// Короткий Markdown для памяток (импорт SMS): абзацы через пустую строку,
// списки «- », блоки ``` и внутри строки **жирный** и `код`. Разметку
// собираем из элементов React — HTML из текста не вставляется
export function Markdown({ text, className = "md" }: { text: string; className?: string }) {
  return <div className={className}>{blocks(text)}</div>;
}

const LIST = /^\s*- /;
const FENCE = /^\s*```/;

function blocks(text: string): ReactNode[] {
  const lines = text.split("\n");
  const out: ReactNode[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!;
    if (!line.trim()) {
      index++;
      continue;
    }
    if (FENCE.test(line)) {
      const code: string[] = [];
      index++;
      while (index < lines.length && !FENCE.test(lines[index]!)) code.push(lines[index++]!);
      index++;
      out.push(
        <pre key={out.length} className="md-code">
          {code.join("\n")}
        </pre>,
      );
      continue;
    }
    if (LIST.test(line)) {
      const items: string[] = [];
      while (index < lines.length && LIST.test(lines[index]!)) items.push(lines[index++]!.replace(LIST, ""));
      out.push(
        <ul key={out.length} className="md-list">
          {items.map((item, n) => (
            <li key={n}>{inline(item)}</li>
          ))}
        </ul>,
      );
      continue;
    }
    const paragraph: string[] = [];
    while (index < lines.length && lines[index]!.trim() && !LIST.test(lines[index]!) && !FENCE.test(lines[index]!))
      paragraph.push(lines[index++]!.trim());
    out.push(
      <p key={out.length}>
        {paragraph.map((part, n) => (
          <Fragment key={n}>
            {n > 0 && <br />}
            {inline(part)}
          </Fragment>
        ))}
      </p>,
    );
  }
  return out;
}

function inline(text: string): ReactNode[] {
  return text
    .split(/(\*\*.+?\*\*|`[^`]+`)/g)
    .filter(Boolean)
    .map((part, n) =>
      part.length > 4 && part.startsWith("**") && part.endsWith("**") ? (
        <strong key={n}>{inline(part.slice(2, -2))}</strong>
      ) : part.length > 2 && part.startsWith("`") && part.endsWith("`") ? (
        <code key={n}>{part.slice(1, -1)}</code>
      ) : (
        <Fragment key={n}>{part}</Fragment>
      ),
    );
}
