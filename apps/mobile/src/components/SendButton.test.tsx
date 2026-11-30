import { fireEvent, render } from "@testing-library/react-native";
import { SendButton } from "./SendButton";

describe("SendButton", () => {
  it("reads Send report and sends when pressed", async () => {
    const onPress = jest.fn();
    const { getByRole } = await render(<SendButton onPress={onPress} />);
    await fireEvent.press(getByRole("button", { name: "Send report" }));
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("reads Sending… and ignores presses while sending", async () => {
    const onPress = jest.fn();
    const { getByRole } = await render(<SendButton sending onPress={onPress} />);
    const button = getByRole("button", { name: "Sending…", disabled: true });
    await fireEvent.press(button);
    expect(onPress).not.toHaveBeenCalled();
  });

  it("is disabled when told so, and ignores presses", async () => {
    const onPress = jest.fn();
    const { getByRole } = await render(<SendButton disabled onPress={onPress} />);
    await fireEvent.press(getByRole("button", { name: "Send report", disabled: true }));
    expect(onPress).not.toHaveBeenCalled();
  });

  it("has a 52 px button", async () => {
    const { getByRole } = await render(<SendButton onPress={() => {}} />);
    const style = Object.assign({}, ...[getByRole("button").props.style].flat(Infinity));
    expect(style.minHeight).toBe(52);
  });

  it("supports the ghost style for Try now and Send another report", async () => {
    const { getByRole } = await render(<SendButton label="Try now" ghost onPress={() => {}} />);
    getByRole("button", { name: "Try now" });
  });

  it("announces its text politely", async () => {
    const { getByText } = await render(<SendButton sending onPress={() => {}} />);
    expect(getByText("Sending…").props.accessibilityLiveRegion).toBe("polite");
  });
});
