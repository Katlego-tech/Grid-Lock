import { useEffect } from "react";
import { AccessibilityInfo, Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { fonts } from "../theme/fonts";
import { tokens } from "../theme/tokens";
import type { LocationState } from "../useLocation";

const ANNOUNCEMENTS: Partial<Record<LocationState, string>> = {
  Attached: "Your phone's location will be sent",
  Denied: "Location is off for GridLock.",
  Unavailable: "Couldn't find your location.",
};

interface Props {
  state: LocationState;
}

/** The status line under "I'm there now" (reporter-app.html `.status`, section 6.2 strings). */
export function LocationStatus({ state }: Props) {
  // Android's live region reads the change; iOS needs an explicit announcement.
  useEffect(() => {
    const first = ANNOUNCEMENTS[state];
    if (first) AccessibilityInfo.announceForAccessibility(first);
  }, [state]);

  switch (state) {
    case "Asking":
    case "Locating":
      return (
        <View style={styles.status} accessibilityLiveRegion="polite">
          <Text style={styles.strong}>Finding your location…</Text>
        </View>
      );
    case "Attached":
      return (
        <View style={[styles.status, styles.row]} accessibilityLiveRegion="polite">
          <View style={styles.dot} />
          <Text style={styles.strong}>Your phone's location will be sent</Text>
        </View>
      );
    case "Denied":
      return (
        <View style={[styles.status, styles.warn]} accessibilityLiveRegion="polite">
          <Text style={styles.strong}>Location is off for GridLock.</Text>
          <Text style={styles.text}>Name the place below, or turn location on and try again.</Text>
          <Pressable
            accessibilityRole="link"
            onPress={() => void Linking.openSettings()}
            style={styles.link}
          >
            <Text style={styles.linkText}>Open Settings</Text>
          </Pressable>
        </View>
      );
    case "Unavailable":
      return (
        <View style={[styles.status, styles.warn]} accessibilityLiveRegion="polite">
          <Text style={styles.strong}>Couldn't find your location.</Text>
          <Text style={styles.text}>
            Name the place below. Your report won't wait for a location.
          </Text>
        </View>
      );
    default:
      return null;
  }
}

const styles = StyleSheet.create({
  // `.opt .status`: margin-top 6px.
  status: { marginTop: 6 },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  // `.status i`: a 9px dot.
  dot: { width: 9, height: 9, borderRadius: 4.5, backgroundColor: tokens.tierMonitor },
  strong: { fontFamily: fonts.body.bold, fontSize: tokens.textSm, color: tokens.ink },
  text: {
    fontFamily: fonts.body.regular,
    fontSize: tokens.textSm,
    lineHeight: 20,
    color: tokens.ink,
  },
  // `.status.warn`: sunk ground, a 4px barrier-yellow bar on the left, padding 8px 10px,
  // border-radius 3px.
  warn: {
    backgroundColor: tokens.surfaceSunk,
    borderLeftWidth: 4,
    borderLeftColor: tokens.unrankedB,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 3,
  },
  link: { minHeight: tokens.hit, justifyContent: "center", alignSelf: "flex-start" },
  linkText: {
    fontFamily: fonts.body.bold,
    fontSize: tokens.textSm,
    color: tokens.ink,
    textDecorationLine: "underline",
  },
});
