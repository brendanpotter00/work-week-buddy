// Intent: say plainly where macOS or a company rule can still sleep or lock the
// Mac. The command outputs are copied from a real Mac.
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readPowerContext, readPowerPolicy, type Exec } from "./power-facts";

const BATT = `Now drawing from 'AC Power'
 -InternalBattery-0 (id=22020195)\t100%; charged; 0:00 remaining present: true`;
const LID = `  |   "AppleClamshellCausesSleep" = Yes
  |   "AppleClamshellState" = No`;

let managedDir: string;
beforeEach(() => {
  managedDir = mkdtempSync(join(tmpdir(), "wwb-managed-"));
});
afterEach(() => rmSync(managedDir, { recursive: true, force: true }));

describe("what can still sleep or lock the Mac", () => {
  it("reads nothing as no rule, not as zero", async () => {
    // `defaults read` of an unset key fails, which the real exec turns into "".
    const exec: Exec = async () => "";
    expect(await readPowerPolicy({ exec, managedDir, user: "sam" })).toEqual({
      screenSaverIdleS: null,
      autoLogoutS: null,
      managedScreenLock: false,
    });
  });

  it("reports an auto logout delay and a company's per-user screen lock profile", async () => {
    mkdirSync(join(managedDir, "sam"));
    writeFileSync(join(managedDir, "sam", "com.apple.screensaver.plist"), "<plist/>");
    const exec: Exec = async (_file, args) =>
      args.includes("com.apple.autologout.AutoLogOutDelay") ? "3600" : "600";
    expect(await readPowerPolicy({ exec, managedDir, user: "sam" })).toEqual({
      screenSaverIdleS: 600,
      autoLogoutS: 3600,
      managedScreenLock: true,
    });
  });

  it("names the power source and the lid for the log", async () => {
    const exec: Exec = async (file) => (file.endsWith("pmset") ? BATT : LID);
    expect(await readPowerContext(exec)).toBe("on AC Power, lid open");
  });
});
