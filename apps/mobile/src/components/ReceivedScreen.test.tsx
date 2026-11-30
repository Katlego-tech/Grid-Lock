import { fireEvent, render } from "@testing-library/react-native";
import { ReceivedScreen } from "./ReceivedScreen";

jest.mock("expo-clipboard", () => ({ setStringAsync: jest.fn().mockResolvedValue(true) }));

const TEXT = "Men breaking through my back gate, 14 Sisulu Street. We are inside.";
const ID = "7b89d4e5-6f1a-4d2b-9e3c-8f1a2b3c4d5e";
const receipt = {
  report_id: ID,
  received_at: new Date(2026, 10, 30, 21, 42, 7).toISOString(),
  description: TEXT,
};

describe("ReceivedScreen (frame F)", () => {
  it("shows every string of the frame", async () => {
    const { getByText } = await render(
      <ReceivedScreen receipt={receipt} onSendAnother={() => {}} />,
    );
    getByText("Report received");
    getByText("Neighbourhood responders can see it now.");
    getByText("Received 21:42:07");
    getByText("Reference");
    getByText(ID);
    getByText("Copy");
    getByText(`“${TEXT}”`);
    getByText("GridLock ranks reports for responders. It doesn't call the police for you.");
    getByText("Send another report");
  });

  it("Send another report calls onSendAnother", async () => {
    const onSendAnother = jest.fn();
    const { getByRole } = await render(
      <ReceivedScreen receipt={receipt} onSendAnother={onSendAnother} />,
    );
    await fireEvent.press(getByRole("button", { name: "Send another report" }));
    expect(onSendAnother).toHaveBeenCalledTimes(1);
  });
});
