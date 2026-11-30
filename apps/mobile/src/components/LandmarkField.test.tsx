import { fireEvent, render } from "@testing-library/react-native";
import { LandmarkField } from "./LandmarkField";

describe("LandmarkField", () => {
  it("shows the reference placeholder and the typed value", async () => {
    const { getByPlaceholderText } = await render(
      <LandmarkField value="Spar" onChangeText={() => {}} />,
    );
    expect(getByPlaceholderText("Street, shop, school or landmark").props.value).toBe("Spar");
  });

  it("limits the text to 200 characters", async () => {
    const { getByPlaceholderText } = await render(
      <LandmarkField value="" onChangeText={() => {}} />,
    );
    expect(getByPlaceholderText("Street, shop, school or landmark").props.maxLength).toBe(200);
  });

  it("reports typing", async () => {
    const onChangeText = jest.fn();
    const { getByPlaceholderText } = await render(
      <LandmarkField value="" onChangeText={onChangeText} />,
    );
    await fireEvent.changeText(getByPlaceholderText("Street, shop, school or landmark"), "Main Rd");
    expect(onChangeText).toHaveBeenCalledWith("Main Rd");
  });

  it("focuses itself only when asked (frame C)", async () => {
    const a = await render(<LandmarkField value="" onChangeText={() => {}} autoFocus />);
    expect(a.getByPlaceholderText("Street, shop, school or landmark").props.autoFocus).toBe(true);
    const b = await render(<LandmarkField value="" onChangeText={() => {}} />);
    expect(b.getByPlaceholderText("Street, shop, school or landmark").props.autoFocus).toBeFalsy();
  });
});
