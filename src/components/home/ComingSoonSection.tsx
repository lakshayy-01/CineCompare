import { Link } from 'react-router-dom';
import { ArrowRight, Calendar } from 'lucide-react';
import type { Movie } from '../../types/cinecompare';
import { SectionHeader } from '../ui/SectionHeader';
import { MovieCard } from '../movie/MovieCard';

export function ComingSoonSection({ movies }: { movies: Movie[] }) {
  if (movies.length === 0) return null;

  return (
    <section
      id="coming-soon"
      className="mx-auto max-w-7xl px-4 py-20 sm:px-6 lg:px-8 lg:py-24"
    >
      <SectionHeader
        eyebrow="Upcoming · Demo Slate"
        title="Coming Soon to Theatres"
        description="Upcoming illustrative demo titles with scheduled release dates. Showtimes and ticket totals appear once authorized listings go live."
        action={
          <Link
            to="/movies?status=coming_soon"
            className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#F0D59B] transition hover:text-[#FAF0D7]"
          >
            <Calendar className="h-4 w-4" />
            All upcoming ({movies.length})
            <ArrowRight className="h-4 w-4" />
          </Link>
        }
      />

      <div className="mt-10 grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
        {movies.map((movie, idx) => (
          <MovieCard key={movie.id} movie={movie} index={idx} />
        ))}
      </div>
    </section>
  );
}
