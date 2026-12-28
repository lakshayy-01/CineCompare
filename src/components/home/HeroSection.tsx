import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AnimatePresence, motion, useScroll, useTransform } from 'framer-motion';
import {
  ArrowRight,
  ChevronDown,
  MapPin,
  Scale,
  Search,
  Sparkles,
  Star,
} from 'lucide-react';
import type { Movie } from '../../types/cinecompare';
import { useLocation } from '../../context/LocationContext';
import { useCompare } from '../../context/CompareContext';
import { formatInr, formatRuntime } from '../../utils/format';

interface HeroSectionProps {
  featuredMovies: Movie[];
}

export function HeroSection({ featuredMovies }: HeroSectionProps) {
  const [activeIndex, setActiveIndex] = useState(0);
  const { displayLocationLabel, openLocationModal } = useLocation();
  const { openSearch } = useCompare();

  const containerRef = useRef<HTMLElement>(null);
  const { scrollYProgress } = useScroll({
    target: containerRef,
    offset: ['start start', 'end start'],
  });
  const bgY = useTransform(scrollYProgress, [0, 1], ['0%', '16%']);
  const bgScale = useTransform(scrollYProgress, [0, 1], [1.02, 1.1]);
  const contentOpacity = useTransform(scrollYProgress, [0, 0.78], [1, 0.25]);

  const activeMovie = featuredMovies[activeIndex] ?? featuredMovies[0];

  // Gentle auto-rotation
  useEffect(() => {
    const id = window.setInterval(() => {
      setActiveIndex((prev) => (prev + 1) % featuredMovies.length);
    }, 8500);
    return () => window.clearInterval(id);
  }, [featuredMovies.length]);

  if (!activeMovie) return null;

  const isWidescreen = activeMovie.heroLayout === 'widescreen';

  return (
    <section
      ref={containerRef}
      className="relative flex min-h-[92vh] w-full flex-col justify-end overflow-hidden bg-[#05060A] pt-24"
      aria-label="Featured movies showcase"
    >
      {/* Parallax Background Layer */}
      <motion.div
        style={{ y: bgY, scale: bgScale }}
        className="pointer-events-none absolute inset-0"
      >
        <AnimatePresence mode="wait">
          <motion.div
            key={activeMovie.id}
            initial={{ opacity: 0, scale: 1.04 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.9, ease: [0.22, 1, 0.36, 1] }}
            className="relative h-full w-full"
          >
            {isWidescreen && activeMovie.backdropUrl ? (
              <img
                src={activeMovie.backdropUrl}
                alt=""
                aria-hidden="true"
                className="h-full w-full object-cover object-[70%_center] sm:object-center"
              />
            ) : activeMovie.posterUrl ? (
              <>
                {/* Soft deeply blurred ambient cinema glow */}
                <img
                  src={activeMovie.posterUrl}
                  alt=""
                  aria-hidden="true"
                  className="h-full w-full scale-110 object-cover opacity-35 blur-2xl"
                />
                <div
                  className="absolute inset-0"
                  style={{
                    background: `radial-gradient(circle at 72% 45%, ${activeMovie.accentColor}26 0%, transparent 52%)`,
                  }}
                  aria-hidden="true"
                />
              </>
            ) : (
              <div
                className="h-full w-full"
                style={{
                  background: `radial-gradient(circle at 72% 45%, ${activeMovie.accentColor}30 0%, #06070B 72%)`,
                }}
                aria-hidden="true"
              />
            )}
          </motion.div>
        </AnimatePresence>

        {/* Multi-layer editorial obsidian gradients */}
        <div
          className="absolute inset-0 bg-gradient-to-r from-[#06070B] via-[#06070B]/82 to-[#06070B]/20"
          aria-hidden="true"
        />
        <div
          className="absolute inset-0 bg-gradient-to-t from-[#06070B] via-[#06070B]/25 to-[#06070B]/55"
          aria-hidden="true"
        />
      </motion.div>

      {/* Main Content */}
      <motion.div
        style={{ opacity: contentOpacity }}
        className="relative z-10 mx-auto w-full max-w-7xl px-4 pb-12 pt-10 sm:px-6 lg:px-8 lg:pb-16"
      >
        <div className="grid items-center gap-10 lg:grid-cols-12">
          {/* Left Copy Column */}
          <div className="lg:col-span-7">
            <AnimatePresence mode="wait">
              <motion.div
                key={activeMovie.id}
                initial={{ opacity: 0, y: 18 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -12 }}
                transition={{ duration: 0.55, ease: [0.22, 1, 0.36, 1] }}
              >
                {/* Eyebrow pills */}
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-[#D4AF5F]/35 bg-[#D4AF5F]/10 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.16em] text-[#F0D59B] backdrop-blur-md">
                    <Sparkles className="h-3 w-3" />
                    Featured Demo Showcase
                  </span>
                  {activeMovie.rating !== null && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-white/12 bg-white/[0.05] px-3 py-1 text-xs font-semibold text-[#F5F6FA] backdrop-blur-md">
                      <Star className="h-3 w-3 fill-[#D4AF5F] text-[#D4AF5F]" />
                      <span className="tabular-nums">{activeMovie.rating.toFixed(1)}</span>
                    </span>
                  )}
                  <span className="rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-xs text-[#C6CDE0]">
                    {activeMovie.releaseDateLabel}
                  </span>
                  <span className="rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-xs text-[#C6CDE0]">
                    {activeMovie.certification ?? 'Unverified'}
                  </span>
                </div>

                {/* Grand Editorial Title */}
                <h1 className="mt-5 font-display text-5xl font-semibold tracking-tight text-[#F8F9FC] drop-shadow-[0_6px_30px_rgba(0,0,0,0.65)] sm:text-6xl lg:text-[4.65rem] lg:leading-[1.04]">
                  {activeMovie.title}
                </h1>

                {/* Meta strip */}
                <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-[#C8D0E3]">
                  <span>{activeMovie.genres.join(' · ')}</span>
                  <span className="text-[#D4AF5F]" aria-hidden="true">•</span>
                  <span>{activeMovie.languages.join(', ')}</span>
                  <span className="text-[#D4AF5F]" aria-hidden="true">•</span>
                  <span className="tabular-nums">{formatRuntime(activeMovie.durationMinutes)}</span>
                  {activeMovie.startingPriceInr !== null && (
                    <>
                      <span className="text-[#D4AF5F]" aria-hidden="true">•</span>
                      <span className="tabular-nums font-medium text-[#F0D59B]">
                        From {formatInr(activeMovie.startingPriceInr)} demo
                      </span>
                    </>
                  )}
                </div>

                {/* Synopsis */}
                <p className="mt-5 max-w-xl text-sm leading-relaxed text-[#B2BCD2] sm:text-base">
                  {activeMovie.synopsis}
                </p>

                {/* Primary CTAs */}
                <div className="mt-8 flex flex-wrap items-center gap-3.5">
                  <Link
                    to={`/movies/${activeMovie.slug}`}
                    className="bg-gold-gradient group inline-flex items-center gap-2.5 rounded-full px-7 py-3.5 text-sm font-semibold text-[#070910] shadow-[0_14px_38px_-10px_rgba(212,175,95,0.65)] transition-transform duration-200 hover:-translate-y-0.5 active:translate-y-0"
                  >
                    <span>View Details</span>
                    <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                  </Link>

                  <Link
                    to={`/movies/${activeMovie.slug}#showtimes`}
                    className="glass-panel inline-flex items-center gap-2.5 rounded-full px-7 py-3.5 text-sm font-semibold text-[#F5F6FA] transition hover:border-[#D4AF5F]/50 hover:bg-white/[0.1]"
                  >
                    <Scale className="h-4 w-4 text-[#D4AF5F]" />
                    <span>Find Showtimes</span>
                  </Link>
                </div>
              </motion.div>
            </AnimatePresence>

            {/* Quick Location + Search Control Bar */}
            <div className="mt-10 flex flex-col gap-2.5 sm:max-w-lg sm:flex-row sm:items-center">
              <button
                type="button"
                onClick={openLocationModal}
                className="glass-panel flex items-center justify-between gap-3 rounded-2xl px-4 py-3 text-left transition hover:border-[#D4AF5F]/45 sm:w-56"
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <MapPin className="h-4 w-4 shrink-0 text-[#D4AF5F]" />
                  <span className="min-w-0">
                    <span className="block text-[10px] uppercase tracking-[0.14em] text-[#8E98B2]">
                      Demo Location
                    </span>
                    <span className="block truncate text-sm font-semibold text-[#F5F6FA]">
                      {displayLocationLabel}
                    </span>
                  </span>
                </span>
                <ChevronDown className="h-4 w-4 shrink-0 text-[#8E98B2]" />
              </button>

              <button
                type="button"
                onClick={openSearch}
                className="glass-panel flex flex-1 items-center justify-between gap-3 rounded-2xl px-4 py-3 text-left transition hover:border-[#D4AF5F]/45"
              >
                <span className="flex items-center gap-2.5 text-sm text-[#A4ADC2]">
                  <Search className="h-4 w-4 shrink-0 text-[#D4AF5F]" />
                  <span>Search movies, IMAX, venues...</span>
                </span>
                <kbd className="hidden rounded-md border border-white/10 bg-white/[0.05] px-1.5 py-0.5 text-[10px] text-[#8E98B2] sm:inline">
                  ⌘K
                </kbd>
              </button>
            </div>
          </div>

          {/* Right Gallery Poster Column (shown clearly for spotlight slides & subtly on mobile hidden) */}
          <div className="hidden justify-end lg:col-span-5 lg:flex">
            <AnimatePresence mode="wait">
              {!isWidescreen && (
                <motion.div
                  key={`stage-${activeMovie.id}`}
                  initial={{ opacity: 0, y: 24, scale: 0.94 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -18, scale: 0.96 }}
                  transition={{ duration: 0.65, ease: [0.22, 1, 0.36, 1] }}
                  className="relative"
                >
                  <div
                    className="pointer-events-none absolute -inset-6 rounded-[2.5rem] opacity-45 blur-3xl"
                    style={{
                      background: `radial-gradient(circle, ${activeMovie.accentColor}55, transparent 70%)`,
                    }}
                    aria-hidden="true"
                  />
                  <Link
                    to={`/movies/${activeMovie.slug}`}
                    className="group relative block w-[310px] overflow-hidden rounded-[22px] border border-white/15 bg-[#0A0F1F] shadow-[0_38px_90px_-18px_rgba(0,0,0,0.9)] xl:w-[340px]"
                  >
                    {activeMovie.posterUrl ? (
                      <img
                        src={activeMovie.posterUrl}
                        alt={`${activeMovie.title} key art`}
                        className="aspect-[2/3] w-full object-cover transition-transform duration-700 group-hover:scale-[1.04]"
                      />
                    ) : (
                      <div className="aspect-[2/3] w-full bg-[#0A0F1F]" />
                    )}
                    <div className="pointer-events-none absolute inset-0 rounded-[22px] ring-1 ring-inset ring-white/15" />
                  </Link>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>

        {/* Bottom Featured Switcher */}
        <div className="mt-12 flex flex-col gap-4 border-t border-white/[0.08] pt-6 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Featured films">
            {featuredMovies.map((movie, idx) => {
              const isActive = idx === activeIndex;
              return (
                <button
                  key={movie.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => setActiveIndex(idx)}
                  className={`relative rounded-full px-3.5 py-2 text-left text-xs font-medium transition ${
                    isActive
                      ? 'text-[#F5F6FA]'
                      : 'text-[#8E98B2] hover:text-[#D2D8E6]'
                  }`}
                >
                  {isActive && (
                    <motion.span
                      layoutId="hero-switcher-pill"
                      className="absolute inset-0 rounded-full border border-[#D4AF5F]/50 bg-[#D4AF5F]/14"
                      transition={{ type: 'spring', stiffness: 360, damping: 30 }}
                    />
                  )}
                  <span className="relative z-10 inline-flex items-center gap-2">
                    <span className="tabular-nums text-[10px] text-[#D4AF5F]">
                      0{idx + 1}
                    </span>
                    {movie.title}
                  </span>
                </button>
              );
            })}
          </div>

          <p className="text-[11px] text-[#7D87A0]">
            Illustrative demo preview · All prices in INR (₹)
          </p>
        </div>
      </motion.div>
    </section>
  );
}
