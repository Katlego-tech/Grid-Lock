import { Text } from "react-native";
import { fireEvent, render } from "@testing-library/react-native";
import { tokens } from "../theme/tokens";
import { LocationOption } from "./LocationOption";

function option(selected: boolean, onPress = () => {}) {
  return (
    <LocationOption
      title="I'm there now"
      subtitle="Send my phone's location"
      selected={selected}
      onPress={onPress}
    >
      <Text>inside</Text>
    </LocationOption>
  );
}

describe("LocationOption", () => {
  it("is a radio with title, subtitle and its children", async () => {
    const { getByRole, getByText } = await render(option(false));
    getByRole("radio", { name: /I'm there now/ });
    getByText("Send my phone's location");
    getByText("inside");
  });

  it("reports checked state", async () => {
    const on = await render(option(true));
    expect(on.getByRole("radio", { checked: true })).toBeTruthy();
    const off = await render(option(false));
    expect(off.queryByRole("radio", { checked: true })).toBeNull();
  });

  it("calls onPress when pressed", async () => {
    const onPress = jest.fn();
    const { getByRole } = await render(option(false, onPress));
    await fireEvent.press(getByRole("radio"));
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("has a touch target of at least tokens.hit", async () => {
    const { getByRole } = await render(option(false));
    const style = [getByRole("radio").props.style]
      .flat(Infinity)
      .reduce((acc, s) => ({ ...acc, ...s }), {});
    expect(style.minHeight).toBeGreaterThanOrEqual(tokens.hit);
  });
});
