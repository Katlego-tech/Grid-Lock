import { useNetInfo } from "@react-native-community/netinfo";
import { render } from "@testing-library/react-native";
import { NetworkBadge } from "./NetworkBadge";

const mocked = jest.mocked(useNetInfo);

function connected(isConnected: boolean | null) {
  mocked.mockReturnValue({ isConnected } as ReturnType<typeof useNetInfo>);
}

describe("NetworkBadge", () => {
  it("shows No signal only when not connected", async () => {
    connected(false);
    const { getByText } = await render(<NetworkBadge />);
    getByText("No signal");
  });
  it.each([true, null])("shows nothing when isConnected is %s", async (value) => {
    connected(value);
    const { toJSON } = await render(<NetworkBadge />);
    expect(toJSON()).toBeNull();
  });
});
