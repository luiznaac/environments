// Pure formatting helpers — no React imports here (see AGENTS.md). This is what gets unit-tested
// in src/lib/**, since these repos don't have component-render tests yet.
import { isIsoDay } from "./dates.ts";

export function formatHealthStatus(isHealthy: boolean): string {
  return isHealthy ? "healthy" : "unhealthy";
}

// Split the ISO day ourselves: `new Date("2026-11-30")` parses as UTC midnight and can render the
// previous day in a negative-offset browser. A non-ISO value echoes back untouched.
export function formatIsoDate(iso: string): string {
  if (!isIsoDay(iso)) return iso;
  const [year, month, day] = iso.split("-");
  return `${day}/${month}/${year}`;
}
