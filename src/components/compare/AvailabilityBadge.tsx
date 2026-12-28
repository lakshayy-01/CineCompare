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
  sold_out: {
    label: 'Sold Out',
    dot: 'bg-[#94A3B8]',
    bg: 'bg-slate-500/15',
    text: 'text-slate-300',
    border: 'border-slate-400/25',
  },
  unknown: {
    label: 'Status Unavailable',
    dot: 'bg-[#64748B]',
    bg: 'bg-slate-500/10',
    text: 'text-[#9AA4BC]',
    border: 'border-white/15',
  },
};

export function AvailabilityBadge({
  status,
  compact = false,
  isDemo = true,
}: {
  status: AvailabilityStatus;
  compact?: boolean;
  isDemo?: boolean;
}) {
  const s = STATUS_STYLES[status] ?? STATUS_STYLES.unknown;
  return (
    <span
      title={
        isDemo
          ? 'Demo Schedule Label (illustrative sample only — not live seat availability)'
          : 'Provider schedule status (no live seat count is fabricated; verify on partner)'
      }
      className={`inline-flex items-center gap-1.5 rounded-full border ${s.border} ${s.bg} ${s.text} ${
        compact ? 'px-2 py-0.5 text-[10px]' : 'px-2.5 py-1 text-[11px]'
      } font-medium whitespace-nowrap`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${s.dot}`} aria-hidden="true" />
      {s.label}
    </span>
  );
}
