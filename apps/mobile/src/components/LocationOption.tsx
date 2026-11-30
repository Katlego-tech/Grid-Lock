import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { fonts } from "../theme/fonts";
import { tokens } from "../theme/tokens";

interface Props {
  title: string;
  subtitle: string;
  selected: boolean;
  /** Announced as disabled while this choice is ignored (Asking, Locating). Nothing is drawn. */
  disabled?: boolean;
  onPress: () => void;
  /** Status and landmark field, shown under the subtitle. */
  children?: ReactNode;
}

/** One radio card (reporter-app.html `.opt`). */
export function LocationOption({ title, subtitle, selected, disabled, onPress, children }: Props) {
  return (
    <View style={[styles.card, selected && styles.cardOn]}>
      <Pressable
        accessibilityRole="radio"
        accessibilityState={{ checked: selected, disabled: disabled === true }}
        onPress={onPress}
        style={styles.row}
      >
        <View style={[styles.radio, selected && styles.radioOn]}>
          {selected ? <View style={styles.dot} /> : null}
        </View>
        <View style={styles.texts}>
          <Text style={styles.title}>{title}</Text>
          <Text style={styles.subtitle}>{subtitle}</Text>
        </View>
      </Pressable>
      {children ? <View style={styles.inner}>{children}</View> : null}
    </View>
  );
}

const RADIO = 22; // `.opt .radio`: 22px circle.
const GAP = 12;

const styles = StyleSheet.create({
  // `.opt`: surface card, 1.5px rule border; `.opt.on` adds a 1px inset ink ring (2.5px total).
  card: {
    backgroundColor: tokens.surface,
    borderWidth: 1.5,
    borderColor: tokens.rule,
    borderRadius: tokens.radius,
    paddingVertical: 12,
    paddingHorizontal: 14,
    minHeight: tokens.hit,
  },
  cardOn: { borderWidth: 2.5, borderColor: tokens.ink, paddingVertical: 11, paddingHorizontal: 13 },
  row: { flexDirection: "row", alignItems: "flex-start", gap: GAP, minHeight: tokens.hit },
  radio: {
    width: RADIO,
    height: RADIO,
    borderRadius: RADIO / 2,
    borderWidth: 2,
    borderColor: tokens.inkMuted,
    marginTop: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  radioOn: { borderColor: tokens.ink },
  // `.opt.on .radio`: a 5px-radius ink dot.
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: tokens.ink },
  texts: { flex: 1, gap: 2 },
  title: { fontFamily: fonts.body.bold, fontSize: tokens.textMd, color: tokens.ink },
  subtitle: {
    fontFamily: fonts.body.regular,
    fontSize: tokens.textSm,
    lineHeight: 20,
    color: tokens.inkMuted,
  },
  inner: { marginLeft: RADIO + GAP },
});
