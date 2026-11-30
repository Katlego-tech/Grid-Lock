import { useRef } from "react";
import type { ScrollView } from "react-native";
import type { Fix, LocationChoice } from "../request";
import { StyleSheet, Text } from "react-native";
import { fonts } from "../theme/fonts";
import { tokens } from "../theme/tokens";
import { DescriptionField } from "./DescriptionField";
import { LocationChooser } from "./LocationChooser";
import { RejectedBanner } from "./RejectedBanner";
import { Screen } from "./Screen";
import { SendButton } from "./SendButton";

interface Props {
  description: string;
  onDescriptionChange: (text: string) => void;
  landmark: string;
  onLandmarkChange: (text: string) => void;
  onLocationChange: (location: { choice: LocationChoice; fix: Fix | null }) => void;
  onSend: () => void;
  /** A report is being sent: the button reads Sending… and the text is locked. */
  sending?: boolean;
  /** Frame G: the server refused the text. Shows the banner and the kept text, no chooser. */
  rejected?: boolean;
}

/** Frames A-D (and G's form): describe it, say where, send. Send never waits for a location. */
export function ComposeScreen({
  description,
  onDescriptionChange,
  landmark,
  onLandmarkChange,
  onLocationChange,
  onSend,
  sending = false,
  rejected = false,
}: Props) {
  const blank = description.trim() === "";
  const scrollRef = useRef<ScrollView>(null);
  return (
    <Screen
      scrollRef={scrollRef}
      foot={<SendButton disabled={blank} sending={sending} onPress={onSend} />}
    >
      {rejected ? (
        <RejectedBanner />
      ) : (
        <Text accessibilityRole="header" style={styles.question}>
          What's happening?
        </Text>
      )}
      <DescriptionField
        value={description}
        onChangeText={onDescriptionChange}
        editable={!sending}
      />
      {rejected ? null : (
        <LocationChooser
          landmark={landmark}
          onLandmarkChange={onLandmarkChange}
          onChange={onLocationChange}
          locked={sending}
          onLandmarkFocus={() => scrollRef.current?.scrollToEnd({ animated: true })}
        />
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  // `h2.q`: display bold 28px, letter-spacing .02em, line-height 1.
  question: {
    fontFamily: fonts.display.bold,
    fontSize: 28,
    letterSpacing: 0.56,
    lineHeight: 28,
    color: tokens.ink,
  },
});
