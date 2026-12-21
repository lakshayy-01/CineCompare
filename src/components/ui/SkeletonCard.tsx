export function SkeletonMovieCard() {
  return (
    <div className="overflow-hidden rounded-2xl border border-white/[0.06] bg-[#0D1323]">
      <div className="aspect-[2/3] w-full skeleton-shimmer" />
      <div className="space-y-3 p-4">
        <div className="h-4 w-3/4 rounded-md skeleton-shimmer" />
        <div className="h-3 w-1/2 rounded-md skeleton-shimmer" />
        <div className="flex items-center justify-between pt-2">
          <div className="h-5 w-20 rounded-md skeleton-shimmer" />
          <div className="h-8 w-24 rounded-full skeleton-shimmer" />
        </div>
      </div>
    </div>
  );
}

export function SkeletonComparisonRow() {
  return (
    <div className="rounded-2xl border border-white/[0.06] bg-[#0D1323] p-5">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div className="space-y-2">
          <div className="h-5 w-48 rounded-md skeleton-shimmer" />
          <div className="h-3.5 w-32 rounded-md skeleton-shimmer" />
        </div>
        <div className="flex gap-2">
          <div className="h-12 w-24 rounded-xl skeleton-shimmer" />
          <div className="h-12 w-24 rounded-xl skeleton-shimmer" />
          <div className="h-12 w-24 rounded-xl skeleton-shimmer" />
        </div>
      </div>
    </div>
  );
}
