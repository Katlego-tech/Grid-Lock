import type { LocationConfidence, QueueItem, ReportState, Tier } from "@gridlock/contracts";

// Derivations from a QueueItem[] response. Design: docs/design/responder-console.md section 3
// (view model) and section 6.3 (every rendered string). Pure: callers pass times in.

export interface QueueGroup {
  groupId: string;
  incidentId: string | null;
  lead: QueueItem;
  items: QueueItem[];
  size: number;
  corroborationCount: number;
  oldestReceivedAt: string;
}

export interface TierBand {
  tier: Tier;
  groups: QueueGroup[];
}

export interface AckTarget {
  kind: "report" | "incident";
  id: string;
  label: string;
}

/** The response broke a promise the database or server makes; the whole response is rejected. */
export class QueueContractError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QueueContractError";
  }
}

function instant(receivedAt: string): number {
  const ms = Date.parse(receivedAt);
  if (Number.isNaN(ms)) {
    throw new QueueContractError(`received_at is not a timestamp: ${receivedAt}`);
  }
  return ms;
}

type Run = [QueueItem, ...QueueItem[]];

function toGroup(items: Run): QueueGroup {
  const [lead] = items;
  let oldest = lead.received_at;
  let oldestMs = instant(oldest);
  for (const next of items.slice(1)) {
    const ms = instant(next.received_at);
    if (ms < oldestMs) {
      oldest = next.received_at;
      oldestMs = ms;
    }
  }
  return {
    groupId: lead.incident_id ?? lead.report_id,
    incidentId: lead.incident_id,
    lead,
    items,
    size: items.length,
    corroborationCount: lead.corroboration_count,
    oldestReceivedAt: oldest,
  };
}

/**
 * Groups the active queue in response order (section 3). The server ranks; the console never
 * sorts, so no tie is broken here.
 */
export function groupQueue(items: readonly QueueItem[]): TierBand[] {
  const runs: Run[] = [];
  const seenKeys = new Set<string>();
  let currentKey: string | null = null;
  let current: Run | null = null;

  for (const item of items) {
    if (item.tier === null) {
      // The database refuses TRIAGED without a tier (0001_init.sql), so this cannot be real.
      throw new QueueContractError(`active item ${item.report_id} has no tier`);
    }
    const key = item.incident_id ?? item.report_id;
    if (current !== null && key === currentKey) {
      current.push(item);
      continue;
    }
    if (seenKeys.has(key)) {
      // An incident's reports must be adjacent; a split would also duplicate groupId.
      throw new QueueContractError(`group ${key} is not contiguous in the response`);
    }
    seenKeys.add(key);
    currentKey = key;
    current = [item];
    runs.push(current);
  }

  const bands: TierBand[] = [];
  for (const run of runs) {
    const group = toGroup(run);
    // tier is non-null: checked for every item above.
    const tier = group.lead.tier as Tier;
    const last = bands[bands.length - 1];
    if (last !== undefined && last.tier === tier) {
      last.groups.push(group);
    } else {
      bands.push({ tier, groups: [group] });
    }
  }
  return bands;
}

/** What the acknowledge button sends and says (section 6.3, "Acknowledge"). */
export function ackTarget(group: QueueGroup): AckTarget {
  if (group.size === 1) {
    // A lone item acknowledges by report even when it carries an incident_id.
    return { kind: "report", id: group.lead.report_id, label: "Acknowledge" };
  }
  if (group.incidentId === null) {
    // Posting a report id to /api/incidents would be a silent wrong call.
    throw new QueueContractError(
      `group ${group.groupId} has ${group.size} items but no incident_id`,
    );
  }
  return {
    kind: "incident",
    id: group.incidentId,
    label: group.size === 2 ? "Acknowledge both" : `Acknowledge all ${group.size}`,
  };
}

/** A Needs-review item is never grouped: it is acknowledged by report, labelled `Acknowledge`. */
export function reviewAckTarget(item: Pick<QueueItem, "report_id">): AckTarget {
  return { kind: "report", id: item.report_id, label: "Acknowledge" };
}

/** The corroboration dots on a card: one per report, no more than three (section 6.3, "Dots"). */
export function dotCount(corroborationCount: number): number {
  return Math.min(corroborationCount, 3);
}

/** `1 report` / `{n} reports` (section 6.3, "Count"). */
export function reportCountLabel(n: number): string {
  return n === 1 ? "1 report" : `${n} reports`;
}

/** The expander's label for `size` open reports (section 6.3, "Expander"). */
export function expanderLabel(size: number, open: boolean): string {
  return open ? `▾ Hide the ${size} reports` : `▸ Show the ${size} reports`;
}

/** Filled in the CRITICAL_DISPATCH band, outlined elsewhere (section 6.3, "Emphasis"). */
export function ackVariant(tier: Tier): "primary" | "outline" {
  return tier === "CRITICAL_DISPATCH" ? "primary" : "outline";
}

/** `{age}` and `{elapsed}` (section 6.3, "Formats"): floored; negative skew clamps to zero. */
export function formatAge(ms: number): string {
  const seconds = Math.floor(Math.max(0, ms) / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/** Browser-local, 24-hour, zero-padded: `HH:MM` or `HH:MM:SS`. */
export function formatClock(date: Date, opts?: { seconds?: boolean }): string {
  const base = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return opts?.seconds === true ? `${base}:${pad(date.getSeconds())}` : base;
}

export interface LocationLabel {
  /** The full section 6.3 string. */
  text: string;
  /** The part before " · "; the whole text when there is no cell. */
  label: string;
  /** The grid cell shown, for the renderer to set in the mono face; null when not shown. */
  cell: string | null;
  italic: boolean;
}

function plain(label: string, italic: boolean): LocationLabel {
  return { text: label, label, cell: null, italic };
}

function located(label: string, gridCell: string | null, compact: boolean | undefined) {
  if (compact === true || gridCell === null) return plain(label, false);
  return { text: `${label} · ${gridCell}`, label, cell: gridCell, italic: false };
}

/** The location line (section 6.3, "Location"); RECEIVED wins over the stored confidence. */
export function locationLabel(
  item: Pick<QueueItem, "state" | "location_confidence" | "grid_cell">,
  opts?: { compact?: boolean },
): LocationLabel {
  const state: ReportState = item.state;
  if (state === "RECEIVED") return plain("Location not checked yet", true);
  const confidence: LocationConfidence = item.location_confidence;
  switch (confidence) {
    case "EXACT":
      return located("Phone GPS", item.grid_cell, opts?.compact);
    case "RESOLVED":
      return located("Matched a landmark", item.grid_cell, opts?.compact);
    case "AMBIGUOUS":
      return plain("Ambiguous: matched more than one place", false);
    case "UNKNOWN":
      return plain("Location unknown", true);
  }
}

/** The Needs-review headline; failure_reason values are defined in triage.md section 6.4. */
export function reviewHeadline(
  item: Pick<QueueItem, "state" | "report_id" | "failure_reason">,
): string {
  if (item.state === "RECEIVED") return "Waiting for triage";
  const reason = item.failure_reason;
  if (reason === null) {
    // The database forbids NEEDS_REVIEW without a recorded failure (0001_init.sql).
    throw new QueueContractError(`review item ${item.report_id} has no failure_reason`);
  }
  if (reason === "model timed out") return "Couldn't rank: the triage model timed out";
  if (reason.startsWith("model error: ")) return "Couldn't rank: the triage model failed";
  if (reason.startsWith("invalid model output: ")) {
    return "Couldn't rank: the model's answer wasn't one of the four tiers";
  }
  return `Couldn't rank: ${reason}`;
}

/** The 375 px review strip title (section 6.3, "Strip"). */
export function stripLabel(n: number): string {
  if (n === 0) return "Nothing needs review";
  return n === 1 ? "1 needs review" : `${n} need review`;
}

/** The strip's sub-line (section 6.3, "Strip"); none when nothing needs review. */
export function stripSubline(items: readonly Pick<QueueItem, "received_at">[], now: Date) {
  if (items.length === 0) return null;
  const oldest = Math.min(...items.map((item) => instant(item.received_at)));
  return `Not ranked · oldest ${formatAge(now.getTime() - oldest)}`;
}
