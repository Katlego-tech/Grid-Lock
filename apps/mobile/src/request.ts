import type { Coordinates } from "@gridlock/contracts";
import type { ReportCreateRequest } from "./api";

export type LocationChoice = "NONE" | "HERE" | "ELSEWHERE";

/** A device fix; `accuracy` is in metres, as expo-location reports it. */
export interface Fix {
  coords: Coordinates;
  accuracy: number;
}

export interface Draft {
  description: string;
  choice: LocationChoice;
  fix: Fix | null;
  landmark: string;
}

/** A fix less precise than this is treated as no fix (reporter-app design §8). */
export const MAX_FIX_ACCURACY_M = 100;

/** Send is enabled unless the description holds nothing but whitespace. */
export function canSend(draft: Draft): boolean {
  return draft.description.trim() !== "";
}

/**
 * Turns what the reporter entered into the request body (reporter-app design §3). No path
 * produces a location the reporter did not give. Callers check `canSend` first.
 */
export function toRequest(draft: Draft): ReportCreateRequest {
  if (!canSend(draft)) throw new Error("toRequest: description is blank");

  const { choice, fix } = draft;
  if (choice === "NONE") return { description: draft.description, coords: null, landmark: null };

  if (
    choice === "HERE" &&
    fix !== null &&
    Number.isFinite(fix.accuracy) &&
    fix.accuracy <= MAX_FIX_ACCURACY_M
  ) {
    const { lat, lon } = fix.coords;
    return { description: draft.description, coords: { lat, lon }, landmark: null };
  }

  const landmark = draft.landmark.trim();
  return {
    description: draft.description,
    coords: null,
    landmark: landmark === "" ? null : landmark,
  };
}
