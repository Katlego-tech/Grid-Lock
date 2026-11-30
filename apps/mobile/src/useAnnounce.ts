import { useEffect } from "react";
import { AccessibilityInfo } from "react-native";

/** Announces `message` to the screen reader when it appears or changes (screens E, F and G). */
export function useAnnounce(message: string) {
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(message);
  }, [message]);
}
