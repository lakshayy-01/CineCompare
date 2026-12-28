import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import {
  ArrowRight,
  BadgeCheck,
  Bookmark,
  CalendarClock,
  Film,
  MapPin,
  Ticket,
} from 'lucide-react';
import type { CinemaDiscoveryItem } from '../../types/cinecompare';
import { useWatchlist } from '../../context/WatchlistContext';
import { formatInr } from '../../utils/format';
import { SourceAttribution } from '../ui/SourceAttribution';

interface CinemaCardProps {
  item: CinemaDiscoveryItem;
  index?: number;
}

export function CinemaCard({ item, index = 0 }: CinemaCardProps) {
  const { isCinemaSaved, toggleCinema } = useWatchlist();
  const { cinema, cityName, displayAddress, matchingMovies, matchingShowtimeCount, lowestFinalPriceInr } =
    item;
  const saved = isCinemaSaved(cinema.id);
  const isDemo = cinema.sourceMeta?.isDemo ?? cinema.isDemo;
  const isStale = cinema.sourceMeta?.isStale === true;

  return (
    <motion.article
      initial={{ opacity: 0, y: 18 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, amount: 0.12 }}
      transition={{ duration: 0.48, delay: Math.min(index * 0.05, 0.25), ease: [0.22, 1, 0.36, 1] }}
      className={`card-surface-interactive flex h-full flex-col rounded-3xl p-6 ${
        cinema.isInSelectedLocality ? 'border-[#D4AF5F]/50' : ''
      }`}
    >
      {/* Header badges */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="rounded-full border border-[#D4AF5F]/30 bg-[#D4AF5F]/[0.08] px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-[#F0D59B]">
            {isDemo ? 'DEMO DATA' : cinema.sourceMeta?.providerName ?? 'PROVIDER DATA'}
          </span>
          {!isDemo && isStale && (
            <span className="rounded-full border border-amber-400/35 bg-amber-400/12 px-2.5 py-0.5 text-[10px] font-semibold text-[#FDE68A]">
              Stale data
            </span>
          )}
          {cinema.isInSelectedLocality && (
            <span className="rounded-full border border-emerald-400/30 bg-emerald-400/10 px-2.5 py-0.5 text-[10px] font-semibold text-[#6EE7B7]">
              In {cinema.area}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {cinema.isBrandVerified && cinema.brand && (
            <span className="inline-flex items-center gap-1 rounded-full border border-sky-400/30 bg-sky-400/10 px-2.5 py-0.5 text-[10px] font-medium text-sky-200">
              <BadgeCheck className="h-3 w-3" />
              {cinema.brand}
            </span>
          )}
          <button
            type="button"
            onClick={() => toggleCinema(cinema.id)}
            aria-pressed={saved}
            aria-label={saved ? `Remove ${cinema.name} from saved cinemas` : `Save ${cinema.name} on this device`}
            title={saved ? 'Saved on this device (click to remove)' : 'Save on this device'}
            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full border transition ${
              saved
                ? 'border-[#D4AF5F]/70 bg-[#D4AF5F]/18 text-[#F0D59B]'
                : 'border-white/10 bg-white/[0.03] text-[#8E98B2] hover:border-[#D4AF5F]/45 hover:text-[#F0D59B]'
            }`}
          >
            <Bookmark className={`h-3.5 w-3.5 ${saved ? 'fill-[#D4AF5F]' : ''}`} />
          </button>
        </div>
      </div>

      {/* Cinema Name & Address */}
      <div className="mt-4">
        <Link
          to={`/cinemas/${cinema.id}`}
          className="font-display text-2xl font-semibold leading-snug text-[#F5F6FA] transition hover:text-[#F0D59B]"
        >
          {cinema.name}
        </Link>

        <p className="mt-2 inline-flex items-start gap-1.5 text-xs leading-relaxed text-[#A4ADC2]">
          <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#D4AF5F]" />
          <span>
            {displayAddress} · <span className="text-[#D2D8E6]">{cinema.area}, {cityName}</span>
          </span>
        </p>

        {Number.isFinite(cinema.distanceKm) && (
          <p className="mt-1.5 text-xs text-[#8E98B2]">
            <span className="tabular-nums font-semibold text-[#F0D59B]">
              {cinema.distanceKm.toFixed(1)} km
            </span>
            {cinema.distanceOriginLabel ? ` from ${cinema.distanceOriginLabel}` : ''}
          </p>
        )}
      </div>

      {/* Available Demo Movies */}
      <div className="mt-5 rounded-2xl border border-white/[0.07] bg-[#080C18]/75 p-4">
        <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-[#9AA4BC]">
          <span className="inline-flex items-center gap-1.5">
            <Film className="h-3.5 w-3.5 text-[#D4AF5F]" />
            Available movies (demo)
          </span>
          <span className="inline-flex items-center gap-1 tabular-nums text-[#F0D59B]">
            <CalendarClock className="h-3.5 w-3.5" />
            {matchingShowtimeCount} {matchingShowtimeCount === 1 ? 'showtime' : 'showtimes'}
          </span>
        </div>

        {matchingMovies.length > 0 ? (
          <div className="mt-2.5 flex flex-wrap gap-1.5">
            {matchingMovies.slice(0, 4).map((movie) => (
              <Link
                key={movie.id}
                to={`/movies/${movie.slug}`}
                className="rounded-lg border border-white/[0.08] bg-white/[0.03] px-2.5 py-1 text-[11px] font-medium text-[#D2D8E6] transition hover:border-[#D4AF5F]/45 hover:text-[#F0D59B]"
              >
                {movie.title}
              </Link>
            ))}
            {matchingMovies.length > 4 && (
              <span className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-2 py-1 text-[11px] text-[#8E98B2]">
                +{matchingMovies.length - 4} more
              </span>
            )}
          </div>
        ) : (
          <p className="mt-2 text-xs text-[#7D87A0]">
            No matching demo showtimes for the active filters.
          </p>
        )}
      </div>

      {/* Price Preview Footer */}
      <div className="mt-auto flex items-end justify-between border-t border-white/[0.07] pt-5">
        <div>
          <p className="text-[10px] uppercase tracking-[0.14em] text-[#7D87A0]">
            {isDemo ? 'Avg. demo fee' : 'Avg. fee'}
          </p>
          <p className="tabular-nums text-sm font-semibold text-[#C8D0E3]">
            {cinema.avgConvenienceFeeInr !== null
              ? `+${formatInr(cinema.avgConvenienceFeeInr)} + tax`
              : 'Not provided'}
          </p>
        </div>
        <div className="text-right">
          <p className="text-[10px] uppercase tracking-[0.14em] text-[#7D87A0]">
            {isDemo ? 'Demo total from' : 'Total from'}
          </p>
          <p className="tabular-nums text-xl font-bold text-gold-gradient">
            {lowestFinalPriceInr !== null ? formatInr(lowestFinalPriceInr) : '—'}
          </p>
        </div>
      </div>

      {!isDemo && <SourceAttribution sourceMeta={cinema.sourceMeta} className="mt-3" />}

      {/* Actions */}
      <div className="mt-4 grid grid-cols-2 gap-2.5">
        <Link
          to={`/cinemas/${cinema.id}`}
          className="inline-flex items-center justify-center gap-1.5 rounded-full border border-white/12 bg-white/[0.04] px-3 py-2.5 text-xs font-semibold text-[#E8ECF5] transition hover:border-[#D4AF5F]/50 hover:text-[#F0D59B]"
        >
          <span>View Cinema</span>
          <ArrowRight className="h-3.5 w-3.5" />
        </Link>
        <Link
          to={`/cinemas/${cinema.id}#showtimes`}
          className="bg-gold-gradient inline-flex items-center justify-center gap-1.5 rounded-full px-3 py-2.5 text-xs font-semibold text-[#080A12] shadow-[0_8px_22px_-10px_rgba(212,175,95,0.65)] transition hover:-translate-y-0.5"
        >
          <Ticket className="h-3.5 w-3.5" />
          <span>View Showtimes</span>
        </Link>
      </div>
    </motion.article>
  );
}
