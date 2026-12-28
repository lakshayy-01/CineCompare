import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { ArrowRight, Bookmark, Calendar, Star } from 'lucide-react';
import type { Movie } from '../../types/cinecompare';
import { useLocation } from '../../context/LocationContext';
import { useWatchlist } from '../../context/WatchlistContext';
import { formatCertification, formatInr, formatRuntime } from '../../utils/format';
import { MoviePoster } from './MoviePoster';

interface MovieCardProps {
  movie: Movie;
  index?: number;
}

export function MovieCard({ movie, index = 0 }: MovieCardProps) {
  const { selectedCity } = useLocation();
  const { isMovieSaved, toggleMovie } = useWatchlist();
  const isUpcoming = movie.releaseStatus === 'coming_soon';
  const saved = isMovieSaved(movie.slug);
  const isDemo = movie.sourceMeta?.isDemo ?? movie.isDemo;
  const hasLowestTotal = typeof movie.lowestTotalInr === 'number' && Number.isFinite(movie.lowestTotalInr);
  const inSelectedCity = movie.lowestTotalInSelectedCity !== false;

  return (
    <motion.article
      initial={{ opacity: 0, y: 20 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, amount: 0.12 }}
      transition={{ duration: 0.52, delay: Math.min(index * 0.05, 0.25), ease: [0.22, 1, 0.36, 1] }}
      className="card-surface-interactive group relative flex flex-col overflow-hidden rounded-2xl"
    >
      {/* Poster with zoom on hover */}
      <Link
        to={`/movies/${movie.slug}`}
        className="relative block aspect-[2/3] w-full overflow-hidden bg-[#0A0F1F]"
        aria-label={`View details for ${movie.title}`}
      >
        <MoviePoster
          movie={movie}
          className="transition-transform duration-700 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:scale-[1.06]"
        />
        <div
          className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#0C1120] via-[#0C1120]/15 to-transparent"
          aria-hidden="true"
        />

        {/* Top badges: Release Status + Rating (if available) */}
        <div className="absolute inset-x-3 top-3 flex items-center justify-between gap-2">
          <span
            className={`rounded-full border px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider backdrop-blur-md ${
              isUpcoming
                ? 'border-sky-300/35 bg-[#091829]/80 text-sky-200'
                : 'border-[#D4AF5F]/40 bg-[#0A0E1C]/80 text-[#F0D59B]'
            }`}
          >
            {isUpcoming ? 'Coming Soon' : 'Now Showing'}
          </span>

          {movie.rating !== null ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-white/15 bg-[#06070B]/75 px-2.5 py-1 text-[11px] font-semibold text-[#F5E1B5] backdrop-blur-md">
              <Star className="h-3 w-3 fill-[#D4AF5F] text-[#D4AF5F]" />
              <span className="tabular-nums">{movie.rating.toFixed(1)}</span>
            </span>
          ) : (
            <span className="rounded-full border border-white/15 bg-[#06070B]/70 px-2.5 py-1 text-[10px] font-medium text-[#C6CDE0] backdrop-blur-md">
              {formatCertification(movie.certification)}
            </span>
          )}
        </div>

        {/* Bottom format strip */}
        <div className="absolute bottom-3 left-3 right-3 flex flex-wrap items-center gap-1.5">
          {movie.formats.slice(0, 2).map((fmt) => (
            <span
              key={fmt}
              className="rounded-md border border-[#D4AF5F]/30 bg-[#070A14]/75 px-2 py-0.5 text-[10px] font-semibold tracking-wide text-[#F0D59B] backdrop-blur-md"
            >
              {fmt}
            </span>
          ))}
        </div>
      </Link>

      {/* Details */}
      <div className="flex flex-1 flex-col p-4">
        <div className="flex items-start justify-between gap-2">
          <Link
            to={`/movies/${movie.slug}`}
            className="font-display text-lg font-semibold leading-snug text-[#F5F6FA] transition group-hover:text-[#F0D59B]"
          >
            {movie.title}
          </Link>
          <button
            type="button"
            onClick={() => toggleMovie(movie.slug)}
            aria-pressed={saved}
            aria-label={saved ? `Remove ${movie.title} from saved movies` : `Save ${movie.title} on this device`}
            title={saved ? 'Saved on this device (click to remove)' : 'Save on this device'}
            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full border transition ${
              saved
                ? 'border-[#D4AF5F]/70 bg-[#D4AF5F]/18 text-[#F0D59B]'
                : 'border-white/10 bg-white/[0.03] text-[#8E98B2] hover:border-[#D4AF5F]/45 hover:text-[#F0D59B]'
            }`}
          >
            <Bookmark className={`h-3.5 w-3.5 ${saved ? 'fill-[#D4AF5F]' : ''}`} />
          </button>
        </div>

        <p className="mt-1 text-xs text-[#9AA4BC]">{movie.genres.slice(0, 2).join(' · ')}</p>

        <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[#7D87A0]">
          <span>{movie.primaryLanguage}</span>
          {movie.languages.length > 1 && (
            <span className="text-[#6C768E]">+{movie.languages.length - 1}</span>
          )}
          <span aria-hidden="true">•</span>
          <span className="tabular-nums">{formatRuntime(movie.durationMinutes)}</span>
        </div>

        <div className="mt-auto flex items-end justify-between gap-3 border-t border-white/[0.06] pt-4">
          {isUpcoming ? (
            <div>
              <p className="text-[10px] uppercase tracking-[0.14em] text-[#7D87A0]">Release</p>
              <p className="mt-0.5 inline-flex items-center gap-1 text-xs font-semibold text-sky-200">
                <Calendar className="h-3 w-3" />
                {movie.releaseDateLabel}
              </p>
            </div>
          ) : (
            <div
              title={
                hasLowestTotal
                  ? inSelectedCity
                    ? `Lowest ${isDemo ? 'demo ' : ''}final total in ${selectedCity.name} (incl. fee & tax)`
                    : `Lowest ${isDemo ? 'demo ' : ''}final total across available cities (incl. fee & tax)`
                  : isDemo
                    ? 'Demo price unavailable'
                    : 'Price unavailable'
              }
            >
              <p className="text-[10px] uppercase tracking-[0.14em] text-[#7D87A0]">
                {hasLowestTotal && !inSelectedCity
                  ? isDemo
                    ? 'Other cities (demo)'
                    : 'Other cities'
                  : isDemo
                    ? 'Demo total from'
                    : 'Total from'}
              </p>
              <p className="tabular-nums text-base font-bold text-[#F5F6FA]">
                {hasLowestTotal
                  ? formatInr(movie.lowestTotalInr!)
                  : movie.startingPriceInr !== null
                    ? formatInr(movie.startingPriceInr)
                    : 'TBD'}
              </p>
            </div>
          )}

          <Link
            to={`/movies/${movie.slug}`}
            className="inline-flex items-center gap-1.5 rounded-full border border-[#D4AF5F]/40 bg-[#D4AF5F]/10 px-3.5 py-2 text-xs font-semibold text-[#F0D59B] transition-all duration-300 group-hover:border-[#D4AF5F] group-hover:bg-gold-gradient group-hover:text-[#080A12]"
          >
            <span>View Details</span>
            <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
          </Link>
        </div>
      </div>
    </motion.article>
  );
}
