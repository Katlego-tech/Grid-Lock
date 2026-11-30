import * as Location from "expo-location";
import { AccessibilityInfo, AppState, Linking } from "react-native";
import { fireEvent, render } from "@testing-library/react-native";
import type { SubmissionState } from "../submission";
import { useSubmission } from "../useSubmission";
import { ReportFlow } from "./ReportFlow";

jest.mock("../useSubmission", () => ({ useSubmission: jest.fn() }));
jest.mock("expo-clipboard", () => ({ setStringAsync: jest.fn().mockResolvedValue(true) }));
jest.mock("expo-location", () => ({
  Accuracy: { Balanced: 3 },
  requestForegroundPermissionsAsync: jest.fn(),
  getForegroundPermissionsAsync: jest.fn(),
  getCurrentPositionAsync: jest.fn(),
  getLastKnownPositionAsync: jest.fn(),
}));

const TEXT = "Men breaking through my back gate, 14 Sisulu Street. We are inside.";
const DESCRIPTION_PLACEHOLDER = "What you see, where, and whether anyone is hurt.";
const LANDMARK_PLACEHOLDER = "Street, shop, school or landmark";
const pending = {
  idempotencyKey: "k",
  savedAt: new Date(2026, 10, 30, 21, 42, 5).toISOString(),
  attempts: 1,
  request: { description: TEXT, coords: null, landmark: null },
};

function setup(state: SubmissionState, ready = true) {
  const calls: string[] = [];
  const api = {
    state,
    ready,
    send: jest.fn(async () => void calls.push("send")),
    tryNow: jest.fn(async () => {}),
    sendAnother: jest.fn(),
    edit: jest.fn(async () => void calls.push("edit")),
    type: jest.fn(async () => {}),
  };
  jest.mocked(useSubmission).mockReturnValue(api);
  return { api, calls };
}

let open: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(AppState, "addEventListener").mockReturnValue({ remove: jest.fn() });
  open = jest.spyOn(Linking, "openURL").mockResolvedValue(true);
  jest.mocked(AccessibilityInfo.announceForAccessibility).mockClear();
});
afterEach(() => jest.restoreAllMocks());

async function callSaps(view: Awaited<ReturnType<typeof render>>) {
  open.mockClear();
  await fireEvent.press(view.getByRole("button", { name: "Call SAPS 10111" }));
  expect(open).toHaveBeenCalledWith("tel:10111");
}

describe("ReportFlow", () => {
  it("renders nothing until the submission is restored", async () => {
    setup({ status: "Composing", draftText: "" }, false);
    const { toJSON } = await render(<ReportFlow />);
    expect(toJSON()).toBeNull();
  });

  it("frame A: the compose screen under the bar and the emergency line", async () => {
    setup({ status: "Composing", draftText: "" });
    const view = await render(<ReportFlow />);
    view.getByText("GridLock");
    view.getByText("In danger right now?");
    view.getByText("What's happening?");
    view.getByText("You can send without a location.");
    view.getByRole("button", { name: "Send report", disabled: true });
    await callSaps(view);
  });

  it("shows the saved draft text on launch and saves typing through type()", async () => {
    const { api } = setup({ status: "Composing", draftText: "Half a thought" });
    const { getByPlaceholderText, getByText } = await render(<ReportFlow />);
    getByText("14 / 2000");
    await fireEvent.changeText(getByPlaceholderText(DESCRIPTION_PLACEHOLDER), "More");
    expect(api.type).toHaveBeenCalledWith("More");
  });

  it("frame B: a good fix is attached and Send puts its coords in the request", async () => {
    jest
      .mocked(Location.requestForegroundPermissionsAsync)
      .mockResolvedValue({ granted: true } as Location.LocationPermissionResponse);
    jest.mocked(Location.getCurrentPositionAsync).mockResolvedValue({
      coords: { latitude: -26.2, longitude: 28.04, accuracy: 12 },
    } as Location.LocationObject);
    const { api } = setup({ status: "Composing", draftText: TEXT });
    const { getByText, getByRole } = await render(<ReportFlow />);
    await fireEvent.press(getByText("I'm there now"));
    getByText("Your phone's location will be sent");
    await fireEvent.press(getByRole("button", { name: "Send report" }));
    expect(api.send).toHaveBeenCalledWith({
      description: TEXT,
      coords: { lat: -26.2, lon: 28.04 },
      landmark: null,
    });
  });

  it("Somewhere else sends the typed landmark and no coords", async () => {
    const { api } = setup({ status: "Composing", draftText: TEXT });
    const { getByText, getByPlaceholderText, getByRole } = await render(<ReportFlow />);
    await fireEvent.press(getByText("Somewhere else"));
    await fireEvent.changeText(getByPlaceholderText(LANDMARK_PLACEHOLDER), " Spar on Main ");
    await fireEvent.press(getByRole("button", { name: "Send report" }));
    expect(api.send).toHaveBeenCalledWith({
      description: TEXT,
      coords: null,
      landmark: "Spar on Main",
    });
  });

  it("frame C: denied location still sends, with the landmark and null coords", async () => {
    jest
      .mocked(Location.requestForegroundPermissionsAsync)
      .mockResolvedValue({ granted: false } as Location.LocationPermissionResponse);
    const { api } = setup({ status: "Composing", draftText: TEXT });
    const { getByText, getByPlaceholderText, getByRole } = await render(<ReportFlow />);
    await fireEvent.press(getByText("I'm there now"));
    getByText("Location is off for GridLock.");
    await fireEvent.changeText(getByPlaceholderText(LANDMARK_PLACEHOLDER), "Mzansi tavern");
    await fireEvent.press(getByRole("button", { name: "Send report" }));
    expect(api.send).toHaveBeenCalledWith({
      description: TEXT,
      coords: null,
      landmark: "Mzansi tavern",
    });
  });

  it("a blank description does not send", async () => {
    const { api } = setup({ status: "Composing", draftText: "   " });
    const { getByRole } = await render(<ReportFlow />);
    await fireEvent.press(getByRole("button", { name: "Send report", disabled: true }));
    expect(api.send).not.toHaveBeenCalled();
  });

  it.each(["Saved", "Sending"] as const)(
    "%s after a send from compose: the form stays, the button reads Sending… and is disabled",
    async (status) => {
      setup({ status: "Composing", draftText: TEXT });
      const view = await render(<ReportFlow />);
      await fireEvent.press(view.getByRole("button", { name: "Send report" }));
      setup({ status, pending });
      await view.rerender(<ReportFlow />);
      view.getByText("What's happening?");
      view.getByRole("button", { name: "Sending…", disabled: true });
      view.getByText(`${TEXT.length} / 2000`);
    },
  );

  it("a queued report going through Sending stays on frame E with Try now disabled", async () => {
    setup({ status: "QueuedOffline", pending });
    const view = await render(<ReportFlow />);
    view.getByText("Not sent yet");
    setup({ status: "Sending", pending });
    await view.rerender(<ReportFlow />);
    view.getByText("Not sent yet");
    expect(view.queryByText("What's happening?")).toBeNull();
    view.getByRole("button", { name: "Sending…", disabled: true });
  });

  it("the launch attempt on a stored pending shows E throughout", async () => {
    setup({ status: "Sending", pending });
    const view = await render(<ReportFlow />);
    view.getByText("Not sent yet");
    expect(view.queryByText("What's happening?")).toBeNull();
    view.getByRole("button", { name: "Sending…", disabled: true });
  });

  it("the G resubmit keeps the G banner while sending", async () => {
    setup({ status: "Rejected", draftText: TEXT });
    const view = await render(<ReportFlow />);
    await fireEvent.press(view.getByRole("button", { name: "Send report" }));
    setup({ status: "Sending", pending });
    await view.rerender(<ReportFlow />);
    view.getByText("Not sent");
    expect(view.queryByText("What's happening?")).toBeNull();
    expect(view.queryByText("Where is it?")).toBeNull();
    view.getByRole("button", { name: "Sending…", disabled: true });
  });

  it("the origin is forgotten once the send ends", async () => {
    setup({ status: "Composing", draftText: TEXT });
    const view = await render(<ReportFlow />);
    await fireEvent.press(view.getByRole("button", { name: "Send report" }));
    setup({ status: "Sending", pending });
    await view.rerender(<ReportFlow />);
    setup({ status: "QueuedOffline", pending });
    await view.rerender(<ReportFlow />);
    setup({ status: "Sending", pending });
    await view.rerender(<ReportFlow />);
    view.getByText("Not sent yet");
  });

  it("locks the location chooser while sending: no permission request", async () => {
    setup({ status: "Composing", draftText: TEXT });
    const view = await render(<ReportFlow />);
    await fireEvent.press(view.getByRole("button", { name: "Send report" }));
    setup({ status: "Sending", pending });
    await view.rerender(<ReportFlow />);
    await fireEvent.press(view.getByText("I'm there now"));
    expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
    expect(view.getByRole("radio", { name: /I'm there now/, disabled: true })).toBeTruthy();
    expect(view.getByPlaceholderText(DESCRIPTION_PLACEHOLDER).props.editable).toBe(false);
  });

  it("logs a failed send instead of leaving it unhandled", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    const { api } = setup({ status: "Composing", draftText: TEXT });
    api.send.mockRejectedValue(new Error("no base url"));
    const { getByRole } = await render(<ReportFlow />);
    await fireEvent.press(getByRole("button", { name: "Send report" }));
    await Promise.resolve();
    expect(error).toHaveBeenCalled();
  });

  it("announces E, F and G when they appear", async () => {
    const announce = jest.mocked(AccessibilityInfo.announceForAccessibility);
    setup({ status: "QueuedOffline", pending });
    await render(<ReportFlow />);
    expect(announce).toHaveBeenCalledWith("Not sent yet. Your phone has no signal.");
    setup({ status: "Rejected", draftText: TEXT });
    await render(<ReportFlow />);
    expect(announce).toHaveBeenCalledWith(
      "Not sent. GridLock couldn't accept this report as it is.",
    );
  });

  it("frame E: queued offline, Try now retries, and the emergency line works", async () => {
    const { api } = setup({ status: "QueuedOffline", pending });
    const view = await render(<ReportFlow />);
    view.getByText("Not sent yet");
    view.getByText("Saved 21:42 · No location · Trying again every 15 seconds");
    expect(view.queryByText("What's happening?")).toBeNull();
    await callSaps(view);
    await fireEvent.press(view.getByRole("button", { name: "Try now" }));
    expect(api.tryNow).toHaveBeenCalledTimes(1);
  });

  it("frame F is announced", async () => {
    setup({
      status: "Accepted",
      receipt: { report_id: "id", received_at: pending.savedAt, description: TEXT },
    });
    await render(<ReportFlow />);
    expect(jest.mocked(AccessibilityInfo.announceForAccessibility)).toHaveBeenCalledWith(
      "Report received. Neighbourhood responders can see it now.",
    );
  });

  it("frame F: received, with the reference id; Send another report returns to compose", async () => {
    const id = "7b89d4e5-6f1a-4d2b-9e3c-8f1a2b3c4d5e";
    const { api } = setup({
      status: "Accepted",
      receipt: {
        report_id: id,
        received_at: new Date(2026, 10, 30, 21, 42, 7).toISOString(),
        description: TEXT,
      },
    });
    const view = await render(<ReportFlow />);
    view.getByText("Report received");
    view.getByText(id);
    view.getByText("Received 21:42:07");
    await callSaps(view);
    await fireEvent.press(view.getByRole("button", { name: "Send another report" }));
    expect(api.sendAnother).toHaveBeenCalledTimes(1);
  });

  it("frame G: rejected shows the kept text and no chooser; typing calls edit()", async () => {
    const { api } = setup({ status: "Rejected", draftText: TEXT });
    const view = await render(<ReportFlow />);
    view.getByText("Not sent");
    view.getByText(`${TEXT.length} / 2000`);
    expect(view.queryByText("Where is it?")).toBeNull();
    await callSaps(view);
    await fireEvent.changeText(view.getByPlaceholderText(DESCRIPTION_PLACEHOLDER), "Edited");
    expect(api.edit).toHaveBeenCalledWith("Edited");
  });

  it("frame G: Send without typing edits, then sends a fresh request with no location", async () => {
    const { api, calls } = setup({ status: "Rejected", draftText: TEXT });
    const { getByRole } = await render(<ReportFlow />);
    await fireEvent.press(getByRole("button", { name: "Send report" }));
    expect(api.edit).toHaveBeenCalledWith(TEXT);
    expect(api.send).toHaveBeenCalledWith({ description: TEXT, coords: null, landmark: null });
    expect(calls).toEqual(["edit", "send"]);
  });
});
