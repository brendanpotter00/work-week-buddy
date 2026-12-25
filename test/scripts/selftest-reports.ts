/**
 * Real `--selftest` reports. The first two are off one signed build on one Mac,
 * minutes apart (macOS 26.5.1); the only difference is who launched it.
 * `unmeasuredWithout` is the one field added to them by hand: that build did not
 * say it yet. The third is off a clean macOS 26 runner.
 */
import type { SelfTestReport } from "../../src/native/types";

/** Run by install.sh as a child of a shell without either permission. */
export const RUN_BY_THE_SHELL: SelfTestReport = {
  ok: false,
  checks: [
    { name: "CGEventTapInformation is 48 bytes", ok: true, detail: "48" },
    { name: "EVENT_MASK === 0x0FC01CFF", ok: true, detail: "0xfc01cff" },
    { name: "preflight recorded", ok: true, detail: '{"listenEvent":false,"postEvent":false,"axTrusted":false,"listenEventAccess":"denied","postEventAccess":"denied"}' },
    { name: "tap present in CGGetEventTapList", ok: true, detail: "0xfc010ff" },
    { name: "keyboard bits survived", ok: false, detail: "0x1000 of 0x1c00", unmeasuredWithout: ["Input Monitoring"] },
    { name: "CGEventPost accepted", ok: false, detail: "Accessibility not granted — jiggler disabled", unmeasuredWithout: ["Accessibility"] },
    { name: "tagged jiggle round-tripped as ours", ok: false, detail: "not seen within 2000 ms", unmeasuredWithout: ["Accessibility", "Input Monitoring"] },
    { name: "userData read as a number", ok: false, detail: "-", unmeasuredWithout: ["Accessibility", "Input Monitoring"] },
    { name: "srcPid read as a number", ok: false, detail: "-", unmeasuredWithout: ["Accessibility", "Input Monitoring"] },
    { name: "posted event was kCGEventNull", ok: false, detail: "-", unmeasuredWithout: ["Accessibility", "Input Monitoring"] },
    { name: "CGEventGetType agrees with the callback's type argument", ok: false, detail: "-", unmeasuredWithout: ["Accessibility", "Input Monitoring"] },
    { name: "timestamp converts to within 2 s of wall clock", ok: false, detail: "-", unmeasuredWithout: ["Accessibility", "Input Monitoring"] },
    { name: "cursor did not move", ok: true, detail: "could not measure: nothing was posted (see 'CGEventPost accepted')", inconclusive: true },
    { name: "tap recovery (M1 gate d)", ok: false, detail: "no live tap to test", unmeasuredWithout: ["Input Monitoring"] },
    { name: "CGEventTapIsEnabled", ok: false, detail: "", unmeasuredWithout: ["Input Monitoring"] },
    { name: "anyCameraInUse callable", ok: true, detail: "0 ms" },
    { name: "anyMicInUse callable", ok: true, detail: "0 ms" },
    { name: "grantedMask callable", ok: true, detail: "0 ms" },
    { name: "power assertion create+release", ok: true, detail: "" },
    { name: "number contract violations === 0", ok: true, detail: "0" },
    { name: "real signals observed during the run (informational)", ok: true, detail: "0 — a human at the keyboard is expected here, not a problem" },
  ],
};

/** Launched by macOS with `open`, with both permissions granted to the app. */
export const LAUNCHED_BY_MACOS: SelfTestReport = {
  ok: true,
  checks: [
    { name: "CGEventTapInformation is 48 bytes", ok: true, detail: "48" },
    { name: "EVENT_MASK === 0x0FC01CFF", ok: true, detail: "0xfc01cff" },
    { name: "preflight recorded", ok: true, detail: '{"listenEvent":true,"postEvent":true,"axTrusted":true,"listenEventAccess":"granted","postEventAccess":"granted"}' },
    { name: "tap present in CGGetEventTapList", ok: true, detail: "0xfc01cff" },
    { name: "keyboard bits survived", ok: true, detail: "0x1c00 of 0x1c00" },
    { name: "CGEventPost accepted", ok: true, detail: "" },
    { name: "tagged jiggle round-tripped as ours", ok: true, detail: "seen" },
    { name: "userData read as a number", ok: true, detail: "number" },
    { name: "srcPid read as a number", ok: true, detail: "number" },
    { name: "posted event was kCGEventNull", ok: true, detail: "0" },
    { name: "CGEventGetType agrees with the callback's type argument", ok: true, detail: "0 vs 0" },
    { name: "timestamp converts to within 2 s of wall clock", ok: true, detail: "-1 ms" },
    { name: "cursor did not move", ok: true, detail: "956.36328125,1285.578125 → 956.36328125,1285.578125 · 1 attempt, nothing else moving" },
    { name: "a 2500 ms block in the callback disables the tap (informational)", ok: true, detail: "yes — notices 0, enabled=false" },
    { name: "how the app found out the tap was down (informational)", ok: true, detail: "NO disable notice — only the liveness beat would have caught this" },
    { name: "the tap comes back with no user interaction (M1 gate d)", ok: true, detail: "reenabled: CGEventTapEnable took" },
    { name: "events resume after the recovery", ok: true, detail: "seen" },
    { name: "re-enables from the callback all took", ok: true, detail: "0" },
    { name: "CGEventTapIsEnabled", ok: true, detail: "" },
    { name: "anyCameraInUse callable", ok: true, detail: "0 ms" },
    { name: "anyMicInUse callable", ok: true, detail: "0 ms" },
    { name: "grantedMask callable", ok: true, detail: "0 ms" },
    { name: "power assertion create+release", ok: true, detail: "" },
    { name: "number contract violations === 0", ok: true, detail: "0" },
    { name: "real signals observed during the run (informational)", ok: true, detail: "0 — a human at the keyboard is expected here, not a problem" },
  ],
};

/** Launched by macOS on a Mac that had never seen the app. */
export const FIRST_INSTALL: SelfTestReport = {
  ok: true,
  checks: [
    { name: "CGEventTapInformation is 48 bytes", ok: true, detail: "48" },
    { name: "EVENT_MASK === 0x0FC01CFF", ok: true, detail: "0xfc01cff" },
    { name: "anyCameraInUse callable", ok: true, detail: "59 ms" },
    { name: "anyMicInUse callable", ok: true, detail: "253 ms" },
    { name: "grantedMask callable", ok: true, detail: "1 ms" },
    { name: "power assertion create+release", ok: true, detail: "" },
    { name: "number contract violations === 0", ok: true, detail: "0" },
    { name: "event tap and jiggle", ok: true, inconclusive: true, detail: "could not measure: this run was not granted Input Monitoring or Accessibility, and macOS asks for them once, on the app's first launch" },
  ],
};
