import type { ReportCreateRequest as ContractRequest } from "@gridlock/contracts";

/**
 * The body of `POST /api/reports` as this app sends it (reporter-app design §6.1), narrowed from
 * the generated contract type: `coords` and `landmark` are always present, `null` when the
 * reporter gave none, and `category_hint` is never sent.
 */
export type ReportCreateRequest = Required<
  Pick<ContractRequest, "description" | "coords" | "landmark">
>;
