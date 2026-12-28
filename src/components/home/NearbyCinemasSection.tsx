import { Link } from 'react-router-dom';
import { ArrowRight, MapPin, Star, Ticket } from 'lucide-react';
import type { Cinema } from '../../types/cinecompare';
import { useLocation } from '../../context/LocationContext';
import { SectionHeader } from '../ui/SectionHeader';
import { RevealOnScroll } from '../ui/RevealOnScroll';
import { DetectedLocationBanner } from '../ui/DetectedLocationBanner';
import { formatDistanceKm, formatInr } from '../../utils/format';

export function NearbyCinemasSection({ cinemas }: { cinemas: Cinema[] }) {
  const { displayLocationLabel, activeDistanceOrigin, openLocationModal } = useLocation();

  return (
    <section
      id="nearby-cinemas"
      className="relative border-y border-white/[0.06] bg-[#080C18]/75 py-20 lg:py-24"
    >
      <div
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_60%_50%_at_80%_20%,rgba(212,175,95,0.08),transparent_65%)]"
        aria-hidden="true"
      />
      <div className="relative mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <DetectedLocationBanner className="mb-8" />
        <SectionHeader
          eyebrow={`Demo Venues · ${displayLocationLabel}`}
          title="Nearby Cinemas & Fee Tiers"
          description={`Illustrative multiplexes sorted by distance from ${activeDistanceOrigin.originLabel}, showing typical demo convenience fees upfront.`}
          action={
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={openLocationModal}
                className="rounded-full border border-white/12 bg-white/[0.04] px-4 py-2 text-xs font-semibold text-[#E2E7F2] transition hover:border-[#D4AF5F]/50 hover:text-[#F0D59B]"
              >
                Change location
              </button>
              <Link
                to="/cinemas"
                className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#F0D59B] transition hover:text-[#FAF0D7]"
              >
                All venues
                <ArrowRight className="h-4 w-4" />
              </Link>
            </div>
          }
        />

        <div className="mt-10 grid gap-5 md:grid-cols-2 lg:grid-cols-3">
          {cinemas.slice(0, 3).map((cinema, idx) => (
            <RevealOnScroll key={cinema.id} delay={idx * 0.08}>
              <div
                className={`card-surface-interactive flex h-full flex-col rounded-2xl p-6 ${
                  cinema.isInSelectedLocality ? 'border-[#D4AF5F]/45' : ''
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="inline-block rounded-full border border-[#D4AF5F]/30 bg-[#D4AF5F]/[0.08] px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-[#F0D59B]">
                        DEMO DATA
                      </span>
                      {cinema.isInSelectedLocality && (
                        <span className="inline-block rounded-full border border-emerald-400/30 bg-emerald-400/10 px-2.5 py-0.5 text-[10px] font-semibold text-[#6EE7B7]">
                          In {cinema.area}
                        </span>
                      )}
                    </div>
                    <Link
                      to={`/cinemas/${cinema.id}`}
                      className="mt-3 block font-display text-xl font-semibold text-[#F5F6FA] transition hover:text-[#F0D59B]"
                    >
                      {cinema.name}
                    </Link>
                    <p className="mt-1 inline-flex items-center gap-1.5 text-xs text-[#9AA4BC]">
                      <MapPin className="h-3.5 w-3.5 shrink-0 text-[#D4AF5F]" />
                      <span>
                        {cinema.area}
                        {formatDistanceKm(cinema.distanceKm) ? (
                          <>
                            {' '}·{' '}
                            <span className="tabular-nums font-medium text-[#D2D8E6]">
                              {formatDistanceKm(cinema.distanceKm)}
                            </span>
                          </>
                        ) : null}
                      </span>
                    </p>
                    {cinema.distanceOriginLabel && (
                      <p className="mt-0.5 text-[10.5px] text-[#7D87A0]">
                        From {cinema.distanceOriginLabel}
                      </p>
                    )}
                  </div>
                  {cinema.rating !== null && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-[#D4AF5F]/12 px-2.5 py-1 text-xs font-semibold text-[#F0D59B]">
                      <Star className="h-3 w-3 fill-[#D4AF5F] text-[#D4AF5F]" />
                      <span className="tabular-nums">{cinema.rating.toFixed(1)}</span>
                    </span>
                  )}
                </div>

                <div className="mt-4 flex flex-wrap gap-1.5">
                  {cinema.formats.map((fmt) => (
                    <span
                      key={fmt}
                      className="rounded-md border border-white/[0.09] bg-white/[0.03] px-2.5 py-1 text-[11px] font-medium text-[#D2D8E6]"
                    >
                      {fmt}
                    </span>
                  ))}
                </div>

                <p className="mt-4 text-xs text-[#8E98B2]">{cinema.baseFeeNote}</p>

                <div className="mt-auto flex items-end justify-between border-t border-white/[0.07] pt-5">
                  <div>
                    <p className="text-[10px] uppercase tracking-[0.14em] text-[#7D87A0]">
                      Avg. demo fee
                    </p>
                    <p className="tabular-nums text-sm font-semibold text-[#C8D0E3]">
                      {cinema.avgConvenienceFeeInr !== null
                        ? `+${formatInr(cinema.avgConvenienceFeeInr)} + tax`
                        : 'Not provided'}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-[10px] uppercase tracking-[0.14em] text-[#7D87A0]">
                      Demo total from
                    </p>
                    <p className="tabular-nums text-xl font-bold text-gold-gradient">
                      {cinema.startingTotalInr !== null ? formatInr(cinema.startingTotalInr) : '—'}
                    </p>
                  </div>
                </div>

                <div className="mt-4 grid grid-cols-2 gap-2">
                  <Link
                    to={`/cinemas/${cinema.id}`}
                    className="inline-flex items-center justify-center rounded-full border border-white/10 bg-white/[0.035] py-2.5 text-xs font-semibold text-[#E8ECF5] transition hover:border-[#D4AF5F]/50 hover:text-[#F0D59B]"
                  >
                    View Cinema
                  </Link>
                  <Link
                    to={`/cinemas/${cinema.id}#showtimes`}
                    className="inline-flex items-center justify-center gap-1.5 rounded-full border border-[#D4AF5F]/40 bg-[#D4AF5F]/10 py-2.5 text-xs font-semibold text-[#F0D59B] transition hover:bg-gold-gradient hover:text-[#080A12]"
                  >
                    <Ticket className="h-3.5 w-3.5" />
                    Showtimes
                  </Link>
                </div>
              </div>
            </RevealOnScroll>
          ))}
        </div>
      </div>
    </section>
  );
}
