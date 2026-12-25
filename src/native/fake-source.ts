/**
 * The fake SignalSource. No koffi, no timers, no Date.now() unless you hand it
 * one.
 *
 * This is the most important file in src/native/: it is what lets the reducer,
 * the store, the flush, the tray and the dashboard be built and tested with no
 * Mac, no permission grant and no waiting. Everything the real machine would do
 * to you — a stripped mask, a dead tap, a revoked permission — is a one-line
 * method call.
 *
 * It keeps PARITY with the real source on the two things that matter:
 *   - a jiggle emits NO signal, ever (AGENTS.md trap #4: if our own synthetic
 *     input reached the reducer, hours would inflate with fake time, silently);
 *   - keep-awake emits no signal either — a toggle is not work.
 */
import { levelEdge, LEVEL_OFF, type LevelState } from "./levels";
import type {
  NativeStatus,
  Permissions,
  SelfTestReport,
  SignalSink,
  SignalSource,
  TapRevival,
} from "./types";

export class FakeSignalSource implements SignalSource {
  private sink: SignalSink = () => {};
  private started = false;
  private camera: LevelState = LEVEL_OFF;
  private mic: LevelState = LEVEL_OFF;

  // ── knobs a test turns ──────────────────────────────────────────────────
  cameraOn = false;
  /**
   * How many cameras this fake Mac has. Two by default — a built-in and an
   * external — because a fixture that ships one device cannot tell a test that
   * lost the device list apart from a test that never had one.
   */
  cameraDeviceCount = 2;
  micOn = false;
  tapEnabled = true;
  /** macOS lists no event tap for the app, though `start()` succeeded. */
  tapMissing = false;
  keyboardBits = true;
  perms: Permissions = {
    listenEvent: true,
    postEvent: true,
    axTrusted: true,
    listenEventAccess: "granted",
    postEventAccess: "granted",
  };
  /** Every jiggle that was posted, as epoch ms. Assert on length, not on side effects. */
  readonly jiggles: number[] = [];
  keepAwake = false;
  /** macOS saying no to a new assertion. */
  refuseKeepAwake = false;
  restarts = 0;
  /** True → `CGEventTapEnable(true)` is refused and only a full rebuild works. */
  reviveRefusesEnable = false;
  /** True → nothing brings the tap back. This, and only this, is a tap loss. */
  tapUnrecoverable = false;
  reviveCalls = 0;
  disableNotices = 0;
  disableNoticesByUserInput = 0;
  lastDisableType = 0;
  lastDisableAtMs = 0;
  reEnables = 0;

  constructor(private readonly now: () => number = Date.now) {}

  async start(sink: SignalSink): Promise<NativeStatus> {
    this.sink = sink;
    this.started = true;
    return this.probe();
  }

  stop(): void {
    this.started = false;
    this.keepAwake = false;
  }

  probe(): NativeStatus {
    const at = this.now();
    const c = levelEdge(this.camera, this.cameraOn, at, "camera_on", "camera_off");
    this.camera = c.next;
    if (c.signal) this.sink(c.signal);
    const m = levelEdge(this.mic, this.micOn, at, "mic_on", "mic_off");
    this.mic = m.next;
    if (m.signal) this.sink(m.signal);
    return {
      tapInstalled: this.started && !this.tapMissing,
      tapEnabled: this.tapAlive(),
      keyboardBitsGranted: this.keyboardBits && !this.tapMissing,
      grantedMask: this.tapMissing ? "-" : this.keyboardBits ? "0xfc01cfe" : "0xfc000fe",
      cameraInUse: this.cameraOn,
      cameraDeviceCount: this.cameraDeviceCount,
      micInUse: this.micOn,
      probedAtMs: at,
      counters: {
        realEvents: this.realEvents,
        realPointerEvents: this.realPointerEvents,
        ourEvents: this.jiggles.length,
        foreignNullEvents: 0,
        disableNotices: this.disableNotices,
        disableNoticesByUserInput: this.disableNoticesByUserInput,
        lastDisableType: this.lastDisableType,
        lastDisableAtMs: this.lastDisableAtMs,
        reEnables: this.reEnables,
        reEnableFailures: 0,
        callbackErrors: 0,
        lastCallbackError: "",
        drainsOverdue: 0,
        worstDrainLagMs: 0,
        numberContractViolations: 0,
        lastRealSignalMs: this.lastRealSignalMs,
      },
    };
  }

  /** Every `reanchorClock()` call. The fake has no clock to anchor. */
  reanchorCalls = 0;
  reanchorClock(): void {
    this.reanchorCalls++;
  }

  tapAlive(): boolean {
    return this.started && this.tapEnabled && !this.tapMissing;
  }

  /**
   * Parity with the real thing: the cheap re-enable first, a rebuild if that is
   * refused, and `dead` when the machine will not give the tap back at all.
   * `reviveRefusesEnable` and `tapUnrecoverable` are what a test turns to walk
   * the app down each of those branches without a Mac.
   */
  reviveTap(): TapRevival {
    this.reviveCalls++;
    if (!this.started) return { outcome: "dead", detail: "source not started" };
    if (this.tapAlive()) return { outcome: "healthy", detail: "" };
    if (this.tapUnrecoverable) return { outcome: "dead", detail: "fake: unrecoverable" };
    this.reEnables++;
    if (!this.reviveRefusesEnable && !this.tapMissing) {
      this.tapEnabled = true;
      return { outcome: "reenabled", detail: "fake: re-enable took" };
    }
    this.restarts++;
    this.tapEnabled = true;
    this.tapMissing = false;
    return { outcome: "rebuilt", detail: "fake: rebuilt" };
  }

  restart(): NativeStatus {
    this.restarts++;
    this.tapEnabled = true;
    this.tapMissing = false;
    return this.probe();
  }

  jiggle(): boolean {
    // Silent-failure parity: without Accessibility the real CGEventPost posts
    // nothing and reports nothing, so the fake returns false and posts nothing.
    if (!this.perms.postEvent && !this.perms.axTrusted) return false;
    this.jiggles.push(this.now());
    return true; // and NO signal is emitted
  }

  setKeepAwake(on: boolean): void {
    if (on && this.refuseKeepAwake) throw new Error("native: IOPMAssertionCreateWithName rc=-1");
    this.keepAwake = on;
  }

  keepAwakeActive(): boolean {
    return this.keepAwake;
  }

  permissions(): Permissions {
    return this.perms;
  }

  requestPermissions(): Permissions {
    return this.perms;
  }

  /**
   * What the next `selfTest()` will say.
   *
   *  - `"throw"` is its own case because a check that could not RUN is not a
   *    check that passed, and main has to prove it treats the two alike.
   *  - `"hang"` never settles. The real check takes 6–8 seconds and blocks the
   *    main thread in the middle of it, so "the caller did not await this" is a
   *    property worth being able to assert rather than infer.
   */
  selfTestVerdict: "pass" | "fail" | "throw" | "hang" = "pass";
  /** Every `selfTest()` call. Assert on the count, never on a side effect. */
  selfTestRuns = 0;

  async selfTest(): Promise<SelfTestReport> {
    this.selfTestRuns++;
    if (this.selfTestVerdict === "hang") return new Promise<SelfTestReport>(() => {});
    if (this.selfTestVerdict === "throw") throw new Error("fake: the self-test could not run");
    const ok = this.selfTestVerdict === "pass";
    return {
      ok,
      checks: [
        {
          name: "userData read as a number",
          ok,
          detail: ok ? "no native calls" : "read back a BigInt, not a number",
        },
      ],
    };
  }

  // ── the test driver ─────────────────────────────────────────────────────
  private realEvents = 0;
  /** Parity with the real tap: mouse input counts here, a keystroke does not. */
  private realPointerEvents = 0;
  private lastRealSignalMs = 0;

  key(atMs: number, count = 1): void {
    this.emit({ kind: "key", atMs, count });
  }

  mouse(atMs: number, count = 1): void {
    this.emit({ kind: "mouse", atMs, count });
  }

  /** Play a whole day in one call: [[epochMs, 'key'], …]. */
  script(events: ReadonlyArray<[number, "key" | "mouse"]>): void {
    for (const [atMs, kind] of events) this.emit({ kind, atMs, count: 1 });
  }

  private emit(s: { kind: "key" | "mouse"; atMs: number; count: number }): void {
    this.realEvents += s.count;
    if (s.kind === "mouse") this.realPointerEvents += s.count;
    if (s.atMs > this.lastRealSignalMs) this.lastRealSignalMs = s.atMs;
    this.sink(s);
  }

  /**
   * macOS killed the tap. Nothing is emitted — that is the whole point.
   *
   * `type` mirrors what the real disable notice carries, so a test can tell the
   * two documented causes apart. Both must recover the same way, and the app
   * must not need the owner to touch anything for either.
   */
  killTap(type: "timeout" | "userInput" = "timeout"): void {
    this.tapEnabled = false;
    this.disableNotices++;
    this.lastDisableType = type === "timeout" ? 0xfffffffe : 0xffffffff;
    this.lastDisableAtMs = this.now();
    if (type === "userInput") this.disableNoticesByUserInput++;
  }

  /** Input Monitoring revoked: the tap lives, the keyboard bits are gone. */
  stripKeyboardBits(): void {
    this.keyboardBits = false;
  }
}
