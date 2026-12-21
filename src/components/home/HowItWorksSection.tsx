import { Link } from 'react-router-dom';
import { ArrowRight, CheckCircle2, Eye, Scale, Search } from 'lucide-react';
import { SectionHeader } from '../ui/SectionHeader';
import { RevealOnScroll } from '../ui/RevealOnScroll';
import { formatInr } from '../../utils/format';
import { calculateDemoPricing } from '../../utils/pricing';

const EXAMPLE_OPTION_A = calculateDemoPricing(240, 56);
const EXAMPLE_OPTION_B = calculateDemoPricing(250, 24);
const EXAMPLE_SAVINGS = Math.max(
  0,
  EXAMPLE_OPTION_A.finalPayableInr - EXAMPLE_OPTION_B.finalPayableInr
);

const STEPS = [
  {
    num: '01',
    icon: Search,
    title: 'Discover Films Near You',
    description:
      'Filter by language, genre, rating, or premium formats like IMAX and Dolby Atmos in your chosen Indian city.',
  },
  {
    num: '02',
    icon: Eye,
    title: 'Reveal True Final Prices',
    description:
      'See base ticket price and convenience fees side-by-side so the final payable total is unmistakable before you decide.',
  },
  {
    num: '03',
    icon: Scale,
    title: 'Compare & Choose Smartly',
    description:
      'Pin up to 4 showtimes into your Compare Matrix to weigh total price, distance, format, and illustrative seat demand.',
  },
];

export function HowItWorksSection() {
  return (
    <section
      id="how-it-works"
      className="relative border-t border-white/[0.06] bg-[#070B16]/70 py-20 lg:py-28"
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <SectionHeader
          eyebrow="Transparent By Design"
          title="How CineCompare Works"
          description="Base ticket prices rarely tell the full story. CineCompare brings every fee into the spotlight."
          align="center"
        />

        {/* 3 Steps */}
        <div className="mt-14 grid gap-6 md:grid-cols-3">
          {STEPS.map((step, idx) => {
            const Icon = step.icon;
            return (
              <RevealOnScroll key={step.num} delay={idx * 0.1}>
                <div className="card-surface relative flex h-full flex-col rounded-3xl p-7">
                  <div className="flex items-center justify-between">
                    <span className="flex h-11 w-11 items-center justify-center rounded-2xl border border-[#D4AF5F]/35 bg-[#D4AF5F]/12 text-[#F0D59B]">
                      <Icon className="h-5 w-5" />
                    </span>
                    <span className="font-display text-3xl font-semibold text-white/10">
                      {step.num}
                    </span>
                  </div>
                  <h3 className="mt-6 font-display text-2xl font-semibold text-[#F5F6FA]">
                    {step.title}
                  </h3>
                  <p className="mt-3 text-sm leading-relaxed text-[#9AA4BC]">
                    {step.description}
                  </p>
                </div>
              </RevealOnScroll>
            );
          })}
        </div>

        {/* Visual True-Total Comparison Story */}
        <RevealOnScroll delay={0.15} className="mt-14">
          <div className="overflow-hidden rounded-3xl border border-[#D4AF5F]/22 bg-gradient-to-br from-[#0F162B] via-[#0B1020] to-[#080B14] p-6 sm:p-10">
            <div className="grid items-center gap-10 lg:grid-cols-12">
              <div className="lg:col-span-5">
                <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[#D4AF5F]">
                  Illustrative Example
                </p>
                <h3 className="mt-3 font-display text-3xl font-semibold leading-tight text-[#F5F6FA]">
                  The lowest base price isn&apos;t always the best deal.
                </h3>
                <p className="mt-4 text-sm leading-relaxed text-[#A4ADC2]">
                  Two demo venues showing the same 7:45 PM screening can have nearly identical base
                  prices — yet a higher convenience fee quietly flips the final payable total.
                </p>
                <Link
                  to="/movies/kaveri-gold"
                  className="bg-gold-gradient mt-7 inline-flex items-center gap-2 rounded-full px-6 py-3 text-sm font-semibold text-[#080A12] shadow-[0_12px_32px_-12px_rgba(212,175,95,0.65)] transition hover:-translate-y-0.5"
                >
                  Try Live Demo Comparison
                  <ArrowRight className="h-4 w-4" />
                </Link>
              </div>

              <div className="grid gap-4 sm:grid-cols-2 lg:col-span-7">
                {/* Venue A (looks cheaper, costs more) */}
                <div className="rounded-2xl border border-white/10 bg-white/[0.025] p-5">
                  <span className="rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-0.5 text-[10px] font-medium uppercase tracking-wider text-[#9AA4BC]">
                    Demo Option A
                  </span>
                  <h4 className="mt-3 text-base font-semibold text-[#E8ECF5]">
                    Higher-Fee Multiplex
                  </h4>
                  <dl className="mt-4 space-y-2 text-xs text-[#9AA4BC]">
                    <div className="flex justify-between">
                      <dt>Base Ticket</dt>
                      <dd className="tabular-nums font-medium text-[#F5F6FA]">
                        {formatInr(EXAMPLE_OPTION_A.basePriceInr)}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt>Convenience Fee (demo)</dt>
                      <dd className="tabular-nums font-medium text-[#FCA5A5]">
                        +{formatInr(EXAMPLE_OPTION_A.convenienceFeeInr)}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt>Demo Tax ({EXAMPLE_OPTION_A.taxRatePercent}% on fee)</dt>
                      <dd className="tabular-nums font-medium text-[#FCA5A5]">
                        +{formatInr(EXAMPLE_OPTION_A.taxesInr)}
                      </dd>
                    </div>
                    <div className="flex items-baseline justify-between border-t border-white/10 pt-3">
                      <dt className="font-semibold text-[#D2D8E6]">Final Payable</dt>
                      <dd className="tabular-nums font-display text-2xl font-semibold text-[#D2D8E6]">
                        {formatInr(EXAMPLE_OPTION_A.finalPayableInr)}
                      </dd>
                    </div>
                  </dl>
                </div>

                {/* Venue B (CineCompare winner) */}
                <div className="relative rounded-2xl border border-[#D4AF5F]/55 bg-[#D4AF5F]/[0.08] p-5 shadow-[0_0_40px_-14px_rgba(212,175,95,0.35)]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1 rounded-full bg-gold-gradient px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[#080A12]">
                      <CheckCircle2 className="h-3 w-3" />
                      Lowest Demo Total
                    </span>
                    <span className="tabular-nums text-[11px] font-semibold text-[#6EE7B7]">
                      Save {formatInr(EXAMPLE_SAVINGS)}
                    </span>
                  </div>
                  <h4 className="mt-3 text-base font-semibold text-[#F5F6FA]">
                    Lower-Fee Pavilion
                  </h4>
                  <dl className="mt-4 space-y-2 text-xs text-[#C9C1AD]">
                    <div className="flex justify-between">
                      <dt>Base Ticket</dt>
                      <dd className="tabular-nums font-medium text-[#F5F6FA]">
                        {formatInr(EXAMPLE_OPTION_B.basePriceInr)}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt>Convenience Fee (demo)</dt>
                      <dd className="tabular-nums font-medium text-[#6EE7B7]">
                        +{formatInr(EXAMPLE_OPTION_B.convenienceFeeInr)}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt>Demo Tax ({EXAMPLE_OPTION_B.taxRatePercent}% on fee)</dt>
                      <dd className="tabular-nums font-medium text-[#6EE7B7]">
                        +{formatInr(EXAMPLE_OPTION_B.taxesInr)}
                      </dd>
                    </div>
                    <div className="flex items-baseline justify-between border-t border-[#D4AF5F]/30 pt-3">
                      <dt className="font-semibold text-[#F5F6FA]">Final Payable</dt>
                      <dd className="tabular-nums font-display text-2xl font-semibold text-gold-gradient">
                        {formatInr(EXAMPLE_OPTION_B.finalPayableInr)}
                      </dd>
                    </div>
                  </dl>
                </div>
              </div>
            </div>
          </div>
        </RevealOnScroll>
      </div>
    </section>
  );
}
