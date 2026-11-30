import { useState } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";
import { fonts } from "../theme/fonts";
import { tokens } from "../theme/tokens";

export const DESCRIPTION_MAX_LENGTH = 2000;

interface Props {
  value: string;
  onChangeText: (text: string) => void;
  /** False while a report is being sent. */
  editable?: boolean;
}

/** "Describe it": the one required field (reporter-app.html `.field`, `.textarea`, `.count`). */
export function DescriptionField({ value, onChangeText, editable = true }: Props) {
  const [focused, setFocused] = useState(false);
  return (
    <View style={styles.field}>
      <Text accessibilityElementsHidden importantForAccessibility="no" style={styles.label}>
        Describe it
      </Text>
      <View>
        <TextInput
          style={[styles.textarea, focused && styles.textareaFocused]}
          value={value}
          onChangeText={onChangeText}
          placeholder="What you see, where, and whether anyone is hurt."
          placeholderTextColor={tokens.inkMuted}
          accessibilityLabel="Describe it"
          multiline
          textAlignVertical="top"
          maxLength={DESCRIPTION_MAX_LENGTH}
          editable={editable}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
        />
        {focused ? <View pointerEvents="none" style={styles.ring} /> : null}
      </View>
      <Text style={styles.count}>
        {value.length} / {DESCRIPTION_MAX_LENGTH}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  // `.field`: gap 6px. `.field label`: 15px bold.
  field: { gap: 6 },
  label: { fontFamily: fonts.body.bold, fontSize: 15, color: tokens.ink },
  // `.textarea`: surface, 1.5px rule border, min-height 150px, padding 12px 14px, 17px / 1.45.
  textarea: {
    backgroundColor: tokens.surface,
    borderWidth: 1.5,
    borderColor: tokens.rule,
    borderRadius: tokens.radius,
    minHeight: 150,
    paddingVertical: 12,
    paddingHorizontal: 14,
    fontFamily: fonts.body.regular,
    fontSize: 17,
    lineHeight: 24.65,
    color: tokens.ink,
  },
  textareaFocused: { borderColor: tokens.ink },
  // `.textarea.focus`: a 3px focus outline offset 1px, drawn as an overlay (inset -4).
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
  // `.count`: mono 12px, muted, right-aligned.
  count: {
    alignSelf: "flex-end",
    fontFamily: fonts.mono.regular,
    fontSize: tokens.textXs,
    color: tokens.inkMuted,
  },
});
