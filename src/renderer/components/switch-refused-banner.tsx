/** Names the switch that did not take, and offers to press it again. */
import * as React from "react";

import { AlertBanner } from "@/renderer/components/alert-banner";
import type { SwitchKey, TogglesQuery } from "@/renderer/lib/ipc";

const SWITCH_NAME: Record<SwitchKey, string> = {
  jiggler: "the jiggler",
  keepAwake: "Keep awake",
};

export function SwitchRefusedBanner({
  toggles,
}: {
  toggles: TogglesQuery;
}): React.ReactElement | null {
  const { refused, setToggle } = toggles;
  if (refused === null) return null;
  return (
    <AlertBanner
      variant="error"
      title={`Couldn’t turn ${refused.value ? "on" : "off"} ${SWITCH_NAME[refused.key]}`}
      lines={[refused.message]}
      actionLabel="Retry"
      onAction={() => setToggle(refused.key, refused.value)}
    />
  );
}
