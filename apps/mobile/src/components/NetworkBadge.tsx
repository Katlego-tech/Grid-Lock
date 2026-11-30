import { useNetInfo } from "@react-native-community/netinfo";
import { StyleSheet, Text, View } from "react-native";
import { fonts } from "../theme/fonts";
import { tokens } from "../theme/tokens";

/** Shown only when the phone reports it is not connected; unknown shows nothing. */
export function NetworkBadge() {
  const { isConnected } = useNetInfo();
  if (isConnected !== false) return null;
  return (
    <View style={styles.net} accessibilityLiveRegion="polite">
      <View style={styles.dot} />
      <Text style={styles.text}>No signal</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  // `.bar .net`: 13px, gap 8px. `.net.off`: white text, a barrier-yellow dot.
  net: { flexDirection: "row", alignItems: "center", gap: 8 },
  dot: { width: 9, height: 9, borderRadius: 4.5, backgroundColor: tokens.unrankedB },
  text: { fontFamily: fonts.body.regular, fontSize: 13, color: "#ffffff" },
});
