import { AtkinsonHyperlegible_400Regular } from "@expo-google-fonts/atkinson-hyperlegible/400Regular";
import { AtkinsonHyperlegible_700Bold } from "@expo-google-fonts/atkinson-hyperlegible/700Bold";
import { BarlowCondensed_500Medium } from "@expo-google-fonts/barlow-condensed/500Medium";
import { BarlowCondensed_600SemiBold } from "@expo-google-fonts/barlow-condensed/600SemiBold";
import { BarlowCondensed_700Bold } from "@expo-google-fonts/barlow-condensed/700Bold";
import { IBMPlexMono_400Regular } from "@expo-google-fonts/ibm-plex-mono/400Regular";
import { IBMPlexMono_500Medium } from "@expo-google-fonts/ibm-plex-mono/500Medium";

/** The faces to pass to expo-font's `useFonts` / `loadAsync`: only the weights the reference uses. */
export const fontAssets = {
  AtkinsonHyperlegible_400Regular,
  AtkinsonHyperlegible_700Bold,
  BarlowCondensed_500Medium,
  BarlowCondensed_600SemiBold,
  BarlowCondensed_700Bold,
  IBMPlexMono_400Regular,
  IBMPlexMono_500Medium,
};

/** The face to use per role and weight. Families match tokens.fontDisplay / fontBody / fontMono. */
export const fonts = {
  display: {
    medium: "BarlowCondensed_500Medium",
    semibold: "BarlowCondensed_600SemiBold",
    bold: "BarlowCondensed_700Bold",
  },
  body: {
    regular: "AtkinsonHyperlegible_400Regular",
    bold: "AtkinsonHyperlegible_700Bold",
  },
  mono: {
    regular: "IBMPlexMono_400Regular",
    medium: "IBMPlexMono_500Medium",
  },
} as const satisfies Record<string, Record<string, keyof typeof fontAssets>>;
