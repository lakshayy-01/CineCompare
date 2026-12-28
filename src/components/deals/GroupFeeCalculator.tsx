import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Award,
  Check,
  Clock,
  Info,
  MapPin,
  Minus,
  Plus,
  TrendingUp,
  Users,
} from 'lucide-react';
import { useLocation } from '../../context/LocationContext';
import { useCompare } from '../../context/CompareContext';
import { activeAdapter } from '../../services/adapterFactory';
import { isAbortError } from '../../services/cinemaAdapter';
import type { CinemaShowtimeEntry, Movie, ShowtimePeriod } from '../../types/cinecompare';
import { toComparisonItem } from '../../utils/cinemaDiscovery';
import { getTodayIstDateKey } from '../../utils/dates';
import { formatDistanceKm, formatInr } from '../../utils/format';
import { computeGroupFeeComparison, type GroupFeeOption } from '../../utils/groupFeeCalculator';
import { getNowShowingInCity } from '../../utils/movieDiscovery';
import { MAX_TICKET_QUANTITY, MIN_TICKET_QUANTITY } from '../../utils/pricing';
import { AvailabilityBadge } from '../compare/AvailabilityBadge';
import { DataErrorState } from '../ui/DataErrorState';
import { SectionHeader } from '../ui/SectionHeader';
import { SkeletonComparisonRow } from '../ui/SkeletonCard';

const PERIODS: ShowtimePeriod[] = ['Morning', 'Matinee', 'Evening', 'Night'];

function OptionCard({
  option,
  variant,
  quantity,
  differenceGroupInr,
  isTie,
}: {
  option: GroupFeeOption;
  variant: 'cheapest' | 'expensive';
  quantity: number;
  differenceGroupInr: number;
  isTie: boolean;
}) {
  const { isSelected, toggleItem, openSummaryDrawer } = useCompare();
  const compareItem = toComparisonItem(option.entry);
  const pinned = isSelected(compareItem.key);
  const isCheapest = variant === 'cheapest';

  return (
    <article
      className={`flex h-full flex-col rounded-3xl border p-6 transition-colors ${
        isCheapest
          ? 'border-[#D4AF5F]/60 bg-gradient-to-br from-[#17203A] via-[#10172B] to-[#0B1020] shadow-[0_0_40px_-14px_rgba(212,175,95,0.38)]'
          : 'border-white/10 bg-[#0B1020]/90'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        {isCheapest ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-gold-gradient px-3 py-1 text-[10.5px] font-bold uppercase tracking-wider text-[#080A12]">
            <Award className="h-3 w-3" />
            Lowest Demo Total
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 rounded-full border border-white/15 bg-white/[0.04] px-3 py-1 text-[10.5px] font-semibold uppercase tracking-wider text-[#C6CDE0]">
            <TrendingUp className="h-3 w-3 text-[#F87171]" />
            Highest Demo Total
          </span>
        )}
        <span className="rounded-full border border-[#D4AF5F]/25 bg-[#D4AF5F]/[0.07] px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[#F0D59B]">
          DEMO DATA
        </span>
      </div>

      <div className="mt-4">
        <Link
          to={`/cinemas/${option.entry.cinema.id}`}
          className="font-display text-2xl font-semibold text-[#F5F6FA] transition hover:text-[#F0D59B]"
        >
          {option.entry.cinema.name}
        </Link>
        <p className="mt-1 inline-flex items-center gap-1.5 text-xs text-[#9AA4BC]">
          <MapPin className="h-3.5 w-3.5 shrink-0 text-[#D4AF5F]" />
          {option.entry.cinema.area}
          {formatDistanceKm(option.entry.cinema.distanceKm) ? (
            <>
              {' '}·{' '}
              <span className="tabular-nums">
                {formatDistanceKm(option.entry.cinema.distanceKm)}
              </span>
            </>
          ) : null}
        </p>
        <div className="mt-2.5 flex flex-wrap items-center gap-2 text-[11px] text-[#C6CDE0]">
          <span className="inline-flex items-center gap-1 tabular-nums font-medium text-[#F5F6FA]">
            <Clock className="h-3 w-3 text-[#D4AF5F]" />
            {option.entry.slot.time}
          </span>
          <span className="rounded-md border border-white/10 bg-white/[0.04] px-2 py-0.5">
            {option.entry.language}
          </span>
          <span className="rounded-md border border-[#D4AF5F]/25 bg-[#D4AF5F]/10 px-2 py-0.5 text-[#F0D59B]">
            {option.entry.slot.format}
          </span>
        </div>
      </div>

      {/* Price Breakdown */}
      <dl className="mt-5 space-y-2 rounded-2xl border border-white/[0.07] bg-[#070B16]/85 p-4 text-xs">
        <div className="flex justify-between text-[#9AA4BC]">
          <dt>Base ticket price (per ticket)</dt>
          <dd className="tabular-nums font-medium text-[#F5F6FA]">
            {formatInr(option.pricing.perTicket.basePriceInr)}
          </dd>
        </div>
        <div className="flex justify-between text-[#9AA4BC]">
          <dt>Convenience fee (demo, per ticket)</dt>
          <dd className="tabular-nums font-medium text-[#C6CDE0]">
            +{formatInr(option.pricing.perTicket.convenienceFeeInr)}
          </dd>
        </div>
        <div className="flex justify-between text-[#9AA4BC]">
          <dt>Demo tax ({option.pricing.perTicket.taxRatePercent}% on fee)</dt>
          <dd className="tabular-nums font-medium text-[#C6CDE0]">
            +{formatInr(option.pricing.perTicket.taxesInr)}
          </dd>
        </div>
        <div className="flex items-baseline justify-between border-t border-white/[0.08] pt-2.5">
          <dt className="font-semibold text-[#D2D8E6]">Final per-ticket total</dt>
          <dd className="tabular-nums text-base font-bold text-[#F5F6FA]">
            {formatInr(option.pricing.perTicket.finalPayableInr)}
          </dd>
        </div>
        <div className="border-t border-[#D4AF5F]/25 pt-3">
          <div className="flex items-baseline justify-between">
            <dt className="font-semibold text-[#F0D59B]">
              Group total ({quantity} {quantity === 1 ? 'ticket' : 'tickets'})
            </dt>
            <dd
              className={`tabular-nums font-display text-3xl font-semibold ${
                isCheapest ? 'text-gold-gradient' : 'text-[#E2E7F2]'
              }`}
            >
              {formatInr(option.pricing.finalPayableTotalInr)}
            </dd>
          </div>
          {quantity > 1 && (
            <p className="mt-1 tabular-nums text-[10.5px] text-[#8E98B2]">
              {formatInr(option.pricing.baseTotalInr)} base +{' '}
              {formatInr(option.pricing.convenienceFeeTotalInr)} fee +{' '}
              {formatInr(option.pricing.taxesTotalInr)} demo tax
            </p>
          )}
          {!isTie && differenceGroupInr > 0 && (
            <p
              className={`mt-1 text-right text-[11px] font-semibold ${
                isCheapest ? 'text-[#6EE7B7]' : 'text-[#FCA5A5]'
              }`}
            >
              {isCheapest
                ? `${formatInr(differenceGroupInr)} lower than highest`
                : `+${formatInr(differenceGroupInr)} higher than lowest`}
            </p>
          )}
        </div>
      </dl>

      <div className="mt-4 flex items-center justify-between gap-2 text-[10.5px] text-[#7D87A0]">
        <span>Demo Schedule</span>
        <AvailabilityBadge status={option.entry.slot.availability} compact />
      </div>

      <div className="mt-auto grid grid-cols-2 gap-2.5 pt-5">
        <button
          type="button"
          onClick={() => toggleItem(compareItem)}
          className={`inline-flex items-center justify-center gap-1.5 rounded-full border px-3 py-2.5 text-xs font-semibold transition ${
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
          className="bg-gold-gradient inline-flex items-center justify-center rounded-full px-4 py-2.5 text-xs font-semibold text-[#080A12]"
        >
          Inspect (Demo)
        </button>
      </div>
    </article>
  );
}

export function GroupFeeCalculator() {
  const { selectedCity, selectedLocality, displayLocationLabel, activeDistanceOrigin } =
    useLocation();
  const { ticketCount, setTicketCount } = useCompare();

  const [movies, setMovies] = useState<Movie[]>([]);
  const [showtimesByCinema, setShowtimesByCinema] = useState<
    Record<string, CinemaShowtimeEntry[]>
  >({});
  const [selectedMovieId, setSelectedMovieId] = useState<string>('');
  const [period, setPeriod] = useState<ShowtimePeriod>('Evening');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    Promise.all([
      activeAdapter.getMovies({ cityId: selectedCity.id, signal: controller.signal }),
      activeAdapter.getShowtimesByCity({
        cityId: selectedCity.id,
        dateKey: getTodayIstDateKey(),
        locality: selectedLocality,
        coordinates: activeDistanceOrigin.coordinates,
        originLabel: activeDistanceOrigin.originLabel,
        signal: controller.signal,
      }),
    ])
      .then(([allMovies, cityShowtimes]) => {
        if (controller.signal.aborted) return;
        const cityMovies = getNowShowingInCity(allMovies, selectedCity.id);
        setMovies(cityMovies);
        setShowtimesByCinema(cityShowtimes);
        setSelectedMovieId((prev) =>
          cityMovies.some((m) => m.id === prev) ? prev : (cityMovies[0]?.id ?? '')
        );
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || isAbortError(err)) return;
        setError(
          err instanceof Error ? err.message : 'Unable to load demo showtimes for calculator.'
        );
        setLoading(false);
      });

    return () => {
      controller.abort();
    };
  }, [
    selectedCity.id,
    selectedLocality,
    activeDistanceOrigin.coordinates,
    activeDistanceOrigin.originLabel,
    retryCount,
  ]);

  const comparison = useMemo(
    () =>
      computeGroupFeeComparison({
        showtimesByCinema,
        movieId: selectedMovieId,
        period,
        quantity: ticketCount,
      }),
    [showtimesByCinema, selectedMovieId, period, ticketCount]
  );

  const selectedMovie = movies.find((m) => m.id === selectedMovieId) ?? null;

  return (
    <section
      id="group-fee-calculator"
      className="relative border-t border-white/[0.06] bg-[#070B16]/75 py-20 lg:py-24"
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <SectionHeader
          eyebrow={`Group Fee Calculator · ${displayLocationLabel} (DEMO DATA)`}
          title="Compare True Group Totals"
          description="See how base prices, convenience fees, and 18% demo GST multiply across 1–10 tickets between the lowest and highest demo cinema options in your chosen time window."
        />

        {/* Controls Panel */}
        <div className="mt-8 grid gap-4 rounded-3xl border border-white/[0.08] bg-[#0B1020]/85 p-5 lg:grid-cols-12 lg:items-end">
          {/* Movie Selector */}
          <label className="flex flex-col gap-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#9AA4BC] lg:col-span-5">
            Demo Movie ({selectedCity.name})
            <select
              value={selectedMovieId}
              onChange={(e) => setSelectedMovieId(e.target.value)}
              disabled={movies.length === 0}
              className="rounded-xl border border-white/12 bg-[#0F1528] px-3.5 py-3 text-sm font-medium normal-case tracking-normal text-[#F5F6FA] focus:border-[#D4AF5F]/65 focus:outline-none disabled:opacity-50"
            >
              {movies.length === 0 ? (
                <option value="">No demo movies available</option>
              ) : (
                movies.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.title} ({m.primaryLanguage})
                  </option>
                ))
              )}
            </select>
          </label>

          {/* Time Window Selector */}
          <div className="flex flex-col gap-1.5 lg:col-span-4">
            <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#9AA4BC]">
              Time Window
            </span>
            <div
              className="grid grid-cols-2 gap-1.5 sm:grid-cols-4"
              role="group"
              aria-label="Showtime window"
            >
              {PERIODS.map((p) => {
                const active = period === p;
                return (
                  <button
                    key={p}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setPeriod(p)}
                    className={`rounded-xl border px-2.5 py-2.5 text-xs font-semibold transition ${
                      active
                        ? 'border-[#D4AF5F] bg-gold-gradient text-[#080A12]'
                        : 'border-white/10 bg-white/[0.03] text-[#B4BED4] hover:border-white/25 hover:text-white'
                    }`}
                  >
                    {p}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Ticket Quantity Selector (1-10) */}
          <div className="flex flex-col gap-1.5 lg:col-span-3">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#9AA4BC]">
              <Users className="h-3.5 w-3.5 text-[#D4AF5F]" />
              Tickets (1–10)
            </span>
            <div className="flex items-center justify-between rounded-xl border border-[#D4AF5F]/35 bg-[#0F1528] px-3 py-2">
              <button
                type="button"
                onClick={() => setTicketCount(ticketCount - 1)}
                disabled={ticketCount <= MIN_TICKET_QUANTITY}
                aria-label="Decrease ticket quantity"
                className="flex h-8 w-8 items-center justify-center rounded-full border border-white/15 text-[#F5F6FA] transition hover:border-[#D4AF5F] disabled:cursor-not-allowed disabled:opacity-35"
              >
                <Minus className="h-3.5 w-3.5" />
              </button>
              <span
                className="tabular-nums text-base font-bold text-[#F0D59B]"
                aria-live="polite"
              >
                {ticketCount} {ticketCount === 1 ? 'Ticket' : 'Tickets'}
              </span>
              <button
                type="button"
                onClick={() => setTicketCount(ticketCount + 1)}
                disabled={ticketCount >= MAX_TICKET_QUANTITY}
                aria-label="Increase ticket quantity"
                className="flex h-8 w-8 items-center justify-center rounded-full border border-white/15 text-[#F5F6FA] transition hover:border-[#D4AF5F] disabled:cursor-not-allowed disabled:opacity-35"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>

        {/* Honesty Banner */}
        <div className="mt-4 flex items-start gap-2.5 rounded-2xl border border-[#D4AF5F]/20 bg-[#D4AF5F]/[0.05] px-4 py-2.5 text-xs text-[#CFC6B0]">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#D4AF5F]" />
          <span>
            <strong className="text-[#F0D59B]">DEMO DATA:</strong> Values are calculated via{' '}
            <code>calculateGroupDemoPricing()</code> from illustrative sample schedules. No live
            prices, seat availability, coupons, cashback, bank offers, or bookings are implied.
          </span>
        </div>

        {/* Results */}
        <div className="mt-8">
          {loading ? (
            <div className="space-y-4">
              <SkeletonComparisonRow />
              <SkeletonComparisonRow />
            </div>
          ) : error ? (
            <DataErrorState
              title="Could not run group fee calculator"
              message={error}
              onRetry={() => setRetryCount((n) => n + 1)}
            />
          ) : comparison.status === 'empty' || !comparison.cheapest || !comparison.mostExpensive ? (
            <div className="rounded-3xl border border-dashed border-white/15 bg-[#0B1020]/55 px-6 py-14 text-center">
              <p className="font-display text-2xl font-semibold text-[#F5F6FA]">
                No demo schedules in this time window
              </p>
              <p className="mx-auto mt-2 max-w-md text-sm text-[#9AA4BC]">
                {selectedMovie ? (
                  <>
                    No <strong>{period}</strong> Demo Schedule entries were found for{' '}
                    <strong>{selectedMovie.title}</strong> in {selectedCity.name}. Try another time
                    window or movie above.
                  </>
                ) : (
                  <>
                    No demo movies are currently listed for {selectedCity.name}. Change your city to
                    compare sample totals.
                  </>
                )}
              </p>
            </div>
          ) : (
            <div className="space-y-6">
              {/* Difference Highlight Bar */}
              <div className="grid gap-4 rounded-2xl border border-[#D4AF5F]/25 bg-gradient-to-r from-[#111830] via-[#0B1122] to-[#0A0F1D] p-5 sm:grid-cols-3">
                <div>
                  <p className="text-[10.5px] font-semibold uppercase tracking-[0.16em] text-[#9AA4BC]">
                    Demo Options Compared
                  </p>
                  <p className="mt-1 tabular-nums font-display text-2xl font-semibold text-[#F5F6FA]">
                    {comparison.optionCount} {comparison.optionCount === 1 ? 'schedule' : 'schedules'}
                  </p>
                </div>
                <div>
                  <p className="text-[10.5px] font-semibold uppercase tracking-[0.16em] text-[#9AA4BC]">
                    Per-Ticket Price Spread
                  </p>
                  <p className="mt-1 tabular-nums font-display text-2xl font-semibold text-[#F0D59B]">
                    {comparison.isTie ? '₹0' : formatInr(comparison.differencePerTicketInr)}
                  </p>
                </div>
                <div>
                  <p className="text-[10.5px] font-semibold uppercase tracking-[0.16em] text-[#D4AF5F]">
                    Difference ({comparison.quantity}{' '}
                    {comparison.quantity === 1 ? 'Ticket' : 'Tickets'})
                  </p>
                  <p className="mt-1 tabular-nums font-display text-2xl font-semibold text-[#6EE7B7]">
                    {comparison.isTie ? 'Tie' : formatInr(comparison.differenceGroupInr)}
                  </p>
                </div>
              </div>

              {/* Cheapest vs Most Expensive Cards */}
              {comparison.isTie && comparison.optionCount === 1 ? (
                <div className="mx-auto max-w-xl">
                  <OptionCard
                    option={comparison.cheapest}
                    variant="cheapest"
                    quantity={comparison.quantity}
                    differenceGroupInr={0}
                    isTie
                  />
                </div>
              ) : (
                <div className="grid gap-6 lg:grid-cols-2">
                  <OptionCard
                    option={comparison.cheapest}
                    variant="cheapest"
                    quantity={comparison.quantity}
                    differenceGroupInr={comparison.differenceGroupInr}
                    isTie={comparison.isTie}
                  />
                  <OptionCard
                    option={comparison.mostExpensive}
                    variant="expensive"
                    quantity={comparison.quantity}
                    differenceGroupInr={comparison.differenceGroupInr}
                    isTie={comparison.isTie}
                  />
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
