import { useCallback, useState } from "react";
import { canSend, toRequest, type Fix, type LocationChoice } from "../request";
import { useSubmission } from "../useSubmission";
import { ComposeScreen } from "./ComposeScreen";
import { QueuedScreen } from "./QueuedScreen";
import { ReceivedScreen } from "./ReceivedScreen";

function logFailure(error: unknown) {
  console.error("GridLock: could not save the draft", error);
}

/** Owns useSubmission and the Draft, and shows the screen the submission state calls for. */
export function ReportFlow() {
  const { state, ready, send, tryNow, sendAnother, edit, type } = useSubmission();
  const [choice, setChoice] = useState<LocationChoice>("NONE");
  const [fix, setFix] = useState<Fix | null>(null);
  const [landmark, setLandmark] = useState("");

  const onLocationChange = useCallback((location: { choice: LocationChoice; fix: Fix | null }) => {
    setChoice(location.choice);
    setFix(location.fix);
  }, []);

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
            void send(toRequest(draft));
          }}
        />
      );
    }

    case "Composing":
    case "Saved":
    case "Sending": {
      const composing = state.status === "Composing";
      const description = composing ? state.draftText : state.pending.request.description;
      return (
        <ComposeScreen
          description={description}
          onDescriptionChange={(text) => void type(text).catch(logFailure)}
          landmark={landmark}
          onLandmarkChange={setLandmark}
          onLocationChange={onLocationChange}
          sending={!composing}
          onSend={() => {
            const draft = { description, choice, fix, landmark };
            if (canSend(draft)) void send(toRequest(draft));
          }}
        />
      );
    }
  }
}
