import { Link } from 'react-router-dom';
import { ArrowUpRight, Languages } from 'lucide-react';
import type { Movie } from '../../types/cinecompare';
import { MOVIE_LANGUAGES, countMoviesByLanguage } from '../../utils/movieDiscovery';
import { SectionHeader } from '../ui/SectionHeader';
import { RevealOnScroll } from '../ui/RevealOnScroll';

const NATIVE_SCRIPTS: Record<string, string> = {
  Hindi: 'हिन्दी',
  English: 'English',
  Tamil: 'தமிழ்',
  Telugu: 'తెలుగు',
  Malayalam: 'മലയാളം',
  Kannada: 'ಕನ್ನಡ',
  Punjabi: 'ਪੰਜਾਬੀ',
  Bengali: 'বাংলা',
};

export function BrowseLanguagesSection({ movies }: { movies: Movie[] }) {
  const counts = countMoviesByLanguage(movies);

  return (
    <section
      id="languages"
      className="relative border-t border-white/[0.06] bg-[#070B16]/65 py-20 lg:py-24"
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <SectionHeader
          eyebrow="Browse By Language"
          title="Popular Languages"
          description="Explore regional and global cinema from our illustrative demo catalog."
        />

        <div className="mt-10 grid grid-cols-2 gap-3.5 sm:grid-cols-4">
          {MOVIE_LANGUAGES.map((lang, idx) => (
            <RevealOnScroll key={lang} delay={idx * 0.04}>
              <Link
                to={`/movies?language=${encodeURIComponent(lang)}`}
                className="card-surface-interactive group flex h-full flex-col justify-between rounded-2xl p-5"
              >
                <div className="flex items-start justify-between">
                  <Languages className="h-4 w-4 text-[#D4AF5F]/80 transition group-hover:text-[#F0D59B]" />
                  <ArrowUpRight className="h-4 w-4 text-[#6C768E] transition group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-[#F0D59B]" />
                </div>
                <div className="mt-5">
                  <p className="text-xs text-[#9AA4BC]">{NATIVE_SCRIPTS[lang] ?? lang}</p>
                  <h3 className="mt-0.5 font-display text-xl font-semibold text-[#F5F6FA] group-hover:text-[#F0D59B]">
                    {lang}
                  </h3>
                  <p className="mt-1 tabular-nums text-[11px] text-[#7D87A0]">
                    {counts[lang] ?? 0} demo {counts[lang] === 1 ? 'title' : 'titles'}
                  </p>
                </div>
              </Link>
            </RevealOnScroll>
          ))}
        </div>
      </div>
    </section>
  );
}
