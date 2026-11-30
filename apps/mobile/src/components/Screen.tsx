import { useEffect, useState, type ReactNode, type RefObject } from "react";
import {
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { tokens } from "../theme/tokens";
import { AppBar } from "./AppBar";
import { EmergencyLine } from "./EmergencyLine";

interface Props {
  children: ReactNode;
  /** The action pinned at the bottom. */
  foot: ReactNode;
  /** Lets a screen scroll a field into view. */
  scrollRef?: RefObject<ScrollView | null>;
}

/** The frame every screen shares: bar, emergency line, scrolling body, pinned foot (design 6.3). */
export function Screen({ children, foot, scrollRef }: Props) {
  const { bottom } = useSafeAreaInsets();
  const [keyboard, setKeyboard] = useState(false);

  useEffect(() => {
    const shown = Keyboard.addListener("keyboardDidShow", () => setKeyboard(true));
    const hidden = Keyboard.addListener("keyboardDidHide", () => setKeyboard(false));
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);

  return (
    // Android resizes the window itself (app.json softwareKeyboardLayoutMode), so only iOS pads.
    <KeyboardAvoidingView
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      style={styles.root}
    >
      <AppBar />
      <EmergencyLine />
      <ScrollView
        ref={scrollRef}
        style={styles.scroll}
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
      >
        {children}
      </ScrollView>
      {/* The bottom inset is the home-indicator gap; the keyboard already covers it. */}
      <View style={[styles.foot, { paddingBottom: 16 + (keyboard ? 0 : bottom) }]}>{foot}</View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: tokens.concrete },
  scroll: { flex: 1 },
  // `.body`: padding 18px 16px 0, gap 18px (extra bottom room so the last field clears the foot).
  body: { paddingTop: 18, paddingHorizontal: tokens.space4, paddingBottom: 18, gap: 18 },
  // `.foot`: padding 12px 16px 16px, concrete ground, 1px rule on top.
  foot: {
    paddingTop: 12,
    paddingHorizontal: tokens.space4,
    backgroundColor: tokens.concrete,
    borderTopWidth: 1,
    borderTopColor: tokens.rule,
  },
});
