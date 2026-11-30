import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { fonts } from "../theme/fonts";
import { tokens } from "../theme/tokens";

/** On every screen, directly under the bar (reporter-app design 6.2, reporter-app.html `.sos`). */
export function EmergencyLine() {
  return (
    <View testID="emergency-line" style={styles.sos}>
      <Text style={styles.question}>In danger right now?</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Call SAPS 10111"
        onPress={() => {
          Linking.openURL("tel:10111").catch((error: unknown) =>
            console.error("GridLock: could not open the dialler", error),
          );
        }}
        style={styles.button}
      >
        <Text style={styles.label}>
          Call SAPS<Text style={styles.number}> 10111</Text>
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  // `.sos`: surface, 1px rule underline, padding 8px 12px 8px 16px, gap 12px, 14px text.
  sos: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    // Wrap so the button drops under the question at large font scales.
    flexWrap: "wrap",
    gap: 12,
    backgroundColor: tokens.surface,
    borderBottomWidth: 1,
    borderBottomColor: tokens.rule,
    paddingVertical: 8,
    paddingLeft: tokens.space4,
    paddingRight: 12,
  },
  question: {
    flexGrow: 1,
    flexShrink: 1,
    fontFamily: fonts.body.regular,
    fontSize: tokens.textSm,
    color: tokens.ink,
  },
  // `.sos a`: 1.5px critical border, padding 0 14px, 15px bold.
  button: {
    minHeight: tokens.hit,
    paddingHorizontal: 14,
    justifyContent: "center",
    borderWidth: 1.5,
    borderColor: tokens.tierCritical,
    borderRadius: tokens.radius,
  },
  label: { fontFamily: fonts.body.bold, fontSize: 15, color: tokens.tierCritical },
  // `.sos a span`: mono 500.
  number: { fontFamily: fonts.mono.medium },
});
