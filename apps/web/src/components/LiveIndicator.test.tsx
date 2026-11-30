import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { LiveIndicator } from "./LiveIndicator";

const NOW = new Date(2026, 10, 30, 21, 48, 30);
const SECONDS_AGO = (n: number) => new Date(NOW.getTime() - n * 1000);

function indicator(container: HTMLElement): HTMLElement {
  const el = container.querySelector<HTMLElement>(".live");
  if (!el) throw new Error("no .live element");
  return el;
}

describe("LiveIndicator (desk)", () => {
  it("shows only the clock while connecting", () => {
    const { container } = render(
      <LiveIndicator connection="connecting" lastSuccessAt={null} now={NOW} />,
    );
    const el = indicator(container);
    expect(el.textContent).toBe("21:48");
    expect(el.querySelector(".dot")).toBeNull();
    expect(el.querySelector("time")).toHaveTextContent("21:48");
  });

  it("says Live and how fresh the list is, then the clock", () => {
    const { container } = render(
      <LiveIndicator connection="live" lastSuccessAt={SECONDS_AGO(3)} now={NOW} />,
    );
    const el = indicator(container);
    expect(el.textContent).toBe("Live · updated 3 s ago 21:48");
    expect(el).not.toHaveClass("offline");
    expect(el.querySelector(".dot")).toHaveAttribute("aria-hidden", "true");
    expect(el.querySelector("time")).toHaveTextContent("21:48");
  });

  it("looks exactly like Live while Stale", () => {
    const live = render(
      <LiveIndicator connection="live" lastSuccessAt={SECONDS_AGO(6)} now={NOW} />,
    );
    const liveHtml = indicator(live.container).outerHTML;
    live.unmount();
    const stale = render(
      <LiveIndicator connection="stale" lastSuccessAt={SECONDS_AGO(6)} now={NOW} />,
    );
    expect(indicator(stale.container).outerHTML).toBe(liveHtml);
  });

  it("keeps counting the age in minutes", () => {
    const { container } = render(
      <LiveIndicator connection="stale" lastSuccessAt={SECONDS_AGO(125)} now={NOW} />,
    );
    expect(indicator(container).textContent).toBe("Live · updated 2 min ago 21:48");
  });

  it("says Offline in bold with the elapsed time since the last success", () => {
    const { container } = render(
      <LiveIndicator connection="offline" lastSuccessAt={SECONDS_AGO(41)} now={NOW} />,
    );
    const el = indicator(container);
    expect(el.textContent).toBe("Offline · last updated 41 s ago 21:48");
    expect(el).toHaveClass("live", "offline");
    expect(el.querySelector("b")).toHaveTextContent("Offline");
    expect(el.querySelector(".dot")).toHaveAttribute("aria-hidden", "true");
  });

  it("leaves out the last-updated suffix when nothing ever loaded", () => {
    const { container } = render(
      <LiveIndicator connection="offline" lastSuccessAt={null} now={NOW} />,
    );
    expect(indicator(container).textContent).toBe("Offline 21:48");
  });
});

describe("LiveIndicator (compact, 375 px)", () => {
  it("shows Live and the clock only", () => {
    const { container } = render(
      <LiveIndicator connection="live" lastSuccessAt={SECONDS_AGO(3)} now={NOW} compact />,
    );
    const el = indicator(container);
    expect(el.textContent).toBe("Live 21:48");
    expect(el.querySelector(".dot")).toHaveAttribute("aria-hidden", "true");
  });

  it("shows Offline in bold and the clock only", () => {
    const { container } = render(
      <LiveIndicator connection="offline" lastSuccessAt={SECONDS_AGO(41)} now={NOW} compact />,
    );
    const el = indicator(container);
    expect(el.textContent).toBe("Offline 21:48");
    expect(el).toHaveClass("offline");
    expect(el.querySelector("b")).toHaveTextContent("Offline");
  });

  it("shows only the clock while connecting", () => {
    const { container } = render(
      <LiveIndicator connection="connecting" lastSuccessAt={null} now={NOW} compact />,
    );
    expect(indicator(container).textContent).toBe("21:48");
  });
});
