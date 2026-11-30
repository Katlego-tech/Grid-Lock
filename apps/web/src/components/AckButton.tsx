import { useEffect, useRef, useState } from "react";

import { ACK_TIMEOUT_MS, type AckOutcome, outcomeForStatus } from "../ack";
import type { AckTarget } from "../queue";
import { Button } from "./ui/button";

export interface AckButtonProps {
  target: AckTarget;
  variant: "primary" | "outline";
  /** Below 1024 px every action is full width. */
  block?: boolean;
  /** The id of the element whose text says which report this acknowledges. */
  describedBy: string;
  onStart: () => void;
  /** Called with the props as they were when pressed, so a card that changed meanwhile is not mistaken for the one acknowledged. */
  onSettled: (outcome: AckOutcome) => void;
}

function acknowledgeUrl(target: AckTarget): string {
  return target.kind === "incident"
    ? `/api/incidents/${target.id}/acknowledge`
    : `/api/reports/${target.id}/acknowledge`;
}

/**
 * Posts the acknowledge and reports how it ended; it never removes anything itself
 * (docs/design/responder-console.md sections 4 and 5). Sending disables the button; a request
 * that gets no answer in 10 s is aborted and counts as a network error.
 */
export function AckButton({
  target,
  variant,
  block,
  describedBy,
  onStart,
  onSettled,
}: AckButtonProps) {
  const [sending, setSending] = useState(false);
  const cancelRef = useRef<(() => void) | null>(null);

  // A request still out when the card goes away is abandoned: nothing is left to report to.
  useEffect(
    () => () => {
      cancelRef.current?.();
    },
    [],
  );

  const press = () => {
    onStart();
    setSending(true);
    const controller = new AbortController();
    let done = false;

    const end = () => {
      done = true;
      clearTimeout(timer);
      cancelRef.current = null;
    };
    const finish = (outcome: AckOutcome) => {
      // An answer arriving after the abort, or after an earlier one, is discarded.
      if (done) return;
      end();
      setSending(false);
      onSettled(outcome);
    };

    const timer = setTimeout(() => {
      controller.abort();
      finish("unreachable");
    }, ACK_TIMEOUT_MS);
    cancelRef.current = () => {
      end();
      controller.abort();
    };

    void fetch(acknowledgeUrl(target), { method: "POST", signal: controller.signal }).then(
      (response) => finish(outcomeForStatus(response.status)),
      () => finish("unreachable"),
    );
  };

  return (
    <Button
      variant={variant}
      className={block === true ? "w-full" : "self-center"}
      disabled={sending}
      aria-busy={sending ? true : undefined}
      aria-describedby={describedBy}
      onClick={press}
    >
      {target.label}
    </Button>
  );
}
