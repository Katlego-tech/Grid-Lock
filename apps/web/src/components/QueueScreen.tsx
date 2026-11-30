import { useMemo, useState } from "react";

import type { AckFailure, AckOutcome } from "../ack";
import { groupQueue, type TierBand } from "../queue";
import { type QueueSnapshot, useNow, usePolledQueue } from "../usePolledQueue";
import type { CardControls } from "./cardControls";
import { OfflineNotice } from "./OfflineNotice";
import { RankedQueue } from "./RankedQueue";
import { ReviewPanel } from "./ReviewPanel";
import { TopBar } from "./TopBar";

// What the screen remembers about cards across polls. Every set and map is keyed by a group's
// groupId or a review item's report_id, and an entry is dropped once the snapshot no longer holds
// that key (docs/design/responder-console.md sections 4 and 5).
interface CardState {
  /** The snapshot these entries were last reconciled against. */
  seen: QueueSnapshot | null;
  /** Acknowledged here: hidden until a snapshot stops listing them. */
  hidden: ReadonlySet<string>;
  failures: ReadonlyMap<string, AckFailure>;
  expanded: ReadonlySet<string>;
}

const NO_CARD_STATE: CardState = {
  seen: null,
  hidden: new Set(),
  failures: new Map(),
  expanded: new Set(),
};

function keysIn(bands: readonly TierBand[], snapshot: QueueSnapshot): Set<string> {
  const keys = new Set<string>();
  for (const band of bands) for (const group of band.groups) keys.add(group.groupId);
  for (const item of snapshot.review) keys.add(item.report_id);
  return keys;
}

function reconcile(state: CardState, snapshot: QueueSnapshot | null, present: Set<string>) {
  const failures = new Map<string, AckFailure>();
  for (const [key, failure] of state.failures) if (present.has(key)) failures.set(key, failure);
  return {
    seen: snapshot,
    hidden: new Set([...state.hidden].filter((key) => present.has(key))),
    failures,
    expanded: new Set([...state.expanded].filter((key) => present.has(key))),
  };
}

function without<T>(set: ReadonlySet<T>, value: T): Set<T> {
  const next = new Set(set);
  next.delete(value);
  return next;
}

/** The console's one screen: it owns the poll and the clock, and everything below only draws. */
export function QueueScreen() {
  const { snapshot, connection, lastSuccessAt, pollNow } = usePolledQueue();
  const now = useNow();
  const [stored, setStored] = useState<CardState>(NO_CARD_STATE);

  // Derived once per snapshot; the hook has already refused a snapshot groupQueue would reject.
  const bands = useMemo(() => (snapshot === null ? [] : groupQueue(snapshot.active)), [snapshot]);

  let cards = stored;
  if (stored.seen !== snapshot) {
    // A new snapshot arrived: forget what it no longer lists (adjusting state while rendering).
    cards = reconcile(stored, snapshot, snapshot === null ? new Set() : keysIn(bands, snapshot));
    setStored(cards);
  }

  const visibleBands = useMemo(
    () =>
      bands
        .map((band) => ({
          ...band,
          groups: band.groups.filter((group) => !cards.hidden.has(group.groupId)),
        }))
        .filter((band) => band.groups.length > 0),
    [bands, cards.hidden],
  );
  const visibleReview = useMemo(
    () => (snapshot?.review ?? []).filter((item) => !cards.hidden.has(item.report_id)),
    [snapshot, cards.hidden],
  );

  const controls: CardControls = {
    expanded: cards.expanded,
    failures: cards.failures,
    setExpanded: (groupId, open) =>
      setStored((state) => ({
        ...state,
        expanded: open ? new Set(state.expanded).add(groupId) : without(state.expanded, groupId),
      })),
    ackStarted: (key) =>
      setStored((state) => {
        const failures = new Map(state.failures);
        failures.delete(key);
        return { ...state, failures };
      }),
    ackSettled: (key: string, outcome: AckOutcome) => {
      setStored((state) => {
        const failures = new Map(state.failures);
        if (outcome === "removed") {
          failures.delete(key);
          return { ...state, hidden: new Set(state.hidden).add(key), failures };
        }
        failures.set(key, outcome);
        return { ...state, failures };
      });
      if (outcome === "removed") pollNow();
    },
  };

  return (
    <>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:top-s2 focus:left-s2 focus:z-10 focus:inline-flex focus:min-h-hit focus:items-center focus:rounded-gl focus:bg-surface focus:px-s4 focus:font-bold focus:text-ink"
      >
        Skip to the queue
      </a>
      <TopBar
        bands={visibleBands}
        connection={connection}
        lastSuccessAt={lastSuccessAt}
        now={now}
      />
      <div className="grid grid-cols-[1fr_420px] items-start gap-6 px-[28px] pt-6 pb-[28px]">
        <main id="main" aria-labelledby="page-title">
          {connection === "offline" ? <OfflineNotice lastSuccessAt={lastSuccessAt} /> : null}
          {snapshot !== null && lastSuccessAt !== null ? (
            <RankedQueue
              bands={visibleBands}
              lastSuccessAt={lastSuccessAt}
              now={now}
              controls={controls}
            />
          ) : null}
        </main>
        {snapshot === null ? null : (
          <ReviewPanel items={visibleReview} now={now} controls={controls} />
        )}
      </div>
    </>
  );
}
