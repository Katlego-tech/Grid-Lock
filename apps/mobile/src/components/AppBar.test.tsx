import { useNetInfo } from "@react-native-community/netinfo";
import { render } from "@testing-library/react-native";
import { AppBar } from "./AppBar";

describe("AppBar", () => {
  it("shows the name, and the badge only without signal", async () => {
    jest.mocked(useNetInfo).mockReturnValue({ isConnected: true } as ReturnType<typeof useNetInfo>);
    const on = await render(<AppBar />);
    on.getByText("GridLock");
    expect(on.queryByText("No signal")).toBeNull();
    jest
      .mocked(useNetInfo)
      .mockReturnValue({ isConnected: false } as ReturnType<typeof useNetInfo>);
    const off = await render(<AppBar />);
    off.getByText("No signal");
  });
});
