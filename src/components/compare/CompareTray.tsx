import { Link } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { ArrowRight, Scale, Trash2, X } from 'lucide-react';
import { useCompare } from '../../context/CompareContext';
import { formatInr } from '../../utils/format';
import { resolveSlotPricing } from '../../utils/pricing';
import { resolveIsDemo } from '../../utils/source';

export function CompareTray() {
  const { items, maxItems, ticketCount, removeItem, clearAll, limitToast } = useCompare();

  return (
    <>
      <AnimatePresence>
        {limitToast && (
          <motion.div
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 16 }}
            className="fixed bottom-24 left-1/2 z-50 -translate-x-1/2 rounded-full border border-amber-400/35 bg-[#121622]/95 px-4 py-2 text-xs font-medium text-[#FDE68A] shadow-xl backdrop-blur-xl"
          >
            You can compare up to {maxItems} showtimes at once.
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {items.length > 0 && (
          <motion.div
            initial={{ y: 100, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 100, opacity: 0 }}
            transition={{ duration: 0.32, ease: [0.22, 1, 0.36, 1] }}
            className="fixed bottom-4 left-1/2 z-40 w-[calc(100%-1.5rem)] max-w-4xl -translate-x-1/2"
            role="region"
            aria-label="Selected showtimes for comparison"
          >
            <div className="glass-panel-strong flex flex-col gap-3 rounded-2xl p-3.5 shadow-[0_24px_70px_rgba(0,0,0,0.85)] sm:flex-row sm:items-center sm:justify-between sm:rounded-full sm:px-5 sm:py-3">
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#D4AF5F]/15 text-[#F0D59B]">
                  <Scale className="h-4 w-4" />
                </span>
                <div className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto">
                  {items.map((item) => {
                    const itemIsDemo = resolveIsDemo(item);
                    const group = resolveSlotPricing(item.slot, ticketCount, itemIsDemo);
                    return (
                      <span
                        key={item.key}
                        className="inline-flex shrink-0 items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] py-1 pl-2.5 pr-1.5 text-xs text-[#E8ECF4]"
                      >
                        <span className="max-w-[110px] truncate font-medium">
                          {item.cinemaName}
                        </span>
                        <span className="tabular-nums text-[#F0D59B]">
                          {group.finalPayableTotalInr !== null
                            ? formatInr(group.finalPayableTotalInr)
                            : group.baseTotalInr !== null
                              ? `${formatInr(group.baseTotalInr)} base`
                              : 'Not provided'}
                          {ticketCount > 1 && group.finalPayableTotalInr !== null && (
                            <span className="ml-1 text-[10px] text-[#9AA4BC]">
                              ×{ticketCount}
                            </span>
                          )}
                        </span>
                        <button
                          type="button"
                          onClick={() => removeItem(item.key)}
                          aria-label={`Remove ${item.cinemaName} ${item.slot.time}`}
                          className="rounded-full p-0.5 text-[#8E98B2] transition hover:bg-white/10 hover:text-white"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    );
                  })}
                </div>
              </div>

              <div className="flex shrink-0 items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={clearAll}
                  aria-label="Clear compare list"
                  className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/10 text-[#8E98B2] transition hover:border-white/25 hover:text-white"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
                <Link
                  to="/compare"
                  className="bg-gold-gradient inline-flex items-center gap-2 rounded-full px-5 py-2 text-xs font-semibold text-[#080A12] shadow-[0_8px_24px_-8px_rgba(212,175,95,0.65)] transition sm:text-sm"
                >
                  Compare {items.length}
                  <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
