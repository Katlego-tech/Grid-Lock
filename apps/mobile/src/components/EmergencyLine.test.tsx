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

  it("wraps at large font scales instead of squeezing the question", async () => {
    const { getByTestId, getByText } = await render(<EmergencyLine />);
    const flat = (n: { props: { style?: unknown } }) =>
      Object.assign({}, ...[n.props.style].flat(Infinity));
    expect(flat(getByTestId("emergency-line")).flexWrap).toBe("wrap");
    const question = flat(getByText("In danger right now?"));
    expect(question.flexShrink).toBe(1);
    expect(question.flexGrow).toBe(1);
  });

  it("logs a failed call instead of leaving it unhandled", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    jest.spyOn(Linking, "openURL").mockRejectedValue(new Error("no dialler"));
    const { getByRole } = await render(<EmergencyLine />);
    await fireEvent.press(getByRole("button", { name: "Call SAPS 10111" }));
    await Promise.resolve();
    expect(error).toHaveBeenCalled();
  });
});
