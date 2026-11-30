import { useFonts } from "expo-font";
import * as SplashScreen from "expo-splash-screen";
import { act, render } from "@testing-library/react-native";

jest.mock("expo-font", () => ({ useFonts: jest.fn() }));
jest.mock("expo-splash-screen", () => ({
  preventAutoHideAsync: jest.fn().mockResolvedValue(true),
  hideAsync: jest.fn().mockResolvedValue(true),
}));
jest.mock("expo-status-bar", () => ({ StatusBar: () => null }));
let mockFlowReady = true;
jest.mock("./src/components/ReportFlow", () => ({
  ReportFlow: ({ onReady }: { onReady?: () => void }) => {
    const { Text: T } = jest.requireActual("react-native");
    const { useEffect } = jest.requireActual("react");
    useEffect(() => {
      if (mockFlowReady) onReady?.();
    }, [onReady]);
    return <T>flow</T>;
  },
}));

// The module under test calls preventAutoHideAsync() as it loads, so read it before clearing.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const App = require("./App").default as () => React.JSX.Element;
const preventedAtLoad = jest.mocked(SplashScreen.preventAutoHideAsync).mock.calls.length;

beforeEach(() => {
  jest.clearAllMocks();
  mockFlowReady = true;
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe("App", () => {
  it("holds the splash screen from module load", () => {
    expect(preventedAtLoad).toBe(1);
  });

  it("renders nothing and keeps the splash until fonts are loaded", async () => {
    jest.mocked(useFonts).mockReturnValue([false, null]);
    const { queryByText } = await render(<App />);
    expect(queryByText("flow")).toBeNull();
    expect(SplashScreen.hideAsync).not.toHaveBeenCalled();
  });

  it("shows the flow and hides the splash once fonts are loaded and the flow is ready", async () => {
    jest.mocked(useFonts).mockReturnValue([true, null]);
    const { getByText } = await render(<App />);
    getByText("flow");
    expect(SplashScreen.hideAsync).toHaveBeenCalledTimes(1);
  });

  it("keeps the splash while the flow is not ready", async () => {
    mockFlowReady = false;
    jest.mocked(useFonts).mockReturnValue([true, null]);
    await render(<App />);
    expect(SplashScreen.hideAsync).not.toHaveBeenCalled();
  });

  it("logs a font error and renders with system fonts", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    jest.mocked(useFonts).mockReturnValue([false, new Error("font")]);
    const { getByText } = await render(<App />);
    getByText("flow");
    expect(error).toHaveBeenCalled();
  });

  it("stops waiting for fonts after 3 s", async () => {
    jest.useFakeTimers();
    jest.mocked(useFonts).mockReturnValue([false, null]);
    const { queryByText, getByText } = await render(<App />);
    await act(async () => {
      jest.advanceTimersByTime(2_999);
    });
    expect(queryByText("flow")).toBeNull();
    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    getByText("flow");
  });
});
