import * as Clipboard from "expo-clipboard";
import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Pressable, StyleSheet, Text, View } from "react-native";
import { fonts } from "../theme/fonts";
import { tokens } from "../theme/tokens";

const COPIED_MS = 2_000;

/** The report id the reporter can quote, with a Copy button (reporter-app.html `.ref`). */
export function ReferenceId({ id }: { id: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = async () => {
    try {
      await Clipboard.setStringAsync(id);
    } catch {
      return; // stays Copy: nothing was copied
    }
    setCopied(true);
    AccessibilityInfo.announceForAccessibility("Copied");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), COPIED_MS);
  };

  return (
    <View style={styles.ref}>
      <Text style={styles.label}>Reference</Text>
      <View style={styles.id}>
        <Text selectable style={styles.code}>
          {id}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Copy reference"
          onPress={() => void copy()}
          style={styles.button}
        >
          <Text accessibilityLiveRegion="polite" style={styles.buttonText}>
            {copied ? "Copied" : "Copy"}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  // `.ref`: gap 6px. `.ref .label`: 13px bold uppercase, letter-spacing .06em, muted.
  ref: { gap: 6 },
  label: {
    fontFamily: fonts.body.bold,
    fontSize: 13,
    textTransform: "uppercase",
    letterSpacing: 0.78,
    color: tokens.inkMuted,
  },
  // `.ref .id`: sunk ground, radius 4px, padding 8px 8px 8px 12px, gap 10px.
  id: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    backgroundColor: tokens.surfaceSunk,
    borderRadius: 4,
    paddingVertical: 8,
    paddingLeft: 12,
    paddingRight: 8,
  },
  // `.ref code`: mono 15px / 1.35.
  code: {
    flex: 1,
    fontFamily: fonts.mono.regular,
    fontSize: 15,
    lineHeight: 20.25,
    color: tokens.ink,
  },
  // `.ref button`: 1.5px ink border, padding 0 14px, 15px bold, surface fill.
  button: {
    minHeight: tokens.hit,
    paddingHorizontal: 14,
    justifyContent: "center",
    borderWidth: 1.5,
    borderColor: tokens.ink,
    borderRadius: tokens.radius,
    backgroundColor: tokens.surface,
  },
  buttonText: { fontFamily: fonts.body.bold, fontSize: 15, color: tokens.ink },
});
