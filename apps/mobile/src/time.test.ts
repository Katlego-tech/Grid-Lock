import { formatClock } from "./time";

describe("formatClock", () => {
  // Built from local components so the test does not depend on the machine's time zone.
  const iso = new Date(2026, 10, 30, 9, 4, 7).toISOString();

  it("formats the phone-local time as 24-hour HH:MM", () => {
    expect(formatClock(iso)).toBe("09:04");
  });
  it("adds seconds when asked", () => {
    expect(formatClock(iso, true)).toBe("09:04:07");
  });
  it("uses 24-hour time in the evening", () => {
    expect(formatClock(new Date(2026, 10, 30, 21, 42, 7).toISOString(), true)).toBe("21:42:07");
  });
  it("shows placeholders for an unreadable time", () => {
    expect(formatClock("nope")).toBe("--:--");
    expect(formatClock("nope", true)).toBe("--:--:--");
  });
});
