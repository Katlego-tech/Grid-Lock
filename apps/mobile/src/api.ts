import type { Coordinates } from "@gridlock/contracts";

/**
 * The body of `POST /api/reports` (reporter-app design §6.1). `coords` and `landmark` are always
 * present, `null` when the reporter gave none; `category_hint` is never sent. Declared here until
 * contracts generates it (§6.4).
 */
export interface ReportCreateRequest {
  description: string;
  coords: Coordinates | null;
  landmark: string | null;
}
