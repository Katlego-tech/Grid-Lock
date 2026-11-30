import { AccessibilityInfo, Linking } from "react-native";
import { fireEvent, render } from "@testing-library/react-native";
import { LocationStatus } from "./LocationStatus";

afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

describe("LocationStatus", () => {
  it.each(["Asking", "Locating"] as const)("%s shows Finding your location…", async (state) => {
    const { getByText } = await render(<LocationStatus state={state} />);
    getByText("Finding your location…");
  });

  it("Attached shows the green-dot line (frame B)", async () => {
    const { getByText } = await render(<LocationStatus state="Attached" />);
    getByText("Your phone's location will be sent");
  });

  it("Denied shows the frame C warning and Open Settings opens Settings", async () => {
    const open = jest.spyOn(Linking, "openSettings").mockResolvedValue();
    const { getByText, getByRole } = await render(<LocationStatus state="Denied" />);
    getByText("Location is off for GridLock.");
    getByText(/Name the place below, or turn location on and try again\./);
    await fireEvent.press(getByRole("link", { name: "Open Settings" }));
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("Unavailable shows the frame D warning and no Settings link", async () => {
    const { getByText, queryByText } = await render(<LocationStatus state="Unavailable" />);
    getByText("Couldn't find your location.");
    getByText(/Name the place below\. Your report won't wait for a location\./);
    expect(queryByText("Open Settings")).toBeNull();
  });

  it.each(["NotChosen", "Elsewhere"] as const)("%s shows nothing", async (state) => {
    const { toJSON } = await render(<LocationStatus state={state} />);
    expect(toJSON()).toBeNull();
  });

  describe("announcements", () => {
    it.each([
      ["Attached", "Your phone's location will be sent"],
      ["Denied", "Location is off for GridLock."],
      ["Unavailable", "Couldn't find your location."],
    ] as const)("%s announces its first sentence", async (state, sentence) => {
      const announce = jest.mocked(AccessibilityInfo.announceForAccessibility);
      await render(<LocationStatus state={state} />);
      expect(announce).toHaveBeenCalledWith(sentence);
    });

    it("announces again when the state changes", async () => {
      const announce = jest.mocked(AccessibilityInfo.announceForAccessibility);
      const view = await render(<LocationStatus state="Locating" />);
      expect(announce).not.toHaveBeenCalled();
      await view.rerender(<LocationStatus state="Unavailable" />);
      expect(announce).toHaveBeenCalledWith("Couldn't find your location.");
    });
  });
});
