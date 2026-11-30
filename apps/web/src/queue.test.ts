import type { QueueItem } from "@gridlock/contracts";
import { describe, expect, it } from "vitest";

import {
  type QueueGroup,
  type TierBand,
  QueueContractError,
  ackTarget,
  ackVariant,
  dotCount,
  expanderLabel,
  formatAge,
  formatClock,
  groupQueue,
  locationLabel,
  reportCountLabel,
  reviewAckTarget,
  reviewHeadline,
  stripLabel,
  stripSubline,
} from "./queue";

function at<T>(xs: readonly T[], index: number): T {
  const x = xs[index];
  if (x === undefined) throw new Error(`no element at ${index}`);
  return x;
}

function firstBand(items: readonly QueueItem[]): TierBand {
  return at(groupQueue(items), 0);
}

function item(overrides: Partial<QueueItem> = {}): QueueItem {
  return {
    report_id: "r-1",
    incident_id: null,
    tier: "ADVISORY",
    reason: "a reason",
    corroboration_count: 1,
    grid_cell: "89bcc3cc96bffff",
    location_confidence: "EXACT",
    state: "TRIAGED",
    received_at: "2026-11-30T10:00:00Z",
    description: "a description",
    failure_reason: null,
    ...overrides,
  };
}

describe("groupQueue", () => {
  it("returns no bands for an empty response", () => {
    expect(groupQueue([])).toEqual([]);
  });

  it("keeps response order where a sort on corroboration would reorder", () => {
    const bands = groupQueue([
      item({ report_id: "a", corroboration_count: 1 }),
      item({ report_id: "b", corroboration_count: 5 }),
      item({ report_id: "c", corroboration_count: 3 }),
    ]);
    expect(bands).toHaveLength(1);
    expect(at(bands, 0).groups.map((g) => g.groupId)).toEqual(["a", "b", "c"]);
  });

  it("keeps response order where a sort on age would reorder", () => {
    const bands = groupQueue([
      item({ report_id: "a", received_at: "2026-11-30T10:30:00Z" }),
      item({ report_id: "b", received_at: "2026-11-30T09:00:00Z" }),
      item({ report_id: "c", received_at: "2026-11-30T10:00:00Z" }),
    ]);
    expect(at(bands, 0).groups.map((g) => g.groupId)).toEqual(["a", "b", "c"]);
  });

  it("keeps response order where a sort on group id would reorder", () => {
    const bands = groupQueue([
      item({ report_id: "z-3" }),
      item({ report_id: "a-1" }),
      item({ report_id: "m-2" }),
    ]);
    expect(at(bands, 0).groups.map((g) => g.groupId)).toEqual(["z-3", "a-1", "m-2"]);
  });

  it("keeps response order inside a group where a sort on received_at would reorder", () => {
    const band = firstBand([
      item({ report_id: "late", incident_id: "inc-1", received_at: "2026-11-30T10:20:00Z" }),
      item({ report_id: "early", incident_id: "inc-1", received_at: "2026-11-30T10:00:00Z" }),
      item({ report_id: "mid", incident_id: "inc-1", received_at: "2026-11-30T10:10:00Z" }),
    ]);
    expect(at(band.groups, 0).items.map((i) => i.report_id)).toEqual(["late", "early", "mid"]);
    expect(at(band.groups, 0).lead.report_id).toBe("late");
  });

  it("does not move a lower tier ahead of a higher one, nor the reverse", () => {
    const bands = groupQueue([
      item({ report_id: "a", tier: "URGENT", corroboration_count: 1 }),
      item({ report_id: "b", tier: "MONITOR", corroboration_count: 9 }),
    ]);
    expect(bands.map((b) => b.tier)).toEqual(["URGENT", "MONITOR"]);
  });

  it("forms one group for each consecutive incident run", () => {
    const band = firstBand([
      item({ report_id: "a", incident_id: "inc-1" }),
      item({ report_id: "b", incident_id: "inc-1" }),
      item({ report_id: "c", incident_id: "inc-2" }),
      item({ report_id: "d", incident_id: "inc-2" }),
      item({ report_id: "e", incident_id: "inc-2" }),
    ]);
    expect(band.groups.map((g) => [g.groupId, g.incidentId, g.size])).toEqual([
      ["inc-1", "inc-1", 2],
      ["inc-2", "inc-2", 3],
    ]);
    expect(at(band.groups, 1).items.map((i) => i.report_id)).toEqual(["c", "d", "e"]);
  });

  it("uses the lead (first item) for the group's lead", () => {
    const band = firstBand([
      item({ report_id: "first", incident_id: "inc-1", reason: "lead reason" }),
      item({ report_id: "second", incident_id: "inc-1", reason: "other reason" }),
    ]);
    expect(at(band.groups, 0).lead.report_id).toBe("first");
    expect(at(band.groups, 0).lead.reason).toBe("lead reason");
  });

  it("makes a lone item with an incident_id a group of one", () => {
    const band = firstBand([item({ report_id: "a", incident_id: "inc-9" })]);
    const group = at(band.groups, 0);
    expect(group.size).toBe(1);
    expect(group.groupId).toBe("inc-9");
    expect(group.incidentId).toBe("inc-9");
    expect(ackTarget(group)).toEqual({ kind: "report", id: "a", label: "Acknowledge" });
  });

  it("uses the report id as group id and null incident id for an ungrouped report", () => {
    const band = firstBand([item({ report_id: "solo", incident_id: null })]);
    expect(at(band.groups, 0).groupId).toBe("solo");
    expect(at(band.groups, 0).incidentId).toBeNull();
  });

  it("keeps consecutive reports with no incident as separate groups", () => {
    const band = firstBand([
      item({ report_id: "a", incident_id: null }),
      item({ report_id: "b", incident_id: null }),
    ]);
    expect(band.groups.map((g) => g.groupId)).toEqual(["a", "b"]);
  });

  it("forms bands in response order and only for tiers present", () => {
    const bands = groupQueue([
      item({ report_id: "a", tier: "CRITICAL_DISPATCH" }),
      item({ report_id: "b", tier: "CRITICAL_DISPATCH" }),
      item({ report_id: "c", tier: "ADVISORY" }),
      item({ report_id: "d", tier: "MONITOR" }),
    ]);
    expect(bands.map((b) => b.tier)).toEqual(["CRITICAL_DISPATCH", "ADVISORY", "MONITOR"]);
    expect(at(bands, 0).groups.map((g) => g.groupId)).toEqual(["a", "b"]);
    expect(at(bands, 1).groups.map((g) => g.groupId)).toEqual(["c"]);
    expect(at(bands, 2).groups.map((g) => g.groupId)).toEqual(["d"]);
  });

  it("puts a group in the band of its lead's tier", () => {
    const bands = groupQueue([
      item({ report_id: "a", incident_id: "inc-1", tier: "URGENT" }),
      item({ report_id: "b", incident_id: "inc-1", tier: "URGENT" }),
    ]);
    expect(bands).toHaveLength(1);
    expect(at(bands, 0).tier).toBe("URGENT");
  });

  it("reports size and corroborationCount separately", () => {
    const band = firstBand([
      item({ report_id: "a", incident_id: "inc-1", corroboration_count: 4 }),
      item({ report_id: "b", incident_id: "inc-1", corroboration_count: 4 }),
    ]);
    expect(at(band.groups, 0).size).toBe(2);
    expect(at(band.groups, 0).corroborationCount).toBe(4);
  });

  it("takes corroborationCount from the lead, not the other items", () => {
    const band = firstBand([
      item({ report_id: "a", incident_id: "inc-1", corroboration_count: 3 }),
      item({ report_id: "b", incident_id: "inc-1", corroboration_count: 7 }),
    ]);
    expect(at(band.groups, 0).corroborationCount).toBe(3);
  });

  it("finds the oldest received_at as an instant across mixed offsets", () => {
    // 11:00+02:00 is 09:00Z, earlier than 09:30Z although it sorts later as text.
    const band = firstBand([
      item({ report_id: "a", incident_id: "inc-1", received_at: "2026-11-30T09:30:00Z" }),
      item({ report_id: "b", incident_id: "inc-1", received_at: "2026-11-30T11:00:00+02:00" }),
      item({ report_id: "c", incident_id: "inc-1", received_at: "2026-11-30T09:45:00Z" }),
    ]);
    expect(at(band.groups, 0).oldestReceivedAt).toBe("2026-11-30T11:00:00+02:00");
  });

  it("returns the oldest received_at string unchanged", () => {
    const band = firstBand([item({ received_at: "2026-11-30T10:00:00.123456+00:00" })]);
    expect(at(band.groups, 0).oldestReceivedAt).toBe("2026-11-30T10:00:00.123456+00:00");
  });

  it("rejects a received_at that is not a timestamp", () => {
    expect(() => groupQueue([item({ received_at: "yesterday-ish" })])).toThrow(QueueContractError);
  });

  it("rejects the whole response when an item has no tier", () => {
    expect(() =>
      groupQueue([item({ report_id: "a" }), item({ report_id: "b", tier: null })]),
    ).toThrow(QueueContractError);
  });

  it("rejects a group key that comes back after a different key", () => {
    expect(() =>
      groupQueue([
        item({ report_id: "a", incident_id: "inc-1" }),
        item({ report_id: "b", incident_id: "inc-2" }),
        item({ report_id: "c", incident_id: "inc-1" }),
      ]),
    ).toThrow(QueueContractError);
  });

  it("rejects a split incident even when the two halves are in different tiers", () => {
    expect(() =>
      groupQueue([
        item({ report_id: "a", incident_id: "inc-1", tier: "URGENT" }),
        item({ report_id: "b", incident_id: null, tier: "URGENT" }),
        item({ report_id: "c", incident_id: "inc-1", tier: "MONITOR" }),
      ]),
    ).toThrow(QueueContractError);
  });

  it("is an Error subclass with a name", () => {
    const error = new QueueContractError("x");
    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(QueueContractError);
    expect(error.message).toBe("x");
  });

  it("does not modify its input", () => {
    const input = [item({ report_id: "b" }), item({ report_id: "a" })];
    const copy = structuredClone(input);
    groupQueue(input);
    expect(input).toEqual(copy);
  });
});

describe("ackTarget", () => {
  function groupOf(n: number, incidentId: string | null) {
    const items = Array.from({ length: n }, (_, i) =>
      item({ report_id: `r-${i}`, incident_id: incidentId }),
    );
    const band = firstBand(items);
    return at(band.groups, 0);
  }

  it("acknowledges a single report by report id", () => {
    expect(ackTarget(groupOf(1, null))).toEqual({
      kind: "report",
      id: "r-0",
      label: "Acknowledge",
    });
  });

  it("acknowledges a pair as an incident", () => {
    expect(ackTarget(groupOf(2, "inc-1"))).toEqual({
      kind: "incident",
      id: "inc-1",
      label: "Acknowledge both",
    });
  });

  it("labels three or more with the count", () => {
    expect(ackTarget(groupOf(3, "inc-1"))).toEqual({
      kind: "incident",
      id: "inc-1",
      label: "Acknowledge all 3",
    });
    expect(ackTarget(groupOf(12, "inc-1")).label).toBe("Acknowledge all 12");
  });

  it("rejects an incident group of two or more that has no incident id", () => {
    const first = item({ report_id: "a", incident_id: null });
    const second = item({ report_id: "b", incident_id: null });
    const handBuilt: QueueGroup = {
      groupId: "a",
      incidentId: null,
      lead: first,
      items: [first, second],
      size: 2,
      corroborationCount: 1,
      oldestReceivedAt: first.received_at,
    };
    expect(() => ackTarget(handBuilt)).toThrow(QueueContractError);
  });

  it("counts open reports (size), not corroboration, in the label", () => {
    const band = firstBand([
      item({ report_id: "a", incident_id: "inc-1", corroboration_count: 6 }),
      item({ report_id: "b", incident_id: "inc-1", corroboration_count: 6 }),
    ]);
    expect(ackTarget(at(band.groups, 0)).label).toBe("Acknowledge both");
  });
});

describe("reviewAckTarget", () => {
  it("acknowledges a review item by its report id, even when it carries an incident_id", () => {
    expect(reviewAckTarget(item({ report_id: "n-1", incident_id: "inc-9" }))).toEqual({
      kind: "report",
      id: "n-1",
      label: "Acknowledge",
    });
  });
});

describe("dotCount", () => {
  it("is the corroboration count, capped at three", () => {
    expect([1, 2, 3, 4, 12].map(dotCount)).toEqual([1, 2, 3, 3, 3]);
  });
});

describe("reportCountLabel", () => {
  it("says `1 report` for one and `{n} reports` otherwise", () => {
    expect([1, 2, 3, 12].map(reportCountLabel)).toEqual([
      "1 report",
      "2 reports",
      "3 reports",
      "12 reports",
    ]);
  });
});

describe("expanderLabel", () => {
  it("names the number of open reports and what pressing does", () => {
    expect(expanderLabel(3, false)).toBe("▸ Show the 3 reports");
    expect(expanderLabel(3, true)).toBe("▾ Hide the 3 reports");
    expect(expanderLabel(2, false)).toBe("▸ Show the 2 reports");
  });
});

describe("ackVariant", () => {
  it("fills the button in the critical band and outlines it in every other", () => {
    expect(ackVariant("CRITICAL_DISPATCH")).toBe("primary");
    expect((["URGENT", "ADVISORY", "MONITOR"] as const).map(ackVariant)).toEqual([
      "outline",
      "outline",
      "outline",
    ]);
  });
});

describe("formatAge", () => {
  it.each([
    [0, "0 s"],
    [999, "0 s"],
    [1000, "1 s"],
    [59_000, "59 s"],
    [59_999, "59 s"],
    [60_000, "1 min"],
    [59 * 60_000, "59 min"],
    [59 * 60_000 + 59_999, "59 min"],
    [60 * 60_000, "1 h"],
    [72 * 60_000, "1 h 12 min"],
    [2 * 3_600_000, "2 h"],
    [26 * 3_600_000 + 5 * 60_000, "26 h 5 min"],
  ])("formats %i ms as %s", (ms, expected) => {
    expect(formatAge(ms)).toBe(expected);
  });

  it("clamps negative input (clock skew) to 0 s", () => {
    expect(formatAge(-5000)).toBe("0 s");
  });
});

describe("formatClock", () => {
  it("formats HH:MM zero-padded in 24-hour time", () => {
    expect(formatClock(new Date(2026, 10, 30, 4, 7, 9))).toBe("04:07");
    expect(formatClock(new Date(2026, 10, 30, 16, 45, 0))).toBe("16:45");
    expect(formatClock(new Date(2026, 10, 30, 0, 0, 0))).toBe("00:00");
  });

  it("formats HH:MM:SS when seconds are asked for", () => {
    expect(formatClock(new Date(2026, 10, 30, 4, 7, 9), { seconds: true })).toBe("04:07:09");
    expect(formatClock(new Date(2026, 10, 30, 23, 59, 59), { seconds: true })).toBe("23:59:59");
  });

  it("omits seconds when the option is false or empty", () => {
    const date = new Date(2026, 10, 30, 4, 7, 9);
    expect(formatClock(date, { seconds: false })).toBe("04:07");
    expect(formatClock(date, {})).toBe("04:07");
  });
});

describe("locationLabel", () => {
  const CELL = "89bcc3cc96bffff";

  it("names a phone GPS fix with the grid cell on desk", () => {
    expect(locationLabel(item({ location_confidence: "EXACT", grid_cell: CELL }))).toEqual({
      text: `Phone GPS · ${CELL}`,
      label: "Phone GPS",
      cell: CELL,
      italic: false,
    });
  });

  it("names a landmark match with the grid cell on desk", () => {
    expect(locationLabel(item({ location_confidence: "RESOLVED", grid_cell: CELL }))).toEqual({
      text: `Matched a landmark · ${CELL}`,
      label: "Matched a landmark",
      cell: CELL,
      italic: false,
    });
  });

  it("drops the grid cell in compact mode", () => {
    expect(
      locationLabel(item({ location_confidence: "EXACT", grid_cell: CELL }), { compact: true }),
    ).toEqual({ text: "Phone GPS", label: "Phone GPS", cell: null, italic: false });
    expect(
      locationLabel(item({ location_confidence: "RESOLVED", grid_cell: CELL }), {
        compact: true,
      }),
    ).toEqual({
      text: "Matched a landmark",
      label: "Matched a landmark",
      cell: null,
      italic: false,
    });
  });

  it("drops the grid cell when there is none", () => {
    expect(locationLabel(item({ location_confidence: "RESOLVED", grid_cell: null }))).toEqual({
      text: "Matched a landmark",
      label: "Matched a landmark",
      cell: null,
      italic: false,
    });
    expect(locationLabel(item({ location_confidence: "EXACT", grid_cell: null }))).toEqual({
      text: "Phone GPS",
      label: "Phone GPS",
      cell: null,
      italic: false,
    });
  });

  it("splits text at the separator so the renderer can set the cell in mono", () => {
    const result = locationLabel(item({ location_confidence: "EXACT", grid_cell: CELL }));
    expect(result.text).toBe(`${result.label} · ${result.cell}`);
  });

  it("says ambiguous without a grid cell, on desk and compact", () => {
    const ambiguous = item({ location_confidence: "AMBIGUOUS", grid_cell: CELL });
    const expected = {
      text: "Ambiguous: matched more than one place",
      label: "Ambiguous: matched more than one place",
      cell: null,
      italic: false,
    };
    expect(locationLabel(ambiguous)).toEqual(expected);
    expect(locationLabel(ambiguous, { compact: true })).toEqual(expected);
  });

  it("says unknown in italics, on desk and compact", () => {
    const unknown = item({ location_confidence: "UNKNOWN", grid_cell: CELL });
    const expected = {
      text: "Location unknown",
      label: "Location unknown",
      cell: null,
      italic: true,
    };
    expect(locationLabel(unknown)).toEqual(expected);
    expect(locationLabel(unknown, { compact: true })).toEqual(expected);
  });

  it("says not checked yet for an untriaged item, whatever its confidence", () => {
    const received = item({
      state: "RECEIVED",
      tier: null,
      location_confidence: "EXACT",
      grid_cell: CELL,
    });
    const expected = {
      text: "Location not checked yet",
      label: "Location not checked yet",
      cell: null,
      italic: true,
    };
    expect(locationLabel(received)).toEqual(expected);
    expect(locationLabel(received, { compact: true })).toEqual(expected);
  });
});

describe("reviewHeadline", () => {
  function failed(failure_reason: string | null) {
    return item({ state: "NEEDS_REVIEW", tier: null, failure_reason });
  }

  it("says waiting for triage for a RECEIVED item", () => {
    expect(reviewHeadline(item({ state: "RECEIVED", tier: null }))).toBe("Waiting for triage");
  });

  it("does not need a failure reason for a RECEIVED item", () => {
    expect(reviewHeadline(item({ state: "RECEIVED", tier: null, failure_reason: null }))).toBe(
      "Waiting for triage",
    );
  });

  it("explains a model timeout", () => {
    expect(reviewHeadline(failed("model timed out"))).toBe(
      "Couldn't rank: the triage model timed out",
    );
  });

  it("explains a provider error whatever the exception class", () => {
    const expected = "Couldn't rank: the triage model failed";
    expect(reviewHeadline(failed("model error: RateLimitError"))).toBe(expected);
    expect(reviewHeadline(failed("model error: APIConnectionError"))).toBe(expected);
  });

  it("explains an unparseable model answer, without echoing the raw output", () => {
    expect(reviewHeadline(failed('invalid model output: {"tier": "HIGH"}'))).toBe(
      "Couldn't rank: the model's answer wasn't one of the four tiers",
    );
  });

  it("shows any other failure reason verbatim", () => {
    expect(reviewHeadline(failed("disk on fire"))).toBe("Couldn't rank: disk on fire");
  });

  it("does not treat a near-miss prefix as a known failure", () => {
    expect(reviewHeadline(failed("model error"))).toBe("Couldn't rank: model error");
    expect(reviewHeadline(failed("model timed out after 3s"))).toBe(
      "Couldn't rank: model timed out after 3s",
    );
  });

  it("rejects a non-RECEIVED item with no failure reason", () => {
    expect(() => reviewHeadline(failed(null))).toThrow(QueueContractError);
  });
});

describe("stripLabel", () => {
  it.each([
    [0, "Nothing needs review"],
    [1, "1 needs review"],
    [2, "2 need review"],
    [7, "7 need review"],
  ])("labels %i as %s", (n, expected) => {
    expect(stripLabel(n)).toBe(expected);
  });
});

describe("stripSubline", () => {
  const now = new Date(2026, 10, 30, 21, 48, 30);
  const at = (hours: number, minutes: number) => ({
    received_at: new Date(2026, 10, 30, hours, minutes, 0).toISOString(),
  });

  it("says how old the oldest unranked report is", () => {
    expect(stripSubline([at(21, 41), at(21, 48)], now)).toBe("Not ranked · oldest 7 min");
  });

  it("takes the oldest wherever it sits in the list", () => {
    expect(stripSubline([at(21, 48), at(21, 41)], now)).toBe("Not ranked · oldest 7 min");
  });

  it("has no sub-line when nothing needs review", () => {
    expect(stripSubline([], now)).toBeNull();
  });
});
