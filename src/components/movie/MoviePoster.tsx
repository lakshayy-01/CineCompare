import type { Movie } from '../../types/cinecompare';

interface MoviePosterProps {
  movie: Movie;
  className?: string;
  compact?: boolean;
}

/**
 * Renders the movie's high-resolution poster when available, or a bespoke
 * dark-cinematic gradient canvas with geometric light motif for additional
 * illustrative demo titles (zero broken images, Retina-sharp).
 */
export function MoviePoster({ movie, className = '', compact = false }: MoviePosterProps) {
  if (movie.posterUrl) {
    return (
      <img
        src={movie.posterUrl}
        alt={`${movie.title} demo poster`}
        loading="lazy"
        className={`h-full w-full object-cover ${className}`}
      />
    );
  }

  const theme = movie.posterTheme ?? {
    from: '#161D33',
    via: '#0C1224',
    to: '#06070B',
    glow: movie.accentColor || '#D4AF5F',
    motif: 'rings' as const,
    editionLabel: 'Original Demo',
  };

  return (
    <div
      className={`relative flex h-full w-full flex-col justify-between overflow-hidden ${className}`}
      style={{
        background: `linear-gradient(155deg, ${theme.from} 0%, ${theme.via} 48%, ${theme.to} 100%)`,
      }}
      role="img"
      aria-label={`${movie.title} illustrated demo poster`}
    >
      {/* Ambient cinema glow */}
      <div
        className="pointer-events-none absolute inset-0 opacity-65"
        style={{
          background: `radial-gradient(circle at 52% 38%, ${theme.glow}45 0%, ${theme.glow}14 34%, transparent 68%)`,
        }}
        aria-hidden="true"
      />

      {/* Geometric SVG motif */}
      <svg
        viewBox="0 0 240 360"
        className="pointer-events-none absolute inset-0 h-full w-full opacity-45"
        preserveAspectRatio="xMidYMid slice"
        aria-hidden="true"
      >
        {theme.motif === 'rings' && (
          <>
            <circle cx="120" cy="145" r="76" stroke={theme.glow} strokeWidth="1.2" fill="none" opacity="0.7" />
            <circle cx="120" cy="145" r="54" stroke={theme.glow} strokeWidth="0.9" fill="none" opacity="0.5" />
            <circle cx="120" cy="145" r="24" fill={theme.glow} opacity="0.16" />
          </>
        )}
        {theme.motif === 'horizon' && (
          <>
            <line x1="0" y1="190" x2="240" y2="190" stroke={theme.glow} strokeWidth="1" opacity="0.6" />
            <path d="M55 155 L110 105 L165 155 L110 180 Z" fill={theme.glow} opacity="0.2" stroke={theme.glow} strokeWidth="0.9" />
            <circle cx="165" cy="95" r="22" fill={theme.glow} opacity="0.22" />
          </>
        )}
        {theme.motif === 'monolith' && (
          <>
            <rect x="88" y="72" width="64" height="162" rx="4" fill={theme.glow} opacity="0.12" stroke={theme.glow} strokeWidth="1" />
            <line x1="120" y1="45" x2="120" y2="250" stroke={theme.glow} strokeWidth="0.8" opacity="0.45" />
          </>
        )}
        {theme.motif === 'waves' && (
          <>
            <path d="M0 165 Q60 125 120 165 T240 165" stroke={theme.glow} strokeWidth="1.2" fill="none" opacity="0.7" />
            <path d="M0 190 Q60 150 120 190 T240 190" stroke={theme.glow} strokeWidth="1" fill="none" opacity="0.5" />
            <path d="M0 215 Q60 175 120 215 T240 215" stroke={theme.glow} strokeWidth="0.8" fill="none" opacity="0.3" />
          </>
        )}
        {theme.motif === 'lantern' && (
          <>
            <circle cx="120" cy="138" r="46" fill={theme.glow} opacity="0.18" />
            <rect x="94" y="112" width="52" height="52" rx="26" stroke={theme.glow} strokeWidth="1.2" fill="none" />
            <path d="M40 215 L200 215" stroke={theme.glow} strokeWidth="1" opacity="0.4" />
          </>
        )}
        {theme.motif === 'prism' && (
          <>
            <polygon points="120,76 184,192 56,192" stroke={theme.glow} strokeWidth="1.2" fill={theme.glow} fillOpacity="0.1" />
            <polygon points="120,104 162,182 78,182" stroke={theme.glow} strokeWidth="0.9" fill="none" opacity="0.6" />
          </>
        )}
      </svg>

      {/* Subtle film grain dots */}
      <div className="film-grain pointer-events-none absolute inset-0 opacity-45" aria-hidden="true" />

      {!compact && (
        <div className="relative z-10 flex h-full flex-col justify-end p-5">
          <p
            className="text-[10px] font-semibold uppercase tracking-[0.2em]"
            style={{ color: theme.glow }}
          >
            {theme.editionLabel}
          </p>
          <p className="mt-2 font-display text-2xl font-semibold leading-tight text-[#F7F8FC] drop-shadow-[0_4px_18px_rgba(0,0,0,0.85)]">
            {movie.title}
          </p>
          <p className="mt-1.5 text-[11px] text-[#C6CDE0]/85 line-clamp-2">
            {movie.tagline}
          </p>
        </div>
      )}
    </div>
  );
}
