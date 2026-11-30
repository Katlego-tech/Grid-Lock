import { useEffect, useRef } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { Fix, LocationChoice } from "../request";
import { fonts } from "../theme/fonts";
import { tokens } from "../theme/tokens";
import { choiceOf, useLocation } from "../useLocation";
import { LandmarkField } from "./LandmarkField";
import { LocationOption } from "./LocationOption";
import { LocationStatus } from "./LocationStatus";

interface Props {
  /** The Draft's landmark text, owned by the parent. */
  landmark: string;
  onLandmarkChange: (text: string) => void;
  /** Reports the Draft's `choice` and `fix` whenever either changes. */
  /** A report is being sent: the options and the field are disabled. Not a location transition. */
  locked?: boolean;
  /** The landmark field took focus (so the screen can scroll it into view). */
  onLandmarkFocus?: () => void;
  onChange: (location: { choice: LocationChoice; fix: Fix | null }) => void;
}

/** "Where is it?" (reporter-app section 4.2, frames A-D). Owns useLocation. */
export function LocationChooser({
  landmark,
  onLandmarkChange,
  onChange,
  locked = false,
  onLandmarkFocus,
}: Props) {
  const { state, fix, choose } = useLocation();
  const choice = choiceOf(state);

  const latest = useRef(onChange);
  useEffect(() => {
    latest.current = onChange;
  });
  useEffect(() => {
    latest.current({ choice, fix });
  }, [choice, fix]);

  const here = choice === "HERE";
  const named = state === "Denied" || state === "Unavailable";

  return (
    <View style={styles.field}>
      <Text style={styles.legend}>Where is it?</Text>
      <View accessibilityRole="radiogroup" style={styles.opts}>
        <LocationOption
          title="I'm there now"
          subtitle="Send my phone's location"
          selected={here}
          disabled={locked}
          onPress={() => {
            if (!locked) choose("HERE");
          }}
        >
          <LocationStatus state={state} />
          {named ? (
            <LandmarkField
              value={landmark}
              onChangeText={onLandmarkChange}
              autoFocus={state === "Denied"}
              editable={!locked}
              onFocus={onLandmarkFocus}
            />
          ) : null}
        </LocationOption>
        <LocationOption
          title="Somewhere else"
          subtitle="I'll name the street or place"
          selected={choice === "ELSEWHERE"}
          disabled={locked || state === "Asking" || state === "Locating"}
          onPress={() => {
            if (!locked) choose("ELSEWHERE");
          }}
        >
          {state === "Elsewhere" ? (
            <LandmarkField
              value={landmark}
              onChangeText={onLandmarkChange}
              editable={!locked}
              onFocus={onLandmarkFocus}
            />
          ) : null}
        </LocationOption>
      </View>
      {state === "NotChosen" ? (
        <Text style={styles.hint}>You can send without a location.</Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  // `.field`: gap 6px. `.legend`: 15px bold.
  field: { gap: 6 },
  legend: { fontFamily: fonts.body.bold, fontSize: 15, color: tokens.ink },
  opts: { gap: tokens.space2 },
  hint: { fontFamily: fonts.body.regular, fontSize: tokens.textSm, color: tokens.inkMuted },
});
