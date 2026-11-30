import type { QueueItem } from "@gridlock/contracts";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { QueueScreen } from "./QueueScreen";

// Frames A, C and D of docs/design/assets/responder-queue.html, item for item, with the clock
// frozen at the frame's time. Times are built from local components, so the tests do not depend
// on the machine's time zone (the console shows browser-local times).

function at(hours: number, minutes: number, seconds = 0): Date {
  return new Date(2026, 10, 30, hours, minutes, seconds);
}

function stamp(hours: number, minutes: number, seconds = 0): string {
  return at(hours, minutes, seconds).toISOString();
}

let sequence = 0;

function report(overrides: Partial<QueueItem> = {}): QueueItem {
  sequence += 1;
  return {
    report_id: `r-${sequence}`,
    incident_id: null,
    tier: "ADVISORY",
    reason: "a reason",
    corroboration_count: 1,
    grid_cell: null,
    location_confidence: "UNKNOWN",
    state: "TRIAGED",
    received_at: stamp(21, 0),
    description: "a description",
    failure_reason: null,
    ...overrides,
  };
}

function reviewReport(overrides: Partial<QueueItem> = {}): QueueItem {
  return report({
    tier: null,
    reason: null,
    state: "NEEDS_REVIEW",
    failure_reason: "model timed out",
    ...overrides,
  });
}

// ---- the server ---------------------------------------------------------------------------

interface World {
  active: QueueItem[];
  review: QueueItem[];
  poll: "serve" | "hang" | "reject";
  post: (url: string, init: RequestInit) => Promise<Response>;
}

/** Only what the console may rely on: `ok`, `status` and `json()`. */
function reply(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  } as Response;
}

function abortError(): DOMException {
  return new DOMException("The operation was aborted.", "AbortError");
}

/** A request that never answers but, like a real fetch, rejects when its signal aborts. */
function hang(signal: AbortSignal | null | undefined): Promise<Response> {
  return new Promise<Response>((_resolve, reject) => {
    signal?.addEventListener("abort", () => reject(abortError()));
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
const fetchMock = vi.fn<Fetch>();
let world: World;

function freshWorld(active: QueueItem[], review: QueueItem[]): World {
  return {
    active,
    review,
    poll: "serve",
    post: () => Promise.resolve(reply({ state: "ACKNOWLEDGED" })),
  };
}

beforeEach(() => {
  sequence = 0;
  vi.useFakeTimers();
  fetchMock.mockReset();
  fetchMock.mockImplementation((url, init) => {
    if (init?.method === "POST") return world.post(url, init);
    if (world.poll === "hang") return hang(init?.signal);
    if (world.poll === "reject") return Promise.reject(new TypeError("Failed to fetch"));
    const items = url.includes("state=active") ? world.active : world.review;
    return Promise.resolve(reply({ items }));
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function press(element: HTMLElement): Promise<void> {
  await act(async () => {
    fireEvent.click(element);
    await vi.advanceTimersByTimeAsync(0);
  });
}

/** Freezes the clock at `start`, loads the world once, then lets `secondsLater` pass unanswered. */
async function mountAt(start: Date, secondsLater: number) {
  vi.setSystemTime(start);
  const view = render(<QueueScreen />);
  await advance(0);
  world.poll = "hang";
  await advance(secondsLater * 1000);
  return view;
}

function posts(): [string, RequestInit | undefined][] {
  return fetchMock.mock.calls
    .filter(([, init]) => init?.method === "POST")
    .map(([url, init]) => [url, init]);
}

function queueCalls(): number {
  return fetchMock.mock.calls.filter(([url]) => url.startsWith("/api/queue")).length;
}

function barText(container: HTMLElement): string | null | undefined {
  return container.querySelector(".live")?.textContent;
}

function tally(): string[] {
  const list = screen.queryByRole("list", { name: "Open reports by tier" });
  return list === null
    ? []
    : within(list)
        .getAllByRole("listitem")
        .map((li) => li.textContent ?? "");
}

function bands(): HTMLElement[] {
  return screen.queryAllByRole("region");
}

function card(reason: string): HTMLElement {
  return screen.getByRole("article", { name: reason });
}

function reviewPanel(count: number): HTMLElement {
  return screen.getByRole("complementary", { name: `Needs review ${count}` });
}

function minHeightOk(element: HTMLElement): boolean {
  return /(^|\s)min-h-hit(\s|$)/.test(element.className);
}

// ---- frame A -------------------------------------------------------------------------------

const GATE =
  "Reporter says men are breaking through their back gate at 14 Sisulu Street while the family is inside.";
const BACK_DOOR =
  "Reporter says armed men are forcing the back door while they and their children are inside.";
const ROOF = "Two people are climbing onto the roof of a spaza shop to get inside, right now.";
const EMPTY_HOUSE =
  "A break-in is in progress at a house the reporter says is empty; the owners are overseas.";
const CAR = "Reporter found their car window smashed overnight and the radio gone.";
const LIGHT = "Reporter says the corner streetlight has been out since Tuesday.";

const GATE_ROWS = [
  { clock: "21:42", text: "men breaking through my back gate, 14 Sisulu Street, we are inside" },
  {
    clock: "21:43",
    text: "hearing banging and shouting at number 14 Sisulu, sounds like they are forcing the gate",
  },
  {
    clock: "21:45",
    text: "3 guys at the gate of the house on the corner of Sisulu, one has a crowbar",
  },
];

const FOOTNOTE =
  "Grouped because they were sent from the same or a neighbouring cell (about 350 m), each within 15 minutes of the last.";

function frameAActive(): QueueItem[] {
  const gate = (i: number) =>
    report({
      incident_id: "inc-gate",
      tier: "CRITICAL_DISPATCH",
      reason: GATE,
      corroboration_count: 3,
      grid_cell: "89bcc3cc96bffff",
      location_confidence: "EXACT",
      received_at: stamp(21, 42 + [0, 1, 3][i]!),
      description: GATE_ROWS[i]!.text,
    });
  const roof = (minute: number) =>
    report({
      incident_id: "inc-roof",
      tier: "URGENT",
      reason: ROOF,
      corroboration_count: 2,
      grid_cell: "89bcc3cc963ffff",
      location_confidence: "RESOLVED",
      received_at: stamp(21, minute),
      description: "someone is on the roof of the spaza",
    });
  return [
    gate(0),
    gate(1),
    gate(2),
    report({ tier: "CRITICAL_DISPATCH", reason: BACK_DOOR, received_at: stamp(21, 30) }),
    roof(39),
    roof(41),
    report({ tier: "URGENT", reason: EMPTY_HOUSE, received_at: stamp(21, 46) }),
    report({
      tier: "ADVISORY",
      reason: CAR,
      location_confidence: "AMBIGUOUS",
      received_at: stamp(21, 14),
    }),
    report({ tier: "MONITOR", reason: LIGHT, received_at: stamp(20, 36) }),
  ];
}

function frameAReview(): QueueItem[] {
  return [
    reviewReport({
      failure_reason: "model timed out",
      received_at: stamp(21, 41),
      description: "please send someone the old man at no 9 is shouting for help",
    }),
    reviewReport({
      state: "RECEIVED",
      failure_reason: null,
      received_at: stamp(21, 48, 10),
      description: "there's smoke coming from the house behind the tavern, I can't see anyone",
    }),
  ];
}

interface CardExpectation {
  reason: string;
  count: string;
  age: string;
  clock: string;
  location: string;
  cell?: string;
  italic: boolean;
  ack: string;
  variant: "primary" | "outline";
  expander?: string;
}

const FRAME_A_BANDS: { name: string; count: string; cards: CardExpectation[] }[] = [
  {
    name: "Critical dispatch",
    count: "2",
    cards: [
      {
        reason: GATE,
        count: "3 reports",
        age: "6 min",
        clock: "21:42",
        location: "Phone GPS ·",
        cell: "89bcc3cc96bffff",
        italic: false,
        ack: "Acknowledge all 3",
        variant: "primary",
        expander: "3",
      },
      {
        reason: BACK_DOOR,
        count: "1 report",
        age: "18 min",
        clock: "21:30",
        location: "Location unknown",
        italic: true,
        ack: "Acknowledge",
        variant: "primary",
      },
    ],
  },
  {
    name: "Urgent",
    count: "2",
    cards: [
      {
        reason: ROOF,
        count: "2 reports",
        age: "9 min",
        clock: "21:39",
        location: "Matched a landmark ·",
        cell: "89bcc3cc963ffff",
        italic: false,
        ack: "Acknowledge both",
        variant: "outline",
        expander: "2",
      },
      {
        reason: EMPTY_HOUSE,
        count: "1 report",
        age: "2 min",
        clock: "21:46",
        location: "Location unknown",
        italic: true,
        ack: "Acknowledge",
        variant: "outline",
      },
    ],
  },
  {
    name: "Advisory",
    count: "1",
    cards: [
      {
        reason: CAR,
        count: "1 report",
        age: "34 min",
        clock: "21:14",
        location: "Ambiguous: matched more than one place",
        italic: false,
        ack: "Acknowledge",
        variant: "outline",
      },
    ],
  },
  {
    name: "Monitor",
    count: "1",
    cards: [
      {
        reason: LIGHT,
        count: "1 report",
        age: "1 h 12 min",
        clock: "20:36",
        location: "Location unknown",
        italic: true,
        ack: "Acknowledge",
        variant: "outline",
      },
    ],
  },
];

async function mountFrameA() {
  world = freshWorld(frameAActive(), frameAReview());
  // Frame A reads "updated 3 s ago" at 21:48.
  return mountAt(at(21, 48, 27), 3);
}

describe("frame A: the populated desk", () => {
  it("shows the bar: mark, page title, the tally of every band, and the live indicator", async () => {
    const { container } = await mountFrameA();
    expect(screen.getByRole("banner")).toHaveTextContent("GridLock");
    expect(screen.getByRole("heading", { level: 1, name: "Responder queue" })).toBeVisible();
    expect(tally()).toEqual(["CRIT2", "URG2", "ADV1", "MON1"]);
    expect(barText(container)).toBe("Live · updated 3 s ago 21:48");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("shows four bands in tier order, each a section named by its tier, with the card count", async () => {
    await mountFrameA();
    expect(
      bands().map((band) => within(band).getByRole("heading", { level: 2 }).textContent),
    ).toEqual(FRAME_A_BANDS.map((band) => `${band.name}${band.count}`));
    for (const expected of FRAME_A_BANDS) {
      const region = screen.getByRole("region", { name: expected.name });
      const articles = within(region).getAllByRole("article");
      expect(articles).toHaveLength(expected.cards.length);
      articles.forEach((article, i) =>
        expect(article).toHaveAccessibleName(expected.cards[i]?.reason),
      );
    }
  });

  it("shows every card item for item: headline, count, age and clock, location, acknowledge", async () => {
    await mountFrameA();
    for (const expectedBand of FRAME_A_BANDS) {
      const region = screen.getByRole("region", { name: expectedBand.name });
      for (const expected of expectedBand.cards) {
        const article = within(region).getByRole("article", { name: expected.reason });
        expect(within(article).getByText(expected.count)).toBeInTheDocument();
        expect(within(article).getByText(expected.age)).toBeInTheDocument();
        const clock = within(article).getByText(expected.clock);
        expect(clock.tagName).toBe("TIME");
        const location = within(article).getByText(expected.location);
        if (expected.italic) expect(location).toHaveClass("italic");
        else expect(location).not.toHaveClass("italic");
        if (expected.cell !== undefined) {
          expect(within(article).getByText(expected.cell).tagName).toBe("CODE");
        }
        const ack = within(article).getByRole("button", { name: expected.ack });
        expect(ack).toHaveAttribute("data-variant", expected.variant);
        expect(ack).toHaveAccessibleDescription(expected.reason);
        if (expected.expander !== undefined) {
          expect(
            within(article).getByRole("button", {
              name: `▸ Show the ${expected.expander} reports`,
            }),
          ).toHaveAttribute("aria-expanded", "false");
        } else {
          expect(within(article).queryByRole("button", { name: /reports$/ })).toBeNull();
        }
      }
    }
  });

  it("draws min(corroboration, 3) decorative dots", async () => {
    await mountFrameA();
    const dots = (reason: string) =>
      card(reason).querySelectorAll("[aria-hidden='true'] > i").length;
    expect([GATE, BACK_DOOR, ROOF].map(dots)).toEqual([3, 1, 2]);
  });

  it("keeps every report collapsed until asked, then shows the rows in order and the footnote", async () => {
    await mountFrameA();
    const gate = card(GATE);
    expect(within(gate).queryByText(FOOTNOTE)).toBeNull();
    expect(within(gate).queryByRole("listitem")).toBeNull();

    await press(within(gate).getByRole("button", { name: "▸ Show the 3 reports" }));
    const toggle = within(gate).getByRole("button", { name: "▾ Hide the 3 reports" });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const rows = within(gate).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual(GATE_ROWS.map((r) => `${r.clock}${r.text}`));
    expect(rows.map((row) => row.querySelector("q")?.textContent)).toEqual(
      GATE_ROWS.map((r) => r.text),
    );
    expect(within(gate).getByText(FOOTNOTE)).toBeInTheDocument();
    // The rest stay collapsed.
    expect(within(card(ROOF)).queryByRole("listitem")).toBeNull();

    await press(toggle);
    expect(within(gate).queryByText(FOOTNOTE)).toBeNull();
  });

  it("shows Needs review with its sub-line and both items, unranked and oldest first", async () => {
    await mountFrameA();
    const panel = reviewPanel(2);
    expect(within(panel).getByRole("heading", { level: 2 }).textContent).toBe("Needs review 2");
    expect(
      within(panel).getByText(
        "Not ranked. GridLock couldn't assign a tier, so read these yourself.",
      ),
    ).toBeInTheDocument();

    const items = within(panel).getAllByRole("listitem");
    expect(items).toHaveLength(2);

    const [timedOut, waiting] = items as [HTMLElement, HTMLElement];
    expect(
      within(timedOut).getByText("Couldn't rank: the triage model timed out"),
    ).toBeInTheDocument();
    expect(within(timedOut).getByText("7 min")).toBeInTheDocument();
    expect(
      within(timedOut).getByText("please send someone the old man at no 9 is shouting for help")
        .tagName,
    ).toBe("Q");
    expect(within(timedOut).getByText("Location unknown")).toHaveClass("italic");
    // The age is right-aligned and carries no clock time.
    expect(within(timedOut).queryByText(/^\d\d:\d\d$/)).toBeNull();

    expect(within(waiting).getByText("Waiting for triage")).toBeInTheDocument();
    expect(within(waiting).getByText("20 s")).toBeInTheDocument();
    expect(
      within(waiting).getByText(
        "there's smoke coming from the house behind the tavern, I can't see anyone",
      ).tagName,
    ).toBe("Q");
    expect(within(waiting).getByText("Location not checked yet")).toHaveClass("italic");

    for (const [item, headline] of [
      [timedOut, "Couldn't rank: the triage model timed out"],
      [waiting, "Waiting for triage"],
    ] as const) {
      const ack = within(item).getByRole("button", { name: "Acknowledge" });
      expect(ack).toHaveAttribute("data-variant", "outline");
      expect(ack).toHaveAccessibleDescription(headline);
    }
  });

  it("leaves the first focusable element a skip link to the queue, and links the mark home", async () => {
    await mountFrameA();
    const [skip] = screen.getAllByRole("link");
    expect(skip).toHaveAccessibleName("Skip to the queue");
    expect(skip).toHaveAttribute("href", "#main");
    expect(document.getElementById("main")).toBe(screen.getByRole("main"));
    expect(screen.getByRole("link", { name: "GridLock" })).toHaveAttribute("href", "/");
  });

  it("gives every button and the expander a 44 px minimum height", async () => {
    await mountFrameA();
    await press(screen.getByRole("button", { name: "▸ Show the 3 reports" }));
    const buttons = screen.getAllByRole("button");
    expect(buttons.length).toBeGreaterThan(8);
    expect(buttons.filter((button) => !minHeightOk(button))).toEqual([]);
  });

  it("shows the posted description and reason exactly as sent", async () => {
    world = freshWorld(
      [report({ tier: "MONITOR", reason: "  two  spaces\nand a line break ", description: "x" })],
      [],
    );
    await mountAt(at(21, 48, 27), 0);
    const article = screen.getByRole("article");
    const headline = within(article).getByText(/two\s+spaces/);
    expect(headline.textContent).toBe("  two  spaces\nand a line break ");
    expect(headline).toHaveClass("whitespace-pre-wrap");
  });
});

// ---- frame C -------------------------------------------------------------------------------

describe("frame C: the empty desk", () => {
  async function mountFrameC() {
    world = freshWorld([], []);
    // 04:12:31 is the last successful check; the frame reads "updated 2 s ago" at 04:12.
    return mountAt(at(4, 12, 31), 2);
  }

  it("says the queue is empty, when it was last checked, and that nothing awaits review", async () => {
    const { container } = await mountFrameC();
    expect(screen.getByRole("heading", { level: 1, name: "Responder queue" })).toBeVisible();
    expect(barText(container)).toBe("Live · updated 2 s ago 04:12");
    expect(tally()).toEqual([]);
    expect(bands()).toEqual([]);

    expect(screen.getByRole("heading", { level: 2, name: "No open reports" })).toBeVisible();
    expect(
      screen.getByText(
        "New reports appear here, ranked by tier, within 5 seconds of being sent. Reports you acknowledge leave this list.",
      ),
    ).toBeVisible();
    const checked = screen.getByText(/^Last checked/);
    expect(checked.textContent).toBe("Last checked 04:12:31");
    expect(checked.querySelector("time")).toHaveTextContent("04:12:31");

    const panel = reviewPanel(0);
    expect(within(panel).getByText("Nothing is waiting for review.")).toBeVisible();
    expect(within(panel).queryByText(/^Not ranked/)).toBeNull();
    expect(within(panel).queryByRole("button")).toBeNull();
  });
});

// ---- frame D -------------------------------------------------------------------------------

describe("frame D: connection lost and an acknowledge that failed", () => {
  const D_REVIEW = "gunshots near the taxi rank, two cars speeding off toward the bridge";

  async function mountFrameD() {
    world = freshWorld(
      [
        report({
          tier: "CRITICAL_DISPATCH",
          reason: BACK_DOOR,
          received_at: stamp(21, 30),
        }),
        report({ tier: "URGENT", reason: EMPTY_HOUSE, received_at: stamp(21, 46) }),
      ],
      [
        reviewReport({
          failure_reason: 'invalid model output: {"tier": "SEVERE"}',
          grid_cell: "89bcc3cc96bffff",
          location_confidence: "EXACT",
          received_at: stamp(21, 44),
          description: D_REVIEW,
        }),
      ],
    );
    vi.setSystemTime(at(21, 48, 12));
    const view = render(<QueueScreen />);
    await advance(0);
    // From here the server cannot be reached; 41 s later the bar reads Offline.
    world.poll = "reject";
    world.post = () => Promise.reject(new TypeError("Failed to fetch"));
    await advance(41_000);
    return view;
  }

  it("says Offline in the bar and shows the notice above the stale list", async () => {
    const { container } = await mountFrameD();
    expect(barText(container)).toBe("Offline · last updated 41 s ago 21:48");
    expect(tally()).toEqual(["CRIT1", "URG1"]);
    const notice = screen.getByRole("status");
    expect(notice.textContent).toBe(
      "Can't reach GridLock. This list is from 21:48:12 and may be out of date. Reports sent since then are not shown. Retrying every 2 seconds.",
    );
    expect(notice.querySelector("time")).toHaveTextContent("21:48:12");
    expect(screen.getByRole("main")).toContainElement(notice);

    expect(
      bands().map((band) => within(band).getByRole("heading", { level: 2 }).textContent),
    ).toEqual(["Critical dispatch1", "Urgent1"]);
    const door = card(BACK_DOOR);
    expect(within(door).getByText("1 report")).toBeInTheDocument();
    expect(within(door).getByText("18 min")).toBeInTheDocument();
    expect(within(door).getByText("21:30")).toBeInTheDocument();
    expect(within(door).getByText("Location unknown")).toHaveClass("italic");
    expect(within(door).getByRole("button", { name: "Acknowledge" })).toHaveAttribute(
      "data-variant",
      "primary",
    );
    const house = card(EMPTY_HOUSE);
    expect(within(house).getByText("2 min")).toBeInTheDocument();
    expect(within(house).getByRole("button", { name: "Acknowledge" })).toHaveAttribute(
      "data-variant",
      "outline",
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows the review item with its exact location, and the network error under the card", async () => {
    await mountFrameD();
    const panel = reviewPanel(1);
    expect(
      within(panel).getByText("Couldn't rank: the model's answer wasn't one of the four tiers"),
    ).toBeInTheDocument();
    expect(within(panel).getByText("4 min")).toBeInTheDocument();
    expect(within(panel).getByText(D_REVIEW).tagName).toBe("Q");
    const location = within(panel).getByText("Phone GPS ·");
    expect(location).not.toHaveClass("italic");
    expect(within(panel).getByText("89bcc3cc96bffff").tagName).toBe("CODE");

    const door = card(BACK_DOOR);
    await press(within(door).getByRole("button", { name: "Acknowledge" }));
    const alert = within(door).getByRole("alert");
    expect(alert).toHaveTextContent("Not acknowledged: GridLock couldn't be reached. Try again.");
    expect(within(door).getByRole("button", { name: "Acknowledge" })).toBeEnabled();
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(card(BACK_DOOR)).toBeInTheDocument();
  });
});

// ---- states with no snapshot ---------------------------------------------------------------

describe("before the first poll answers", () => {
  it("is empty while connecting: no spinner, no skeleton, no panel", () => {
    world = freshWorld([], []);
    world.poll = "hang";
    vi.setSystemTime(at(21, 48));
    const { container } = render(<QueueScreen />);
    expect(barText(container)).toBe("21:48");
    expect(screen.getByRole("main")).toBeEmptyDOMElement();
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("shows the notice alone when the first poll fails", async () => {
    world = freshWorld([], []);
    world.poll = "reject";
    vi.setSystemTime(at(21, 48));
    render(<QueueScreen />);
    await advance(0);
    expect(screen.getByRole("status").textContent).toBe(
      "Can't reach GridLock. No reports have loaded yet. Retrying every 2 seconds.",
    );
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(screen.queryByRole("region")).toBeNull();
    expect(screen.queryByRole("heading", { name: "No open reports" })).toBeNull();
  });
});

// ---- acknowledge ---------------------------------------------------------------------------

const DOOR_REASON = "Armed men are forcing the back door.";
const ROOF_REASON = "Two people are on the roof of the spaza shop.";
const ACK_REVIEW_QUOTE = "the old man at no 9 is shouting for help";

function ackWorld() {
  const door = report({
    tier: "CRITICAL_DISPATCH",
    reason: DOOR_REASON,
    received_at: stamp(21, 30),
  });
  const roofA = report({
    incident_id: "inc-roof",
    tier: "URGENT",
    reason: ROOF_REASON,
    corroboration_count: 2,
    received_at: stamp(21, 39),
  });
  const roofB = report({
    incident_id: "inc-roof",
    tier: "URGENT",
    reason: ROOF_REASON,
    corroboration_count: 2,
    received_at: stamp(21, 41),
  });
  const waiting = reviewReport({ report_id: "n-1", description: ACK_REVIEW_QUOTE });
  world = freshWorld([door, roofA, roofB], [waiting]);
  return { door, roofA, roofB, waiting };
}

async function mountAck() {
  const parts = ackWorld();
  vi.setSystemTime(at(21, 48, 0));
  const view = render(<QueueScreen />);
  await advance(0);
  return { ...parts, ...view };
}

function ackButtonOf(reason: string): HTMLElement {
  return within(card(reason)).getByRole("button", { name: /^Acknowledge/ });
}

describe("acknowledge: the server's answer removes the card", () => {
  for (const status of [200, 404, 409]) {
    it(`removes the card on ${status} only once answered, and polls at once`, async () => {
      const { door } = await mountAck();
      const answer = deferred<Response>();
      world.post = () => answer.promise;
      const before = queueCalls();

      await press(ackButtonOf(DOOR_REASON));
      // Never optimistic: the request is out, the card is still here.
      expect(card(DOOR_REASON)).toBeInTheDocument();
      expect(ackButtonOf(DOOR_REASON)).toBeDisabled();
      expect(ackButtonOf(DOOR_REASON)).toHaveAttribute("aria-busy", "true");
      expect(ackButtonOf(DOOR_REASON)).toHaveTextContent("Acknowledge");
      expect(queueCalls()).toBe(before);

      world.active = world.active.filter((item) => item !== door);
      await act(async () => {
        answer.resolve(reply({ state: "ACKNOWLEDGED" }, status));
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(queueCalls()).toBe(before + 2);
      expect(screen.queryByRole("article", { name: DOOR_REASON })).toBeNull();
      expect(screen.queryByRole("region", { name: "Critical dispatch" })).toBeNull();
      expect(tally()).toEqual(["URG1"]);
      expect(screen.queryByRole("alert")).toBeNull();
      expect(posts()).toHaveLength(1);
      expect(posts()[0]?.[0]).toBe(`/api/reports/${door.report_id}/acknowledge`);
    });
  }

  it("keeps the card hidden while a poll still lists it, and forgets it once the server stops listing it", async () => {
    const { door } = await mountAck();
    // The server still lists the report in the next snapshot.
    await press(ackButtonOf(DOOR_REASON));
    expect(screen.queryByRole("article", { name: DOOR_REASON })).toBeNull();
    await advance(2000);
    expect(screen.queryByRole("article", { name: DOOR_REASON })).toBeNull();

    // It leaves the response; later the same report comes back (re-opened), and shows again.
    world.active = world.active.filter((item) => item !== door);
    await advance(2000);
    expect(screen.queryByRole("article", { name: DOOR_REASON })).toBeNull();
    world.active = [door, ...world.active];
    await advance(2000);
    expect(card(DOOR_REASON)).toBeInTheDocument();
  });

  it("acknowledges a group of two or more through its incident, with no body", async () => {
    await mountAck();
    expect(ackButtonOf(ROOF_REASON)).toHaveTextContent("Acknowledge both");
    await press(ackButtonOf(ROOF_REASON));
    expect(posts()).toHaveLength(1);
    const [url, init] = posts()[0]!;
    expect(url).toBe("/api/incidents/inc-roof/acknowledge");
    expect(init?.method).toBe("POST");
    expect(init?.body).toBeUndefined();
    // Nothing partial is shown client-side: the whole card goes.
    expect(screen.queryByRole("article", { name: ROOF_REASON })).toBeNull();
  });

  it("acknowledges a review item by report, with the answer removing it", async () => {
    const { waiting } = await mountAck();
    const panel = reviewPanel(1);
    await press(within(panel).getByRole("button", { name: "Acknowledge" }));
    expect(posts().map(([url]) => url)).toEqual([`/api/reports/${waiting.report_id}/acknowledge`]);
    expect(screen.queryByText(ACK_REVIEW_QUOTE)).toBeNull();
    expect(reviewPanel(0)).toBeInTheDocument();
  });
});

describe("acknowledge: failures keep the card", () => {
  it("keeps the card and says GridLock couldn't be reached on a network error", async () => {
    await mountAck();
    world.post = () => Promise.reject(new TypeError("Failed to fetch"));
    const before = queueCalls();
    await press(ackButtonOf(DOOR_REASON));
    const door = card(DOOR_REASON);
    expect(within(door).getByRole("alert")).toHaveTextContent(
      "Not acknowledged: GridLock couldn't be reached. Try again.",
    );
    expect(ackButtonOf(DOOR_REASON)).toBeEnabled();
    expect(ackButtonOf(DOOR_REASON)).not.toHaveAttribute("aria-busy", "true");
    expect(queueCalls()).toBe(before);
  });

  for (const status of [503, 500, 422]) {
    it(`keeps the card and says GridLock returned an error on ${status}`, async () => {
      await mountAck();
      world.post = () => Promise.resolve(reply({}, status));
      await press(ackButtonOf(DOOR_REASON));
      expect(within(card(DOOR_REASON)).getByRole("alert")).toHaveTextContent(
        "Not acknowledged: GridLock returned an error. Try again.",
      );
      expect(ackButtonOf(DOOR_REASON)).toBeEnabled();
    });
  }

  it("shows a failed review acknowledge in the review item, and clears the error on the next press", async () => {
    await mountAck();
    world.post = () => Promise.resolve(reply({}, 503));
    const panel = reviewPanel(1);
    await press(within(panel).getByRole("button", { name: "Acknowledge" }));
    expect(within(panel).getByRole("alert")).toHaveTextContent(
      "Not acknowledged: GridLock returned an error. Try again.",
    );

    const answer = deferred<Response>();
    world.post = () => answer.promise;
    await press(within(panel).getByRole("button", { name: "Acknowledge" }));
    expect(within(panel).queryByRole("alert")).toBeNull();
    expect(within(panel).getByRole("button", { name: "Acknowledge" })).toBeDisabled();
  });

  it("treats a 10 s silence as the network-error case", async () => {
    await mountAck();
    world.post = (_url, init) => hang(init.signal);
    await press(ackButtonOf(DOOR_REASON));
    await advance(9999);
    expect(ackButtonOf(DOOR_REASON)).toBeDisabled();
    expect(screen.queryByRole("alert")).toBeNull();

    await advance(1);
    expect(within(card(DOOR_REASON)).getByRole("alert")).toHaveTextContent(
      "Not acknowledged: GridLock couldn't be reached. Try again.",
    );
    expect(ackButtonOf(DOOR_REASON)).toBeEnabled();
  });

  it("ignores an answer that arrives after the timeout, and a retry is a new request", async () => {
    await mountAck();
    const late = deferred<Response>();
    world.post = () => late.promise;
    await press(ackButtonOf(DOOR_REASON));
    await advance(10_000);
    expect(within(card(DOOR_REASON)).getByRole("alert")).toBeInTheDocument();
    const before = queueCalls();

    // The aborted request's 200 turns up late: nothing happens.
    await act(async () => {
      late.resolve(reply({ state: "ACKNOWLEDGED" }, 200));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(card(DOOR_REASON)).toBeInTheDocument();
    expect(within(card(DOOR_REASON)).getByRole("alert")).toBeInTheDocument();
    expect(queueCalls()).toBe(before);

    world.post = () => Promise.resolve(reply({}, 409));
    await press(ackButtonOf(DOOR_REASON));
    expect(posts()).toHaveLength(2);
    expect(screen.queryByRole("article", { name: DOOR_REASON })).toBeNull();
    expect(queueCalls()).toBe(before + 2);
  });

  it("drops the card and its error without a click when a later poll no longer lists it", async () => {
    const { door } = await mountAck();
    world.post = (_url, init) => hang(init.signal);
    await press(ackButtonOf(DOOR_REASON));
    await advance(10_000);
    expect(within(card(DOOR_REASON)).getByRole("alert")).toBeInTheDocument();

    // The server did acknowledge it after all.
    world.active = world.active.filter((item) => item !== door);
    await advance(2000);
    expect(screen.queryByRole("article", { name: DOOR_REASON })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(posts()).toHaveLength(1);
  });
});

describe("the expander", () => {
  it("survives a re-poll, and is forgotten when the group leaves the response", async () => {
    const { roofA, roofB } = await mountAck();
    await press(within(card(ROOF_REASON)).getByRole("button", { name: "▸ Show the 2 reports" }));
    expect(within(card(ROOF_REASON)).getAllByRole("listitem")).toHaveLength(2);

    await advance(2000);
    await advance(2000);
    expect(
      within(card(ROOF_REASON)).getByRole("button", { name: "▾ Hide the 2 reports" }),
    ).toBeInTheDocument();
    expect(within(card(ROOF_REASON)).getAllByRole("listitem")).toHaveLength(2);

    world.active = world.active.filter((item) => item !== roofA && item !== roofB);
    await advance(2000);
    expect(screen.queryByRole("article", { name: ROOF_REASON })).toBeNull();

    world.active = [...world.active, roofA, roofB];
    await advance(2000);
    expect(
      within(card(ROOF_REASON)).getByRole("button", { name: "▸ Show the 2 reports" }),
    ).toHaveAttribute("aria-expanded", "false");
    expect(within(card(ROOF_REASON)).queryByRole("listitem")).toBeNull();
  });
});

describe("acknowledge: hiding follows what was acknowledged", () => {
  const FRESH = "a third report that was never acknowledged";

  function newRoofReport(): QueueItem {
    return report({
      incident_id: "inc-roof",
      tier: "URGENT",
      reason: ROOF_REASON,
      corroboration_count: 3,
      received_at: stamp(21, 47),
      description: FRESH,
    });
  }

  it("shows the card again when a new report joins an acknowledged incident", async () => {
    const { roofA, roofB } = await mountAck();
    await press(ackButtonOf(ROOF_REASON));
    expect(screen.queryByRole("article", { name: ROOF_REASON })).toBeNull();

    // The next poll still lists the two acknowledged reports, and a third one joined.
    world.active = [...world.active, newRoofReport()];
    await advance(2000);
    const roof = card(ROOF_REASON);
    await press(within(roof).getByRole("button", { name: "▸ Show the 3 reports" }));
    expect(
      within(roof)
        .getAllByRole("listitem")
        .map((li) => li.querySelector("q")?.textContent),
    ).toContain(FRESH);
    expect(ackButtonOf(ROOF_REASON)).toHaveTextContent("Acknowledge all 3");

    // And without the two acknowledged ones, the new report alone is still shown.
    world.active = world.active.filter((item) => item !== roofA && item !== roofB);
    await advance(2000);
    expect(within(card(ROOF_REASON)).getByRole("button", { name: "Acknowledge" })).toBeEnabled();
  });

  it("does not hide a report that joined while the acknowledge was in flight", async () => {
    await mountAck();
    const answer = deferred<Response>();
    world.post = () => answer.promise;
    await press(ackButtonOf(ROOF_REASON));

    world.active = [...world.active, newRoofReport()];
    await advance(2000);
    await act(async () => {
      answer.resolve(reply({ state: "ACKNOWLEDGED" }, 200));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(card(ROOF_REASON)).toBeInTheDocument();
    expect(ackButtonOf(ROOF_REASON)).toHaveTextContent("Acknowledge all 3");
  });
});

describe("a tier that appears in two runs", () => {
  it("renders both bands and the tally without duplicate keys", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    world = freshWorld(
      [
        report({ tier: "CRITICAL_DISPATCH", reason: "first critical" }),
        report({ tier: "URGENT", reason: "an urgent one" }),
        report({ tier: "CRITICAL_DISPATCH", reason: "second critical" }),
      ],
      [],
    );
    await mountAt(at(21, 48, 0), 0);
    expect(bands()).toHaveLength(3);
    expect(tally()).toEqual(["CRIT1", "URG1", "CRIT1"]);
    expect(errors.mock.calls.filter((call) => String(call[0]).includes("same key"))).toEqual([]);
    errors.mockRestore();
  });
});

// ---- 375 px: frames B, E and F ----------------------------------------------------------------

/** Stands in for window.matchMedia: `matches` is the answer to "is the viewport desk width?". */
function stubViewport(desk: boolean) {
  const listeners = new Set<() => void>();
  const list = {
    matches: desk,
    addEventListener: (_type: string, listener: () => void) => {
      listeners.add(listener);
    },
    removeEventListener: (_type: string, listener: () => void) => {
      listeners.delete(listener);
    },
  };
  vi.stubGlobal("matchMedia", () => list as unknown as MediaQueryList);
  return {
    resize(next: boolean) {
      list.matches = next;
      act(() => listeners.forEach((listener) => listener()));
    },
  };
}

async function mountFrameB() {
  stubViewport(false);
  world = freshWorld(frameAActive(), frameAReview());
  return mountAt(at(21, 48, 27), 3);
}

function strip(name: string): HTMLElement {
  return screen.getByRole("complementary", { name });
}

function before(first: HTMLElement, second: HTMLElement): boolean {
  return Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
}

describe("frame B: the populated 375 px screen", () => {
  it("shows only the mark and a compact live indicator in the bar", async () => {
    const { container } = await mountFrameB();
    expect(screen.getByRole("banner")).toHaveTextContent("GridLock");
    expect(barText(container)).toBe("Live 21:48");
    // The title stays for screen readers and names <main>, but nothing shows it.
    const title = screen.getByRole("heading", { level: 1, name: "Responder queue" });
    expect(title).toHaveClass("sr-only");
    expect(screen.getByRole("main", { name: "Responder queue" })).toBeInTheDocument();
    expect(tally()).toEqual([]);
  });

  it("puts the Needs-review strip above the bands, closed, with its count and oldest age", async () => {
    await mountFrameB();
    const aside = strip("2 need review");
    expect(within(aside).getByText("Not ranked · oldest 7 min")).toBeInTheDocument();
    const toggle = within(aside).getByRole("button", { name: "Show" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Couldn't rank: the triage model timed out")).toBeNull();
    expect(screen.queryByRole("heading", { name: /^Needs review/ })).toBeNull();
    expect(screen.queryByText(/^Not ranked\. GridLock/)).toBeNull();
    expect(before(aside, screen.getByRole("region", { name: "Critical dispatch" }))).toBe(true);
  });

  it("shows horizontal tier headers with the card count, and the same cards", async () => {
    await mountFrameB();
    expect(
      bands().map((band) => within(band).getByRole("heading", { level: 2 }).textContent),
    ).toEqual(["Critical dispatch2", "Urgent2", "Advisory1", "Monitor1"]);
    // A header laid out in a row, not the desk's vertical spine.
    for (const band of bands()) {
      const header = within(band).getByRole("heading", { level: 2 });
      expect(header).toHaveClass("justify-between");
      expect(header).not.toHaveClass("flex-col");
    }
    const gate = card(GATE);
    expect(within(gate).getByText("3 reports")).toBeInTheDocument();
    expect(within(gate).getByText("6 min")).toBeInTheDocument();
    expect(within(gate).getByText("21:42")).toBeInTheDocument();
    const back = card(BACK_DOOR);
    expect(within(back).getByText("Location unknown")).toHaveClass("italic");
  });

  it("drops the grid cell from the location on a narrow screen", async () => {
    await mountFrameB();
    const gate = card(GATE);
    expect(within(gate).getByText("Phone GPS")).toBeInTheDocument();
    expect(gate.querySelector("code")).toBeNull();
    const roof = card(ROOF);
    expect(within(roof).getByText("Matched a landmark")).toBeInTheDocument();
    expect(roof.querySelector("code")).toBeNull();
  });

  it("sets the expander above a full-width acknowledge, and every action full width", async () => {
    await mountFrameB();
    const gate = card(GATE);
    const expander = within(gate).getByRole("button", { name: "▸ Show the 3 reports" });
    const ack = within(gate).getByRole("button", { name: "Acknowledge all 3" });
    expect(before(expander, ack)).toBe(true);
    expect(ack).toHaveAttribute("data-variant", "primary");
    const acks = within(screen.getByRole("main"))
      .getAllByRole("button")
      .filter((button) => button.textContent?.startsWith("Acknowledge"));
    expect(acks).toHaveLength(6);
    expect(acks.filter((button) => !button.className.split(" ").includes("w-full"))).toEqual([]);
  });

  it("gives every button and link a 44 px minimum height, the strip's button a width too", async () => {
    await mountFrameB();
    await press(screen.getByRole("button", { name: "▸ Show the 3 reports" }));
    await press(within(strip("2 need review")).getByRole("button", { name: "Show" }));
    const skip = screen.getByRole("link", { name: "Skip to the queue" });
    // Hidden until focused; it reaches 44 px when it is shown.
    expect(skip).toHaveClass("focus:min-h-hit");
    const targets = [
      ...screen.getAllByRole("button"),
      screen.getByRole("link", { name: "GridLock" }),
    ];
    expect(targets.length).toBeGreaterThan(10);
    expect(targets.filter((target) => !minHeightOk(target))).toEqual([]);
    expect(within(strip("2 need review")).getByRole("button", { name: "Hide" })).toHaveClass(
      "min-w-hit",
    );
  });
});

describe("frame E: Needs review shown at 375 px", () => {
  it("opens the two items under the strip, above the bands, and the button says Hide", async () => {
    await mountFrameB();
    const aside = strip("2 need review");
    await press(within(aside).getByRole("button", { name: "Show" }));
    const toggle = within(aside).getByRole("button", { name: "Hide" });
    expect(toggle).toHaveAttribute("aria-expanded", "true");

    const items = within(aside).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    const [timedOut, waiting] = items as [HTMLElement, HTMLElement];
    expect(within(timedOut).getByText("Couldn't rank: the triage model timed out")).toBeVisible();
    expect(within(timedOut).getByText("7 min")).toBeInTheDocument();
    expect(
      within(timedOut).getByText("please send someone the old man at no 9 is shouting for help")
        .tagName,
    ).toBe("Q");
    expect(within(timedOut).getByText("Location unknown")).toHaveClass("italic");
    expect(within(waiting).getByText("Waiting for triage")).toBeInTheDocument();
    expect(within(waiting).getByText("20 s")).toBeInTheDocument();
    expect(within(waiting).getByText("Location not checked yet")).toHaveClass("italic");
    for (const item of items) {
      const ack = within(item).getByRole("button", { name: "Acknowledge" });
      expect(ack).toHaveClass("w-full");
      expect(ack).toHaveAttribute("data-variant", "outline");
    }
    expect(before(timedOut, screen.getByRole("region", { name: "Critical dispatch" }))).toBe(true);
    // The desk header and its sub-line stay out of the narrow layout.
    expect(screen.queryByText(/^Not ranked\. GridLock/)).toBeNull();
  });

  it("stays open across polls and closes again on Hide", async () => {
    await mountFrameB();
    const aside = strip("2 need review");
    await press(within(aside).getByRole("button", { name: "Show" }));
    await advance(4000);
    expect(within(aside).getAllByRole("listitem")).toHaveLength(2);
    await press(within(aside).getByRole("button", { name: "Hide" }));
    expect(within(aside).queryByRole("listitem")).toBeNull();
    expect(within(aside).getByRole("button", { name: "Show" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });

  it("acknowledges an item by report and updates the strip", async () => {
    await mountFrameB();
    const aside = strip("2 need review");
    await press(within(aside).getByRole("button", { name: "Show" }));
    const [first] = within(aside).getAllByRole("listitem");
    await press(within(first as HTMLElement).getByRole("button", { name: "Acknowledge" }));
    expect(posts()).toHaveLength(1);
    expect(strip("1 needs review")).toBeInTheDocument();
  });

  it("reads `1 needs review` for a single item", async () => {
    stubViewport(false);
    world = freshWorld(frameAActive(), frameAReview().slice(0, 1));
    await mountAt(at(21, 48, 27), 3);
    expect(
      within(strip("1 needs review")).getByText("Not ranked · oldest 7 min"),
    ).toBeInTheDocument();
  });
});

describe("frame F: the empty 375 px screen", () => {
  it("says nothing needs review, with no button and no sub-line, above the empty-queue copy", async () => {
    stubViewport(false);
    world = freshWorld([], []);
    const { container } = await mountAt(at(4, 12, 31), 2);
    expect(barText(container)).toBe("Live 04:12");
    const aside = strip("Nothing needs review");
    expect(within(aside).queryByRole("button")).toBeNull();
    expect(within(aside).queryByText(/^Not ranked/)).toBeNull();
    expect(screen.getByRole("heading", { level: 2, name: "No open reports" })).toBeVisible();
    expect(
      screen.getByText(
        "New reports appear here, ranked by tier, within 5 seconds of being sent. Reports you acknowledge leave this list.",
      ),
    ).toBeVisible();
    expect(screen.getByText(/^Last checked/).textContent).toBe("Last checked 04:12:31");
    expect(before(aside, screen.getByRole("heading", { name: "No open reports" }))).toBe(true);
  });

  it("drops the button when the last item goes while the strip is open", async () => {
    stubViewport(false);
    world = freshWorld([], frameAReview().slice(0, 1));
    await mountAt(at(21, 48, 27), 3);
    const aside = strip("1 needs review");
    await press(within(aside).getByRole("button", { name: "Show" }));
    await press(within(aside).getByRole("button", { name: "Acknowledge" }));
    const empty = strip("Nothing needs review");
    expect(within(empty).queryByRole("button")).toBeNull();
    expect(within(empty).queryByRole("listitem")).toBeNull();
  });

  it("starts hidden again when a new item arrives after the strip emptied while open", async () => {
    stubViewport(false);
    const [first, second] = frameAReview();
    if (first === undefined || second === undefined)
      throw new Error("frame A has two review items");
    world = freshWorld([], [first]);
    await mountAt(at(21, 48, 27), 3);
    world.poll = "serve";
    await press(within(strip("1 needs review")).getByRole("button", { name: "Show" }));
    world.review = [];
    await press(within(strip("1 needs review")).getByRole("button", { name: "Acknowledge" }));
    strip("Nothing needs review");
    world.review = [second];
    await advance(2_000);
    const again = strip("1 needs review");
    expect(within(again).getByRole("button", { name: "Show" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(within(again).queryByRole("listitem")).toBeNull();
  });

  it("names the Show/Hide button by the strip it opens", async () => {
    stubViewport(false);
    world = freshWorld([], frameAReview());
    await mountAt(at(21, 48, 27), 3);
    const aside = strip("2 need review");
    expect(within(aside).getByRole("button", { name: "Show" })).toHaveAccessibleDescription(
      "2 need review",
    );
  });
});

describe("375 px when the connection is lost", () => {
  it("shows the notice, with the compact Offline bar, above the strip", async () => {
    stubViewport(false);
    world = freshWorld(frameAActive(), frameAReview());
    vi.setSystemTime(at(21, 48, 12));
    const { container } = render(<QueueScreen />);
    await advance(0);
    world.poll = "reject";
    await advance(41_000);
    expect(barText(container)).toBe("Offline 21:48");
    const notice = screen.getByRole("status");
    expect(before(notice, strip("2 need review"))).toBe(true);
  });
});

describe("crossing the 1024 px breakpoint", () => {
  it("swaps the whole layout when the viewport changes, without a reload", async () => {
    const viewport = stubViewport(false);
    world = freshWorld(frameAActive(), frameAReview());
    const { container } = await mountAt(at(21, 48, 27), 3);
    expect(tally()).toEqual([]);
    expect(strip("2 need review")).toBeInTheDocument();

    viewport.resize(true);
    expect(tally()).toEqual(["CRIT2", "URG2", "ADV1", "MON1"]);
    expect(barText(container)).toBe("Live · updated 3 s ago 21:48");
    expect(screen.getByRole("heading", { level: 1, name: "Responder queue" })).not.toHaveClass(
      "sr-only",
    );
    expect(reviewPanel(2)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Show" })).toBeNull();
    expect(within(card(GATE)).getByText("Phone GPS ·")).toBeInTheDocument();

    viewport.resize(false);
    expect(tally()).toEqual([]);
    expect(strip("2 need review")).toBeInTheDocument();
  });
});
