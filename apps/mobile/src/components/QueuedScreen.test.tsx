import { fireEvent, render } from "@testing-library/react-native";
import type { PendingSubmission } from "../submission";
import { QueuedScreen } from "./QueuedScreen";

// Built from local components so the expected HH:MM does not depend on the machine's zone.
const SAVED = new Date(2026, 10, 30, 21, 42, 5).toISOString();
const TEXT = "Men breaking through my back gate, 14 Sisulu Street. We are inside.";

function pending(request: Partial<PendingSubmission["request"]> = {}): PendingSubmission {
  return {
    idempotencyKey: "k",
    savedAt: SAVED,
    attempts: 1,
    request: { description: TEXT, coords: null, landmark: null, ...request },
  };
}

describe("QueuedScreen (frame E)", () => {
  it("shows every string of the frame with the phone location line", async () => {
    const { getByText } = await render(
      <QueuedScreen
        pending={pending({ coords: { lat: -26.2, lon: 28.04 } })}
        onTryNow={() => {}}
      />,
    );
    getByText("Not sent yet");
    getByText(
      "Your phone has no signal. GridLock saved this report and sends it as soon as you're back online.",
    );
    getByText(`“${TEXT}”`);
    getByText("Saved 21:42 · Phone location attached · Trying again every 15 seconds");
    getByText(
      "Keep GridLock open if you can. If you close it, it tries again the next time you open it.",
    );
    getByText("Try now");
  });

  it("names the place when only a landmark was given", async () => {
    const { getByText } = await render(
      <QueuedScreen pending={pending({ landmark: "Spar on Main" })} onTryNow={() => {}} />,
    );
    getByText("Saved 21:42 · Place: Spar on Main · Trying again every 15 seconds");
  });

  it("says No location when there is none", async () => {
    const { getByText } = await render(<QueuedScreen pending={pending()} onTryNow={() => {}} />);
    getByText("Saved 21:42 · No location · Trying again every 15 seconds");
  });

  it("Try now calls onTryNow", async () => {
    const onTryNow = jest.fn();
    const { getByRole } = await render(<QueuedScreen pending={pending()} onTryNow={onTryNow} />);
    await fireEvent.press(getByRole("button", { name: "Try now" }));
    expect(onTryNow).toHaveBeenCalledTimes(1);
  });

  it("while sending, Try now reads Sending… and is disabled", async () => {
    const { getByRole, getByText } = await render(
      <QueuedScreen pending={pending()} onTryNow={() => {}} sending />,
    );
    getByText("Not sent yet");
    getByRole("button", { name: "Sending…", disabled: true });
  });
});
