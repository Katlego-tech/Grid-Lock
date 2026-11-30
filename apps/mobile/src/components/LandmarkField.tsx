import { useState } from "react";
import { StyleSheet, TextInput, View } from "react-native";
import { fonts } from "../theme/fonts";
import { tokens } from "../theme/tokens";

export const LANDMARK_PLACEHOLDER = "Street, shop, school or landmark";
export const LANDMARK_MAX_LENGTH = 200;

interface Props {
  value: string;
  onChangeText: (text: string) => void;
  autoFocus?: boolean;
  /** False while a report is being sent. */
  editable?: boolean;
  onFocus?: () => void;
}

/** The inline place-name field (reporter-app.html `.input`). */
export function LandmarkField({ value, onChangeText, autoFocus, editable = true, onFocus }: Props) {
  const [focused, setFocused] = useState(false);
  return (
    <View style={styles.wrap}>
      <TextInput
        style={[styles.input, focused && styles.inputFocused]}
        value={value}
        onChangeText={onChangeText}
        placeholder={LANDMARK_PLACEHOLDER}
        placeholderTextColor={tokens.inkMuted}
        accessibilityLabel={LANDMARK_PLACEHOLDER}
        maxLength={LANDMARK_MAX_LENGTH}
        autoFocus={autoFocus}
        editable={editable}
        onFocus={() => {
          setFocused(true);
          onFocus?.();
        }}
        onBlur={() => setFocused(false)}
      />
      {focused ? <View pointerEvents="none" style={styles.ring} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  // `.input`: margin-top 8px (grid gap under the status).
  wrap: { marginTop: tokens.space2 },
  // `.input.focus`: a 3px focus outline offset 1px, drawn as an overlay so the input keeps its
  // geometry. inset -4 = 3px outline + 1px offset; the radius follows the outline's outer curve.
  ring: {
    position: "absolute",
    top: -4,
    right: -4,
    bottom: -4,
    left: -4,
    borderWidth: 3,
    borderColor: tokens.focus,
    borderRadius: tokens.radius + 4,
  },
  input: {
    // `.input`: #fff background, 1.5px rule border, 11px/12px padding.
    backgroundColor: "#ffffff",
    borderWidth: 1.5,
    borderColor: tokens.rule,
    borderRadius: tokens.radius,
    minHeight: tokens.hit,
    paddingVertical: 11,
    paddingHorizontal: 12,
    fontFamily: fonts.body.regular,
    fontSize: tokens.textMd,
    color: tokens.ink,
  },
  inputFocused: { borderColor: tokens.ink },
});
