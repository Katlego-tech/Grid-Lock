import { StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Path } from "react-native-svg";
import { fonts } from "../theme/fonts";
import { tokens } from "../theme/tokens";
import { NetworkBadge } from "./NetworkBadge";

/** The mark from reporter-app.html (`#hex`): a hexagon outline with a solid core. */
function Mark() {
  return (
    <Svg
      width={20}
      height={22}
      viewBox="0 0 22 24"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Path d="M11 1.5 20.5 7v10L11 22.5 1.5 17V7z" fill="none" stroke={WHITE} strokeWidth={2.4} />
      <Path d="M11 8.2 15.2 10.6v4.8L11 17.8l-4.2-2.4v-4.8z" fill={WHITE} />
    </Svg>
  );
}

// `.bar`: color #fff on the ink bar.
const WHITE = "#ffffff";

export function AppBar() {
  const { top } = useSafeAreaInsets();
  return (
    <View style={[styles.bar, { paddingTop: top, height: BAR_HEIGHT + top }]}>
      <View style={styles.mark} accessibilityRole="header">
        <Mark />
        <Text style={styles.name}>GridLock</Text>
      </View>
      <NetworkBadge />
    </View>
  );
}

const BAR_HEIGHT = 52; // `.bar` height; the status-bar inset is added on top.

const styles = StyleSheet.create({
  bar: {
    backgroundColor: tokens.ink,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: tokens.space4,
  },
  // `.mark`: gap 10px, display font bold 22px, letter-spacing .01em.
  mark: { flexDirection: "row", alignItems: "center", gap: 10 },
  name: { fontFamily: fonts.display.bold, fontSize: 22, letterSpacing: 0.22, color: WHITE },
});
