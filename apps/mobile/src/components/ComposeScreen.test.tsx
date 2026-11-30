import * as Location from "expo-location";
import { AppState } from "react-native";
import { fireEvent, render } from "@testing-library/react-native";
import { ComposeScreen } from "./ComposeScreen";

jest.mock("expo-location", () => ({
  Accuracy: { Balanced: 3 },
  requestForegroundPermissionsAsync: jest.fn(),
  getForegroundPermissionsAsync: jest.fn(),
  getCurrentPositionAsync: jest.fn(),
  getLastKnownPositionAsync: jest.fn(),
}));

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(AppState, "addEventListener").mockReturnValue({ remove: jest.fn() });
});
afterEach(() => jest.restoreAllMocks());

function props(over: Partial<React.ComponentProps<typeof ComposeScreen>> = {}) {
  return {
    description: "",
    onDescriptionChange: jest.fn(),
    landmark: "",
    onLandmarkChange: jest.fn(),
    onLocationChange: jest.fn(),
    onSend: jest.fn(),
    ...over,
  };
}

describe("ComposeScreen", () => {
  it("frame A: heading, field, chooser, a disabled Send, and no permission request", async () => {
    const { getByText, getByRole } = await render(<ComposeScreen {...props()} />);
    getByText("What's happening?");
    getByText("Describe it", { includeHiddenElements: true });
    getByText("Where is it?");
    getByText("You can send without a location.");
    getByRole("button", { name: "Send report", disabled: true });
    expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
  });

  it.each(["", "   ", "\t\n"])("Send is disabled for the blank description %j", async (d) => {
    const { getByRole } = await render(<ComposeScreen {...props({ description: d })} />);
    getByRole("button", { name: "Send report", disabled: true });
  });

  it("Send is enabled with text and calls onSend, even while Locating", async () => {
    jest
      .mocked(Location.requestForegroundPermissionsAsync)
      .mockResolvedValue({ granted: true } as Location.LocationPermissionResponse);
    jest.mocked(Location.getCurrentPositionAsync).mockReturnValue(new Promise(() => {}));
    const p = props({ description: "Fire" });
    const { getByRole, getByText } = await render(<ComposeScreen {...p} />);
    await fireEvent.press(getByText("I'm there now"));
    getByText("Finding your location…");
    await fireEvent.press(getByRole("button", { name: "Send report" }));
    expect(p.onSend).toHaveBeenCalledTimes(1);
  });

  it("reports typing", async () => {
    const p = props();
    const { getByPlaceholderText } = await render(<ComposeScreen {...p} />);
    await fireEvent.changeText(
      getByPlaceholderText("What you see, where, and whether anyone is hurt."),
      "Smoke",
    );
    expect(p.onDescriptionChange).toHaveBeenCalledWith("Smoke");
  });

  it("while sending the button reads Sending… and is disabled", async () => {
    const { getByRole } = await render(
      <ComposeScreen {...props({ description: "Fire", sending: true })} />,
    );
    getByRole("button", { name: "Sending…", disabled: true });
  });

  it("frame G: banner, the kept text and Send; no heading and no chooser", async () => {
    const { getByText, queryByText, getByRole } = await render(
      <ComposeScreen {...props({ description: "Kept text", rejected: true })} />,
    );
    getByText("Not sent");
    getByText("Describe it", { includeHiddenElements: true });
    getByText("9 / 2000");
    getByRole("button", { name: "Send report" });
    expect(queryByText("What's happening?")).toBeNull();
    expect(queryByText("Where is it?")).toBeNull();
  });
});
