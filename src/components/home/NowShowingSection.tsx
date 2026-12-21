import { Link } from 'react-router-dom';
import { ArrowRight, MapPin } from 'lucide-react';
import type { Movie } from '../../types/cinecompare';
import { useLocation } from '../../context/LocationContext';
import { SectionHeader } from '../ui/SectionHeader';
import { DetectedLocationBanner } from '../ui/DetectedLocationBanner';
import { MovieCard } from '../movie/MovieCard';

export function NowShowingSection({ movies }: { movies: Movie[] }) {
  const { selectedCity, displayLocationLabel, openLocationModal } = useLocation();

  return (
    <section
      id="now-showing"
      className="relative border-t border-white/[0.06] bg-[#080C18]/55 py-20 lg:py-24"
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <DetectedLocationBanner className="mb-8" />

        <SectionHeader
          eyebrow={`Now Showing · ${displayLocationLabel} (Demo)`}
          title={`Playing in ${selectedCity.name}`}
          description={`Illustrative demo listings currently marked as playing in ${selectedCity.name}. Change your city anytime to preview local availability.`}
          action={
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={openLocationModal}
                className="inline-flex items-center gap-1.5 rounded-full border border-white/12 bg-white/[0.04] px-4 py-2 text-xs font-semibold text-[#E2E7F2] transition hover:border-[#D4AF5F]/50 hover:text-[#F0D59B]"
              >
                <MapPin className="h-3.5 w-3.5 text-[#D4AF5F]" />
                Change location
              </button>
              <Link
                to="/movies?status=now_showing"
                className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#F0D59B] transition hover:text-[#FAF0D7]"
              >
                View all ({movies.length})
                <ArrowRight className="h-4 w-4" />
              </Link>
            </div>
          }
        />

        {movies.length === 0 ? (
          <div className="mt-10 rounded-3xl border border-dashed border-white/15 bg-[#0B1020]/50 px-6 py-14 text-center">
            <p className="font-display text-2xl text-[#F5F6FA]">
              No demo films marked for {selectedCity.name}
            </p>
            <button
              type="button"
              onClick={openLocationModal}
              className="mt-5 rounded-full border border-[#D4AF5F]/45 bg-[#D4AF5F]/12 px-5 py-2 text-xs font-semibold text-[#F0D59B]"
            >
              Switch demo city
            </button>
          </div>
        ) : (
          <div className="mt-10 grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
            {movies.slice(0, 4).map((movie, idx) => (
              <MovieCard key={movie.id} movie={movie} index={idx} />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
