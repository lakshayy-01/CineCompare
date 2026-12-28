import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { Film, Info, MapPin, Minus, Plus, ShieldAlert, Users, X, ExternalLink } from 'lucide-react';
import { useCompare } from '../../context/CompareContext';
import { formatDistanceKm, formatInr } from '../../utils/format';
import {
  resolveSlotPricing,
  MAX_TICKET_QUANTITY,
  MIN_TICKET_QUANTITY,
} from '../../utils/pricing';
import { resolveIsDemo, sanitizeHttpsUrl } from '../../utils/source';
import { SourceAttribution } from '../ui/SourceAttribution';
import { AvailabilityBadge } from './AvailabilityBadge';

export function DemoSummaryDrawer() {
  const {
    activeSummaryItem,
    closeSummaryDrawer,
    isSelected,
    toggleItem,
    ticketCount,
    setTicketCount,
  } = useCompare();

  const itemIsDemo = activeSummaryItem ? resolveIsDemo(activeSummaryItem) : true;
  const itemIsStale = activeSummaryItem?.sourceMeta?.isStale === true;
  const safeBookingUrl = !itemIsDemo ? sanitizeHttpsUrl(activeSummaryItem?.slot.bookingUrl) : null;
  const distanceLabel = formatDistanceKm(activeSummaryItem?.distanceKm);

  const groupPricing = activeSummaryItem
    ? resolveSlotPricing(activeSummaryItem.slot, ticketCount, itemIsDemo)
    : null;

  useEffect(() => {
    if (!activeSummaryItem) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeSummaryDrawer();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeSummaryItem, closeSummaryDrawer]);

  return (
    <AnimatePresence>
      {activeSummaryItem && (
        <div
          className="fixed inset-0 z-50 flex justify-end"
          role="dialog"
          aria-modal="true"
          aria-labelledby="summary-drawer-title"
        >
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={closeSummaryDrawer}
            className="absolute inset-0 bg-black/70 backdrop-blur-sm"
          />

          <motion.aside
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ duration: 0.34, ease: [0.22, 1, 0.36, 1] }}
            className="relative z-10 flex h-full w-full max-w-md flex-col border-l border-white/10 bg-[#090D1B]/98 shadow-[-20px_0_80px_rgba(0,0,0,0.85)] backdrop-blur-2xl"
          >
            <div className="flex items-center justify-between border-b border-white/[0.07] px-6 py-5">
              <div>
                <p className="text-[10.5px] font-semibold uppercase tracking-[0.2em] text-[#D4AF5F]">
                  {itemIsDemo ? 'Selection Summary (Demo)' : 'Selection Summary (Provider Data)'}
                </p>
                <h2
                  id="summary-drawer-title"
                  className="mt-1 font-display text-xl font-semibold text-[#F5F6FA]"
                >
                  Transparent Price Check
                </h2>
              </div>
              <button
                type="button"
                onClick={closeSummaryDrawer}
                aria-label="Close selection summary"
                className="flex h-9 w-9 items-center justify-center rounded-full border border-white/10 text-[#A4ADC2] transition hover:border-[#D4AF5F]/50 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 space-y-6 overflow-y-auto p-6">
              {/* Movie & venue snapshot */}
              <div className="flex gap-4 rounded-2xl border border-white/[0.08] bg-white/[0.025] p-4">
                {activeSummaryItem.moviePosterUrl ? (
                  <img
                    src={activeSummaryItem.moviePosterUrl}
                    alt={activeSummaryItem.movieTitle}
                    className="h-28 w-20 shrink-0 rounded-xl object-cover ring-1 ring-white/10"
                  />
                ) : (
                  <div className="flex h-28 w-20 shrink-0 flex-col items-center justify-center rounded-xl border border-[#D4AF5F]/25 bg-gradient-to-br from-[#19213A] to-[#090D1A] p-2 text-center ring-1 ring-white/10">
                    <Film className="h-5 w-5 text-[#D4AF5F]" />
                    <span className="mt-1.5 line-clamp-2 text-[10px] font-medium text-[#E2E7F2]">
                      {activeSummaryItem.movieTitle}
                    </span>
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <p className="font-display text-lg font-semibold leading-tight text-[#F5F6FA]">
                    {activeSummaryItem.movieTitle}
                  </p>
                  <p className="mt-1 text-xs text-[#A4ADC2]">
                    {activeSummaryItem.language} · {activeSummaryItem.slot.format}
                    {activeSummaryItem.slot.screenLabel ? ` · ${activeSummaryItem.slot.screenLabel}` : ''}
                  </p>
                  <Link
                    to={`/cinemas/${activeSummaryItem.cinemaId}`}
                    onClick={closeSummaryDrawer}
                    className="mt-2 inline-flex items-center gap-1.5 text-xs text-[#D4AF5F] hover:underline"
                  >
                    <MapPin className="h-3.5 w-3.5" />
                    {activeSummaryItem.cinemaName}
                  </Link>
                  <p className="mt-0.5 text-[11px] text-[#8E98B2]">
                    {activeSummaryItem.cinemaArea}
                    {distanceLabel ? ` · ${distanceLabel}` : ''} · {activeSummaryItem.slot.time}
                  </p>
                </div>
              </div>

              {/* Price Breakdown */}
              {groupPricing && (
                <div className="rounded-2xl border border-[#D4AF5F]/25 bg-[#0F162A] p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold uppercase tracking-[0.16em] text-[#A4ADC2]">
                      {itemIsDemo ? 'Demo Schedule Label' : 'Schedule Status'}
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {!itemIsDemo && itemIsStale && (
                        <span className="rounded-full border border-amber-400/35 bg-amber-400/12 px-2 py-0.5 text-[10px] font-semibold text-[#FDE68A]">
                          Stale data
                        </span>
                      )}
                      <AvailabilityBadge
                        status={activeSummaryItem.slot.availability}
                        compact
                        isDemo={itemIsDemo}
                      />
                    </div>
                  </div>

                  {/* Ticket quantity stepper */}
                  <div className="mt-4 flex items-center justify-between rounded-xl border border-white/10 bg-[#080C18]/75 px-3.5 py-2.5">
                    <span className="inline-flex items-center gap-2 text-xs font-medium text-[#C6CDE0]">
                      <Users className="h-3.5 w-3.5 text-[#D4AF5F]" />
                      Ticket Quantity
                    </span>
                    <div className="inline-flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setTicketCount(ticketCount - 1)}
                        disabled={ticketCount <= MIN_TICKET_QUANTITY}
                        aria-label="Decrease ticket quantity"
                        className="flex h-6 w-6 items-center justify-center rounded-full border border-white/15 text-[#F5F6FA] transition hover:border-[#D4AF5F] disabled:cursor-not-allowed disabled:opacity-35"
                      >
                        <Minus className="h-3 w-3" />
                      </button>
                      <span className="tabular-nums min-w-[1.5rem] text-center text-sm font-bold text-[#F0D59B]">
                        {ticketCount}
                      </span>
                      <button
                        type="button"
                        onClick={() => setTicketCount(ticketCount + 1)}
                        disabled={ticketCount >= MAX_TICKET_QUANTITY}
                        aria-label="Increase ticket quantity"
                        className="flex h-6 w-6 items-center justify-center rounded-full border border-white/15 text-[#F5F6FA] transition hover:border-[#D4AF5F] disabled:cursor-not-allowed disabled:opacity-35"
                      >
                        <Plus className="h-3 w-3" />
                      </button>
                    </div>
                  </div>

                  <p className="mt-4 text-[10.5px] font-semibold uppercase tracking-[0.14em] text-[#8E98B2]">
                    {itemIsDemo ? 'Per-Ticket Breakdown (Demo)' : 'Per-Ticket Breakdown'}
                  </p>
                  <dl className="mt-2.5 space-y-2.5 text-sm">
                    <div className="flex items-center justify-between text-[#A4ADC2]">
                      <dt>{itemIsDemo ? 'Base Ticket Price (demo)' : 'Base Ticket Price'}</dt>
                      <dd className="tabular-nums font-medium text-[#F5F6FA]">
                        {formatInr(groupPricing.perTicket.basePriceInr)}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between text-[#A4ADC2]">
                      <dt>{itemIsDemo ? 'Convenience Fee (demo)' : 'Convenience Fee'}</dt>
                      <dd className="tabular-nums font-medium text-[#F5F6FA]">
                        {groupPricing.perTicket.convenienceFeeInr !== null
                          ? `+${formatInr(groupPricing.perTicket.convenienceFeeInr)}`
                          : 'Not provided'}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between text-[#A4ADC2]">
                      <dt>
                        {itemIsDemo && groupPricing.perTicket.taxRatePercent !== null
                          ? `Demo Taxes (${groupPricing.perTicket.taxRatePercent}% on fee)`
                          : 'Taxes'}
                      </dt>
                      <dd className="tabular-nums font-medium text-[#F5F6FA]">
                        {groupPricing.perTicket.taxesInr !== null
                          ? `+${formatInr(groupPricing.perTicket.taxesInr)}`
                          : 'Not provided'}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between border-t border-white/10 pt-2.5 text-xs">
                      <dt className="font-semibold text-[#D2D8E6]">Per-Ticket Final</dt>
                      <dd className="tabular-nums text-base font-bold text-[#F5F6FA]">
                        {formatInr(groupPricing.perTicket.finalPayableInr)}
                      </dd>
                    </div>
                  </dl>

                  {!itemIsDemo && groupPricing.perTicket.feeSourceNote && (
                    <p className="mt-2.5 text-[11px] text-[#9AA4BC]">
                      {groupPricing.perTicket.feeSourceNote}
                    </p>
                  )}

                  {/* Group Total */}
                  <div className="mt-4 rounded-xl border border-[#D4AF5F]/30 bg-[#D4AF5F]/[0.07] p-3.5">
                    <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[#D4AF5F]">
                      Group Total ({groupPricing.quantity}{' '}
                      {groupPricing.quantity === 1 ? 'Ticket' : 'Tickets'})
                    </p>
                    <dl className="mt-2 space-y-1 text-[11px] text-[#CFC6B0]">
                      <div className="flex justify-between">
                        <dt>Base × {groupPricing.quantity}</dt>
                        <dd className="tabular-nums">{formatInr(groupPricing.baseTotalInr)}</dd>
                      </div>
                      <div className="flex justify-between">
                        <dt>{itemIsDemo ? 'Demo Fee' : 'Convenience Fee'} × {groupPricing.quantity}</dt>
                        <dd className="tabular-nums">
                          {groupPricing.convenienceFeeTotalInr !== null
                            ? `+${formatInr(groupPricing.convenienceFeeTotalInr)}`
                            : 'Not provided'}
                        </dd>
                      </div>
                      <div className="flex justify-between">
                        <dt>{itemIsDemo ? 'Demo Tax' : 'Taxes'} × {groupPricing.quantity}</dt>
                        <dd className="tabular-nums">
                          {groupPricing.taxesTotalInr !== null
                            ? `+${formatInr(groupPricing.taxesTotalInr)}`
                            : 'Not provided'}
                        </dd>
                      </div>
                    </dl>
                    <div className="mt-2.5 flex items-baseline justify-between border-t border-[#D4AF5F]/25 pt-2.5">
                      <span className="text-xs font-semibold text-[#F5F6FA]">
                        Group Final Payable
                      </span>
                      <span className="tabular-nums font-display text-3xl font-semibold text-gold-gradient">
                        {formatInr(groupPricing.finalPayableTotalInr)}
                      </span>
                    </div>
                  </div>

                  {/* Visual bar (only when full numeric breakdown is available and > 0) */}
                  {groupPricing.perTicket.finalPayableInr !== null &&
                    groupPricing.perTicket.finalPayableInr > 0 &&
                    groupPricing.perTicket.basePriceInr !== null &&
                    groupPricing.perTicket.convenienceFeeInr !== null &&
                    groupPricing.perTicket.taxesInr !== null && (
                      <>
                        <div className="mt-4 h-2 overflow-hidden rounded-full bg-white/[0.08]">
                          <div className="flex h-full" aria-hidden="true">
                            <div
                              className="h-full bg-[#D4AF5F]"
                              style={{
                                width: `${(groupPricing.perTicket.basePriceInr / groupPricing.perTicket.finalPayableInr) * 100}%`,
                              }}
                            />
                            <div
                              className="h-full bg-[#5C73A8]"
                              style={{
                                width: `${(groupPricing.perTicket.convenienceFeeInr / groupPricing.perTicket.finalPayableInr) * 100}%`,
                              }}
                            />
                            <div
                              className="h-full bg-[#38BDF8]"
                              style={{
                                width: `${(groupPricing.perTicket.taxesInr / groupPricing.perTicket.finalPayableInr) * 100}%`,
                              }}
                            />
                          </div>
                        </div>
                        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-[#8E98B2]">
                          <span className="inline-flex items-center gap-1.5">
                            <span className="h-2 w-2 rounded-full bg-[#D4AF5F]" /> Base
                          </span>
                          <span className="inline-flex items-center gap-1.5">
                            <span className="h-2 w-2 rounded-full bg-[#5C73A8]" />{' '}
                            {itemIsDemo ? 'Demo fee' : 'Fee'}
                          </span>
                          <span className="inline-flex items-center gap-1.5">
                            <span className="h-2 w-2 rounded-full bg-[#38BDF8]" />{' '}
                            {itemIsDemo ? 'Demo tax' : 'Taxes'}
                          </span>
                        </div>
                      </>
                    )}

                  {!itemIsDemo && (
                    <SourceAttribution sourceMeta={activeSummaryItem.sourceMeta} className="mt-3" />
                  )}
                </div>
              )}

              {/* Honest No-Checkout Notice */}
              <div className="rounded-2xl border border-amber-400/25 bg-amber-400/[0.06] p-4">
                <div className="flex items-start gap-3">
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#FBBF24]" />
                  <div className="space-y-1 text-xs leading-relaxed text-[#E3D6B8]">
                    <p className="font-semibold text-[#FDE68A]">
                      No live booking or payment connected
                    </p>
                    <p>
                      {itemIsDemo
                        ? 'CineCompare is in frontend preview mode using illustrative sample data. This drawer lets you inspect the final payable breakdown without pretending to reserve seats, confirm payments, or represent any cinema partner integration.'
                        : 'Read-only provider price inspection with no demo GST applied. CineCompare does not reserve seats, lock inventory, or process payments directly.'}
                    </p>
                  </div>
                </div>
              </div>

              <div className="flex items-start gap-2.5 text-xs text-[#6C768E]">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  Architecture is powered by a typed adapter interface ready to plug in authorized
                  cinema APIs when partnerships are established.
                </span>
              </div>
            </div>

            <div className="space-y-2.5 border-t border-white/[0.08] p-5">
              {safeBookingUrl && (
                <a
                  href={safeBookingUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-full border border-white/15 bg-white/[0.04] px-5 py-3 text-sm font-semibold text-[#F5F6FA] transition hover:border-[#D4AF5F]/50 hover:text-[#F0D59B]"
                >
                  Open Booking Partner
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              )}
              <button
                type="button"
                onClick={() => toggleItem(activeSummaryItem)}
                className="w-full rounded-full border border-[#D4AF5F]/45 bg-[#D4AF5F]/12 px-5 py-3 text-sm font-semibold text-[#F0D59B] transition hover:bg-[#D4AF5F]/20"
              >
                {isSelected(activeSummaryItem.key)
                  ? 'Remove from Side-by-Side Compare'
                  : 'Add to Side-by-Side Compare'}
              </button>
              <Link
                to="/compare"
                onClick={closeSummaryDrawer}
                className="bg-gold-gradient flex w-full items-center justify-center rounded-full px-5 py-3 text-sm font-semibold text-[#080A12] shadow-[0_10px_30px_-10px_rgba(212,175,95,0.55)] transition"
              >
                Open Compare Matrix
              </Link>
            </div>
          </motion.aside>
        </div>
      )}
    </AnimatePresence>
  );
}
