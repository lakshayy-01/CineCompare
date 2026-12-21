import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { ArrowRight } from 'lucide-react';
import type { Movie } from '../../types/cinecompare';
import { MOVIE_LANGUAGES } from '../../utils/movieDiscovery';
import { SectionHeader } from '../ui/SectionHeader';
import { MovieCard } from '../movie/MovieCard';
import { SkeletonMovieCard } from '../ui/SkeletonCard';

const FILTER_LANGS = ['All', ...MOVIE_LANGUAGES];

export function TrendingSection({ movies }: { movies: Movie[] }) {
  const [selectedLang, setSelectedLang] = useState('All');
  const [switching, setSwitching] = useState(false);

  const filteredMovies = useMemo(() => {
    const trending = movies.filter((m) => m.isTrending);
    if (selectedLang === 'All') return trending.slice(0, 6);
    const matchingTrending = trending.filter((m) => m.languages.includes(selectedLang));
    if (matchingTrending.length > 0) return matchingTrending;
    return movies.filter((m) => m.languages.includes(selectedLang));
  }, [movies, selectedLang]);

  const handleSelectLang = (lang: string) => {
    if (lang === selectedLang) return;
    setSwitching(true);
    setSelectedLang(lang);
    window.setTimeout(() => setSwitching(false), 160);
  };

  return (
    <section
      id="trending"
      className="mx-auto max-w-7xl px-4 py-20 sm:px-6 lg:px-8 lg:py-24"
    >
      <SectionHeader
        eyebrow="Trending · Demo Data"
        title="Trending Movies Across India"
        description="Discover high-interest demo releases across languages. Tap any title for full details, release dates, and price comparisons."
        action={
          <Link
            to="/movies"
            className="inline-flex items-center gap-2 text-sm font-semibold text-[#F0D59B] transition hover:text-[#FAF0D7]"
          >
            Explore full catalog
            <ArrowRight className="h-4 w-4" />
          </Link>
        }
      />

      {/* Language filter pills */}
      <div className="mt-8 flex items-center gap-2 overflow-x-auto pb-2">
        {FILTER_LANGS.map((lang) => {
          const active = selectedLang === lang;
          return (
            <button
              key={lang}
              type="button"
              onClick={() => handleSelectLang(lang)}
              className={`relative shrink-0 rounded-full px-4 py-2 text-xs font-semibold transition ${
                active ? 'text-[#080A12]' : 'text-[#A4ADC2] hover:text-[#F5F6FA]'
              }`}
            >
              {active && (
                <motion.span
                  layoutId="trending-lang-pill"
                  className="bg-gold-gradient absolute inset-0 rounded-full shadow-[0_6px_22px_-8px_rgba(212,175,95,0.75)]"
                  transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                />
              )}
              {!active && (
                <span className="absolute inset-0 rounded-full border border-white/10 bg-white/[0.025]" />
              )}
              <span className="relative z-10">{lang}</span>
            </button>
          );
        })}
      </div>

      {/* Movie Grid */}
      <div className="mt-8 grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
        {switching ? (
          [0, 1, 2].map((i) => <SkeletonMovieCard key={i} />)
        ) : filteredMovies.length === 0 ? (
          <div className="col-span-full rounded-2xl border border-white/[0.08] bg-[#0B1020]/60 py-12 text-center">
            <p className="text-sm text-[#A4ADC2]">
              No demo titles available in {selectedLang} yet.
            </p>
          </div>
        ) : (
          filteredMovies.map((movie, idx) => (
            <MovieCard key={movie.id} movie={movie} index={idx} />
          ))
        )}
      </div>
    </section>
  );
}
