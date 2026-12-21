import { useEffect, useState } from 'react';
import { Info } from 'lucide-react';
import { PageTransition } from '../components/layout/PageTransition';
import { BestDealsSection } from '../components/home/BestDealsSection';
import { GroupFeeCalculator } from '../components/deals/GroupFeeCalculator';
import { DetectedLocationBanner } from '../components/ui/DetectedLocationBanner';
import { DataErrorState } from '../components/ui/DataErrorState';
import { SkeletonMovieCard } from '../components/ui/SkeletonCard';
import { useLocation } from '../context/LocationContext';
import { activeAdapter } from '../services/adapterFactory';
import { isAbortError } from '../services/cinemaAdapter';
import type { DealHighlight } from '../types/cinecompare';

export function DealsPage() {
  const { selectedCity, selectedLocality, displayLocationLabel, openLocationModal } = useLocation();
  const [deals, setDeals] = useState<DealHighlight[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    activeAdapter
      .getDealsByCity(selectedCity.id, selectedLocality, { signal: controller.signal })
      .then((list) => {
        if (controller.signal.aborted) return;
        setDeals(list);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || isAbortError(err)) return;
        setError(err instanceof Error ? err.message : 'Unable to load demo deal insights.');
        setLoading(false);
      });
    return () => {
      controller.abort();
    };
  }, [selectedCity.id, selectedLocality, retryCount]);

  return (
    <PageTransition>
      <div className="pt-20">
        <div className="mx-auto max-w-7xl space-y-3 px-4 pt-10 sm:px-6 lg:px-8">
          <DetectedLocationBanner />
          <div className="flex flex-col gap-3 rounded-2xl border border-[#D4AF5F]/22 bg-[#D4AF5F]/[0.05] px-4 py-3 text-xs leading-relaxed text-[#CFC6B0] sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-2.5">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#D4AF5F]" />
              <span>
                All deal insights below are <strong className="text-[#F0D59B]">illustrative demo comparisons</strong>{' '}
                for {displayLocationLabel}. No live bank coupons, cashback codes, or cinema promotions are claimed.
              </span>
            </div>
            <button
              type="button"
              onClick={openLocationModal}
              className="shrink-0 self-start rounded-full border border-[#D4AF5F]/40 bg-[#D4AF5F]/10 px-3.5 py-1.5 text-[11px] font-semibold text-[#F0D59B] transition hover:bg-[#D4AF5F]/20 sm:self-auto"
            >
              Change location
            </button>
          </div>
        </div>
        {loading ? (
          <div className="mx-auto grid max-w-7xl gap-6 px-4 py-16 sm:px-6 lg:grid-cols-3 lg:px-8">
            <SkeletonMovieCard />
            <SkeletonMovieCard />
            <SkeletonMovieCard />
          </div>
        ) : error ? (
          <div className="mx-auto max-w-4xl px-4 py-16 sm:px-6 lg:px-8">
            <DataErrorState
              title="Could not load deal insights"
              message={error}
              onRetry={() => setRetryCount((n) => n + 1)}
            />
          </div>
        ) : (
          <BestDealsSection deals={deals} />
        )}
        <GroupFeeCalculator />
      </div>
    </PageTransition>
  );
}
