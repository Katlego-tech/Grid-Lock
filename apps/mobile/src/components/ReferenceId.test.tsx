import * as Clipboard from "expo-clipboard";
import { AccessibilityInfo } from "react-native";
import { act, fireEvent, render } from "@testing-library/react-native";
import { ReferenceId } from "./ReferenceId";

jest.mock("expo-clipboard", () => ({ setStringAsync: jest.fn() }));

const ID = "7b89d4e5-6f1a-4d2b-9e3c-8f1a2b3c4d5e";

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(Clipboard.setStringAsync).mockResolvedValue(true);
});
afterEach(() => jest.useRealTimers());

describe("ReferenceId", () => {
  it("shows the label and the full id", async () => {
    const { getByText } = await render(<ReferenceId id={ID} />);
    getByText("Reference");
    getByText(ID);
  });

  it("Copy copies the id and reads Copied for 2 s", async () => {
    jest.useFakeTimers();
    const { getByRole, getByText, queryByText } = await render(<ReferenceId id={ID} />);
    await fireEvent.press(getByRole("button", { name: "Copy reference" }));
    expect(Clipboard.setStringAsync).toHaveBeenCalledWith(ID);
    getByText("Copied");
    expect(queryByText("Copy")).toBeNull();
    await act(async () => {
      jest.advanceTimersByTime(1_999);
    });
    getByText("Copied");
    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    getByText("Copy");
  });

  it("stays Copy when the clipboard fails", async () => {
    jest.mocked(Clipboard.setStringAsync).mockRejectedValue(new Error("no"));
    const { getByRole, getByText } = await render(<ReferenceId id={ID} />);
    await fireEvent.press(getByRole("button", { name: "Copy reference" }));
    getByText("Copy");
  });

  it("announces Copied", async () => {
    const { getByRole } = await render(<ReferenceId id={ID} />);
    await fireEvent.press(getByRole("button", { name: "Copy reference" }));
    expect(jest.mocked(AccessibilityInfo.announceForAccessibility)).toHaveBeenCalledWith("Copied");
  });
});
