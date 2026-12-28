import { useState } from 'react';
import { Calendar, Clock, Film, ShieldCheck, Star } from 'lucide-react';
import type { MetadataPreviewMovie } from '../../types/metadataPreview';

interface MetadataPreviewCardProps {
  movie: MetadataPreviewMovie;
}

/**
 * Displays strictly verified fields returned by the external metadata preview API.
 * Missing runtime, rating, certification, or poster are shown explicitly as
 * "Not provided" or "Unverified" — never fabricated or equated with other labels.
 * Contains zero ticket prices, showtimes, seat availability, or booking actions.
 */
export function MetadataPreviewCard({ movie }: MetadataPreviewCardProps) {
  const [imageFailed, setImageFailed] = useState(false);

  const safePosterUrl =
    !imageFailed &&
    typeof movie.posterUrl === 'string' &&
    movie.posterUrl.startsWith('https://')
      ? movie.posterUrl
      : null;

  const runtimeLabel =
    typeof movie.durationMinutes === 'number' &&
    Number.isInteger(movie.durationMinutes) &&
    movie.durationMinutes > 0
      ? `${movie.durationMinutes} min`
      : 'Not provided';

  const certificationLabel =
    typeof movie.certification === 'string' && movie.certification.trim().length > 0
      ? movie.certification.trim()
      : 'Unverified';

  const ratingLabel =
    typeof movie.rating === 'number' && Number.isFinite(movie.rating) && movie.rating > 0
      ? `${movie.rating.toFixed(1)} / 10`
      : 'Not provided';

  const languageLabel =
    movie.primaryLanguage && movie.primaryLanguage !== 'Unknown'
      ? movie.primaryLanguage
      : movie.originalLanguage
        ? movie.originalLanguage.toUpperCase()
        : 'Not provided';

  const overviewText =
    movie.overview && movie.overview.trim().length > 0
      ? movie.overview.trim()
      : 'Not provided';

  return (
    <article className="flex h-full flex-col overflow-hidden rounded-3xl border border-white/10 bg-[#0B1020]/85 shadow-[0_20px_50px_rgba(0,0,0,0.45)] transition hover:border-[#D4AF5F]/35">
      <div className="relative aspect-[2/3] w-full overflow-hidden bg-[#060913]">
        {safePosterUrl ? (
          <img
            src={safePosterUrl}
            alt={`${movie.title} poster`}
            loading="lazy"
            onError={() => setImageFailed(true)}
            className="h-full w-full object-cover"
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center text-[#8E98B2]">
            <Film className="h-8 w-8 text-[#D4AF5F]/60" aria-hidden="true" />
            <span className="text-xs font-medium">Poster: Not provided</span>
          </div>
        )}

        <div className="absolute inset-x-3 top-3 flex items-center justify-between gap-2">
          <span className="rounded-full border border-[#D4AF5F]/40 bg-[#060913]/85 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-[#F0D59B] backdrop-blur-md">
            Metadata Only
          </span>
          <span className="rounded-full border border-white/15 bg-[#060913]/85 px-2.5 py-1 text-[10px] font-medium text-[#D2D8E6] backdrop-blur-md">
            {movie.releaseStatus === 'coming_soon' ? 'Coming Soon' : 'Now Showing'}
          </span>
        </div>
      </div>

      <div className="flex flex-1 flex-col gap-3 p-5">
        <div>
          <h2 className="font-display text-lg font-semibold leading-snug text-[#F5F6FA]">
            {movie.title}
          </h2>
          {movie.tagline && movie.tagline.trim().length > 0 && (
            <p className="mt-1 text-xs italic text-[#A4ADC2]">{movie.tagline.trim()}</p>
          )}
        </div>

        <dl className="grid grid-cols-2 gap-2.5 rounded-2xl border border-white/[0.06] bg-white/[0.02] p-3 text-xs">
          <div>
            <dt className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-[#8E98B2]">
              <Calendar className="h-3 w-3 text-[#D4AF5F]" aria-hidden="true" />
              Release
            </dt>
            <dd className="mt-0.5 font-medium text-[#E6EAF4]">{movie.releaseDate}</dd>
          </div>
          <div>
            <dt className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-[#8E98B2]">
              <Clock className="h-3 w-3 text-[#D4AF5F]" aria-hidden="true" />
              Runtime
            </dt>
            <dd
              className={`mt-0.5 font-medium ${
                runtimeLabel === 'Not provided' ? 'text-[#949FB6]' : 'text-[#E6EAF4]'
              }`}
            >
              {runtimeLabel}
            </dd>
          </div>
          <div>
            <dt className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-[#8E98B2]">
              <ShieldCheck className="h-3 w-3 text-[#D4AF5F]" aria-hidden="true" />
              IN CBFC
            </dt>
            <dd
              className={`mt-0.5 font-medium ${
                certificationLabel === 'Unverified' ? 'text-amber-300/90' : 'text-[#F0D59B]'
              }`}
            >
              {certificationLabel}
            </dd>
          </div>
          <div>
            <dt className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-[#8E98B2]">
              <Star className="h-3 w-3 text-[#D4AF5F]" aria-hidden="true" />
              Rating
            </dt>
            <dd
              className={`mt-0.5 font-medium ${
                ratingLabel === 'Not provided' ? 'text-[#949FB6]' : 'text-[#E6EAF4]'
              }`}
            >
              {ratingLabel}
            </dd>
          </div>
        </dl>

        <div className="space-y-1.5 text-xs text-[#B8C0D4]">
          <p>
            <span className="text-[#8E98B2]">Language:</span> {languageLabel}
          </p>
          <p>
            <span className="text-[#8E98B2]">Genres:</span>{' '}
            {movie.genres.length > 0 ? movie.genres.join(', ') : 'Not provided'}
          </p>
          {movie.director && movie.director.trim().length > 0 && (
            <p>
              <span className="text-[#8E98B2]">Director:</span> {movie.director.trim()}
            </p>
          )}
          {movie.cast.length > 0 && (
            <p>
              <span className="text-[#8E98B2]">Cast:</span> {movie.cast.join(', ')}
            </p>
          )}
        </div>

        <p className="mt-auto line-clamp-4 text-xs leading-relaxed text-[#9AA5BD]">
          {overviewText}
        </p>

        <p className="border-t border-white/[0.06] pt-2.5 text-[10px] text-[#7E88A3]">
          External ID: {movie.externalId} · No showtimes, prices, or seats included
        </p>
      </div>
    </article>
  );
}
