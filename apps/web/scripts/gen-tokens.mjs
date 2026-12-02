// src/tokens.css из shared/design-tokens/tokens.json. С --check только
// сверяет: CI падает, если токены поменяли, а CSS не пересоздали.
import { readFileSync, writeFileSync } from "node:fs";

const source = new URL("../../../shared/design-tokens/tokens.json", import.meta.url);
const target = new URL("../src/tokens.css", import.meta.url);
const tokens = JSON.parse(readFileSync(source, "utf8"));

const GENERIC = new Set(["system-ui", "-apple-system", "sans-serif", "serif", "monospace"]);
const family = (names) => names.map((name) => (GENERIC.has(name) ? name : `"${name}"`)).join(", ");
const known = new Set([...Object.keys(tokens.color), ...Object.keys(tokens.alias), ...Object.keys(tokens.mix)]);
const ref = (name) => {
  if (!known.has(name)) throw new Error(`tokens.json: нет цвета ${name}`);
  return `var(--${name})`;
};

const lines = [
  "/* Создано из shared/design-tokens/tokens.json: pnpm --filter @evercoin/web gen:tokens.",
  "   Руками не править. Палитра, шрифты и шкала размеров — AI Capper. */",
  ":root {",
  ...Object.entries(tokens.color).map(([name, value]) => `  --${name}: ${value};`),
  "",
  ...Object.entries(tokens.font).map(([name, names]) => `  --font-${name}: ${family(names)};`),
  ...Object.entries(tokens.fontSize).map(([name, value]) => `  --fs-${name}: ${value};`),
  "",
  "  /* Роли Evercoin на этой палитре */",
  ...Object.entries(tokens.alias).map(([name, to]) => `  --${name}: ${ref(to)};`),
  ...Object.entries(tokens.mix).map(
    ([name, { from, to, amount }]) => `  --${name}: color-mix(in srgb, ${ref(from)} ${Math.round(amount * 100)}%, ${ref(to)});`,
  ),
  "}",
  "",
];
const css = lines.join("\n");

if (process.argv.includes("--check")) {
  if (readFileSync(target, "utf8") !== css) {
    console.error("src/tokens.css отстал от shared/design-tokens/tokens.json: pnpm --filter @evercoin/web gen:tokens");
    process.exit(1);
  }
  console.log("src/tokens.css совпадает с tokens.json");
} else {
  writeFileSync(target, css);
  console.log("записан src/tokens.css");
}
