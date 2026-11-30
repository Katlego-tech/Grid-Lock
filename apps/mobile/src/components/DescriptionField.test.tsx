import { fireEvent, render } from "@testing-library/react-native";
import { DescriptionField } from "./DescriptionField";

const PLACEHOLDER = "What you see, where, and whether anyone is hurt.";

describe("DescriptionField", () => {
  it("shows the label, placeholder and a 0 / 2000 counter when empty", async () => {
    const { getByText, getByPlaceholderText } = await render(
      <DescriptionField value="" onChangeText={() => {}} />,
    );
    getByText("Describe it");
    getByPlaceholderText(PLACEHOLDER);
    getByText("0 / 2000");
  });

  it("counts the JS string length", async () => {
    const { getByText } = await render(
      <DescriptionField value="Fire on Main" onChangeText={() => {}} />,
    );
    getByText("12 / 2000");
  });

  it("is multiline, capped at 2000, and reports typing", async () => {
    const onChangeText = jest.fn();
    const { getByPlaceholderText } = await render(
      <DescriptionField value="" onChangeText={onChangeText} />,
    );
    const input = getByPlaceholderText(PLACEHOLDER);
    expect(input.props.multiline).toBe(true);
    expect(input.props.maxLength).toBe(2000);
    await fireEvent.changeText(input, "Smoke");
    expect(onChangeText).toHaveBeenCalledWith("Smoke");
  });

  it("can be read-only while sending", async () => {
    const { getByPlaceholderText } = await render(
      <DescriptionField value="x" onChangeText={() => {}} editable={false} />,
    );
    expect(getByPlaceholderText(PLACEHOLDER).props.editable).toBe(false);
  });
});
