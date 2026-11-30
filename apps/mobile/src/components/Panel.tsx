import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import Svg, { Defs, Pattern, Rect } from "react-native-svg";
import { fonts } from "../theme/fonts";
import { tokens } from "../theme/tokens";

/** `.hatch`: -45deg ink / barrier-yellow stripes, 10px each, 10px tall. */
function Hatch() {
  return (
    <Svg
      width="100%"
      height={10}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Defs>
        <Pattern
          id="hatch"
          width={20}
          height={20}
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(45)"
        >
          <Rect x={0} y={0} width={10} height={20} fill={tokens.unrankedA} />
          <Rect x={10} y={0} width={10} height={20} fill={tokens.unrankedB} />
        </Pattern>
      </Defs>
      <Rect x={0} y={0} width="100%" height={10} fill="url(#hatch)" />
    </Svg>
  );
}

export type PanelRule = "hatch" | "ok" | "error";

/** `.panel`: a surface card under a 10 px rule (hatch, green `.ok-rule` or red `.err-rule`). */
export function Panel({ rule, children }: { rule: PanelRule; children: ReactNode }) {
  return (
    <View style={styles.panel}>
      {rule === "hatch" ? (
        <Hatch />
      ) : (
        <View style={[styles.rule, rule === "ok" ? styles.ok : styles.err]} />
      )}
      <View style={styles.inner}>{children}</View>
    </View>
  );
}

export function PanelHeading({ children }: { children: string }) {
  return (
    <Text accessibilityRole="header" style={styles.heading}>
      {children}
    </Text>
  );
}

export function PanelText({ children }: { children: ReactNode }) {
  return <Text style={styles.text}>{children}</Text>;
}

export function Muted({ children }: { children: ReactNode }) {
  return <Text style={styles.muted}>{children}</Text>;
}

/** `.muted time`: mono 13px. */
export function Time({ children }: { children: string }) {
  return <Text style={styles.time}>{children}</Text>;
}

/** `blockquote` with the reference's curly quotes. */
export function Quote({ children }: { children: string }) {
  return (
    <View style={styles.quote}>
      <Text style={styles.quoteText}>{`“${children}”`}</Text>
    </View>
  );
}

/** `.hint`: the note under a panel. */
export function Hint({ children }: { children: string }) {
  return <Text style={styles.hint}>{children}</Text>;
}

const styles = StyleSheet.create({
  panel: {
    backgroundColor: tokens.surface,
    borderWidth: 1,
    borderColor: tokens.rule,
    borderRadius: tokens.radius,
    overflow: "hidden",
  },
  rule: { height: 10 },
  ok: { backgroundColor: tokens.tierMonitor },
  err: { backgroundColor: tokens.tierCritical },
  // `.panel .in`: padding 16px 16px 18px, gap 10px.
  inner: { paddingTop: 16, paddingHorizontal: 16, paddingBottom: 18, gap: 10 },
  // `.panel h3`: display bold 26px, letter-spacing .03em, uppercase, line-height 1.05.
  heading: {
    fontFamily: fonts.display.bold,
    fontSize: 26,
    letterSpacing: 0.78,
    textTransform: "uppercase",
    lineHeight: 27.3,
    color: tokens.ink,
  },
  // `.panel p`: 16px / 1.45.
  text: {
    fontFamily: fonts.body.regular,
    fontSize: tokens.textMd,
    lineHeight: 23.2,
    color: tokens.ink,
  },
  muted: { fontFamily: fonts.body.regular, fontSize: tokens.textSm, color: tokens.inkMuted },
  time: { fontFamily: fonts.mono.regular, fontSize: 13 },
  // `blockquote`: sunk ground, radius 4px, padding 10px 12px, 15px / 1.45.
  quote: {
    backgroundColor: tokens.surfaceSunk,
    borderRadius: 4,
    paddingVertical: 10,
    paddingHorizontal: 12,
  },
  quoteText: { fontFamily: fonts.body.regular, fontSize: 15, lineHeight: 21.75, color: tokens.ink },
  hint: { fontFamily: fonts.body.regular, fontSize: tokens.textSm, color: tokens.inkMuted },
});
