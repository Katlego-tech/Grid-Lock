import { Pressable, StyleSheet, Text } from "react-native";
import { fonts } from "../theme/fonts";
import { tokens } from "../theme/tokens";

interface Props {
  onPress: () => void;
  /** Overrides "Send report": Try now, Send another report. */
  label?: string;
  disabled?: boolean;
  sending?: boolean;
  /** `.send.ghost`: an outlined button for the follow-up actions. */
  ghost?: boolean;
}

/** The 52 px action pinned in the foot (reporter-app.html `.send`). */
export function SendButton({ onPress, label = "Send report", disabled, sending, ghost }: Props) {
  const off = disabled === true || sending === true;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: off }}
      disabled={off}
      onPress={onPress}
      style={[styles.send, ghost && styles.ghost, off && styles.off]}
    >
      <Text
        accessibilityLiveRegion="polite"
        style={[styles.text, ghost && styles.ghostText, off && styles.offText]}
      >
        {sending ? "Sending…" : label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // `.send`: min-height 52px, ink fill, white 17px bold text.
  send: {
    minHeight: 52,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: tokens.radius,
    backgroundColor: tokens.ink,
  },
  text: { fontFamily: fonts.body.bold, fontSize: 17, color: "#ffffff" },
  // `.send.ghost`: surface fill, ink text, 1.5px ink border.
  ghost: { backgroundColor: tokens.surface, borderWidth: 1.5, borderColor: tokens.ink },
  ghostText: { color: tokens.ink },
  // `.send[disabled]`: #b9c2c8 fill, surface-sunk text.
  off: { backgroundColor: "#b9c2c8", borderColor: "#b9c2c8" },
  offText: { color: tokens.surfaceSunk },
});
