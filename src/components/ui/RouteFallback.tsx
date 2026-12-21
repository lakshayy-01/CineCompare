import { SkeletonMovieCard } from './SkeletonCard';

/**
 * Lightweight, reduced-motion-safe Suspense fallback shown while lazy route
 * chunks download.
 */
export function RouteFallback() {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Loading page"
      className="mx-auto max-w-7xl px-4 pb-20 pt-28 sm:px-6 lg:px-8 lg:pt-32"
    >
      <div className="flex items-center gap-3">
        <span
          className="h-4 w-4 rounded-full border-2 border-[#D4AF5F]/30 border-t-[#D4AF5F] motion-safe:animate-spin"
          aria-hidden="true"
        />
        <span className="text-xs font-medium tracking-wide text-[#A4ADC2]">
          Loading CineCompare view...
        </span>
      </div>

      <div className="mt-8 space-y-3">
        <div className="h-9 w-64 rounded-xl skeleton-shimmer" />
        <div className="h-4 w-full max-w-lg rounded-md skeleton-shimmer" />
      </div>

      <div className="mt-10 grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
        <SkeletonMovieCard />
        <SkeletonMovieCard />
        <SkeletonMovieCard />
      </div>
    </div>
  );
}
