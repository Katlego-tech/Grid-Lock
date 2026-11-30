import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "./App";

function reply(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  } as Response;
}

// App polls the queue; in jsdom there is no server, so every test says what the server answers.
const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(() => Promise.resolve(reply({ items: [] })));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function renderLiveApp() {
  const view = render(<App />);
  await screen.findByText(/^Live · updated/);
  return view;
}

describe("App", () => {
  it("names the product and the page, as the visual reference does", async () => {
    await renderLiveApp();
    expect(screen.getByRole("banner")).toHaveTextContent("GridLock");
    expect(screen.getByRole("heading", { level: 1, name: "Responder queue" })).toBeVisible();
  });

  it("gives the queue region an accessible name for screen readers", async () => {
    await renderLiveApp();
    expect(
      screen.getByRole("main", { name: "Open reports, most urgent first" }),
    ).toBeInTheDocument();
  });

  it("keeps the mark decorative, so the product name is read once", async () => {
    const { container } = await renderLiveApp();
    expect(container.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    expect(screen.getAllByText(/GridLock/)).toHaveLength(1);
  });
});

describe("App connection display", () => {
  it("shows only the clock in the bar until the first poll settles", () => {
    fetchMock.mockImplementation(() => new Promise<Response>(() => undefined));
    const { container } = render(<App />);
    const live = container.querySelector(".live");
    expect(live?.textContent).toMatch(/^\d\d:\d\d$/);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("says Live and how fresh the list is once a poll succeeds, with no offline notice", async () => {
    const { container } = await renderLiveApp();
    expect(container.querySelector(".live")?.textContent).toMatch(
      /^Live · updated 0 s ago \d\d:\d\d$/,
    );
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/queue?state=active&limit=200",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("says Offline, with the notice in the body, when the first poll fails", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const { container } = render(<App />);
    const notice = await screen.findByRole("status");
    expect(notice).toHaveTextContent(
      "Can't reach GridLock. No reports have loaded yet. Retrying every 2 seconds.",
    );
    expect(screen.getByRole("main")).toContainElement(notice);
    expect(container.querySelector(".live.offline")?.textContent).toMatch(/^Offline \d\d:\d\d$/);
  });
});
