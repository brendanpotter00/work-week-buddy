/**
 * `--selftest` — the only place the real koffi layer is exercised.
 *
 * Nothing in native.ts can be honestly unit-tested: creating the tap needs Input
 * Monitoring, posting a jiggle needs Accessibility, and TCC grants cannot be
 * scripted. A test that passed only because the terminal running it happened to
 * hold Accessibility would be worse than no test — it would report green on a
 * machine where the app is silently dead. So the real layer is proven HERE, by a
 * human, on the machine that will run the app:
 *
 *     npm run selftest
 *     # or, against the installed bundle, which is the grant that actually matters:
 *     open -n -W --stderr "$(tty)" "/Applications/Work Week Buddy.app" --args --selftest
 *
 * Dev and prod are different TCC subjects. A green run in dev says nothing about
 * the packaged app, which is why install.sh runs this against the installed
 * bundle as a hard gate.
 *
 * `open`, not the binary inside the bundle: macOS judges a process started from
 * a shell by the permissions of the terminal above it. Measured: one signed
 * build failed 10 checks as a shell's child and passed all 25 through `open`.
 *
 * Exit code 0 = no check failed. Anything else = do not ship this build. A check
 * that could not be measured is not a failure, and the report says which those are.
 */
import type {
  Permissions,
  RawSignal,
  RequiredPermission,
  SelfTestCheck,
  SelfTestReport,
} from "./types";

export interface SelfTestCliResult {
  readonly report: SelfTestReport;
  readonly exitCode: number;
}

/**
 * The checks that had nothing to judge because this run lacks a permission,
 * turned from failures into "could not be measured".
 *
 * An app that was refused one, or is still waiting for the box to be ticked, is
 * such a run. Failing it there would skip launch-at-login on every reinstall.
 *
 * Only here, never in `selfTest()`: main runs that when the jiggler is switched
 * on, where a check that proved nothing must still switch the jiggler off.
 */
export function excuseMissingPermissions(
  report: SelfTestReport,
  held: Pick<Permissions, "listenEvent" | "postEvent" | "axTrusted">,
): SelfTestReport {
  const lacks: Record<RequiredPermission, boolean> = {
    "Input Monitoring": !held.listenEvent,
    // Either is enough for the jiggle to be posted: see `postJiggle()`.
    Accessibility: !held.postEvent && !held.axTrusted,
  };
  const checks = report.checks.map((c): SelfTestCheck => {
    const missing = c.ok ? [] : (c.unmeasuredWithout ?? []).filter((p) => lacks[p]);
    if (missing.length === 0) return c;
    return {
      name: c.name,
      ok: true,
      inconclusive: true,
      detail: `could not measure: ${NOT_GRANTED_MARKER} ${missing.join(" or ")}`,
    };
  });
  return { ok: checks.every((c) => c.ok), checks };
}

/**
 * What can be judged before macOS has ever asked about this app: every first
 * install, because the installer's gate comes before the app's first launch.
 *
 * Creating the tap, or one `AXIsProcessTrusted()`, makes macOS record a refusal,
 * and every process after that reads as already refused. Done here, it leaves the
 * setup window telling a new owner that macOS will not ask again, on the launch
 * that was meant to ask.
 */
export function firstInstallReport(needNothing: readonly SelfTestCheck[]): SelfTestReport {
  const checks: SelfTestCheck[] = [
    ...needNothing,
    {
      name: "event tap and jiggle",
      ok: true,
      inconclusive: true,
      detail:
        `could not measure: ${NOT_GRANTED_MARKER} Input Monitoring or Accessibility, ` +
        "and macOS asks for them once, on the app's first launch",
    },
  ];
  return { ok: checks.every((c) => c.ok), checks };
}

/**
 * Install the real tap, run the self-test through it, tear it down.
 * A failure to even start is itself a reported check rather than a stack trace:
 * it should read as a failed gate, not as a crash.
 */
export async function runNativeSelfTest(): Promise<SelfTestCliResult> {
  const native = await import("./native");
  if (native.neverAskedForInput()) {
    const report = firstInstallReport([...native.abiChecks(), ...native.harmlessChecks()]);
    return { report, exitCode: report.ok ? 0 : 1 };
  }

  const { MacSignalSource } = await import("./mac-source");
  const source = new MacSignalSource();
  const signals: RawSignal[] = [];

  let checks: SelfTestCheck[];
  try {
    await source.start((s) => {
      signals.push(s);
    });
    const report = await source.selfTest();
    const keyOrMouse = signals.filter((s) => s.kind === "key" || s.kind === "mouse").length;
    checks = [
      ...report.checks,
      // Informational, not a gate: a human running this may well move the mouse
      // while it runs, and mouseMoved is in the mask. The gate for "our own
      // jiggle never became a signal" is the round-trip check above — the tap
      // classified it as ours, which is the branch that returns before any
      // signal is emitted.
      {
        name: "real signals observed during the run (informational)",
        ok: true,
        detail: `${String(keyOrMouse)} — a human at the keyboard is expected here, not a problem`,
      },
    ];
  } catch (err) {
    checks = [
      {
        name: "tap installed",
        ok: false,
        detail: String(err),
      },
    ];
  } finally {
    source.stop();
  }

  const report = excuseMissingPermissions(
    { ok: checks.every((c) => c.ok), checks },
    source.permissions(),
  );
  return { report, exitCode: report.ok ? 0 : 1 };
}

/** The marker `scripts/install.sh` greps for. Changing it changes that too. */
export const INCONCLUSIVE_MARKER = "COULD NOT BE MEASURED";

/** Greped for by `scripts/install.sh` too, to say which reason it was. */
export const NOT_GRANTED_MARKER = "this run was not granted";

/**
 * The report, as something a person can read.
 *
 * It exists because `install.sh` gates on this and then leaves a 4 kB line of
 * JSON on the terminal. The owner's failing run was diagnosed by hand-parsing
 * that blob; a gate whose output has to be decoded before it can be acted on is
 * a gate that gets bypassed instead. Three states, three prefixes, one summary:
 *
 *     ok    posted event was kCGEventNull · 0
 *     FAIL  cursor did not move · 100,200 → 105,200 · the jiggle moved it …
 *     ?     cursor did not move · could not measure: …
 */
export function formatSelfTestReport(report: SelfTestReport): string {
  const lines = report.checks.map((c) => {
    const tag = !c.ok ? "FAIL" : c.inconclusive === true ? "?   " : "ok  ";
    return `  ${tag} ${c.name}${c.detail === "" ? "" : ` · ${c.detail}`}`;
  });
  const failed = report.checks.filter((c) => !c.ok).length;
  const unmeasured = report.checks.filter((c) => c.ok && c.inconclusive === true).length;
  const parts = [
    `${String(report.checks.length)} checks`,
    `${String(report.checks.length - failed - unmeasured)} ok`,
  ];
  if (failed > 0) parts.push(`${String(failed)} FAILED`);
  // Named in full so the install script can find it without parsing JSON, and
  // so the owner reading the transcript sees the distinction rather than a tick.
  if (unmeasured > 0) parts.push(`${String(unmeasured)} ${INCONCLUSIVE_MARKER}`);
  return [...lines, `  self-test: ${parts.join(" · ")}`].join("\n");
}

/**
 * Runs the self-test, prints the report as one JSON object on stdout, and the
 * readable rendering on stderr.
 *
 * The split is deliberate: stdout stays exactly one machine-readable object, so
 * anything that ever wants to parse this keeps working, while the thing a human
 * runs at 11pm because their tracker stopped prints something they can act on.
 */
export async function runSelfTestCli(): Promise<number> {
  const { report, exitCode } = await runNativeSelfTest();
  process.stdout.write(`${JSON.stringify(report)}\n`);
  process.stderr.write(`${formatSelfTestReport(report)}\n`);
  return exitCode;
}
