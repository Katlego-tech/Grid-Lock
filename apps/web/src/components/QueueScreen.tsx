import { useMemo, useState } from "react";

import type { AckFailure, AckOutcome } from "../ack";
import { groupQueue, type TierBand } from "../queue";
import { type QueueSnapshot, useNow, usePolledQueue } from "../usePolledQueue";
import type { CardControls } from "./cardControls";
import { useIsDesk } from "../useIsDesk";
import { OfflineNotice } from "./OfflineNotice";
import { RankedQueue } from "./RankedQueue";
import { ReviewPanel } from "./ReviewPanel";
import { ReviewStrip } from "./ReviewStrip";
import { TopBar } from "./TopBar";

// What the screen remembers about cards across polls. Every set and map is keyed by a group's
// groupId or a review item's report_id, and an entry is dropped once the snapshot no longer holds
// that key (docs/design/responder-console.md sections 4 and 5).
interface CardState {
  /** The snapshot these entries were last reconciled against. */
  seen: QueueSnapshot | null;
  /**
   * The report_ids acknowledged here. A card or review item is hidden only while every report it
   * holds is in this set, so a report that joins an acknowledged incident still shows. An id is
   * dropped once no snapshot item carries it.
   */
  acked: ReadonlySet<string>;
  failures: ReadonlyMap<string, AckFailure>;
  expanded: ReadonlySet<string>;
}

const NO_CARD_STATE: CardState = {
  seen: null,
  acked: new Set(),
  failures: new Map(),
  expanded: new Set(),
};

/** The card and review-item keys the snapshot holds, and the report ids it carries. */
function presentIn(bands: readonly TierBand[], snapshot: QueueSnapshot | null) {
  const keys = new Set<string>();
  const reportIds = new Set<string>();
  if (snapshot === null) return { keys, reportIds };
  for (const band of bands) for (const group of band.groups) keys.add(group.groupId);
  for (const item of snapshot.review) keys.add(item.report_id);
  for (const item of [...snapshot.active, ...snapshot.review]) reportIds.add(item.report_id);
  return { keys, reportIds };
}

function reconcile(
  state: CardState,
  snapshot: QueueSnapshot | null,
  { keys: present, reportIds }: { keys: Set<string>; reportIds: Set<string> },
) {
  const failures = new Map<string, AckFailure>();
  for (const [key, failure] of state.failures) if (present.has(key)) failures.set(key, failure);
  return {
    seen: snapshot,
    acked: new Set([...state.acked].filter((id) => reportIds.has(id))),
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
  const desk = useIsDesk();
  const [stored, setStored] = useState<CardState>(NO_CARD_STATE);

  // Derived once per snapshot; the hook has already refused a snapshot groupQueue would reject.
  const bands = useMemo(() => (snapshot === null ? [] : groupQueue(snapshot.active)), [snapshot]);

  let cards = stored;
  if (stored.seen !== snapshot) {
    // A new snapshot arrived: forget what it no longer lists (adjusting state while rendering).
    cards = reconcile(stored, snapshot, presentIn(bands, snapshot));
    setStored(cards);
  }

  const visibleBands = useMemo(
    () =>
      bands
        .map((band) => ({
          ...band,
          groups: band.groups.filter(
            (group) => !group.items.every((item) => cards.acked.has(item.report_id)),
          ),
        }))
        .filter((band) => band.groups.length > 0),
    [bands, cards.acked],
  );
  const visibleReview = useMemo(
    () => (snapshot?.review ?? []).filter((item) => !cards.acked.has(item.report_id)),
    [snapshot, cards.acked],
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
    ackSettled: (key: string, reportIds: readonly string[], outcome: AckOutcome) => {
      setStored((state) => {
        const failures = new Map(state.failures);
        if (outcome === "removed") {
          failures.delete(key);
          return { ...state, acked: new Set([...state.acked, ...reportIds]), failures };
        }
        failures.set(key, outcome);
        return { ...state, failures };
      });
      if (outcome === "removed") pollNow();
    },
  };

  const loaded = snapshot !== null && lastSuccessAt !== null;
  const skipLink = (
    <a
      href="#main"
      className="sr-only focus:not-sr-only focus:absolute focus:top-s2 focus:left-s2 focus:z-10 focus:inline-flex focus:min-h-hit focus:items-center focus:rounded-gl focus:bg-surface focus:px-s4 focus:font-bold focus:text-ink"
    >
      Skip to the queue
    </a>
  );
  const topBar = (
    <TopBar
      desk={desk}
      bands={visibleBands}
      connection={connection}
      lastSuccessAt={lastSuccessAt}
      now={now}
    />
  );
  const queue = loaded ? (
    <RankedQueue
      bands={visibleBands}
      lastSuccessAt={lastSuccessAt}
      now={now}
      controls={controls}
      desk={desk}
    />
  ) : null;

  if (!desk) {
    // Below 1024 px: one column, and Needs review above the bands so it is reachable from the top.
    return (
      <>
        {skipLink}
        {topBar}
        <main id="main" aria-labelledby="page-title">
          {connection === "offline" ? (
            <div className="px-s3 pt-s3">
              <OfflineNotice lastSuccessAt={lastSuccessAt} />
            </div>
          ) : null}
          {snapshot === null ? null : (
            <ReviewStrip items={visibleReview} now={now} controls={controls} />
          )}
          {queue}
        </main>
      </>
    );
  }

  return (
    <>
      {skipLink}
      {topBar}
      <div className="grid grid-cols-[1fr_420px] items-start gap-6 px-[28px] pt-6 pb-[28px]">
        <main id="main" aria-labelledby="page-title">
          {connection === "offline" ? <OfflineNotice lastSuccessAt={lastSuccessAt} /> : null}
          {queue}
        </main>
        {snapshot === null ? null : (
          <ReviewPanel items={visibleReview} now={now} controls={controls} desk />
        )}
      </div>
    </>
  );
}
