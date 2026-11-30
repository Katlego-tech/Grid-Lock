import { Keyboard, Text } from "react-native";
import { act, render } from "@testing-library/react-native";
import { Screen } from "./Screen";

type Handler = () => void;

describe("Screen", () => {
  afterEach(() => jest.restoreAllMocks());

  it("drops the bottom inset from the foot while the keyboard is shown", async () => {
    const handlers: Record<string, Handler> = {};
    jest.spyOn(Keyboard, "addListener").mockImplementation(((event: string, h: Handler) => {
      handlers[event] = h;
      return { remove: jest.fn() };
    }) as unknown as typeof Keyboard.addListener);
    const { getByTestId } = await render(
      <Screen foot={<Text testID="foot">foot</Text>}>
        <Text>body</Text>
      </Screen>,
    );
    const padding = () => {
      const node = getByTestId("foot").parent;
      return Object.assign({}, ...[node?.props.style].flat(Infinity)).paddingBottom;
    };
    const resting = padding();
    await act(async () => handlers.keyboardDidShow());
    expect(padding()).toBe(16);
    await act(async () => handlers.keyboardDidHide());
    expect(padding()).toBe(resting);
  });
});
