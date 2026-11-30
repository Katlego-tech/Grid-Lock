// Generates src/theme/tokens.ts from docs/design/assets/tokens.css, the single source.
//   node scripts/generate-tokens.mjs                 write src/theme/tokens.ts
//   node scripts/generate-tokens.mjs --check         exit 1 when the committed file is stale
//   --css <path> and --out <path> override the input and output (used by the tests).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_CSS = resolve(HERE, "../../../docs/design/assets/tokens.css");
const DEFAULT_OUT = resolve(HERE, "../src/theme/tokens.ts");

const HEADER = `// GENERATED from docs/design/assets/tokens.css by \`npm run tokens\` (apps/mobile).
// Do not hand-edit: change tokens.css and regenerate. A test fails when this file is stale.
// Colours stay strings, px sizes become numbers. Font stacks keep only their first family,
// because React Native has no fallback stacks.
`;

function camel(name) {
  return name
    .split("-")
    .map((part, i) => (i === 0 ? part : part[0].toUpperCase() + part.slice(1)))
    .join("");
}

function convert(name, raw) {
  const value = raw.trim();
  if (name.startsWith("font-")) {
    const first = value
      .split(",")[0]
      .trim()
      .replace(/^(["'])(.*)\1$/, "$2")
      .trim();
    if (first !== "" && /^[A-Za-z0-9 -]+$/.test(first)) return JSON.stringify(first);
  } else if (/^#[0-9a-fA-F]{6}$/.test(value)) {
    return JSON.stringify(value);
  } else if (/^\d+(\.\d+)?px$/.test(value)) {
    return String(Number.parseFloat(value));
  }
  throw new Error(`--gl-${name}: unrecognised value ${JSON.stringify(value)}`);
}

/** Pure: tokens.css text in, tokens.ts text out. Throws on anything it cannot convert. */
export function generateTokens(cssText) {
  const css = cssText.replace(/\/\*[\s\S]*?\*\//g, "");
  const seen = new Set();
  const lines = [];
  for (const m of css.matchAll(/--gl-([a-z0-9-]+)\s*:([^;]*);/g)) {
    const [, name, raw] = m;
    const key = camel(name);
    if (seen.has(key)) throw new Error(`--gl-${name}: duplicate token`);
    seen.add(key);
    lines.push(`  ${key}: ${convert(name, raw)},`);
  }
  const declared = (css.match(/--gl-[a-z0-9-]+\s*:/g) ?? []).length;
  if (declared !== lines.length) throw new Error("a --gl-* declaration could not be parsed");
  if (lines.length === 0) throw new Error("no --gl-* tokens found");
  return `${HEADER}\nexport const tokens = {\n${lines.join("\n")}\n} as const;\n\nexport type Tokens = typeof tokens;\n`;
}

function main(argv) {
  const arg = (flag, fallback) => {
    const i = argv.indexOf(flag);
    return i === -1 ? fallback : resolve(argv[i + 1] ?? "");
  };
  const css = arg("--css", DEFAULT_CSS);
  const out = arg("--out", DEFAULT_OUT);
  const text = generateTokens(readFileSync(css, "utf8"));
  if (argv.includes("--check")) {
    const current = existsSync(out) ? readFileSync(out, "utf8") : "";
    if (current !== text) {
      console.error(`${out} is stale: run \`npm run tokens\` in apps/mobile and commit it.`);
      process.exit(1);
    }
    return;
  }
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, text);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(`generate-tokens: ${e.message}`);
    process.exit(1);
  }
}
