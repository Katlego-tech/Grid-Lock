import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { tokens, type Tokens } from "./tokens";

const ROOT = resolve(__dirname, "../..");
const SCRIPT = join(ROOT, "scripts/generate-tokens.mjs");
const REAL_CSS = resolve(ROOT, "../../docs/design/assets/tokens.css");
const COMMITTED = join(ROOT, "src/theme/tokens.ts");

function run(...args: string[]) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });
}

function tempDir() {
  return mkdtempSync(join(tmpdir(), "gl-tokens-"));
}

function cssWith(transform: (css: string) => string): string {
  const path = join(tempDir(), "tokens.css");
  writeFileSync(path, transform(readFileSync(REAL_CSS, "utf8")));
  return path;
}

describe("generate-tokens", () => {
  it("the committed tokens.ts equals a fresh generation from the real tokens.css", () => {
    const out = join(tempDir(), "tokens.ts");
    const r = run("--out", out);
    expect(r.status).toBe(0);
    expect(readFileSync(COMMITTED, "utf8")).toBe(readFileSync(out, "utf8"));
    expect(run("--check").status).toBe(0);
  });

  it("a changed tokens.css value without regenerating fails the check", () => {
    const css = cssWith((c) =>
      c.replace("--gl-tier-critical: #d7261e", "--gl-tier-critical: #d7261f"),
    );
    const r = run("--check", "--css", css);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/stale/i);
  });

  it("every --gl-* name in tokens.css appears in the output, none dropped", () => {
    const css = readFileSync(REAL_CSS, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const names = [...css.matchAll(/--gl-([a-z0-9-]+)\s*:/g)].map((m) => m[1]);
    expect(names.length).toBeGreaterThan(30);
    const camel = names.map((n) =>
      n
        .split("-")
        .map((p, i) => (i === 0 ? p : p[0].toUpperCase() + p.slice(1)))
        .join(""),
    );
    expect(Object.keys(tokens).sort()).toEqual([...camel].sort());
    expect(Object.keys(tokens)).toHaveLength(names.length);
  });

  it.each([
    ["a colour in rgb() form", "--gl-ink: #0f1720", "--gl-ink: rgb(15, 23, 32)"],
    ["a size in rem", "--gl-radius: 6px", "--gl-radius: 0.4rem"],
    ["a size with no unit", "--gl-hit: 44px", "--gl-hit: 44"],
    [
      "an empty font stack",
      '--gl-font-mono: "IBM Plex Mono", ui-monospace, monospace',
      "--gl-font-mono: ",
    ],
  ])("fails loudly, naming the token, on %s", (_label, from, to) => {
    const name = from.split(":")[0];
    const css = cssWith((c) => c.replace(from, to));
    const r = run("--css", css, "--out", join(tempDir(), "tokens.ts"));
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain(name);
  });

  it("fails on a duplicate token name", () => {
    const css = cssWith((c) => c.replace("--gl-hit: 44px;", "--gl-hit: 44px; --gl-hit: 48px;"));
    const r = run("--css", css, "--out", join(tempDir(), "tokens.ts"));
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("--gl-hit");
  });

  it("has a generated header", () => {
    const text = readFileSync(COMMITTED, "utf8");
    expect(text).toMatch(/generated/i);
    expect(text).toContain("npm run tokens");
  });
});

describe("tokens types", () => {
  it("colours are strings and px values are numbers", () => {
    const hex = /^#[0-9a-f]{6}$/i;
    for (const k of ["concrete", "surface", "ink", "tierCritical", "unrankedB", "focus"] as const) {
      expect(typeof tokens[k]).toBe("string");
      expect(tokens[k]).toMatch(hex);
    }
    for (const k of ["textXs", "text2xl", "radius", "rail", "space1", "space6", "hit"] as const) {
      expect(typeof tokens[k]).toBe("number");
    }
    expect(tokens.hit).toBe(44);
  });

  it("fonts are the first family, unquoted", () => {
    expect(tokens.fontDisplay).toBe("Barlow Condensed");
    expect(tokens.fontBody).toBe("Atkinson Hyperlegible");
    expect(tokens.fontMono).toBe("IBM Plex Mono");
  });

  it("types at compile time", () => {
    const colour: string = tokens.ink;
    const size: number = tokens.textMd;
    const all: Tokens = tokens;
    expect([colour, size, all]).toBeDefined();
  });
});
