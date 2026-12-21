import { Link } from 'react-router-dom';
import {
  Clapperboard,
  Flame,
  Ghost,
  Heart,
  Laugh,
  Orbit,
  Sparkles,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import type { Movie } from '../../types/cinecompare';
import { MOVIE_GENRES, countMoviesByGenre } from '../../utils/movieDiscovery';
import { SectionHeader } from '../ui/SectionHeader';
import { RevealOnScroll } from '../ui/RevealOnScroll';

const GENRE_META: Record<string, { icon: LucideIcon; gradient: string; accent: string }> = {
  Action: {
    icon: Flame,
    gradient: 'from-amber-950/55 via-[#101629] to-[#0A0E1B]',
    accent: '#F59E0B',
  },
  Comedy: {
    icon: Laugh,
    gradient: 'from-yellow-950/45 via-[#101629] to-[#0A0E1B]',
    accent: '#FACC15',
  },
  Drama: {
    icon: Clapperboard,
    gradient: 'from-slate-800/45 via-[#101629] to-[#0A0E1B]',
    accent: '#D4AF5F',
  },
  Thriller: {
    icon: Zap,
    gradient: 'from-indigo-950/60 via-[#101629] to-[#0A0E1B]',
    accent: '#818CF8',
  },
  Horror: {
    icon: Ghost,
    gradient: 'from-rose-950/55 via-[#101629] to-[#0A0E1B]',
    accent: '#FB7185',
  },
  Romance: {
    icon: Heart,
    gradient: 'from-pink-950/45 via-[#101629] to-[#0A0E1B]',
    accent: '#F472B6',
  },
  'Sci-Fi': {
    icon: Orbit,
    gradient: 'from-cyan-950/55 via-[#101629] to-[#0A0E1B]',
    accent: '#22D3EE',
  },
  Animation: {
    icon: Sparkles,
    gradient: 'from-violet-950/55 via-[#101629] to-[#0A0E1B]',
    accent: '#C084FC',
  },
};

export function BrowseGenresSection({ movies }: { movies: Movie[] }) {
  const counts = countMoviesByGenre(movies);

  return (
    <section
      id="genres"
      className="mx-auto max-w-7xl px-4 py-20 sm:px-6 lg:px-8 lg:py-24"
    >
      <SectionHeader
        eyebrow="Browse By Mood"
        title="Explore Genres"
        description="Jump straight into the stories you love—filters combine seamlessly across languages and release status."
      />

      <div className="mt-10 grid grid-cols-2 gap-3.5 sm:grid-cols-4">
        {MOVIE_GENRES.map((genre, idx) => {
          const meta = GENRE_META[genre] ?? GENRE_META.Drama;
          const Icon = meta.icon;
          return (
            <RevealOnScroll key={genre} delay={idx * 0.04}>
              <Link
                to={`/movies?genre=${encodeURIComponent(genre)}`}
                className={`group relative flex h-full flex-col justify-between overflow-hidden rounded-2xl border border-white/[0.08] bg-gradient-to-br ${meta.gradient} p-5 transition-all duration-300 hover:border-[#D4AF5F]/45 hover:shadow-[0_24px_60px_-24px_rgba(0,0,0,0.85)]`}
              >
                <span
                  className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/10 bg-black/35 backdrop-blur-sm transition group-hover:scale-105"
                  style={{ color: meta.accent }}
                >
                  <Icon className="h-4.5 w-4.5" />
                </span>
                <div className="mt-6">
                  <h3 className="font-display text-xl font-semibold text-[#F5F6FA] group-hover:text-[#F0D59B]">
                    {genre}
                  </h3>
                  <p className="mt-1 tabular-nums text-[11px] text-[#9AA4BC]">
                    {counts[genre] ?? 0} demo {counts[genre] === 1 ? 'film' : 'films'}
                  </p>
                </div>
              </Link>
            </RevealOnScroll>
          );
        })}
      </div>
    </section>
  );
}
