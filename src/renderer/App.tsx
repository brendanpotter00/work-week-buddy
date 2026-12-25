/**
 * The dashboard — a port of `design/App.reference.tsx`, which is the visual
 * acceptance target rather than a sketch (`design/README.md`). Layout, spacing,
 * radii, the 5-stop heatmap ramp and every `tabular-nums` are carried over
 * unchanged; the mock data import is the only thing replaced.
 *
 * `docs/IMPL_UI.md` §5.6 lists every intended change. The ones that fail
 * SILENTLY if dropped:
 *
 *  - `react-activity-calendar/tooltips.css` (line below). Without it the
 *    tooltips render as unstyled text at the top-left of the page. No error.
 *  - `colorScheme={resolvedTheme}` on `<ActivityCalendar>`. The component reads
 *    `prefers-color-scheme`; the app follows a class. Press `d` to force light
 *    while macOS is dark and the heatmap alone stays dark.
 *  - The 5-stop `theme` arrays. A 2-stop ramp renders a realistic full-time
 *    year as one unreadable near-black block.
 *  - `overflow-x-auto` around the calendar. The 53-week SVG is ~745 px and does
 *    not shrink; `windows.ts` pairs this with `minWidth: 880`.
 *
 * Data rules this file obeys:
 *
 *  - `null` renders `—`; `0` renders `0`. They are different pixels (PRD §4).
 *  - Nothing is scheduled from `status.deadlineMs`. The 1 Hz clock only ever
 *    recomputes from absolute epoch ms, so a collapsed renderer timer
 *    (`AGENTS.md` trap #10) costs a stale frame, never a wrong number.
 *  - The heatmap level is NOT computed here. It is a policy knob and it comes
 *    off the wire already resolved (`docs/IMPL_UI.md` §5.8).
 */
import * as React from "react";
import { ActivityCalendar } from "react-activity-calendar";
import "react-activity-calendar/tooltips.css";
import { Bar, BarChart, CartesianGrid, XAxis } from "recharts";
import {
  Coffee,
  Laptop,
  Monitor,
  Moon,
  MousePointer2,
  Settings as SettingsIcon,
  Sun,
} from "lucide-react";

import { AlertBanner } from "@/renderer/components/alert-banner";
import { DeviceName } from "@/renderer/components/device-name";
import { LastSignal } from "@/renderer/components/last-signal";
import { LiveStopwatch } from "@/renderer/components/live-stopwatch";
import { SwitchRefusedBanner } from "@/renderer/components/switch-refused-banner";
import { SyncNow } from "@/renderer/components/sync-now";
import { TitleBar } from "@/renderer/components/title-bar";
import { WeekStrip } from "@/renderer/components/week-strip";
import { Badge } from "@/renderer/components/ui/badge";
import { Button } from "@/renderer/components/ui/button";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/renderer/components/ui/chart";
import { Separator } from "@/renderer/components/ui/separator";
import { Switch } from "@/renderer/components/ui/switch";
import { WeekStepper } from "@/renderer/components/week-stepper";
import { formatMonthYear, formatWeekOf } from "@/renderer/lib/format-date";
import { useWeekdayGutter } from "@/renderer/lib/heatmap-gutter";
import { machineShades, type Ramp } from "@/renderer/lib/machine-shades";
import { useTheme } from "@/renderer/lib/theme-provider";
import {
  ipc,
  useAppInfo,
  useLiveStatus,
  useMetrics,
  useNowMs,
  useToggles,
  useWeekView,
} from "@/renderer/lib/ipc";
import { useResolvedTheme } from "@/renderer/lib/use-resolved-theme";
import { useThemeMirror } from "@/renderer/lib/use-theme-mirror";
import {
  DEFAULT_METRICS_POLICY,
  type DegradedReason,
  type WeekBar,
} from "@/shared/ipc-types";
import {
  formatCount,
  formatDayDelta,
  formatDuration,
  formatHeaderDate,
  formatHours,
  formatPastWeekDelta,
  formatWeekDelta,
  hoursToday,
  hoursYesterday,
} from "@/shared/format";

/**
 * THE 5-STOP RAMP, and it is now shared.
 *
 * It used to be inline on `<ActivityCalendar>`. It is hoisted because the "This
 * week" bars are stacked per machine and take their greys from the SAME ramp —
 * one grey vocabulary on this page, not two that drift apart the first time
 * either is touched. `lib/machine-shades.ts` says which stops the bars use and
 * why it throws the first one away.
 *
 * The literals are unchanged and are pinned verbatim by
 * `test/renderer/port-fidelity.test.ts`: a 2-stop ramp renders a realistic
 * full-time year as one unreadable near-black block.
 */
const HEATMAP_RAMP: { light: Ramp; dark: Ramp } = {
  light: ["#F1F0EE", "#D3D1CB", "#A8A49C", "#6B6862", "#37352F"],
  dark: ["#242424", "#3A3A3A", "#5C5C5C", "#8A8A8A", "#D4D4D4"],
};

/**
 * The two `<ActivityCalendar>` props the weekday gutter is computed from, held
 * here rather than written inline, because `useWeekdayGutter()` below has to be
 * given the SAME two values. Change the font size on the calendar alone and the
 * strip under it slides out of line with the grid by a couple of pixels, in the
 * packaged app only, with every test still green.
 *
 * A module constant, not an inline literal: the hook takes `shown` as a
 * dependency, and a fresh array on every render would re-measure on every
 * render.
 */
const HEATMAP_FONT_SIZE = 11;
const HEATMAP_WEEKDAY_LABELS = ["mon", "wed", "fri"] as const;

/** The fallback series: no machine has a countable interval in the week shown. */
const chartConfig = {
  hours: { label: "Hours", color: "var(--foreground)" },
} satisfies ChartConfig;

/**
 * One stacked `<Bar>`. `key` is `m0`, `m1`… rather than the machine id, because
 * an id is a UUID and shadcn turns a config key straight into a
 * `--color-<key>` custom property.
 */
interface WeekSeries {
  key: string;
  machineId: string;
  label: string;
}

/**
 * The machines to stack, in the order `MetricsBundle.byMachine` returns them —
 * hours-descending, and tie-broken on the id in SQL — so the strongest grey
 * lands on the Mac that did the most work and stays there between renders.
 */
function weekSeries(bars: readonly WeekBar[]): WeekSeries[] {
  const seen = new Map<string, string>();
  for (const bar of bars) {
    for (const m of bar.machines) if (!seen.has(m.machineId)) seen.set(m.machineId, m.label);
  }
  return [...seen].map(([machineId, label], i) => ({ key: `m${String(i)}`, machineId, label }));
}

/** Recharts wants one flat object per bar; `machines` is a list. */
function weekRows(
  bars: readonly WeekBar[],
  series: readonly WeekSeries[],
): Array<Record<string, string | number>> {
  return bars.map((bar) => {
    const by = new Map(bar.machines.map((m) => [m.machineId, m.hours]));
    const row: Record<string, string | number> = { day: bar.day, date: bar.date, hours: bar.hours };
    for (const s of series) row[s.key] = by.get(s.machineId) ?? 0;
    return row;
  });
}

/**
 * "This week", stacked per machine.
 *
 * ── THE SEGMENTS SUM TO THE BAR, AND NOT BY ARITHMETIC DONE HERE ────────────
 * `WeekBar.machines` already comes to `WeekBar.hours`: main splits the day's
 * UNION with `machineDaySlices()` and hands it out in integer hundredths with
 * `apportion()`. So the stack cannot stand taller than the day it describes and
 * cannot contradict the "This week" stat card a few inches above it.
 *
 * Stacking `byMachine[].hours` instead — the obvious thing — would do exactly
 * that: those are per-machine TOTALS, and an hour when both Macs were awake is
 * in both of them. `docs/DATA_MODEL.md` measured that at 10% on a single
 * three-interval day.
 */
function WeekChart({
  bars,
  resolvedTheme,
}: {
  bars: readonly WeekBar[];
  /**
   * For the LEGEND only. shadcn scopes `--color-<key>` to the chart container,
   * and the legend sits outside it — measured: the swatches came out
   * `rgba(0,0,0,0)`, three invisible squares next to three machine names, with
   * no error anywhere. So the legend resolves its own hex, the same way
   * `<ActivityCalendar colorScheme=…>` does, off the same `machineShades()`
   * call the bars use.
   */
  resolvedTheme: "light" | "dark";
}): React.ReactElement {
  const series = React.useMemo(() => weekSeries(bars), [bars]);
  const rows = React.useMemo(() => weekRows(bars, series), [bars, series]);
  const legendShades = React.useMemo(
    () => machineShades(series.length, HEATMAP_RAMP[resolvedTheme]),
    [series.length, resolvedTheme],
  );

  const config = React.useMemo<ChartConfig>(() => {
    const light = machineShades(series.length, HEATMAP_RAMP.light);
    const dark = machineShades(series.length, HEATMAP_RAMP.dark);
    const out: ChartConfig = { ...chartConfig };
    series.forEach((s, i) => {
      // Both themes declared together: shadcn emits `--color-<key>` twice, once
      // bare and once under `.dark`, which is the class this app actually
      // toggles. A single `color` would leave one theme wearing the other's
      // greys — the same failure `colorScheme={resolvedTheme}` fixes for the
      // heatmap, and just as silent.
      out[s.key] = { label: s.label, theme: { light: light[i] ?? "", dark: dark[i] ?? "" } };
    });
    return out;
  }, [series]);

  return (
    <>
      <ChartContainer config={config} className="mt-4 h-[180px] w-full">
        <BarChart data={rows} margin={{ left: 0, right: 0, top: 4 }}>
          <CartesianGrid vertical={false} strokeOpacity={0.35} />
          <XAxis dataKey="day" tickLine={false} axisLine={false} tickMargin={8} fontSize={11} />
          <ChartTooltip content={<ChartTooltipContent />} />
          {series.length === 0 ? (
            // Nothing countable in the week shown, so there is nothing to
            // stack. The bar this dashboard has always had, unchanged — an
            // empty chart with no <Bar> at all would lose the zero baseline.
            <Bar dataKey="hours" fill="var(--color-hours)" radius={3} maxBarSize={34} />
          ) : (
            series.map((s, i) => (
              <Bar
                key={s.key}
                dataKey={s.key}
                stackId="week"
                fill={`var(--color-${s.key})`}
                // Only the top of the stack is rounded; rounding every segment
                // notches the middle of the bar. ONE machine keeps the old
                // all-four-corners bar exactly, which is today's reality.
                radius={series.length === 1 ? 3 : i === series.length - 1 ? [3, 3, 0, 0] : 0}
                // A hairline in the CARD colour between segments. The ramp's
                // weakest adjacent pair is 1.6:1 — enough to tell apart, not
                // enough to be sure of at a 34px bar's width — and a separator
                // the same colour as the ground behind the chart is invisible
                // everywhere except exactly where two segments meet.
                stroke={series.length === 1 ? undefined : "var(--card)"}
                strokeWidth={series.length === 1 ? 0 : 1}
                maxBarSize={34}
              />
            ))
          )}
        </BarChart>
      </ChartContainer>

      {series.length === 0 ? null : (
        <div
          data-slot="week-legend"
          className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground"
        >
          {series.map((s, i) => (
            <span key={s.key} data-slot="week-legend-item" className="flex items-center gap-1.5">
              <span
                aria-hidden="true"
                data-slot="week-legend-swatch"
                data-shade={legendShades[i]}
                className="size-2 shrink-0 rounded-[2px]"
                style={{ backgroundColor: legendShades[i] }}
              />
              {s.label}
            </span>
          ))}
        </div>
      )}
      {series.length > 1 ? (
        // The rule, said out loud. Without it the stack reads as a sum, and a
        // Mac that worked only inside the other one's session reads as a Mac
        // that did nothing. `docs/DATA_MODEL.md` is why the hours are a union;
        // this is where that stops being invisible.
        <p data-slot="week-union-note" className="mt-2 text-xs text-muted-foreground">
          Time both Macs were awake counts once, credited to whichever was already working.
        </p>
      ) : null}
    </>
  );
}

/** §4.5 — every degraded reason says what is wrong with the numbers, in words. */
const DEGRADED_COPY: Record<DegradedReason, string> = {
  keyboard_permission_missing:
    "Input Monitoring is missing the keyboard bits — typing is invisible and hours read low.",
  accessibility_missing: "Accessibility is not granted, so the jiggler cannot post. Tracking is unaffected.",
  tap_lost: "The event tap died. No input is being recorded until the app is relaunched.",
  relaunch_required: "A permission was granted but the running tap still lacks it. Relaunch to pick it up.",
  sync_silent_72h: "Nothing has reached the cloud for over 72 hours.",
  fingerprint_mismatch: "The local database and the cloud disagree about how many rows exist.",
  db_unwritable: "The database cannot be written. Nothing is being saved.",
  selftest_failed:
    "The jiggler safety check failed, so the jiggler was switched off. This Mac may not be able to tell the jiggler’s own input apart from yours — treat hours recorded with it on as suspect.",
};

function StatCard({
  label,
  value,
  unit,
  sub,
  warn = false,
  action,
}: {
  label: string;
  /** `null` renders '—'. A real 0 renders '0'. They are different things. */
  value: string | null;
  unit?: string;
  sub?: string | null;
  warn?: boolean;
  /** Controls for the card's top right corner. */
  action?: React.ReactNode;
}): React.ReactElement {
  return (
    <div
      data-slot="stat-card"
      className="relative rounded-lg border border-border bg-card px-4 py-3.5"
    >
      <div
        className={`text-[11px] font-medium tracking-[0.06em] text-muted-foreground uppercase ${action ? "pr-12" : ""}`}
      >
        {label}
      </div>
      <div className="mt-2 flex items-baseline gap-1">
        <span className="font-heading text-[28px] leading-none font-semibold tracking-tight tabular-nums">
          {value ?? "—"}
        </span>
        {unit ? <span className="text-sm text-muted-foreground">{unit}</span> : null}
        {warn ? (
          <span
            className="text-destructive ml-1 text-sm"
            title="This number is incomplete — see the banner above"
          >
            ⚠︎
          </span>
        ) : null}
      </div>
      {/* Always rendered — a non-breaking space when empty — so the cards
          keep identical heights on first run and the grid does not reflow when
          the data arrives. PRD §4. */}
      <div className="mt-1.5 text-xs text-muted-foreground">{sub ?? " "}</div>
      {/* Out of the flow: a 24px button in the label's row would push this
          card's number 8px below the ones beside it. */}
      {action ? <div className="absolute top-2.5 right-2">{action}</div> : null}
    </div>
  );
}

function ThemeToggle(): React.ReactElement {
  const { setTheme } = useTheme();
  // What is on screen, not the stored theme: that reads "system" until the
  // first click, which must still visibly flip.
  const resolved = useResolvedTheme();
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label="Theme"
      onClick={() => setTheme(resolved === "dark" ? "light" : "dark")}
    >
      <Sun className="dark:hidden" />
      <Moon className="hidden dark:block" />
    </Button>
  );
}

export function App(): React.ReactElement {
  useThemeMirror();

  const statusQ = useLiveStatus();
  const appInfoQ = useAppInfo();
  const togglesQ = useToggles();
  const metricsQ = useMetrics();
  const resolvedTheme = useResolvedTheme();
  // How far right of its box `<ActivityCalendar>` starts drawing, so the strip
  // under it can start in the same place. It measures its "Mon / Wed / Fri"
  // gutter from the real font at runtime, so this is a measurement and not a
  // constant. `lib/heatmap-gutter.ts`.
  const weekdayGutter = useWeekdayGutter(HEATMAP_WEEKDAY_LABELS, HEATMAP_FONT_SIZE);

  const status = statusQ.data;
  const metrics = metricsQ.data;
  // The week the arrows are on. ONE for both "This week" cards and for "By
  // machine" beside the chart: two cards stepping separately would put two
  // different weeks on one page under headings that read the same.
  const weekQ = useWeekView(metrics);
  const week = weekQ.view;
  const onCurrentWeek = week === null || week.nextWeekStart === null;
  const weekLabel =
    onCurrentWeek || metrics === null
      ? "This week"
      : formatWeekOf(week.weekStart, metrics.weekStart);
  const toggles = togglesQ.data;

  // Armed only while an interval is open. §5.7.
  const nowMs = useNowMs(status?.state === "working");

  const degraded = status?.degraded ?? [];
  const inputMissed =
    degraded.includes("keyboard_permission_missing") || degraded.includes("tap_lost");

  // ONE policy for every hours figure on this page, and it is the one the
  // BUNDLE was computed under rather than whatever the settings pane holds
  // now — so the caveat the stopwatch shows and the numbers the stat cards
  // show were decided by the same `v_countable` filters. The stopwatch card
  // is handed this same object, which is what makes its "Today" and the Today
  // stat card the same expression rather than two that merely agree today.
  const metricsPolicy = metrics?.policy ?? DEFAULT_METRICS_POLICY;
  // The delta's own left-hand side: the LIVE figure the card prints, not the
  // closed one, or the sub-line would contradict the number above it.
  const todayHours = status
    ? hoursToday(status, metricsPolicy, nowMs)
    : (metrics?.today.hours ?? null);
  const yesterdayHours =
    status && metrics
      ? hoursYesterday(metrics.today, status, metricsPolicy, nowMs)
      : (metrics?.today.prevHours ?? null);

  const errors = [
    statusQ.error,
    metricsQ.error,
    weekQ.error,
    appInfoQ.error,
    togglesQ.error,
  ].filter((e): e is string => e !== null);
  const { reload: reloadStatus } = statusQ;
  const { reload: reloadMetrics } = metricsQ;
  const { reload: reloadWeek } = weekQ;
  const { reload: reloadAppInfo } = appInfoQ;
  const { reload: reloadToggles } = togglesQ;

  // Main says the bundle is stale when a row lands, and none lands at midnight:
  // a window left open overnight would go on calling the day before "today".
  const statusDay = status?.today ?? null;
  const metricsDay = metrics?.today.date ?? null;
  React.useEffect(() => {
    if (statusDay !== null && metricsDay !== null && metricsDay < statusDay) reloadMetrics();
  }, [statusDay, metricsDay, reloadMetrics]);

  const retry = React.useCallback(() => {
    reloadStatus();
    reloadMetrics();
    reloadWeek();
    reloadAppInfo();
    reloadToggles();
  }, [reloadStatus, reloadMetrics, reloadWeek, reloadAppInfo, reloadToggles]);

  return (
    <div data-view="dashboard" className="min-h-svh bg-background">
      {/* THE TITLE BAR, and it is a direct child of the view root on purpose:
          full window width, above the content column rather than inside it.
          It used to be the `<header>` down in that column, which is why the
          top 40 px and both 32-px gutters — the whole strip a hand reaches for
          — were not draggable. `components/title-bar.tsx` has the story.
          `sticky`, so scrolling the dashboard never takes it away. */}
      <TitleBar window="dashboard">
        <div className="mx-auto flex w-full max-w-[1100px] items-start justify-between px-8 pb-2">
          <div>
            <h1 className="font-heading text-[22px] leading-tight font-semibold tracking-tight">
              Work Week Buddy
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">{formatHeaderDate(nowMs)}</p>
          </div>
          <div className="flex items-center gap-1 [-webkit-app-region:no-drag]">
            {/* Settings is its own WINDOW, so this asks main to open it rather
                than navigating away and taking the dashboard with it. The tray
                has the same item — the two are the only routes in, and until
                they existed sync could not be configured at all. */}
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Settings"
              title="Settings"
              onClick={() => void ipc.openSettings().catch(() => undefined)}
            >
              <SettingsIcon />
            </Button>
            <ThemeToggle />
          </div>
        </div>
      </TitleBar>

      {/* pb-10 only: the title bar above owns the top inset now, and its own
          pb-2 plus this first section's mt-4 come to the 24 px the stopwatch's
          mt-6 used to put under the header. Nothing moved. */}
      <div className="mx-auto w-full max-w-[1100px] px-8 pb-10">
        {errors.length > 0 ? (
          <AlertBanner
            variant="error"
            title="Couldn’t read your data"
            lines={errors}
            actionLabel="Retry"
            onAction={retry}
          />
        ) : null}

        <SwitchRefusedBanner toggles={togglesQ} />

        {degraded.length > 0 ? (
          <AlertBanner
            variant="warning"
            title="These numbers are incomplete"
            lines={degraded.map((r) => DEGRADED_COPY[r])}
          />
        ) : null}

        {/* Context strip — machine, signal, toggles.
            IT NO LONGER SAYS WHAT STATE YOU ARE IN. It used to carry its own
            pulsing dot and its own "Working", six pixels under the stopwatch's,
            so the word appeared twice on one screen and the two could disagree:
            this one read `status.state` and knew three states, while the
            stopwatch runs the seven-state machine in `shared/stopwatch.ts` and
            knows that a capped camera hold, a jiggled session and a broken tap
            are not the same "Working". The richer one won; this row keeps what
            it was the only source of.
            It no longer carries an elapsed figure either. It used to print
            `creditedOpenMs()` under the label "counted", a second duration a
            few pixels from the stopwatch's own digits, and the session length
            is what the stopwatch is for. `creditedOpenMs()` is still what
            every hours figure on this page is built on — it is simply not
            printed twice. */}
        <section
          data-slot="status-strip"
          className="mt-4 flex items-center gap-3 rounded-lg border border-border bg-card px-4 py-3"
        >
          {/* `min-w-0 truncate`, both halves. A Mac called "Brendan’s MacBook
              Pro 16-inch (work)" is not exotic, and a strip that cannot shrink
              pushes the page's scrollWidth past its viewport — which is the
              "why is it so squishy" failure `npm run smoke` exists to catch,
              measured at the window's own 880px minimum. */}
          <span className="flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
            <Laptop className="size-3.5 shrink-0" />
            <span className="truncate">{status?.machineLabel || "this Mac"}</span>
          </span>
          <Separator orientation="vertical" className="mx-1 !h-4 shrink-0" />
          <LastSignal lastSignalMs={status?.lastSignalMs ?? null} asOfMs={status?.asOfMs ?? 0} />
          <div className="ml-auto flex min-w-0 items-center gap-4">
            {/* SYNC NOW, beside the two switches because that is where the
                owner asked for it ("a sync now button to the top of the
                dashboard where the jiggler and keep awake are"). It is the
                only elastic cell in the row: it holds the outcome sentence, so
                it is the one allowed to give width back to the toggles rather
                than making the strip wider. */}
            <SyncNow />
            <label
              className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground"
              title={toggles?.jigglerUnavailableReason ?? undefined}
            >
              <MousePointer2 className="size-3.5" />
              Jiggler
              {/* Never a switch that appears on and does nothing (MACOS.md §6). */}
              <Switch
                aria-label="Jiggler"
                checked={!!toggles?.jiggler}
                disabled={!toggles?.jigglerAvailable}
                onCheckedChange={(v) => togglesQ.setToggle("jiggler", v)}
              />
            </label>
            <label className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
              <Coffee className="size-3.5" />
              {/* "Keep awake" everywhere: `caffeinate` is a banned implementation
                  (MACOS.md §5) and two names for one toggle is a bug factory. */}
              Keep awake
              <Switch
                aria-label="Keep awake"
                checked={!!toggles?.keepAwake}
                onCheckedChange={(v) => togglesQ.setToggle("keepAwake", v)}
              />
            </label>
          </div>
        </section>
        {toggles?.keepAwakeNotes?.length ? (
          <ul data-slot="keep-awake-notes" className="mt-1.5 px-4 text-right text-xs text-muted-foreground">
            {toggles.keepAwakeNotes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        ) : null}

        {/* `sm:`, not `lg:`. The dashboard's minWidth is 880px
            (`WINDOW_SIZE.dashboard`), which is BELOW Tailwind's lg breakpoint
            of 1024 — so an `lg:` grid silently falls back to one column for
            every window between 880 and 1023. */}
        <section data-slot="stat-row" className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <StatCard
            label={weekLabel}
            value={week ? formatHours(week.week.hours) : null}
            unit="h"
            sub={
              week
                ? (onCurrentWeek ? formatWeekDelta : formatPastWeekDelta)(
                    week.week.hours,
                    week.week.prevHours,
                  )
                : null
            }
            // The banner is about the tap as it is NOW, so it says nothing
            // about a week that is already over.
            warn={inputMissed && onCurrentWeek}
            action={<WeekStepper view={week} goTo={weekQ.goTo} />}
          />
          {/* TODAY, AND IT IS THE MENU BAR'S NUMBER.
              `hoursToday()` from `src/shared/format.ts` — the same call the
              tray title, the tray dropdown's "Today" line and the stopwatch
              card three blocks down all make, on the same `LiveStatus` and the
              same policy. Same function, same arguments, same answer: there is
              no arithmetic here for the four of them to drift apart in.

              That means the card counts the interval that is OPEN right now,
              credited to its last real signal (AGENTS.md's rule that outranks
              everything), on top of the closed union total for the local day.
              One that began before midnight counts in the "vs yesterday" half
              instead, because yesterday is where its row will be stored.
              `metrics.today.hours` is the same closed total straight from the
              database — it is what this shows if the live snapshot has not
              arrived, and being closed-only it can only ever be behind, never
              ahead of what the close rule will write. */}
          <StatCard
            label="Today"
            value={formatHours(todayHours)}
            unit="h"
            sub={metrics ? formatDayDelta(todayHours, yesterdayHours) : null}
            warn={inputMissed}
          />
          <StatCard
            label="Avg interval · all time"
            value={
              metrics?.allTime.avgMin != null
                ? formatDuration(metrics.allTime.avgMin * 60_000)
                : null
            }
            sub={metrics ? `${formatCount(metrics.allTime.nIntervals)} intervals` : null}
          />
        </section>

        {/* The live session: how long it has been running, and how much of
            today is already banked. `metrics.policy` rather than the settings
            pane, so the caveat the stopwatch shows and the numbers the stat
            cards show were computed under the same policy.

            IT SITS HERE, below the tracked figures, at the owner's request —
            "the timer should be below all those metric tracked blocks as well,
            above the GitHub graph thing". It was the top of the page; the
            things that are true right now (which Mac, counted, last signal,
            the two switches) and the week's totals now come first. The order
            is asserted in `test/renderer/dashboard.test.tsx`, because an order
            nothing checks is an order that drifts back. */}
        <LiveStopwatch status={status} policy={metricsPolicy} nowMs={nowMs} />

        {/* Heatmap */}
        <section
          data-slot="heatmap"
          className="mt-4 rounded-lg border border-border bg-card px-5 py-5"
        >
          <div className="flex items-baseline justify-between">
            <h2 className="font-heading text-sm font-medium">Daily hours</h2>
            <span className="text-xs text-muted-foreground tabular-nums">
              {metrics?.allTime.hoursTracked != null && metrics.allTime.sinceDate !== null
                ? `${formatCount(Math.round(metrics.allTime.hoursTracked))} h tracked since ${formatMonthYear(metrics.allTime.sinceDate)}`
                : "—"}
            </span>
          </div>
          {/* The 53-week SVG is ~745 px and does not shrink. §5.4. */}
          <div className="mt-4 overflow-x-auto">
            <ActivityCalendar
              // ActivityCalendar THROWS on an empty array ("Activity data must
              // not be empty"), and a first-run database returns no heatmap
              // rows at all. `loading` renders its own full-size skeleton,
              // which is also the empty state the largest card on the page
              // needs.
              loading={metrics === null || metrics.heatmap.length === 0}
              data={metrics?.heatmap ?? []}
              colorScheme={resolvedTheme}
              blockSize={11}
              blockMargin={3}
              blockRadius={2}
              fontSize={HEATMAP_FONT_SIZE}
              weekStart={1}
              maxLevel={4}
              showWeekdayLabels={[...HEATMAP_WEEKDAY_LABELS]}
              showTotalCount={false}
              theme={HEATMAP_RAMP}
              labels={{ legend: { less: "0h", more: "8h+" } }}
              tooltips={{ activity: { text: (a) => `${a.count.toFixed(1)} h on ${a.date}` } }}
            />
            {/* WEEKLY HOURS, IN THIS CARD RATHER THAN A NEW ONE.
                The owner asked for "how many hours I worked the past few
                weeks", and the question it answers is the one the heatmap
                already raises — the calendar shows the shape of a year, this
                puts a number on each of the last sixteen weeks of it. A card
                of its own would have separated the two and cost the page a
                block of vertical space it does not have at 880px.

                Inside the SAME `overflow-x-auto` wrapper as the calendar, and
                that is load-bearing: the strip is 739px like the grid, the
                dashboard's minimum window leaves 776px of card, and content
                that overflowed the page body rather than this box is exactly
                the "why is it so squishy" failure `npm run smoke` measures at
                that minimum.

                `gutterPx` is the last piece of "under the heatmap": the
                calendar pushes everything it draws right by the width of its
                "Mon / Wed / Fri" labels — 33px on this Mac, measured from the
                real font at runtime — so a sibling that started at 0 started
                33px left of the grid's first column. Invisible while the bars were
                anchored to the right; the first thing you see now that they
                start at the left. */}
            <WeekStrip
              weeks={metrics?.weekSeries ?? []}
              ramp={HEATMAP_RAMP[resolvedTheme]}
              gutterPx={weekdayGutter}
            />
          </div>
        </section>

        {/* Bottom split */}
        <section className="mt-4 grid grid-cols-1 gap-3 lg:grid-cols-[1.4fr_1fr]">
          <div className="rounded-lg border border-border bg-card px-5 py-5">
            <div className="flex items-center justify-between">
              <h2 className="font-heading text-sm font-medium">{weekLabel}</h2>
              {/* Negative margins: 24px buttons on a 20px heading would push
                  the chart down out of line with the card beside it. */}
              <WeekStepper view={week} goTo={weekQ.goTo} className="-my-0.5 -mr-2" />
            </div>
            <WeekChart bars={week?.weekBars ?? []} resolvedTheme={resolvedTheme} />
          </div>

          <div className="rounded-lg border border-border bg-card px-5 py-5">
            <div className="flex items-baseline justify-between">
              <h2 className="font-heading text-sm font-medium">By machine</h2>
              <span className="text-xs text-muted-foreground">
                {onCurrentWeek ? "this week" : weekLabel}
              </span>
            </div>
            <div className="mt-4 flex flex-col gap-3.5">
              {week && week.byMachine.length > 0 ? (
                week.byMachine.map((m) => (
                  <div key={m.machineId} data-slot="machine-row">
                    <div className="flex items-baseline justify-between text-sm">
                      <span className="flex items-center gap-2">
                        <Monitor className="size-3.5 text-muted-foreground" />
                        {m.label}
                      </span>
                      <span className="text-muted-foreground tabular-nums">
                        {formatHours(m.hours)}h
                      </span>
                    </div>
                    <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                      {/* `share` is computed in main so the renderer stays
                          arithmetic-free. */}
                      <div
                        className="h-full rounded-full bg-foreground"
                        style={{ width: `${m.share * 100}%` }}
                      />
                    </div>
                  </div>
                ))
              ) : (
                <div data-slot="machine-row" className="text-sm text-muted-foreground">
                  — no machine has recorded time {onCurrentWeek ? "this week" : "that week"}
                </div>
              )}
            </div>
            <Separator className="my-4" />
            <DeviceName />
            <Separator className="my-4" />
            <div className="flex items-center justify-between">
              <span className="text-xs text-muted-foreground">Idle timeout</span>
              <Badge variant="secondary" className="tabular-nums">
                {appInfoQ.data ? `${appInfoQ.data.idleTimeoutMin} min` : "—"}
              </Badge>
            </div>
          </div>
        </section>

        <p className="mt-8 text-center text-xs text-muted-foreground">
          Press <kbd className="font-mono">d</kbd> to toggle dark mode
        </p>
      </div>
    </div>
  );
}

export default App;
