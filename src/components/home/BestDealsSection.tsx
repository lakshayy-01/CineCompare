import { Link } from 'react-router-dom';
import { ArrowRight, Sparkles } from 'lucide-react';
import type { DealHighlight } from '../../types/cinecompare';
import { SectionHeader } from '../ui/SectionHeader';
import { RevealOnScroll } from '../ui/RevealOnScroll';
import { formatInr } from '../../utils/format';

export function BestDealsSection({ deals }: { deals: DealHighlight[] }) {
  return (
    <section
      id="best-deals"
      className="mx-auto max-w-7xl px-4 py-20 sm:px-6 lg:px-8 lg:py-24"
    >
      <SectionHeader
        eyebrow="Illustrative Price Insights"
        title="Best Ticket Deals This Week"
        description="Illustrative examples demonstrating how comparing final payable totals across timeslots and venues unlocks smarter spending."
        action={
          <Link
            to="/deals"
            className="inline-flex items-center gap-2 text-sm font-semibold text-[#F0D59B] transition hover:text-[#FAF0D7]"
          >
            Explore all insights
            <ArrowRight className="h-4 w-4" />
          </Link>
        }
      />

      <div className="mt-10 grid gap-6 lg:grid-cols-3">
        {deals.map((deal, idx) => (
          <RevealOnScroll key={deal.id} delay={idx * 0.08}>
            <article className="card-surface-interactive group relative flex h-full flex-col overflow-hidden rounded-3xl p-6">
              <div className="flex items-start justify-between gap-3">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-[#D4AF5F]/35 bg-[#D4AF5F]/12 px-3 py-1 text-[10.5px] font-semibold uppercase tracking-[0.14em] text-[#F0D59B]">
                  <Sparkles className="h-3 w-3" />
                  {deal.tag}
                </span>
                <span className="tabular-nums rounded-full border border-emerald-400/25 bg-emerald-400/10 px-2.5 py-1 text-[11px] font-semibold text-[#6EE7B7]">
                  Save {formatInr(deal.savingsInr)} demo
                </span>
              </div>

              <div className="mt-5 flex items-center gap-4">
                <img
                  src={deal.posterUrl}
                  alt={deal.movieTitle}
                  loading="lazy"
                  className="h-20 w-14 shrink-0 rounded-xl object-cover ring-1 ring-white/10"
                />
                <div className="min-w-0">
                  <h3 className="font-display text-xl font-semibold text-[#F5F6FA]">
                    {deal.title}
                  </h3>
                  <p className="mt-1 text-xs text-[#9AA4BC]">
                    {deal.movieTitle} · {deal.timeWindow}
                  </p>
                </div>
              </div>

              <p className="mt-4 text-xs leading-relaxed text-[#949FB6]">{deal.subtitle}</p>

              {/* Transparent Breakdown Pill */}
              <div className="mt-5 rounded-2xl border border-white/[0.07] bg-[#080C18]/90 p-4">
                <div className="flex items-center justify-between text-xs text-[#8E98B2]">
                  <span>Peak reference (demo)</span>
                  <span className="tabular-nums line-through">
                    {formatInr(deal.referenceTotalInr)}
                  </span>
                </div>
                <div className="mt-2 flex items-center justify-between text-xs text-[#C6CDE0]">
                  <span>
                    Base {formatInr(deal.basePriceInr)} + Fee {formatInr(deal.convenienceFeeInr)} +
                    Tax {formatInr(deal.taxesInr)}
                  </span>
                </div>
                <div className="mt-3 flex items-baseline justify-between border-t border-white/[0.07] pt-3">
                  <span className="text-xs font-medium text-[#E2E7F2]">Final Payable</span>
                  <span className="tabular-nums font-display text-2xl font-semibold text-gold-gradient">
                    {formatInr(deal.finalPayableInr)}
                  </span>
                </div>
              </div>

              <Link
                to={`/movies/${deal.movieSlug}`}
                className="mt-5 inline-flex items-center justify-between rounded-full border border-white/10 bg-white/[0.03] px-4 py-2.5 text-xs font-semibold text-[#E8ECF4] transition group-hover:border-[#D4AF5F]/50 group-hover:text-[#F0D59B]"
              >
                <span>Compare {deal.movieTitle}</span>
                <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
              </Link>
            </article>
          </RevealOnScroll>
        ))}
      </div>
    </section>
  );
}
