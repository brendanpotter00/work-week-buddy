/**
 * What on this Mac can sleep or lock it whatever Keep awake does, and the two
 * facts worth logging when it happens. Read-only: nothing here changes a
 * setting, and nothing tries to get around one.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import type { PowerPolicy } from "../shared/ipc-types";

const run = promisify(execFile);

/** Empty on failure: `defaults read` exits non-zero for a key nobody set. */
export type Exec = (file: string, args: readonly string[]) => Promise<string>;

const exec: Exec = async (file, args) => {
  try {
    return (await run(file, [...args], { timeout: 5_000 })).stdout.trim();
  } catch {
    return "";
  }
};

function seconds(out: string): number | null {
  const n = Number(out);
  return out !== "" && Number.isFinite(n) && n > 0 ? n : null;
}

/** Where MDM writes the preferences a company forces. */
export const MANAGED_PREFERENCES = "/Library/Managed Preferences";

export async function readPowerPolicy(
  o: { exec?: Exec; managedDir?: string; user?: string } = {},
): Promise<PowerPolicy> {
  const sh = o.exec ?? exec;
  const dir = o.managedDir ?? MANAGED_PREFERENCES;
  const [screenSaver, autoLogout] = await Promise.all([
    sh("/usr/bin/defaults", ["-currentHost", "read", "com.apple.screensaver", "idleTime"]),
    sh("/usr/bin/defaults", ["read", "-g", "com.apple.autologout.AutoLogOutDelay"]),
  ]);
  const file = "com.apple.screensaver.plist";
  return {
    screenSaverIdleS: seconds(screenSaver),
    autoLogoutS: seconds(autoLogout),
    managedScreenLock: [join(dir, file), join(dir, o.user ?? userInfo().username, file)].some(
      (p) => existsSync(p),
    ),
  };
}

/** "on AC power, lid open", for the log line beside a sleep, lock or shutdown. */
export async function readPowerContext(sh: Exec = exec): Promise<string> {
  const [batt, lid] = await Promise.all([
    sh("/usr/bin/pmset", ["-g", "batt"]),
    sh("/usr/sbin/ioreg", ["-r", "-k", "AppleClamshellState", "-d", "4"]),
  ]);
  const power = /drawing from '([^']+)'/.exec(batt)?.[1] ?? "unknown power";
  const state = /"AppleClamshellState" = (Yes|No)/.exec(lid)?.[1];
  const lidText = state === undefined ? "no lid sensor" : state === "Yes" ? "lid closed" : "lid open";
  return `on ${power}, ${lidText}`;
}
