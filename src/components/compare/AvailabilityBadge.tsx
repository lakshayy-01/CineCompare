import type { AvailabilityStatus } from '../../types/cinecompare';

const STATUS_STYLES: Record<
  AvailabilityStatus,
  { label: string; dot: string; bg: string; text: string; border: string }
> = {
  available: {
    label: 'Available',
    dot: 'bg-[#34D399]',
    bg: 'bg-[#34D399]/10',
    text: 'text-[#6EE7B7]',
    border: 'border-[#34D399]/25',
  },
  filling_fast: {
    label: 'Filling Fast',
    dot: 'bg-[#FBBF24]',
    bg: 'bg-[#FBBF24]/10',
    text: 'text-[#FCD34D]',
    border: 'border-[#FBBF24]/25',
  },
  limited: {
    label: 'Limited',
    dot: 'bg-[#F87171]',
    bg: 'bg-[#F87171]/10',
    text: 'text-[#FCA5A5]',
    border: 'border-[#F87171]/25',
  },
};

export function AvailabilityBadge({
  status,
  compact = false,
}: {
  status: AvailabilityStatus;
  compact?: boolean;
}) {
  const s = STATUS_STYLES[status];
  return (
    <span
      title="Demo Schedule Label (illustrative sample only — not live seat availability)"
      className={`inline-flex items-center gap-1.5 rounded-full border ${s.border} ${s.bg} ${s.text} ${
        compact ? 'px-2 py-0.5 text-[10px]' : 'px-2.5 py-1 text-[11px]'
      } font-medium whitespace-nowrap`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${s.dot}`} aria-hidden="true" />
      {s.label}
    </span>
  );
}
