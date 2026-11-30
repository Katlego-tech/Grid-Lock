import { fontAssets, fonts } from "./fonts";
import { tokens } from "./tokens";

describe("fonts", () => {
  it.each([
    ["fontDisplay", tokens.fontDisplay],
    ["fontBody", tokens.fontBody],
    ["fontMono", tokens.fontMono],
  ])("%s family has at least one loaded face in fontAssets", (_n, family) => {
    const squashed = family.replace(/\s+/g, "");
    expect(Object.keys(fontAssets).some((face) => face.startsWith(`${squashed}_`))).toBe(true);
  });

  it("every named face is in fontAssets", () => {
    for (const role of Object.values(fonts)) {
      for (const face of Object.values(role)) expect(fontAssets).toHaveProperty(face);
    }
  });

  it("loads only the weights the reference uses", () => {
    expect(Object.keys(fontAssets).sort()).toEqual([
      "AtkinsonHyperlegible_400Regular",
      "AtkinsonHyperlegible_700Bold",
      "BarlowCondensed_500Medium",
      "BarlowCondensed_600SemiBold",
      "BarlowCondensed_700Bold",
      "IBMPlexMono_400Regular",
      "IBMPlexMono_500Medium",
    ]);
  });
});
