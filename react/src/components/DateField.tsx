import { type InputHTMLAttributes, useRef, useState } from "react";
import { isIsoDay, parseDateInput } from "../lib/dates.ts";
import { formatIsoDate } from "../lib/format.ts";
import { IconCalendar } from "./icons.tsx";

interface DateFieldProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "value" | "onChange"> {
  value: string;
  onChange: (iso: string) => void;
}

// A locale-independent date control: the text always reads dd/MM/yyyy, never the month-first order
// a native date input shows under an en-US locale. Typing accepts dd/MM/yyyy or ISO yyyy-mm-dd, and
// the calendar button opens the platform picker; the value the parent holds stays the ISO day.
export function DateField({ value, onChange, className, onBlur, ...props }: DateFieldProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const display = draft ?? formatIsoDate(value);

  function type(next: string) {
    setDraft(next);
    const iso = parseDateInput(next);
    if (iso !== null) onChange(iso);
  }

  function openPicker() {
    const input = picker.current;
    if (input === null) return;
    try {
      input.showPicker();
    } catch {
      input.focus();
    }
  }

  return (
    <span className="inline-flex items-center gap-1">
      <input
        {...props}
        type="text"
        autoComplete="off"
        spellCheck={false}
        placeholder="dd/mm/yyyy"
        value={display}
        onChange={(event) => type(event.target.value)}
        onBlur={(event) => {
          setDraft(null);
          onBlur?.(event);
        }}
        className={className}
      />
      <button
        type="button"
        aria-label="Open calendar"
        onClick={openPicker}
        className="inline-flex items-center p-1 text-slate-500 hover:text-slate-300"
      >
        <IconCalendar />
      </button>
      <input
        ref={picker}
        type="date"
        aria-hidden="true"
        tabIndex={-1}
        value={isIsoDay(value) ? value : ""}
        onChange={(event) => {
          setDraft(null);
          onChange(event.target.value);
        }}
        className="sr-only"
      />
    </span>
  );
}
