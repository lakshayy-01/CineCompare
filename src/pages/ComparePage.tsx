import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertCircle,
  Award,
  Check,
  Film,
  Info,
  LayoutGrid,
  Link2,
  MapPin,
  Minus,
  Plus,
  Scale,
  Table2,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { PageTransition } from '../components/layout/PageTransition';
import { AvailabilityBadge } from '../components/compare/AvailabilityBadge';
import { DetectedLocationBanner } from '../components/ui/DetectedLocationBanner';
import { SourceAttribution } from '../components/ui/SourceAttribution';
import { useCompare } from '../context/CompareContext';
import { useLocation } from '../context/LocationContext';
import { activeAdapter } from '../services/adapterFactory';
import { isAbortError } from '../services/cinemaAdapter';
import {
  encodeCompareShareQuery,
  hydrateSharedComparisonItems,
  parseCompareShareParams,
} from '../utils/compareShare';
import { formatDistanceKm, formatInr } from '../utils/format';
import {
  resolveSlotPricing,
  MAX_TICKET_QUANTITY,
  MIN_TICKET_QUANTITY,
} from '../utils/pricing';
import { resolveIsDemo } from '../utils/source';

type CompareViewMode = 'cards' | 'matrix';

export function ComparePage() {
  const {
    items,
    ticketCount,
    setTicketCount,
    droppedPersistedCount,
    clearDroppedNotice,
    replaceItems,
    removeItem,
    clearAll,
    openSummaryDrawer,
  } = useCompare();
  const { displayLocationLabel, openLocationModal } = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();

  const [viewMode, setViewMode] = useState<CompareViewMode>('cards');
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'error'>('idle');
  const [hydratingShare, setHydratingShare] = useState(false);
  const [shareNotice, setShareNotice] = useState<string | null>(null);

  // Hydrate shared comparison URL (?items=...&qty=...) safely on mount/change
  const shareSearchString = searchParams.toString();
  useEffect(() => {
    const parsed = parseCompareShareParams(shareSearchString);
    if (!parsed.hasShareParams) return;

    const controller = new AbortController();
    const run = async () => {
      if (parsed.refs.length === 0) {
        setTicketCount(parsed.ticketCount);
        if (parsed.skippedCount > 0) {
          setShareNotice(
            `${parsed.skippedCount} shared comparison ${parsed.skippedCount === 1 ? 'link entry was' : 'link entries were'} invalid or outdated and safely skipped.`
          );
        }
        setSearchParams(new URLSearchParams(), { replace: true });
        return;
      }

      setHydratingShare(true);
      try {
        const { items: hydrated, skippedCount } = await hydrateSharedComparisonItems(
          parsed.refs,
          activeAdapter,
          { signal: controller.signal }
        );
        if (controller.signal.aborted) return;

        const totalSkipped = parsed.skippedCount + skippedCount;
        if (hydrated.length > 0) {
          replaceItems(hydrated, parsed.ticketCount);
          if (totalSkipped > 0) {
            setShareNotice(
              `Loaded ${hydrated.length} demo ${hydrated.length === 1 ? 'showtime' : 'showtimes'}. Skipped ${totalSkipped} invalid or outdated ${totalSkipped === 1 ? 'entry' : 'entries'}.`
            );
          } else {
            setShareNotice(
              `Loaded ${hydrated.length} shared demo ${hydrated.length === 1 ? 'showtime' : 'showtimes'} (${parsed.ticketCount} ${parsed.ticketCount === 1 ? 'ticket' : 'tickets'}).`
            );
          }
        } else {
          setTicketCount(parsed.ticketCount);
          setShareNotice(
            'The shared comparison link contained invalid or outdated demo showtimes, so your current list was kept unchanged.'
          );
        }
        setHydratingShare(false);
        // Clean URL query after hydration so manual edits don't get overwritten on reload
        setSearchParams(new URLSearchParams(), { replace: true });
      } catch (err) {
        if (controller.signal.aborted || isAbortError(err)) return;
        setHydratingShare(false);
        setShareNotice(
          'Could not load the shared comparison link. Your current list was kept unchanged.'
        );
        setSearchParams(new URLSearchParams(), { replace: true });
      }
    };

    run();
    return () => {
      controller.abort();
    };
  }, [shareSearchString, replaceItems, setTicketCount, setSearchParams]);

  const enrichedItems = useMemo(
    () =>
      items.map((item) => {
        const itemIsDemo = resolveIsDemo(item);
        return {
          item,
          itemIsDemo,
          pricing: resolveSlotPricing(item.slot, ticketCount, itemIsDemo),
        };
      }),
    [items, ticketCount]
  );

  const hasDemoItems = enrichedItems.some((e) => e.itemIsDemo);
  const hasProviderItems = enrichedItems.some((e) => !e.itemIsDemo);
  const compareModeLabel =
    hasProviderItems && hasDemoItems
      ? 'MIXED SOURCES'
      : hasProviderItems
        ? 'PROVIDER DATA'
        : 'DEMO DATA';

  const stats = useMemo(() => {
    if (enrichedItems.length === 0) return null;
    const perTickets = enrichedItems
      .map((e) => e.pricing.perTicket.finalPayableInr)
      .filter((v): v is number => v !== null);
    const groupTotals = enrichedItems
      .map((e) => e.pricing.finalPayableTotalInr)
      .filter((v): v is number => v !== null);
    const distances = enrichedItems
      .map((e) => e.item.distanceKm)
      .filter((d): d is number => typeof d === 'number' && Number.isFinite(d) && d >= 0);
    const minDistance = distances.length > 0 ? Math.min(...distances) : null;
    if (perTickets.length === 0 || groupTotals.length === 0) {
      return {
        minPerTicket: null as number | null,
        maxPerTicket: null as number | null,
        minGroupTotal: null as number | null,
        maxGroupTotal: null as number | null,
        maxGroupSavings: null as number | null,
        minDistance,
      };
    }
    const minPerTicket = Math.min(...perTickets);
    const maxPerTicket = Math.max(...perTickets);
    const minGroupTotal = Math.min(...groupTotals);
    const maxGroupTotal = Math.max(...groupTotals);
    return {
      minPerTicket,
      maxPerTicket,
      minGroupTotal,
      maxGroupTotal,
      maxGroupSavings: Math.max(0, maxGroupTotal - minGroupTotal),
      minDistance,
    };
  }, [enrichedItems]);

  const handleCopyShareLink = async () => {
    const query = encodeCompareShareQuery(items, ticketCount);
    const shareUrl = `${window.location.origin}/compare${query}`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopyState('copied');
      window.setTimeout(() => setCopyState('idle'), 2400);
    } catch {
      setCopyState('error');
      setShareNotice(`Clipboard unavailable — copy this share link manually: ${shareUrl}`);
      window.setTimeout(() => setCopyState('idle'), 2400);
    }
  };

  return (
    <PageTransition>
      <div className="mx-auto max-w-7xl px-4 pb-20 pt-28 sm:px-6 lg:px-8 lg:pt-32">
        <DetectedLocationBanner className="mb-6" />

        {/* Header */}
        <div className="flex flex-col justify-between gap-4 border-b border-white/[0.07] pb-8 lg:flex-row lg:items-end">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.22em] text-[#D4AF5F]">
              Side-by-Side Matrix · {compareModeLabel}
            </p>
            <h1 className="mt-2 font-display text-4xl font-semibold tracking-tight text-[#F5F6FA] sm:text-5xl">
              Compare Tickets
            </h1>
            <p className="mt-2 max-w-xl text-sm text-[#9AA4BC]">
              {hasProviderItems && !hasDemoItems
                ? 'Weigh up to 4 showtimes using provider-supplied pricing, fees, and distance with no demo GST applied. Saved locally on this device. Active location: '
                : hasProviderItems && hasDemoItems
                  ? 'Weigh up to 4 showtimes from mixed sources — demo items use illustrative 18% demo GST while provider items display exact supplied pricing only. Saved locally on this device. Active location: '
                  : 'Weigh up to 4 illustrative showtimes by per-ticket and group totals, fees, demo taxes, and distance. Saved locally on this device. Active preview: '}
              <button
                type="button"
                onClick={openLocationModal}
                className="font-medium text-[#F0D59B] underline decoration-[#D4AF5F]/50 underline-offset-2 hover:text-[#FAF0D7]"
              >
                {displayLocationLabel}
              </button>
              .
            </p>
          </div>

          {/* Controls: Ticket Quantity + View Toggle + Share + Clear */}
          <div className="flex flex-wrap items-center gap-2.5">
            {/* Group Ticket Quantity (1-10) */}
            <div
              className="inline-flex items-center gap-2 rounded-full border border-[#D4AF5F]/35 bg-[#0C1224] px-3 py-1.5"
              role="group"
              aria-label="Ticket quantity"
            >
              <Users className="h-3.5 w-3.5 text-[#D4AF5F]" />
              <span className="text-[11px] font-medium text-[#9AA4BC]">Tickets</span>
              <button
                type="button"
                onClick={() => setTicketCount(ticketCount - 1)}
                disabled={ticketCount <= MIN_TICKET_QUANTITY}
                aria-label="Decrease ticket quantity"
                className="flex h-6 w-6 items-center justify-center rounded-full border border-white/12 text-[#F5F6FA] transition hover:border-[#D4AF5F]/55 disabled:cursor-not-allowed disabled:opacity-35"
              >
                <Minus className="h-3 w-3" />
              </button>
              <span
                className="tabular-nums min-w-[1.5rem] text-center text-sm font-bold text-[#F0D59B]"
                aria-live="polite"
              >
                {ticketCount}
              </span>
              <button
                type="button"
                onClick={() => setTicketCount(ticketCount + 1)}
                disabled={ticketCount >= MAX_TICKET_QUANTITY}
                aria-label="Increase ticket quantity"
                className="flex h-6 w-6 items-center justify-center rounded-full border border-white/12 text-[#F5F6FA] transition hover:border-[#D4AF5F]/55 disabled:cursor-not-allowed disabled:opacity-35"
              >
                <Plus className="h-3 w-3" />
              </button>
            </div>

            {items.length > 0 && (
              <>
                <div className="inline-flex rounded-full border border-white/10 bg-white/[0.03] p-1">
                  <button
                    type="button"
                    onClick={() => setViewMode('cards')}
                    aria-pressed={viewMode === 'cards'}
                    className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition ${
                      viewMode === 'cards' ? 'bg-[#D4AF5F]/20 text-[#F0D59B]' : 'text-[#8E98B2]'
                    }`}
                  >
                    <LayoutGrid className="h-3.5 w-3.5" />
                    Cards
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('matrix')}
                    aria-pressed={viewMode === 'matrix'}
                    className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition ${
                      viewMode === 'matrix' ? 'bg-[#D4AF5F]/20 text-[#F0D59B]' : 'text-[#8E98B2]'
                    }`}
                  >
                    <Table2 className="h-3.5 w-3.5" />
                    Matrix
                  </button>
                </div>

                <button
                  type="button"
                  onClick={handleCopyShareLink}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#D4AF5F]/40 bg-[#D4AF5F]/10 px-4 py-2 text-xs font-semibold text-[#F0D59B] transition hover:bg-[#D4AF5F]/20"
                >
                  {copyState === 'copied' ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-[#34D399]" />
                      Copied Link
                    </>
                  ) : (
                    <>
                      <Link2 className="h-3.5 w-3.5" />
                      {copyState === 'error' ? 'Link Ready' : 'Share Link'}
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={clearAll}
                  className="inline-flex items-center gap-1.5 rounded-full border border-white/12 bg-white/[0.04] px-4 py-2 text-xs font-medium text-[#C6CDE0] transition hover:border-red-400/40 hover:text-red-300"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Clear all
                </button>
              </>
            )}
          </div>
        </div>

        {/* Notices */}
        <div className="mt-5 space-y-3">
          {droppedPersistedCount > 0 && (
            <div className="flex items-start justify-between gap-3 rounded-2xl border border-amber-400/30 bg-amber-400/[0.07] px-4 py-3 text-xs text-[#F5E6C3]">
              <div className="flex items-start gap-2.5">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#FBBF24]" />
                <span>
                  {droppedPersistedCount} outdated or invalid saved comparison{' '}
                  {droppedPersistedCount === 1 ? 'entry was' : 'entries were'} safely skipped when
                  restoring your list.
                </span>
              </div>
              <button
                type="button"
                onClick={clearDroppedNotice}
                aria-label="Dismiss notice"
                className="rounded-full p-1 hover:bg-white/10"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {shareNotice && (
            <div className="flex items-start justify-between gap-3 rounded-2xl border border-sky-400/30 bg-sky-400/[0.07] px-4 py-3 text-xs text-sky-100">
              <div className="flex items-start gap-2.5">
                <Info className="mt-0.5 h-4 w-4 shrink-0 text-sky-300" />
                <span className="break-all">{shareNotice}</span>
              </div>
              <button
                type="button"
                onClick={() => setShareNotice(null)}
                aria-label="Dismiss share notice"
                className="rounded-full p-1 hover:bg-white/10"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          <div className="flex items-start gap-2.5 rounded-2xl border border-[#D4AF5F]/20 bg-[#D4AF5F]/[0.05] px-4 py-2.5 text-xs text-[#CFC6B0]">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#D4AF5F]" />
            <span>
              {hasProviderItems && !hasDemoItems ? (
                <>
                  <strong className="text-[#F0D59B]">PROVIDER DATA:</strong> Prices, fees, taxes,
                  and schedule status come from configured provider feeds with no demo GST applied.
                  Missing pricing remains &ldquo;Not provided&rdquo;. No booking or payment occurs
                  on CineCompare.
                </>
              ) : hasProviderItems && hasDemoItems ? (
                <>
                  <strong className="text-[#F0D59B]">MIXED SOURCES:</strong> Demo entries apply
                  illustrative 18% demo GST on fees and carry{' '}
                  <strong>Demo Schedule Labels</strong>. Provider entries display only exact
                  supplied values with no demo GST applied.
                </>
              ) : (
                <>
                  <strong className="text-[#F0D59B]">DEMO DATA:</strong> All prices, fees, 18% demo
                  GST on fees, and <strong>Demo Schedule Labels</strong> are illustrative samples —
                  not live seat availability, bookings, payments, or cinema partnerships.
                </>
              )}
            </span>
          </div>
        </div>

        {/* Loading state while hydrating shared URL */}
        {hydratingShare ? (
          <div className="mt-10 flex items-center justify-center rounded-3xl border border-white/10 bg-[#0B1020]/60 py-20 text-sm text-[#A4ADC2]">
            <span className="mr-3 h-4 w-4 rounded-full border-2 border-[#D4AF5F]/30 border-t-[#D4AF5F] motion-safe:animate-spin" />
            Loading shared demo comparison...
          </div>
        ) : enrichedItems.length === 0 ? (
          <div className="mt-12 flex flex-col items-center rounded-3xl border border-dashed border-white/15 bg-[#0B1020]/50 px-6 py-20 text-center">
            <span className="flex h-14 w-14 items-center justify-center rounded-2xl border border-[#D4AF5F]/30 bg-[#D4AF5F]/10 text-[#F0D59B]">
              <Scale className="h-6 w-6" />
            </span>
            <h2 className="mt-5 font-display text-2xl font-semibold text-[#F5F6FA]">
              Your compare matrix is empty
            </h2>
            <p className="mt-2 max-w-md text-sm text-[#9AA4BC]">
              Select any movie or cinema and click{' '}
              <strong className="text-[#F0D59B]">Compare</strong> on up to 4 demo showtimes to
              inspect per-ticket and group totals side-by-side.
            </p>
            <div className="mt-7 flex flex-wrap justify-center gap-3">
              <Link
                to="/movies/kaveri-gold"
                className="bg-gold-gradient rounded-full px-6 py-3 text-sm font-semibold text-[#080A12]"
              >
                Compare Kaveri Gold (Demo)
              </Link>
              <Link
                to="/cinemas"
                className="rounded-full border border-white/12 bg-white/[0.04] px-6 py-3 text-sm font-semibold text-[#F5F6FA] hover:border-[#D4AF5F]/45"
              >
                Browse Demo Cinemas
              </Link>
            </div>
          </div>
        ) : (
          <>
            {/* Group Summary Banner */}
            {stats && enrichedItems.length >= 2 && stats.minGroupTotal !== null && (
              <div className="mt-8 grid gap-4 rounded-2xl border border-[#D4AF5F]/25 bg-gradient-to-r from-[#111830] via-[#0B1122] to-[#0A0F1D] p-5 sm:grid-cols-3">
                <div>
                  <p className="text-[10.5px] font-semibold uppercase tracking-[0.16em] text-[#9AA4BC]">
                    Lowest Per-Ticket
                  </p>
                  <p className="mt-1 tabular-nums font-display text-2xl font-semibold text-[#F5F6FA]">
                    {formatInr(stats.minPerTicket)}
                  </p>
                </div>
                <div>
                  <p className="text-[10.5px] font-semibold uppercase tracking-[0.16em] text-[#D4AF5F]">
                    Lowest Total ({ticketCount} {ticketCount === 1 ? 'Ticket' : 'Tickets'})
                  </p>
                  <p className="mt-1 tabular-nums font-display text-2xl font-semibold text-gold-gradient">
                    {formatInr(stats.minGroupTotal)}
                  </p>
                </div>
                <div>
                  <p className="text-[10.5px] font-semibold uppercase tracking-[0.16em] text-[#9AA4BC]">
                    Max Savings ({ticketCount} {ticketCount === 1 ? 'Ticket' : 'Tickets'})
                  </p>
                  <p className="mt-1 tabular-nums font-display text-2xl font-semibold text-[#6EE7B7]">
                    {stats.maxGroupSavings !== null && stats.maxGroupSavings > 0
                      ? `Save ${formatInr(stats.maxGroupSavings)}`
                      : 'Tie'}
                  </p>
                </div>
              </div>
            )}

            {viewMode === 'cards' ? (
              <div className="mt-8 grid gap-6 md:grid-cols-2 xl:grid-cols-4">
                <AnimatePresence mode="popLayout">
                  {enrichedItems.map(({ item, itemIsDemo, pricing }) => {
                    const isCheapest =
                      stats !== null &&
                      stats.minGroupTotal !== null &&
                      pricing.finalPayableTotalInr !== null &&
                      pricing.finalPayableTotalInr === stats.minGroupTotal;
                    const isNearest =
                      stats !== null &&
                      stats.minDistance !== null &&
                      Number.isFinite(item.distanceKm) &&
                      item.distanceKm === stats.minDistance;
                    const distanceLabel = formatDistanceKm(item.distanceKm);
                    const groupDiff =
                      stats !== null &&
                      stats.minGroupTotal !== null &&
                      pricing.finalPayableTotalInr !== null
                        ? pricing.finalPayableTotalInr - stats.minGroupTotal
                        : null;

                    return (
                      <motion.article
                        layout
                        key={item.key}
                        initial={{ opacity: 0, scale: 0.96, y: 12 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.94 }}
                        transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
                        className={`relative flex flex-col rounded-3xl border p-5 ${
                          isCheapest
                            ? 'border-[#D4AF5F]/60 bg-gradient-to-b from-[#171F36] to-[#0D1325] shadow-[0_0_40px_-14px_rgba(212,175,95,0.4)]'
                            : 'card-surface'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => removeItem(item.key)}
                          aria-label={`Remove ${item.cinemaName}`}
                          className="absolute right-4 top-4 flex h-8 w-8 items-center justify-center rounded-full border border-white/10 bg-[#070B16]/70 text-[#9AA4BC] hover:border-white/25 hover:text-white"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>

                        <div className="flex flex-wrap gap-1.5 pr-10">
                          {isCheapest && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-gold-gradient px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[#080A12]">
                              <Award className="h-3 w-3" />
                              Lowest Demo Total
                            </span>
                          )}
                          {isNearest && (
                            <span className="rounded-full border border-sky-400/30 bg-sky-400/12 px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-sky-300">
                              Closest
                            </span>
                          )}
                        </div>

                        <div className="mt-4 flex items-center gap-3">
                          {item.moviePosterUrl ? (
                            <img
                              src={item.moviePosterUrl}
                              alt={item.movieTitle}
                              className="h-16 w-11 shrink-0 rounded-lg object-cover ring-1 ring-white/10"
                            />
                          ) : (
                            <div className="flex h-16 w-11 shrink-0 items-center justify-center rounded-lg border border-[#D4AF5F]/25 bg-gradient-to-br from-[#19213A] to-[#090D1A] ring-1 ring-white/10">
                              <Film className="h-4 w-4 text-[#D4AF5F]" />
                            </div>
                          )}
                          <div className="min-w-0">
                            <Link
                              to={`/movies/${item.movieSlug}`}
                              className="block truncate font-display text-lg font-semibold text-[#F5F6FA] transition hover:text-[#F0D59B]"
                            >
                              {item.movieTitle}
                            </Link>
                            <p className="truncate text-xs text-[#9AA4BC]">
                              {item.language} · {item.slot.format}
                            </p>
                          </div>
                        </div>

                        <div className="mt-5 border-t border-white/[0.07] pt-4">
                          <Link
                            to={`/cinemas/${item.cinemaId}`}
                            className="text-base font-semibold text-[#F5F6FA] transition hover:text-[#F0D59B]"
                          >
                            {item.cinemaName}
                          </Link>
                          <p className="mt-1 inline-flex items-center gap-1.5 text-xs text-[#9AA4BC]">
                            <MapPin className="h-3.5 w-3.5 text-[#D4AF5F]" />
                            {item.cinemaArea}
                            {distanceLabel ? (
                              <>
                                {' '}· <span className="tabular-nums">{distanceLabel}</span>
                              </>
                            ) : null}
                          </p>
                          <p className="mt-2 tabular-nums text-xs font-medium text-[#D2D8E6]">
                            {item.slot.time} · {item.slot.screenLabel ?? item.slot.seatTier}
                          </p>
                        </div>

                        {/* Per-ticket Breakdown */}
                        <div className="mt-5 space-y-1.5 rounded-2xl border border-white/[0.07] bg-[#080C18]/80 p-4 text-xs">
                          <p className="mb-2 text-[10px] font-semibold uppercase tracking-[0.14em] text-[#8E98B2]">
                            {itemIsDemo ? 'Per Ticket (Demo)' : 'Per Ticket'}
                          </p>
                          <div className="flex justify-between text-[#9AA4BC]">
                            <span>Base Ticket</span>
                            <span className="tabular-nums text-[#F5F6FA]">
                              {formatInr(pricing.perTicket.basePriceInr)}
                            </span>
                          </div>
                          <div className="flex justify-between text-[#9AA4BC]">
                            <span>Convenience Fee</span>
                            <span className="tabular-nums text-[#F5F6FA]">
                              {pricing.perTicket.convenienceFeeInr !== null
                                ? `+${formatInr(pricing.perTicket.convenienceFeeInr)}`
                                : 'Not provided'}
                            </span>
                          </div>
                          <div className="flex justify-between text-[#9AA4BC]">
                            <span>
                              {itemIsDemo && pricing.perTicket.taxRatePercent !== null
                                ? `Demo Tax (${pricing.perTicket.taxRatePercent}% on fee)`
                                : 'Taxes'}
                            </span>
                            <span className="tabular-nums text-[#F5F6FA]">
                              {pricing.perTicket.taxesInr !== null
                                ? `+${formatInr(pricing.perTicket.taxesInr)}`
                                : 'Not provided'}
                            </span>
                          </div>
                          <div className="flex items-baseline justify-between border-t border-white/[0.08] pt-2.5">
                            <span className="font-medium text-[#D2D8E6]">Per-Ticket Final</span>
                            <span className="tabular-nums text-base font-bold text-[#F5F6FA]">
                              {formatInr(pricing.perTicket.finalPayableInr)}
                            </span>
                          </div>

                          {/* Group Total Section */}
                          <div className="mt-3 border-t border-[#D4AF5F]/25 pt-3">
                            <p className="mb-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-[#D4AF5F]">
                              Group Total ({ticketCount} {ticketCount === 1 ? 'Ticket' : 'Tickets'})
                            </p>
                            {ticketCount > 1 && pricing.finalPayableTotalInr !== null && (
                              <p className="tabular-nums text-[10.5px] text-[#8E98B2]">
                                {formatInr(pricing.baseTotalInr)} base +{' '}
                                {formatInr(pricing.convenienceFeeTotalInr)} fee +{' '}
                                {formatInr(pricing.taxesTotalInr)} tax
                              </p>
                            )}
                            <div className="mt-1 flex items-baseline justify-between">
                              <span className="font-semibold text-[#F5F6FA]">Final Payable</span>
                              <span className="tabular-nums font-display text-2xl font-semibold text-gold-gradient">
                                {formatInr(pricing.finalPayableTotalInr)}
                              </span>
                            </div>
                            <p className="pt-1 text-right text-[10.5px] text-[#8E98B2]">
                              {groupDiff === null
                                ? (pricing.perTicket.feeSourceNote ?? 'Full pricing unavailable')
                                : groupDiff === 0
                                  ? itemIsDemo
                                    ? 'Lowest demo total in your list'
                                    : 'Lowest total in your list'
                                  : `+${formatInr(groupDiff)} vs lowest ${itemIsDemo ? 'demo ' : ''}option`}
                            </p>
                          </div>
                        </div>

                        {/* Proportion Bar */}
                        <div className="mt-4">
                          <div className="h-1.5 overflow-hidden rounded-full bg-white/[0.08]">
                            <div
                              className="h-full bg-gold-gradient"
                              style={{
                                width: `${
                                  stats &&
                                  stats.maxGroupTotal !== null &&
                                  stats.maxGroupTotal > 0 &&
                                  pricing.finalPayableTotalInr !== null
                                    ? (pricing.finalPayableTotalInr / stats.maxGroupTotal) * 100
                                    : 0
                                }%`,
                              }}
                            />
                          </div>
                        </div>

                        <div className="mt-4 space-y-1">
                          <p className="text-[10px] uppercase tracking-[0.14em] text-[#7D87A0]">
                            {itemIsDemo ? 'Demo Schedule Label' : 'Schedule Status'}
                          </p>
                          <div className="flex items-center justify-between gap-2">
                            <AvailabilityBadge
                              status={item.slot.availability}
                              compact
                              isDemo={itemIsDemo}
                            />
                            <span className="text-[10.5px] text-[#7D87A0]">
                              {itemIsDemo
                                ? 'Illustrative only'
                                : item.sourceMeta?.isStale
                                  ? 'Stale data'
                                  : item.sourceMeta?.providerName ?? 'Provider data'}
                            </span>
                          </div>
                          {!itemIsDemo && (
                            <SourceAttribution sourceMeta={item.sourceMeta} className="pt-1" />
                          )}
                        </div>

                        <button
                          type="button"
                          onClick={() => openSummaryDrawer(item)}
                          className="bg-gold-gradient mt-5 w-full rounded-full py-2.5 text-xs font-semibold text-[#080A12] transition"
                        >
                          {itemIsDemo ? 'Inspect Breakdown (Demo)' : 'Inspect Breakdown'}
                        </button>
                      </motion.article>
                    );
                  })}
                </AnimatePresence>
              </div>
            ) : (
              /* Side-by-Side Comparison Matrix Table */
              <div className="mt-8 overflow-x-auto rounded-3xl border border-white/[0.08] bg-[#0B1020]/90">
                <table className="w-full min-w-[760px] text-left text-sm">
                  <thead className="border-b border-white/[0.08] bg-white/[0.025]">
                    <tr>
                      <th className="w-48 px-5 py-4 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#8E98B2]">
                        Comparison Factor
                      </th>
                      {enrichedItems.map(({ item, itemIsDemo, pricing }) => {
                        const isCheapest =
                          stats !== null &&
                          stats.minGroupTotal !== null &&
                          pricing.finalPayableTotalInr !== null &&
                          pricing.finalPayableTotalInr === stats.minGroupTotal;
                        return (
                          <th key={item.key} className="px-5 py-4 align-top">
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                {isCheapest && (
                                  <span className="mb-1.5 inline-flex items-center gap-1 rounded-full bg-gold-gradient px-2 py-0.5 text-[9.5px] font-bold uppercase tracking-wider text-[#080A12]">
                                    <Award className="h-2.5 w-2.5" />
                                    {itemIsDemo ? 'Lowest Demo' : 'Lowest Total'}
                                  </span>
                                )}
                                <Link
                                  to={`/cinemas/${item.cinemaId}`}
                                  className="block font-display text-lg font-semibold text-[#F5F6FA] hover:text-[#F0D59B]"
                                >
                                  {item.cinemaName}
                                </Link>
                                <p className="mt-0.5 text-xs font-normal text-[#9AA4BC]">
                                  {item.movieTitle}
                                </p>
                              </div>
                              <button
                                type="button"
                                onClick={() => removeItem(item.key)}
                                aria-label={`Remove ${item.cinemaName}`}
                                className="rounded-full p-1 text-[#7D87A0] hover:bg-white/10 hover:text-white"
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </th>
                        );
                      })}
                    </tr>
                  </thead>

                  <tbody className="divide-y divide-white/[0.06] text-xs">
                    <tr>
                      <td className="px-5 py-3.5 font-medium text-[#9AA4BC]">Area &amp; Distance</td>
                      {enrichedItems.map(({ item }) => {
                        const distLabel = formatDistanceKm(item.distanceKm);
                        return (
                          <td key={item.key} className="px-5 py-3.5 text-[#E2E7F2]">
                            {item.cinemaArea}
                            {distLabel ? (
                              <>
                                {' '}· <span className="tabular-nums">{distLabel}</span>
                              </>
                            ) : null}
                          </td>
                        );
                      })}
                    </tr>
                    <tr>
                      <td className="px-5 py-3.5 font-medium text-[#9AA4BC]">
                        Showtime / Format
                      </td>
                      {enrichedItems.map(({ item }) => (
                        <td key={item.key} className="px-5 py-3.5 text-[#E2E7F2]">
                          <span className="tabular-nums font-semibold">{item.slot.time}</span> ·{' '}
                          {item.language} · {item.slot.format}
                          {item.slot.screenLabel ? ` · ${item.slot.screenLabel}` : ''}
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <td className="px-5 py-3.5 font-medium text-[#9AA4BC]">Base Price (per ticket)</td>
                      {enrichedItems.map(({ item, pricing }) => (
                        <td key={item.key} className="tabular-nums px-5 py-3.5 text-[#F5F6FA]">
                          {formatInr(pricing.perTicket.basePriceInr)}
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <td className="px-5 py-3.5 font-medium text-[#9AA4BC]">
                        Convenience Fee (per ticket)
                      </td>
                      {enrichedItems.map(({ item, pricing }) => (
                        <td key={item.key} className="tabular-nums px-5 py-3.5 text-[#C6CDE0]">
                          {pricing.perTicket.convenienceFeeInr !== null
                            ? `+${formatInr(pricing.perTicket.convenienceFeeInr)}`
                            : 'Not provided'}
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <td className="px-5 py-3.5 font-medium text-[#9AA4BC]">
                        Tax (per ticket)
                      </td>
                      {enrichedItems.map(({ item, itemIsDemo, pricing }) => (
                        <td key={item.key} className="tabular-nums px-5 py-3.5 text-[#C6CDE0]">
                          {pricing.perTicket.taxesInr !== null
                            ? `+${formatInr(pricing.perTicket.taxesInr)}${
                                itemIsDemo && pricing.perTicket.taxRatePercent !== null
                                  ? ` (${pricing.perTicket.taxRatePercent}% demo)`
                                  : ''
                              }`
                            : 'Not provided'}
                        </td>
                      ))}
                    </tr>
                    <tr className="bg-white/[0.02]">
                      <td className="px-5 py-3.5 font-semibold text-[#E2E7F2]">
                        Per-Ticket Final
                      </td>
                      {enrichedItems.map(({ item, pricing }) => (
                        <td
                          key={item.key}
                          className="tabular-nums px-5 py-3.5 text-sm font-bold text-[#F5F6FA]"
                        >
                          {formatInr(pricing.perTicket.finalPayableInr)}
                        </td>
                      ))}
                    </tr>
                    <tr className="bg-[#D4AF5F]/[0.06]">
                      <td className="px-5 py-4 font-semibold text-[#F0D59B]">
                        Group Total ({ticketCount} {ticketCount === 1 ? 'Ticket' : 'Tickets'})
                      </td>
                      {enrichedItems.map(({ item, itemIsDemo, pricing }) => {
                        const diff =
                          stats !== null &&
                          stats.minGroupTotal !== null &&
                          pricing.finalPayableTotalInr !== null
                            ? pricing.finalPayableTotalInr - stats.minGroupTotal
                            : null;
                        return (
                          <td key={item.key} className="px-5 py-4">
                            <span className="tabular-nums font-display text-2xl font-semibold text-gold-gradient">
                              {formatInr(pricing.finalPayableTotalInr)}
                            </span>
                            <p className="mt-0.5 text-[10.5px] text-[#9AA4BC]">
                              {diff === null
                                ? (pricing.perTicket.feeSourceNote ?? 'Full pricing unavailable')
                                : ticketCount > 1
                                  ? `${formatInr(pricing.baseTotalInr)} + ${formatInr(pricing.convenienceFeeTotalInr)} + ${formatInr(pricing.taxesTotalInr)}`
                                  : diff === 0
                                    ? itemIsDemo
                                      ? 'Lowest demo total'
                                      : 'Lowest total'
                                    : `+${formatInr(diff)} vs lowest`}
                            </p>
                          </td>
                        );
                      })}
                    </tr>
                    <tr>
                      <td className="px-5 py-3.5 font-medium text-[#9AA4BC]">
                        Schedule Status
                      </td>
                      {enrichedItems.map(({ item, itemIsDemo }) => (
                        <td key={item.key} className="px-5 py-3.5">
                          <AvailabilityBadge
                            status={item.slot.availability}
                            compact
                            isDemo={itemIsDemo}
                          />
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <td className="px-5 py-4 font-medium text-[#9AA4BC]">Action</td>
                      {enrichedItems.map(({ item }) => (
                        <td key={item.key} className="px-5 py-4">
                          <button
                            type="button"
                            onClick={() => openSummaryDrawer(item)}
                            className="bg-gold-gradient rounded-full px-4 py-2 text-xs font-semibold text-[#080A12]"
                          >
                            Inspect Breakdown
                          </button>
                        </td>
                      ))}
                    </tr>
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>
    </PageTransition>
  );
}
