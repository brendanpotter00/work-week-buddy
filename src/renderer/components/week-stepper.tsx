/**
 * The two arrows in the top right of a "This week" card.
 *
 * The owner: "I want arrows in the top right where I can cycle between the
 * weeks, like the previous weeks, and see that."
 *
 * Main decides where each one leads and where it stops. `prevWeekStart` is
 * `null` on the first week with countable time and `nextWeekStart` is `null` on
 * the current week, so no week is ever worked out in the renderer.
 */
import * as React from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

import { Button } from "@/renderer/components/ui/button";
import type { LocalDate, WeekView } from "@/shared/ipc-types";

export function WeekStepper({
  view,
  goTo,
  className,
}: {
  view: WeekView | null;
  goTo: (weekStart: LocalDate) => void;
  className?: string;
}): React.ReactElement {
  const arrow = (
    label: string,
    to: LocalDate | null,
    icon: React.ReactElement,
  ): React.ReactElement => (
    <Button
      variant="ghost"
      size="icon-xs"
      className="text-muted-foreground"
      aria-label={label}
      title={label}
      disabled={to === null}
      onClick={() => {
        if (to !== null) goTo(to);
      }}
    >
      {icon}
    </Button>
  );

  return (
    <div data-slot="week-stepper" className={`flex items-center ${className ?? ""}`}>
      {arrow("Previous week", view?.prevWeekStart ?? null, <ChevronLeft className="size-4" />)}
      {arrow("Next week", view?.nextWeekStart ?? null, <ChevronRight className="size-4" />)}
    </div>
  );
}
