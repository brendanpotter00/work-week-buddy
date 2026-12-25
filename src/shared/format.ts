/**
 * Pure formatters and calendar arithmetic — `docs/IMPL_UI.md` §3.3.
 *
 * Used by the tray (main) AND the dashboard (renderer). That is the point: one
 * implementation, so the menu bar and the window cannot disagree about the
 * current interval. No imports beyond types; no clock read that is not passed
 * in as a parameter.
 */
import type { LiveStatus, MetricsBundle, MetricsPolicy } from "./ipc-types";

// ── calendar arithmetic (local, never UTC) ──────────────────────────────────

/**
 * 'YYYY-MM-DD' in the LOCAL zone.
 *
 * NEVER `new Date(ms).toISOString().slice(0,10)` — that is UTC and silently
 * moves every evening interval to the next day.
 * `design/mock-data.reference.ts:28` does exactly this; it is not carried here.
 */
export function localDateString(ms: number): string {
  const d = new Date(ms);
  const p = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function startOfLocalDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** Monday 00:00 local. PRD §7: a work week's week starts on Monday. */
export function startOfIsoWeek(ms: number): number {
  const d = new Date(startOfLocalDay(ms));
  const dow = (d.getDay() + 6) % 7; // Mon=0 … Sun=6
  d.setDate(d.getDate() - dow);
  // Re-normalise: setDate can cross a DST edge and leave 23:00 or 01:00 behind.
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function nextIsoWeekStart(ms: number): number {
  const d = new Date(startOfIsoWeek(ms));
  d.setDate(d.getDate() + 7);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/**
 * Midnight at the start of the NEXT local day.
 *
 * This is what the tray's rollover timer sleeps until. The title is an hours-
 * TODAY figure, so EVERY local midnight makes it stale, not only Monday's —
 * and a machine that is idle overnight has no other reason to redraw. It is
 * also a superset of `nextIsoWeekStart()`: every Monday 00:00 is a midnight,
 * so the dropdown's "This week" rolls over on the same timer.
 *
 * Goes through `startOfLocalDay()` for the same reason `startOfIsoWeek()`
 * does: `setDate` can cross a DST edge and leave 23:00 or 01:00 behind.
 */
export function nextLocalMidnight(ms: number): number {
  const d = new Date(startOfLocalDay(ms));
  d.setDate(d.getDate() + 1);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** ISO-8601 week number, for the "week 34" line in the dashboard header. */
export function isoWeekNumber(ms: number): number {
  const d = new Date(startOfLocalDay(ms));
  // Move to the Thursday of this ISO week: the year that Thursday falls in is
  // the ISO week-year, which is the whole reason the algorithm looks like this.
  d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7));
  const jan1 = new Date(d.getFullYear(), 0, 1);
  return Math.ceil(((d.getTime() - jan1.getTime()) / 86_400_000 + 1) / 7);
}

// ── the one duration rule ───────────────────────────────────────────────────

/**
 * Credited length of the OPEN interval, in ms.
 *
 * THE RULE (AGENTS.md, PRD §3.2): an interval is worth time up to its last real
 * signal — never up to `now()`. The only exception is a camera/mic level
 * holding it open, where the eventual close stamp will be `now`, capped.
 *
 * This is the single function the tray title and the dashboard status strip
 * both call.
 */
export function creditedOpenMs(
  s: Pick<LiveStatus, "openedAtMs" | "lastSignalMs" | "heldOpenBy" | "heldUntilMs">,
  nowMs: number,
): number {
  if (s.openedAtMs === null) return 0;
  const end =
    s.heldOpenBy === null
      ? (s.lastSignalMs ?? s.openedAtMs)
      : Math.min(nowMs, s.heldUntilMs ?? nowMs);
  return Math.max(0, end - s.openedAtMs);
}

/**
 * Wall-clock length of the open session, in ms — the LIVE STOPWATCH's number.
 * `null` when no interval is open.
 *
 * This is deliberately NOT `creditedOpenMs()` and is never a substitute for it:
 *
 *  - `creditedOpenMs()` answers "how much of this interval will be written to
 *    the database", which is why it ends at `lastSignalMs`. Every HOURS figure
 *    — the tray title, "This week", "Today" — is built on it, and it is bound by
 *    the rule that outranks everything (AGENTS.md).
 *  - `liveSessionMs()` answers "how long has this session been open", which is
 *    a wall clock and therefore moves once a second. It feeds DIGITS ON A
 *    STOPWATCH and nothing else. It must never reach an hours number, a stored
 *    row, or `ended_at_ms`.
 *
 * The one rule they share is the camera/mic cap. While `heldOpenBy` is non-null
 * the interval is being held open by a level rather than by a person, and
 * `heldUntilMs` is where that hold expires (PRD §3.4). A stopwatch that ran past
 * it would count a forgotten Zoom call all night, which is precisely the number
 * the cap exists to prevent.
 */
export function liveSessionMs(
  s: Pick<LiveStatus, "openedAtMs" | "heldOpenBy" | "heldUntilMs">,
  nowMs: number,
): number | null {
  if (s.openedAtMs === null) return null;
  const end = s.heldOpenBy === null ? nowMs : Math.min(nowMs, s.heldUntilMs ?? nowMs);
  return Math.max(0, end - s.openedAtMs);
}

/** True once a camera/mic hold has run out of rope and the clock has stopped. */
export function isHoldCapped(
  s: Pick<LiveStatus, "openedAtMs" | "heldOpenBy" | "heldUntilMs">,
  nowMs: number,
): boolean {
  return s.openedAtMs !== null && s.heldOpenBy !== null && s.heldUntilMs !== null && nowMs >= s.heldUntilMs;
}

const round1 = (n: number): number => Math.round(n * 10) / 10;

/**
 * Hours this week for the tray menu's "This week" line and the "This week"
 * stat card. NOT the tray title — that is `hoursToday()` (PRD D3, revised).
 *
 * The open interval is credited to `lastSignalMs`, not to `now`: crediting to
 * `now` makes the headline number SHRINK by up to fifteen minutes the moment
 * the interval closes, and a number that goes down is a support ticket.
 *
 * The same `v_countable` filters are applied to the row that does not exist
 * yet, so the tray shows exactly what the close rule will write. That includes
 * the week it lands in: a session opened before the week turned over is last
 * week's, open or closed.
 */
export function hoursThisWeek(
  status: LiveStatus,
  policy: Pick<MetricsPolicy, "countJigglerTime" | "minIntervalS">,
  nowMs: number,
): number | null {
  const inThisWeek = status.openedOn !== null && status.openedOn >= status.weekStart;
  return closedPlusOpen(status.closedHoursThisWeek, inThisWeek, status, policy, nowMs);
}

/**
 * The same arithmetic for TODAY, so the tray TITLE, the tray menu's "Today"
 * line, the stopwatch card and the dashboard's "Today" stat card can answer
 * "and how much today?" without any of them inventing a number.
 *
 * FOUR SURFACES, ONE FUNCTION. That is not tidiness — it is the only reason
 * they cannot drift. Each of them is a number a person reads while glancing at
 * another one of them, and two "today" figures minutes apart that differ by a
 * few tenths is a bug report nobody can close, because neither figure is wrong.
 *
 * WHAT "TODAY" INCLUDES, precisely:
 *  - every CLOSED countable interval whose `local_date` is the owner's local
 *    day, merged across machines so two Macs awake at once are one hour and
 *    not two (`closedHoursToday`, filled by `hoursOnDate()`);
 *  - plus the interval that is OPEN right now, if it STARTED today and will
 *    survive `v_countable` — credited up to its LAST REAL SIGNAL, never up to
 *    `now()`.
 *
 * STARTED TODAY, because the close rule files an interval whole under the day it
 * started. One still running from before midnight is yesterday's, and counting
 * it here would show hours that vanish the moment the session closes.
 *
 * `closedHoursToday` alone would disagree with the tray's "This week" — that
 * one already includes the open interval — and two totals in one menu that
 * disagree about the last two hours is a support ticket.
 */
export function hoursToday(
  status: LiveStatus,
  policy: Pick<MetricsPolicy, "countJigglerTime" | "minIntervalS">,
  nowMs: number,
): number | null {
  return closedPlusOpen(
    status.closedHoursToday,
    status.openedOn === status.today,
    status,
    policy,
    nowMs,
  );
}

/**
 * The Today card's "vs yesterday" baseline: yesterday's closed total, plus the
 * open interval when it began yesterday and is still running.
 *
 * `null`, so no comparison is drawn, while the bundle is for another day than
 * the status. The two arrive separately, and just after midnight a bundle read
 * the evening before still calls the day before THAT "yesterday".
 *
 * Unrounded, unlike `hoursToday()`: only the difference is ever printed.
 */
export function hoursYesterday(
  day: MetricsBundle["today"],
  status: LiveStatus,
  policy: Pick<MetricsPolicy, "countJigglerTime" | "minIntervalS">,
  nowMs: number,
): number | null {
  if (day.date !== status.today) return null;
  if (day.prevHours === null) return null;
  if (status.openedOn !== day.prevDate || !openIntervalCounts(status, policy, nowMs)) {
    return day.prevHours;
  }
  return day.prevHours + creditedOpenMs(status, nowMs) / 3_600_000;
}

/**
 * Whether the open interval will survive `v_countable` — the same filters
 * applied to the row that does not exist yet. This is the single definition
 * `hoursThisWeek()` and `hoursToday()` are both built on, so the tray and the
 * dashboard cannot disagree about whether the last two hours are going to
 * count.
 *
 * It reads `lastSignalMs`, so a consumer holding a snapshot that is not
 * refreshed on every signal (the renderer, by design — `ipc.ts` drops `signal`
 * pushes) gets a CONSERVATIVE answer: it can say "not yet" about a session
 * that has since passed the floor. That is safe for an hours figure, which
 * must never run ahead of what the close rule will write, and it is why no
 * label is driven straight off this.
 */
export function openIntervalCounts(
  status: LiveStatus,
  policy: Pick<MetricsPolicy, "countJigglerTime" | "minIntervalS">,
  nowMs: number,
): boolean {
  return (
    status.state === "working" &&
    creditedOpenMs(status, nowMs) >= policy.minIntervalS * 1000 &&
    (policy.countJigglerTime === 1 || !status.jigglerOnForOpenInterval)
  );
}

function closedPlusOpen(
  closed: number | null,
  /** Will the open interval's row land in the period `closed` is the total of? */
  openIsInPeriod: boolean,
  status: LiveStatus,
  policy: Pick<MetricsPolicy, "countJigglerTime" | "minIntervalS">,
  nowMs: number,
): number | null {
  const openCounts = openIsInPeriod && openIntervalCounts(status, policy, nowMs);
  const openH = openCounts ? creditedOpenMs(status, nowMs) / 3_600_000 : 0;
  if (closed === null) return openCounts ? round1(openH) : null;
  return round1(closed + openH);
}

// ── display formatters ──────────────────────────────────────────────────────

/** '36.5h' · '—h' when there is no data at all (never for a true zero). */
export function formatTrayTitle(hours: number | null, degraded: boolean): string {
  const n = hours === null ? "—" : hours.toFixed(1);
  return degraded ? `${n}h ⚠︎` : `${n}h`;
}

/** '2h 41m' · '41m' · '0m'. Interval lengths and averages. */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 60_000));
  const h = Math.floor(total / 60);
  const m = total % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

/**
 * '0:00:07' · '0:12:34' · '2:41:09' — the live stopwatch, seconds included.
 *
 * `H:MM:SS` rather than `MM:SS` promoting to `H:MM:SS` at the hour: a headline
 * number that gains a digit-group mid-session shifts everything beside it.
 * Pair it with `tabular-nums`, or the glyph widths alone make it jitter.
 *
 * `formatDuration()` stays minute-resolution and stays where it is: an average
 * interval length that flickered every second would be noise, not information.
 */
export function formatStopwatch(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const p = (n: number): string => String(n).padStart(2, "0");
  return `${Math.floor(total / 3600)}:${p(Math.floor((total % 3600) / 60))}:${p(total % 60)}`;
}

/**
 * '12s' · '4m' · '2h'. The ONLY formatter allowed to be relative to now().
 *
 * Seconds resolution, bare magnitude — the caller supplies its own 'ago'. It
 * belongs where the string is computed once per glance and the seconds are the
 * information: the tray menu, rebuilt on every open (`main/tray.ts` says so),
 * and a sync flush whose age is a diagnostic. For an age that simply SITS on a
 * panel, use `formatAgoMinutes()`.
 */
export function formatAgo(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  return `${Math.floor(s / 3600)}h`;
}

/**
 * 'just now' · '4m ago' · '2h ago' — the same age at MINUTE resolution, as a
 * whole phrase.
 *
 * The split from `formatAgo()` above is the split `formatStopwatch()` and
 * `formatDuration()` already make, for the same reason: a figure that is on
 * screen continuously and changes sixty times a minute is movement, not
 * information. A stopwatch has earned that; nothing else on the dashboard has.
 *
 * 'ago' is INSIDE, because the sub-minute case cannot take one — 'last signal
 * just now ago' is not a sentence. Callers append nothing.
 *
 * Why 'just now' for the sub-minute case:
 *  - '0m' reads as a measurement that came out zero, and `formatDuration()`
 *    already spends '0m' on exactly that meaning.
 *  - '<1m ago' reads as a threshold, and a '<' beside tabular digits at 13px
 *    reads as a rendering fault before it reads as a less-than.
 *  - 'less than a minute ago' is four times the width of every other cell in
 *    the status strip, so the row reflows the moment it flips to '1m ago'.
 * 'just now' is the shortest phrasing that is plainly not a number, which is
 * the whole point: under a minute there is nothing worth counting.
 */
export function formatAgoMinutes(ms: number): string {
  const m = Math.max(0, Math.floor(ms / 60_000));
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  return `${Math.floor(m / 60)}h ago`;
}

/** '36.5' · '—'. null means no data; 0 means zero hours. They differ. */
export function formatHours(h: number | null, digits = 1): string {
  return h === null ? "—" : h.toFixed(digits);
}

export function formatCount(n: number | null): string {
  return n === null ? "—" : n.toLocaleString();
}

/**
 * '+4.2h vs last week' · '−1.1h vs yesterday' · null when there is no baseline.
 *
 * U+2212 MINUS SIGN, not a hyphen: at 12px beside tabular digits a hyphen reads
 * as a dash in the text rather than as the sign of the number.
 */
function formatDelta(current: number | null, baseline: number | null, against: string): string | null {
  if (current === null || baseline === null) return null;
  const d = current - baseline;
  const sign = d >= 0 ? "+" : "−";
  return `${sign}${Math.abs(d).toFixed(1)}h vs ${against}`;
}

/** '+4.2h vs last week' · '−1.1h vs last week' · null when there is no baseline. */
export function formatWeekDelta(thisWeek: number | null, lastWeek: number | null): string | null {
  return formatDelta(thisWeek, lastWeek, "last week");
}

/** The same line for a finished week, where "last week" would name the wrong one. */
export function formatPastWeekDelta(week: number | null, weekBefore: number | null): string | null {
  return formatDelta(week, weekBefore, "the week before");
}

/**
 * '+1.2h vs yesterday' — the Today card's sub-line, the same shape "This week"
 * carries beside it.
 *
 * Both sides are partial-versus-whole for most of the period, and deliberately
 * so: "This week" spends Monday morning saying −30h against a finished week and
 * that is the comparison the owner asked for. A card whose sub-line said
 * something structurally different from its neighbour would read as unfinished,
 * and the alternative — no sub-line — makes the row's baselines ragged.
 *
 * `today` is the LIVE figure (`hoursToday()`, open interval included);
 * `yesterday` is necessarily closed, because a day that is over has no open
 * interval to credit.
 */
export function formatDayDelta(today: number | null, yesterday: number | null): string | null {
  return formatDelta(today, yesterday, "yesterday");
}

/** 'Wednesday, August 19' — the dashboard subtitle. */
export function formatHeaderDate(ms: number): string {
  const d = new Date(ms);
  return d.toLocaleDateString(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
  });
}
