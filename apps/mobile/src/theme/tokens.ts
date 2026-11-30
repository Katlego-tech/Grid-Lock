// GENERATED from docs/design/assets/tokens.css by `npm run tokens` (apps/mobile).
// Do not hand-edit: change tokens.css and regenerate. A test fails when this file is stale.
// Colours stay strings, px sizes become numbers. Font stacks keep only their first family,
// because React Native has no fallback stacks.

export const tokens = {
  concrete: "#dde2e4",
  surface: "#fbfcfc",
  surfaceSunk: "#eef1f2",
  ink: "#0f1720",
  inkMuted: "#56616c",
  rule: "#c5ccd1",
  tierCritical: "#d7261e",
  tierUrgent: "#e08600",
  tierAdvisory: "#1f5aa6",
  tierMonitor: "#4f7a5e",
  unrankedA: "#0f1720",
  unrankedB: "#f2c230",
  focus: "#1f5aa6",
  fontDisplay: "Barlow Condensed",
  fontBody: "Atkinson Hyperlegible",
  fontMono: "IBM Plex Mono",
  textXs: 12,
  textSm: 14,
  textMd: 16,
  textLg: 18,
  textXl: 24,
  text2xl: 34,
  radius: 6,
  rail: 44,
  space1: 4,
  space2: 8,
  space3: 12,
  space4: 16,
  space5: 24,
  space6: 32,
  hit: 44,
} as const;

export type Tokens = typeof tokens;
