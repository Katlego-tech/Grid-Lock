import { AccessibilityInfo } from "react-native";
import { render } from "@testing-library/react-native";
import { RejectedBanner } from "./RejectedBanner";

describe("RejectedBanner", () => {
  it("shows frame G's heading and copy", async () => {
    const { getByText } = await render(<RejectedBanner />);
    getByText("Not sent");
    getByText(
      "GridLock couldn't accept this report as it is. Your text is kept below. Check it and send again.",
    );
  });

  it("announces heading and first sentence", async () => {
    await render(<RejectedBanner />);
    expect(jest.mocked(AccessibilityInfo.announceForAccessibility)).toHaveBeenCalledWith(
      "Not sent. GridLock couldn't accept this report as it is.",
    );
  });
});
