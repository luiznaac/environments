import type { SVGProps } from "react";

// 16px-grid line icons, 1.3px stroke, inheriting `currentColor` — starting with the calendar glyph
// the DateField control needs.

type IconProps = SVGProps<SVGSVGElement>;

export function IconCalendar(props: IconProps) {
  return (
    <svg width={16} height={16} viewBox="0 0 16 16" fill="none" aria-hidden="true" {...props}>
      <rect
        x={2.5}
        y={3.5}
        width={11}
        height={10}
        rx={1.5}
        stroke="currentColor"
        strokeWidth={1.3}
      />
      <path
        d="M2.5 6.5h11M5.5 2v3M10.5 2v3"
        stroke="currentColor"
        strokeWidth={1.3}
        strokeLinecap="round"
      />
    </svg>
  );
}
