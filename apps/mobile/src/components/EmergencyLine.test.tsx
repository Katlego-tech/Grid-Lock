import { Linking } from "react-native";
import { fireEvent, render } from "@testing-library/react-native";
import { tokens } from "../theme/tokens";
import { EmergencyLine } from "./EmergencyLine";

describe("EmergencyLine", () => {
  afterEach(() => jest.restoreAllMocks());

  it("shows the question and a button that dials 10111", async () => {
    const open = jest.spyOn(Linking, "openURL").mockResolvedValue(true);
    const { getByText, getByRole } = await render(<EmergencyLine />);
    getByText("In danger right now?");
    await fireEvent.press(getByRole("button", { name: "Call SAPS 10111" }));
    expect(open).toHaveBeenCalledWith("tel:10111");
  });

  it("has a touch target of at least tokens.hit", async () => {
    const { getByRole } = await render(<EmergencyLine />);
    const style = Object.assign({}, ...[getByRole("button").props.style].flat(Infinity));
    expect(style.minHeight).toBeGreaterThanOrEqual(tokens.hit);
  });
});
