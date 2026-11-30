import { useCallback, useEffect, useState } from "react";
import { canSend, toRequest, type Fix, type LocationChoice } from "../request";
import type { ReportCreateRequest } from "../api";
import { useSubmission } from "../useSubmission";
import { ComposeScreen } from "./ComposeScreen";
import { QueuedScreen } from "./QueuedScreen";
import { ReceivedScreen } from "./ReceivedScreen";

function logFailure(error: unknown) {
  console.error("GridLock: could not save the draft", error);
}

/** Where a send started, so the screen does not change under the reporter while it runs. */
type SendOrigin = "compose" | "rejected" | null;

/**
 * Owns useSubmission and the Draft, and shows the screen the submission state calls for.
 * `onReady` fires once the saved submission has been restored (so the splash can be hidden).
 */
export function ReportFlow({ onReady }: { onReady?: () => void }) {
  const { state, ready, send, tryNow, sendAnother, edit, type } = useSubmission();
  const [choice, setChoice] = useState<LocationChoice>("NONE");
  const [fix, setFix] = useState<Fix | null>(null);
  const [landmark, setLandmark] = useState("");
  // null while Saved/Sending means a retry of a queued report: that stays on frame E.
  const [origin, setOrigin] = useState<SendOrigin>(null);
  const [previous, setPrevious] = useState(state.status);

  if (previous !== state.status) {
    setPrevious(state.status);
    const sendEnded =
      (previous === "Saved" || previous === "Sending") &&
      (state.status === "QueuedOffline" ||
        state.status === "Accepted" ||
        state.status === "Rejected");
    if (sendEnded) setOrigin(null);
  }

  useEffect(() => {
    if (ready) onReady?.();
  }, [ready, onReady]);

  const onLocationChange = useCallback((location: { choice: LocationChoice; fix: Fix | null }) => {
    setChoice(location.choice);
    setFix(location.fix);
  }, []);

  const submit = (request: ReportCreateRequest, from: SendOrigin) => {
    setOrigin(from);
    // The report stays stored (and is retried) whatever happens to this call.
    send(request).catch((error: unknown) => console.error("GridLock: send failed", error));
  };

  if (!ready) return null;

  switch (state.status) {
    case "QueuedOffline":
      return <QueuedScreen pending={state.pending} onTryNow={() => void tryNow()} />;

    case "Accepted":
      return (
        <ReceivedScreen
          receipt={state.receipt}
          onSendAnother={() => {
            setLandmark("");
            sendAnother();
          }}
        />
      );

    case "Rejected": {
      const description = state.draftText;
      return (
        <ComposeScreen
          rejected
          description={description}
          onDescriptionChange={(text) => {
            setLandmark("");
            edit(text).catch(logFailure);
          }}
          landmark=""
          onLandmarkChange={() => {}}
          onLocationChange={onLocationChange}
          onSend={() => {
            // The same text with no location, as a new submission (and so a new key).
            const draft = { description, choice: "NONE", fix: null, landmark: "" } as const;
            if (!canSend(draft)) return;
            edit(description).catch(logFailure);
            submit(toRequest(draft), "rejected");
          }}
        />
      );
    }

    case "Composing":
    case "Saved":
    case "Sending": {
      if (state.status !== "Composing" && origin === null) {
        return <QueuedScreen pending={state.pending} onTryNow={() => {}} sending />;
      }
      const composing = state.status === "Composing";
      const description = composing ? state.draftText : state.pending.request.description;
      return (
        <ComposeScreen
          rejected={origin === "rejected"}
          description={description}
          onDescriptionChange={(text) => void type(text).catch(logFailure)}
          landmark={landmark}
          onLandmarkChange={setLandmark}
          onLocationChange={onLocationChange}
          sending={!composing}
          onSend={() => {
            const draft = { description, choice, fix, landmark };
            if (canSend(draft)) submit(toRequest(draft), "compose");
          }}
        />
      );
    }
  }
}
