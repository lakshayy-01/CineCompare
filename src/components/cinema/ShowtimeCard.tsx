import { Calendar, Check, Clock, ExternalLink, Plus, Ticket } from 'lucide-react';
import type { CinemaShowtimeEntry } from '../../types/cinecompare';
import { toComparisonItem } from '../../utils/cinemaDiscovery';
import { useCompare } from '../../context/CompareContext';
import { formatInr } from '../../utils/format';
import { sanitizeHttpsUrl } from '../../utils/source';
import { MoviePoster } from '../movie/MoviePoster';
import { AvailabilityBadge } from '../compare/AvailabilityBadge';
import { SourceAttribution } from '../ui/SourceAttribution';

interface ShowtimeCardProps {
  entry: CinemaShowtimeEntry;
  highlightLowest?: boolean;
}

export function ShowtimeCard({ entry, highlightLowest = false }: ShowtimeCardProps) {
  const { isSelected, toggleItem, openSummaryDrawer } = useCompare();
  const compareItem = toComparisonItem(entry);
  const pinned = isSelected(compareItem.key);
  const { slot, movie, cinema } = entry;
  const isDemo = entry.sourceMeta?.isDemo ?? cinema.isDemo;
  const isStale = entry.sourceMeta?.isStale === true;
  const feeSourceNote = slot.pricingDetails?.feeSourceNote ?? null;
  const completeness =
    slot.pricingDetails?.completeness ??
    slot.pricingCompleteness ??
    (slot.finalPayableInr !== null ? 'full' : slot.basePriceInr !== null ? 'base_only' : 'none');
  const safeBookingUrl = !isDemo ? sanitizeHttpsUrl(slot.bookingUrl) : null;

  return (
    <article
      className={`flex flex-col justify-between gap-4 rounded-2xl border p-4 transition-colors ${
        highlightLowest
          ? 'border-[#D4AF5F]/55 bg-gradient-to-br from-[#161D33] to-[#0D1325] shadow-[0_0_30px_-14px_rgba(212,175,95,0.35)]'
          : 'border-white/[0.08] bg-[#0B1020]/85 hover:border-white/20'
      }`}
    >
      {/* Top Row: Poster + Core Metadata */}
      <div className="flex gap-3.5">
        <div className="h-24 w-16 shrink-0 overflow-hidden rounded-xl ring-1 ring-white/10">
          <MoviePoster movie={movie} compact />
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <h3 className="truncate font-display text-lg font-semibold text-[#F5F6FA]">
              {movie.title}
            </h3>
            {highlightLowest && (
              <span className="shrink-0 rounded-full bg-gold-gradient px-2 py-0.5 text-[9.5px] font-bold uppercase tracking-wider text-[#080A12]">
                {isDemo ? 'Lowest Demo Total' : 'Lowest Total'}
              </span>
            )}
          </div>

          <p className="mt-0.5 truncate text-xs text-[#9AA4BC]">{cinema.name}</p>

          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#C6CDE0]">
            <span className="inline-flex items-center gap-1">
              <Calendar className="h-3 w-3 text-[#D4AF5F]" />
              {entry.dateLabel}
            </span>
            <span className="inline-flex items-center gap-1 tabular-nums font-semibold text-[#F5F6FA]">
              <Clock className="h-3 w-3 text-[#D4AF5F]" />
              {slot.time}
            </span>
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <span className="rounded-md border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[10px] font-medium text-[#D2D8E6]">
              {entry.language}
            </span>
            <span className="rounded-md border border-[#D4AF5F]/25 bg-[#D4AF5F]/10 px-2 py-0.5 text-[10px] font-medium text-[#F0D59B]">
              {slot.format}
            </span>
            {slot.screenLabel && (
              <span className="rounded-md border border-white/[0.08] bg-white/[0.03] px-2 py-0.5 text-[10px] text-[#9AA4BC]">
                {slot.screenLabel}
              </span>
            )}
            {!isDemo && isStale && (
              <span className="rounded-md border border-amber-400/35 bg-amber-400/12 px-2 py-0.5 text-[10px] font-medium text-[#FDE68A]">
                Stale data
              </span>
            )}
            <AvailabilityBadge status={slot.availability} compact isDemo={isDemo} />
          </div>
        </div>
      </div>

      {/* Price Breakdown */}
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 rounded-xl border border-white/[0.06] bg-[#070B16]/85 p-3 text-xs sm:grid-cols-4 sm:items-end">
        <div>
          <dt className="text-[10px] text-[#7D87A0]">Base Price</dt>
          <dd className="tabular-nums font-medium text-[#E2E7F2]">
            {formatInr(slot.basePriceInr)}
          </dd>
        </div>
        <div>
          <dt className="text-[10px] text-[#7D87A0]">{isDemo ? 'Demo Fee' : 'Convenience Fee'}</dt>
          <dd className="tabular-nums font-medium text-[#C6CDE0]">
            {slot.convenienceFeeInr !== null
              ? `+${formatInr(slot.convenienceFeeInr)}`
              : 'Not provided'}
          </dd>
        </div>
        <div>
          <dt className="text-[10px] text-[#7D87A0]">{isDemo ? 'Demo Taxes' : 'Taxes'}</dt>
          <dd className="tabular-nums font-medium text-[#C6CDE0]">
            {slot.taxesInr !== null ? `+${formatInr(slot.taxesInr)}` : 'Not provided'}
          </dd>
        </div>
        <div className="sm:text-right">
          <dt className="text-[10px] font-semibold uppercase tracking-wider text-[#D4AF5F]">
            Final Payable
          </dt>
          <dd className="tabular-nums font-display text-xl font-semibold leading-tight text-gold-gradient">
            {formatInr(slot.finalPayableInr)}
          </dd>
        </div>
      </dl>

      {!isDemo && completeness !== 'full' && (
        <p className="text-[11px] text-[#9AA4BC]">
          {feeSourceNote ??
            (completeness === 'base_only'
              ? 'Convenience fee and taxes verified at booking partner.'
              : 'Pricing not provided by source.')}
        </p>
      )}
      {!isDemo && <SourceAttribution sourceMeta={entry.sourceMeta} />}

      {/* Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[10.5px] text-[#7D87A0]">
          {isDemo
            ? 'Illustrative demo pricing · Not live'
            : `${entry.sourceMeta?.providerName ?? slot.providerName ?? 'Provider data'}${
                completeness === 'base_only' ? ' · Base price only' : completeness === 'none' ? ' · Pricing unavailable' : ''
              }`}
        </span>
        <div className="flex items-center gap-2">
          {safeBookingUrl && (
            <a
              href={safeBookingUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded-full border border-white/12 bg-white/[0.04] px-3 py-2 text-xs font-medium text-[#D2D8E6] transition hover:border-[#D4AF5F]/45 hover:text-[#F0D59B]"
            >
              Partner
              <ExternalLink className="h-3 w-3" />
            </a>
          )}
          <button
            type="button"
            onClick={() => toggleItem(compareItem)}
            className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-2 text-xs font-semibold transition ${
              pinned
                ? 'border-[#D4AF5F] bg-[#D4AF5F]/18 text-[#F0D59B]'
                : 'border-white/12 bg-white/[0.04] text-[#D2D8E6] hover:border-[#D4AF5F]/45 hover:text-[#F0D59B]'
            }`}
          >
            {pinned ? <Check className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
            {pinned ? 'Added' : 'Compare'}
          </button>
          <button
            type="button"
            onClick={() => openSummaryDrawer(compareItem)}
            className="bg-gold-gradient inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-semibold text-[#080A12] shadow-[0_8px_22px_-10px_rgba(212,175,95,0.65)] transition"
          >
            <Ticket className="h-3.5 w-3.5" />
            {isDemo ? 'Select Showtime (Demo)' : 'Inspect Details'}
          </button>
        </div>
      </div>
    </article>
  );
}
