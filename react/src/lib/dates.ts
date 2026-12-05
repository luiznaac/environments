// Pure calendar helpers — no React imports here (see AGENTS.md). These are unit-tested in
// src/lib/**, the only surface the scaffold's Vitest config covers.

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_FIRST_DATE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;

// A strict ISO calendar day: exactly yyyy-mm-dd, the shape the API and stored state use.
export function isIsoDay(value: string): boolean {
  return ISO_DATE.test(value);
}

function isCalendarDay(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

// Accept the two platform date layouts — ISO (yyyy-mm-dd) and the Brazilian day-first
// (dd/mm/yyyy) — and return the canonical ISO day. A blank is the cleared value; anything else
// that is not a real calendar day returns null, so the caller can keep the last valid day.
export function parseDateInput(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed === "") return "";

  const iso = ISO_DATE.exec(trimmed);
  if (iso !== null) {
    const [, year, month, day] = iso;
    return isCalendarDay(Number(year), Number(month), Number(day)) ? trimmed : null;
  }

  const dayFirst = DAY_FIRST_DATE.exec(trimmed);
  if (dayFirst !== null) {
    const [, day, month, year] = dayFirst;
    return isCalendarDay(Number(year), Number(month), Number(day))
      ? `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`
      : null;
  }

  return null;
}
