// @vitest-environment jsdom
/**
 * The week arrows.
 *
 * The owner: "On the This week panel I want arrows in the top right where I can
 * cycle between the weeks, like the previous weeks, and see that."
 *
 * Which weeks exist and what they hold is main's answer, tested in
 * `src/main/metrics.test.ts`. This file owns what the page does with it: that
 * every part of the page that says "this week" moves together, and that a
 * week's name is never on screen over another week's hours.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { act, fireEvent, waitFor } from "@testing-library/react";

import { App } from "@/renderer/App";
import type { MetricsBundle, WeekView } from "@/shared/ipc-types";
import {
  cardByLabel,
  cardSub,
  cardValue,
  defaultHandlers,
  installBridge,
  installDomStubs,
  liveStatus,
  makeBridge,
  metricsBundle,
  renderApp,
  statCards,
  weekBars,
  type StubBridge,
} from "./harness";

const LAPTOP = { machineId: "machine-a", label: "Work laptop", weight: 1 };
const IMAC = { machineId: "machine-b", label: "Home iMac", weight: 1 };

/** A past week worked on one Mac, or on none. */
function pastWeek(
  weekStart: string,
  prevWeekStart: string | null,
  nextWeekStart: string,
  days: readonly number[],
  prevHours: number | null,
  mac: typeof LAPTOP | null,
): WeekView {
  const hours = Math.round(days.reduce((a, h) => a + h, 0) * 100) / 100;
  return {
    weekStart,
    prevWeekStart,
    nextWeekStart,
    week: { hours, prevHours },
    weekBars: weekBars(weekStart, days, mac ? [mac] : []),
    byMachine: mac
      ? [
          {
            machineId: mac.machineId,
            label: mac.label,
            hours,
            intervals: 9,
            meetingHours: 0,
            jigglerHours: 0,
            share: 1,
            lastSeenMs: null,
          },
        ]
      : [],
  };
}

/** Behind `metricsBundle()`'s week of 17 August: a full week, a week off, and a first half-week. */
const PAST: Record<string, WeekView> = {
  "2026-08-10": pastWeek("2026-08-10", "2026-08-03", "2026-08-17", [6.5, 7.1, 6.2, 7.4, 5.1], 0, IMAC),
  "2026-08-03": pastWeek("2026-08-03", "2026-07-27", "2026-08-10", [], 18.4, null),
  "2026-07-27": pastWeek("2026-07-27", null, "2026-08-03", [0, 0, 6.2, 6.4, 5.8], null, LAPTOP),
};

function answer(weekStart: string): WeekView {
  const view = PAST[weekStart];
  if (!view) throw new Error(`no such week: ${weekStart}`);
  return view;
}

async function mount(
  over: Parameters<typeof makeBridge>[0] = {},
  bundle: MetricsBundle = metricsBundle(),
): Promise<{ container: HTMLElement; bridge: StubBridge }> {
  const bridge = makeBridge({
    ...defaultHandlers(bundle),
    "wwb:metrics:week": ({ weekStart }) => answer(weekStart),
    ...over,
  });
  installBridge(bridge);
  const { container } = renderApp(<App />);
  await waitFor(() => expect(cardValue(weekCard(container))).toBe("36.5"));
  return { container, bridge };
}

/** The first card. Found by place because its label is what these tests move. */
const weekCard = (c: HTMLElement): HTMLElement => statCards(c)[0]!;

/** The card holding the seven bars: the last stepper on the page is in it. */
function chartCard(c: HTMLElement): HTMLElement {
  const stepper = [...c.querySelectorAll('[data-slot="week-stepper"]')].at(-1)!;
  return stepper.parentElement!.parentElement!;
}

function arrow(card: HTMLElement, name: "Previous week" | "Next week"): HTMLButtonElement {
  return card.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
}

const weekName = (c: HTMLElement): string => weekCard(c).firstElementChild!.textContent!;
const chartName = (c: HTMLElement): string => chartCard(c).querySelector("h2")!.textContent!;
const chartMacs = (c: HTMLElement): string[] =>
  [...chartCard(c).querySelectorAll('[data-slot="week-legend-item"]')].map((e) => e.textContent!);
const machineRows = (c: HTMLElement): string[] =>
  [...c.querySelectorAll('[data-slot="machine-row"]')].map((e) => e.textContent!);

async function step(
  c: HTMLElement,
  card: (c: HTMLElement) => HTMLElement,
  name: "Previous week" | "Next week",
  arrivesAt: string,
): Promise<void> {
  fireEvent.click(arrow(card(c), name));
  await waitFor(() => expect(weekName(c)).toBe(arrivesAt));
}

beforeEach(() => {
  installDomStubs();
  installBridge(undefined);
});

describe("the week arrows", () => {
  it("move the total, the bars and By machine to the week before, together", async () => {
    const { container } = await mount();
    expect(chartMacs(container)).toEqual(["Work laptop", "Home iMac"]);

    await step(container, weekCard, "Previous week", "Week of Aug 10");

    expect(cardValue(weekCard(container))).toBe("32.3");
    expect(cardSub(weekCard(container))).toBe("+32.3h vs the week before");
    expect(chartName(container)).toBe("Week of Aug 10");
    // Only the iMac worked that week, so only it is in the chart and the list.
    expect(chartMacs(container)).toEqual(["Home iMac"]);
    expect(machineRows(container)).toEqual(["Home iMac32.3h"]);
    // No part of the page still calls these hours this week's.
    expect(container.textContent!.toLowerCase()).not.toContain("this week");
    // Not about a week, so not moved by one.
    expect(cardValue(cardByLabel(container, "Today"))).toBe("7.8");
    expect(cardValue(cardByLabel(container, "Avg interval · all time"))).toBe("1h 38m");
  });

  it("stop at the first week with data, and at the current week", async () => {
    const { container } = await mount();
    expect(arrow(weekCard(container), "Next week").disabled).toBe(true);

    await step(container, weekCard, "Previous week", "Week of Aug 10");
    await step(container, weekCard, "Previous week", "Week of Aug 3");
    expect(cardValue(weekCard(container))).toBe("0.0");
    expect(machineRows(container)).toEqual(["— no machine has recorded time that week"]);
    await step(container, weekCard, "Previous week", "Week of Jul 27");
    // Nothing was tracked before it, so there is no comparison to print.
    expect(cardSub(weekCard(container)).trim()).toBe("");
    expect(arrow(weekCard(container), "Previous week").disabled).toBe(true);

    await step(container, weekCard, "Next week", "Week of Aug 3");
    await step(container, weekCard, "Next week", "Week of Aug 10");
    await step(container, weekCard, "Next week", "This week");
    expect(cardValue(weekCard(container))).toBe("36.5");
    expect(cardSub(weekCard(container))).toBe("+4.2h vs last week");
    expect(arrow(weekCard(container), "Next week").disabled).toBe(true);
  });

  it("on the bar chart move the same week as the ones on the total", async () => {
    const { container } = await mount();
    await step(container, chartCard, "Previous week", "Week of Aug 10");
    expect(chartName(container)).toBe("Week of Aug 10");
    await step(container, weekCard, "Next week", "This week");
    expect(chartName(container)).toBe("This week");
  });

  it("keep one whole week on screen until the next one arrives", async () => {
    let arrive = (): void => {};
    const { container } = await mount({
      "wwb:metrics:week": ({ weekStart }) =>
        new Promise((resolve) => {
          arrive = () => resolve(answer(weekStart));
        }),
    });

    fireEvent.click(arrow(weekCard(container), "Previous week"));
    await act(async () => {});
    expect([weekName(container), cardValue(weekCard(container))]).toEqual(["This week", "36.5"]);

    await act(async () => arrive());
    expect([weekName(container), cardValue(weekCard(container))]).toEqual(["Week of Aug 10", "32.3"]);
  });

  it("report a week that cannot be read, and ask again on the next press", async () => {
    let locked = true;
    const { container } = await mount({
      "wwb:metrics:week": ({ weekStart }) => {
        if (locked) throw new Error("database is locked");
        return answer(weekStart);
      },
    });

    fireEvent.click(arrow(weekCard(container), "Previous week"));
    await waitFor(() =>
      expect(container.querySelector('[role="alert"]')?.textContent).toContain("database is locked"),
    );
    expect([weekName(container), cardValue(weekCard(container))]).toEqual(["This week", "36.5"]);

    locked = false;
    await step(container, weekCard, "Previous week", "Week of Aug 10");
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("leave an open dashboard to roll into a new week, and re-read a past one", async () => {
    let bundle = metricsBundle();
    const { container, bridge } = await mount({ "wwb:metrics:get": () => bundle });

    // Monday morning: main's current week is now the 24th.
    bundle = metricsBundle({
      weekStart: "2026-08-24",
      prevWeekStart: "2026-08-17",
      week: { hours: 1.2, prevHours: 36.5 },
    });
    act(() => bridge.emit("wwb:push:metrics-stale", { reason: "interval-close" }));
    await waitFor(() => expect(cardValue(weekCard(container))).toBe("1.2"));
    expect(weekName(container)).toBe("This week");

    // On a past week, the same push asks for that week again: a sync can bring
    // in the other Mac's hours for it.
    bundle = metricsBundle();
    act(() => bridge.emit("wwb:push:metrics-stale", { reason: "interval-close" }));
    await waitFor(() => expect(cardValue(weekCard(container))).toBe("36.5"));
    await step(container, weekCard, "Previous week", "Week of Aug 10");
    const asked = (): unknown[] =>
      bridge.calls.filter((c) => c.channel === "wwb:metrics:week").map((c) => c.payload);
    const before = asked().length;
    act(() => bridge.emit("wwb:push:metrics-stale", { reason: "interval-close" }));
    await waitFor(() => expect(asked().length).toBeGreaterThan(before));
    expect(asked().at(-1)).toEqual({ policy: metricsBundle().policy, weekStart: "2026-08-10" });
  });

  it("do not carry today's keyboard warning onto a finished week", async () => {
    const { container } = await mount({
      "wwb:status:get": () => liveStatus({ degraded: ["keyboard_permission_missing"] }),
    });
    await waitFor(() => expect(weekCard(container).textContent).toContain("⚠︎"));
    await step(container, weekCard, "Previous week", "Week of Aug 10");
    expect(weekCard(container).textContent).not.toContain("⚠︎");
  });
});
