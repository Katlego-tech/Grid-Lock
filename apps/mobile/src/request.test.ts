import type { Coordinates } from "@gridlock/contracts";
import {
  MAX_FIX_ACCURACY_M,
  canSend,
  toRequest,
  type Draft,
  type Fix,
  type LocationChoice,
} from "./request";

const COORDS: Coordinates = { lat: -26.2041, lon: 28.0473 };
const GOOD_FIX: Fix = { coords: COORDS, accuracy: 12 };
const BAD_FIX: Fix = { coords: COORDS, accuracy: 2000 };

function draft(over: Partial<Draft> = {}): Draft {
  return { description: "Streetlight out", choice: "NONE", fix: null, landmark: "", ...over };
}

describe("canSend", () => {
  it("is true for a description with text", () => {
    expect(canSend(draft())).toBe(true);
  });
  it("is false for an empty description", () => {
    expect(canSend(draft({ description: "" }))).toBe(false);
  });
  it.each([" ", "   ", "\t", "\n", " \t\n \r\n "])("is false for whitespace only %j", (d) => {
    expect(canSend(draft({ description: d }))).toBe(false);
  });
});

describe("toRequest, the section 3 table", () => {
  it("NONE: no coords, no landmark, even with landmark text and a fix", () => {
    expect(toRequest(draft({ choice: "NONE", fix: GOOD_FIX, landmark: "Spar" }))).toEqual({
      description: "Streetlight out",
      coords: null,
      landmark: null,
    });
  });
  it("HERE with a good fix: the fix, no landmark", () => {
    expect(toRequest(draft({ choice: "HERE", fix: GOOD_FIX, landmark: "Spar" }))).toEqual({
      description: "Streetlight out",
      coords: { lat: COORDS.lat, lon: COORDS.lon },
      landmark: null,
    });
  });
  it("HERE with no fix yet: null coords, landmark text", () => {
    expect(toRequest(draft({ choice: "HERE", fix: null, landmark: "Spar" }))).toEqual({
      description: "Streetlight out",
      coords: null,
      landmark: "Spar",
    });
  });
  it("HERE denied (fix null) with landmark text: landmark is sent", () => {
    const r = toRequest(draft({ choice: "HERE", fix: null, landmark: " Corner of Main " }));
    expect(r.coords).toBeNull();
    expect(r.landmark).toBe("Corner of Main");
  });
  it("HERE with no fix and blank landmark: both null", () => {
    expect(toRequest(draft({ choice: "HERE", fix: null, landmark: "  " }))).toEqual({
      description: "Streetlight out",
      coords: null,
      landmark: null,
    });
  });
  it("HERE with accuracy exactly 100 m: coords", () => {
    expect(MAX_FIX_ACCURACY_M).toBe(100);
    const r = toRequest(draft({ choice: "HERE", fix: { coords: COORDS, accuracy: 100 } }));
    expect(r.coords).toEqual(COORDS);
  });
  it("HERE with accuracy 101 m: null coords, landmark used", () => {
    const r = toRequest(
      draft({ choice: "HERE", fix: { coords: COORDS, accuracy: 101 }, landmark: "Spar" }),
    );
    expect(r.coords).toBeNull();
    expect(r.landmark).toBe("Spar");
  });
  it.each([NaN, Infinity, -Infinity])("HERE with accuracy %s is not usable", (accuracy) => {
    const r = toRequest(draft({ choice: "HERE", fix: { coords: COORDS, accuracy } }));
    expect(r.coords).toBeNull();
  });
  it("ELSEWHERE with a good fix present: coords null, landmark text", () => {
    expect(toRequest(draft({ choice: "ELSEWHERE", fix: GOOD_FIX, landmark: "Spar" }))).toEqual({
      description: "Streetlight out",
      coords: null,
      landmark: "Spar",
    });
  });
  it("ELSEWHERE with blank landmark: both null", () => {
    expect(toRequest(draft({ choice: "ELSEWHERE", landmark: "" }))).toEqual({
      description: "Streetlight out",
      coords: null,
      landmark: null,
    });
  });
});

describe("toRequest, shape", () => {
  it("sends the description verbatim, leading and trailing spaces kept", () => {
    expect(toRequest(draft({ description: "  fire on Main \n" })).description).toBe(
      "  fire on Main \n",
    );
  });
  it("has exactly description, coords, landmark, and never category_hint", () => {
    for (const choice of ["NONE", "HERE", "ELSEWHERE"] as const) {
      const r = toRequest(draft({ choice, fix: GOOD_FIX, landmark: "x" }));
      expect(Object.keys(r).sort()).toEqual(["coords", "description", "landmark"]);
      expect(r).not.toHaveProperty("category_hint");
    }
  });
  it("keeps null keys present rather than omitting them", () => {
    const r = toRequest(draft());
    expect("coords" in r && "landmark" in r).toBe(true);
  });
  it("coords has exactly lat and lon, and is a new object", () => {
    const r = toRequest(draft({ choice: "HERE", fix: GOOD_FIX }));
    expect(Object.keys(r.coords ?? {}).sort()).toEqual(["lat", "lon"]);
    expect(r.coords).not.toBe(GOOD_FIX.coords);
  });
  it.each(["", " ", "\t\n"])("throws on a non-sendable draft %j", (description) => {
    expect(() => toRequest(draft({ description }))).toThrow(Error);
  });
});

describe("toRequest, no location the reporter did not give", () => {
  const fixes: [string, Fix | null][] = [
    ["no fix", null],
    ["good fix", GOOD_FIX],
    ["bad fix", BAD_FIX],
  ];
  const landmarks = ["", "  ", " Spar on Main "];
  const choices: LocationChoice[] = ["NONE", "HERE", "ELSEWHERE"];

  for (const choice of choices) {
    for (const [fixName, fix] of fixes) {
      for (const landmark of landmarks) {
        it(`${choice} / ${fixName} / ${JSON.stringify(landmark)}`, () => {
          const r = toRequest(draft({ choice, fix, landmark }));
          const attached = choice === "HERE" && fix === GOOD_FIX;
          const typed = landmark.trim() === "" ? null : landmark.trim();
          expect(r).toEqual({
            description: "Streetlight out",
            coords: attached ? COORDS : null,
            landmark: choice === "NONE" || attached ? null : typed,
          });
        });
      }
    }
  }
});

describe("toRequest, fixes that are not a measurement", () => {
  it.each([
    ["negative accuracy", { coords: COORDS, accuracy: -1 }],
    ["NaN latitude", { coords: { lat: NaN, lon: 28 }, accuracy: 10 }],
    ["latitude off the globe", { coords: { lat: 91, lon: 28 }, accuracy: 10 }],
    ["longitude off the globe", { coords: { lat: -26, lon: -181 }, accuracy: 10 }],
    ["infinite longitude", { coords: { lat: -26, lon: Infinity }, accuracy: 10 }],
  ])("HERE with %s: no coords, the typed landmark", (_name, fix) => {
    expect(toRequest(draft({ choice: "HERE", fix, landmark: " Spar " }))).toEqual({
      description: "Streetlight out",
      coords: null,
      landmark: "Spar",
    });
  });
  it("does not modify the draft it is given", () => {
    const d = draft({ choice: "HERE", fix: GOOD_FIX, landmark: " Spar " });
    const before = JSON.stringify(d);
    Object.freeze(d);
    Object.freeze(d.fix);
    toRequest(d);
    expect(JSON.stringify(d)).toBe(before);
  });
});
