import type { SourceMeta } from '../../types/cinecompare';
import { formatFetchedAt, sanitizeHttpsUrl } from '../../utils/source';

interface SourceAttributionProps {
  sourceMeta?: SourceMeta | null;
  className?: string;
}

/**
 * Renders mandatory third-party provider attribution (e.g., TMDB notice & link)
 * and IST freshness metadata (`fetchedAt` / stale indicator) for non-demo items.
 * Renders nothing in default demo mode unless `attributionText` is supplied,
 * keeping existing demo screens unchanged.
 */
export function SourceAttribution({ sourceMeta, className = '' }: SourceAttributionProps) {
  if (!sourceMeta) return null;

  const text = sourceMeta.attributionText?.trim() || null;
  const url = sanitizeHttpsUrl(sourceMeta.attributionUrl);
  const updatedLabel = !sourceMeta.isDemo ? formatFetchedAt(sourceMeta.fetchedAt) : null;

  if (!text && !updatedLabel) return null;

  return (
    <p
      className={`text-[11px] leading-relaxed text-[#949FB6] ${className}`}
      data-provider={sourceMeta.providerName ?? undefined}
    >
      {text && (
        <>
          {text}{' '}
          {url && (
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              className="text-[#F0D59B] underline decoration-[#D4AF5F]/50 underline-offset-2 transition hover:text-[#FAF0D7]"
            >
              Source
            </a>
          )}
        </>
      )}
      {updatedLabel && (
        <span className={`${text ? 'ml-1.5 ' : ''}text-[#7D87A0]`}>
          {text ? '· ' : ''}Updated {updatedLabel}
          {sourceMeta.isStale ? ' (stale)' : ''}
        </span>
      )}
    </p>
  );
}
