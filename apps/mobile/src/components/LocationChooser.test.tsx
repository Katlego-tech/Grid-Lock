import * as Location from "expo-location";
import { AppState, Linking } from "react-native";
import { act, fireEvent, render } from "@testing-library/react-native";
import { LocationChooser } from "./LocationChooser";

jest.mock("expo-location", () => ({
  Accuracy: { Balanced: 3 },
  requestForegroundPermissionsAsync: jest.fn(),
  getForegroundPermissionsAsync: jest.fn(),
  getCurrentPositionAsync: jest.fn(),
  getLastKnownPositionAsync: jest.fn(),
}));

const request = jest.mocked(Location.requestForegroundPermissionsAsync);
const current = jest.mocked(Location.getCurrentPositionAsync);

function setup(landmark = "") {
  const onChange = jest.fn();
  const onLandmarkChange = jest.fn();
  const view = render(
    <LocationChooser landmark={landmark} onLandmarkChange={onLandmarkChange} onChange={onChange} />,
  );
  return { view, onChange, onLandmarkChange };
}

const PLACEHOLDER = "Street, shop, school or landmark";

afterEach(() => {
  jest.restoreAllMocks();
});
beforeEach(() => {
  jest.resetAllMocks();
  jest.spyOn(AppState, "addEventListener").mockReturnValue({ remove: jest.fn() });
});

describe("LocationChooser", () => {
  it("frame A: legend, both options, the hint, no status, no field, no permission asked", async () => {
    const { view, onChange } = setup();
    const { getByText, queryByPlaceholderText, toJSON } = await view;
    getByText("Where is it?");
    expect(JSON.stringify(toJSON())).toContain('"accessibilityRole":"radiogroup"');
    getByText("I'm there now");
    getByText("Send my phone's location");
    getByText("Somewhere else");
    getByText("I'll name the street or place");
    getByText("You can send without a location.");
    expect(queryByPlaceholderText(PLACEHOLDER)).toBeNull();
    expect(request).not.toHaveBeenCalled();
    expect(onChange).toHaveBeenLastCalledWith({ choice: "NONE", fix: null });
  });

  it("frame B: a good fix shows the attached line and reports the fix", async () => {
    request.mockResolvedValue({ granted: true } as Location.LocationPermissionResponse);
    current.mockResolvedValue({
      coords: { latitude: -26.2, longitude: 28.04, accuracy: 15 },
    } as Location.LocationObject);
    const { view, onChange } = setup();
    const { getByText, queryByText, queryByPlaceholderText } = await view;
    await fireEvent.press(getByText("I'm there now"));
    getByText("Your phone's location will be sent");
    expect(queryByText("You can send without a location.")).toBeNull();
    expect(queryByPlaceholderText(PLACEHOLDER)).toBeNull();
    expect(onChange).toHaveBeenLastCalledWith({
      choice: "HERE",
      fix: { coords: { lat: -26.2, lon: 28.04 }, accuracy: 15 },
    });
  });

  it("shows Finding your location… while waiting for the fix", async () => {
    request.mockResolvedValue({ granted: true } as Location.LocationPermissionResponse);
    current.mockReturnValue(new Promise(() => {}));
    const { view } = setup();
    const { getByText } = await view;
    await fireEvent.press(getByText("I'm there now"));
    getByText("Finding your location…");
  });

  it("frame C: denied shows the warning and a focused landmark field that Open Settings sits above", async () => {
    request.mockResolvedValue({ granted: false } as Location.LocationPermissionResponse);
    const open = jest.spyOn(Linking, "openSettings").mockResolvedValue();
    const { view, onLandmarkChange, onChange } = setup("Spar");
    const { getByText, getByPlaceholderText, getByRole } = await view;
    await fireEvent.press(getByText("I'm there now"));
    getByText("Location is off for GridLock.");
    const field = getByPlaceholderText(PLACEHOLDER);
    expect(field.props.autoFocus).toBe(true);
    expect(field.props.value).toBe("Spar");
    await fireEvent.changeText(field, "Spar on Main");
    expect(onLandmarkChange).toHaveBeenCalledWith("Spar on Main");
    await fireEvent.press(getByRole("link", { name: "Open Settings" }));
    expect(open).toHaveBeenCalled();
    expect(onChange).toHaveBeenLastCalledWith({ choice: "HERE", fix: null });
  });

  it("frame D: an inaccurate fix shows the warning and the landmark field, unfocused", async () => {
    request.mockResolvedValue({ granted: true } as Location.LocationPermissionResponse);
    current.mockResolvedValue({
      coords: { latitude: 1, longitude: 1, accuracy: 900 },
    } as Location.LocationObject);
    const { view, onChange } = setup();
    const { getByText, getByPlaceholderText, queryByText } = await view;
    await fireEvent.press(getByText("I'm there now"));
    getByText("Couldn't find your location.");
    expect(queryByText("Open Settings")).toBeNull();
    expect(getByPlaceholderText(PLACEHOLDER).props.autoFocus).toBeFalsy();
    expect(onChange).toHaveBeenLastCalledWith({ choice: "HERE", fix: null });
  });

  it("Somewhere else shows the landmark field inside it and no status", async () => {
    const { view, onChange } = setup();
    const { getByText, getByPlaceholderText, queryByText, getByRole } = await view;
    await fireEvent.press(getByText("Somewhere else"));
    getByPlaceholderText(PLACEHOLDER);
    expect(queryByText("You can send without a location.")).toBeNull();
    expect(getByRole("radio", { checked: true, name: /Somewhere else/ })).toBeTruthy();
    expect(request).not.toHaveBeenCalled();
    expect(onChange).toHaveBeenLastCalledWith({ choice: "ELSEWHERE", fix: null });
  });

  it("only the chosen option is checked", async () => {
    request.mockResolvedValue({ granted: false } as Location.LocationPermissionResponse);
    const { view } = setup();
    const { getByText, getAllByRole } = await view;
    await fireEvent.press(getByText("I'm there now"));
    const checked = getAllByRole("radio", { checked: true });
    expect(checked).toHaveLength(1);
    await act(async () => {});
  });

  it("while Locating, Somewhere else is announced as disabled and pressing it does nothing", async () => {
    request.mockResolvedValue({ granted: true } as Location.LocationPermissionResponse);
    current.mockReturnValue(new Promise(() => {}));
    const { view } = setup();
    const { getByText, getByRole, queryByPlaceholderText } = await view;
    await fireEvent.press(getByText("I'm there now"));
    const other = getByRole("radio", { name: /Somewhere else/ });
    expect(other.props.accessibilityState ?? other.props["aria-disabled"]).toBeTruthy();
    expect(getByRole("radio", { name: /Somewhere else/, disabled: true })).toBeTruthy();
    expect(getByRole("radio", { name: /Somewhere else/, checked: false })).toBeTruthy();
    await fireEvent.press(getByText("Somewhere else"));
    expect(queryByPlaceholderText(PLACEHOLDER)).toBeNull();
  });
});
