import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { OfflineNotice } from "./OfflineNotice";

describe("OfflineNotice", () => {
  it("says when the list is from and that it may be out of date", () => {
    render(<OfflineNotice lastSuccessAt={new Date(2026, 10, 30, 21, 48, 12)} />);
    const notice = screen.getByRole("status");
    expect(notice).toHaveClass("notice");
    expect(notice.querySelector("strong")).toHaveTextContent("Can't reach GridLock.");
    expect(notice.textContent).toBe(
      "Can't reach GridLock. " +
        "This list is from 21:48:12 and may be out of date. " +
        "Reports sent since then are not shown. Retrying every 2 seconds.",
    );
    expect(notice.querySelector("time")).toHaveTextContent("21:48:12");
  });

  it("zero-pads the clock", () => {
    render(<OfflineNotice lastSuccessAt={new Date(2026, 10, 30, 4, 5, 6)} />);
    expect(screen.getByRole("status").querySelector("time")).toHaveTextContent("04:05:06");
  });

  it("says nothing has loaded when there was never a success", () => {
    render(<OfflineNotice lastSuccessAt={null} />);
    const notice = screen.getByRole("status");
    expect(notice.querySelector("strong")).toHaveTextContent("Can't reach GridLock.");
    expect(notice.textContent).toBe(
      "Can't reach GridLock. No reports have loaded yet. Retrying every 2 seconds.",
    );
    expect(notice.querySelector("time")).toBeNull();
  });
});
