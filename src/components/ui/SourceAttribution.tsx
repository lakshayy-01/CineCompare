import type { SourceMeta } from '../../types/cinecompare';

interface SourceAttributionProps {
  sourceMeta?: SourceMeta | null;
  className?: string;
}

/**
 * Renders mandatory third-party provider attribution (e.g., TMDB notice & link)
 * strictly when `sourceMeta.attributionText` is supplied by the active provider.
 * Renders nothing in default demo mode so existing demo screens stay unchanged.
 */
export function SourceAttribution({ sourceMeta, className = '' }: SourceAttributionProps) {
  const text = sourceMeta?.attributionText?.trim();
  if (!text) return null;

  const url = sourceMeta?.attributionUrl?.startsWith('https://')
    ? sourceMeta.attributionUrl
    : null;

  return (
    <p
      className={`text-[11px] leading-relaxed text-[#949FB6] ${className}`}
      data-provider={sourceMeta?.providerName ?? undefined}
    >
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
    </p>
  );
}
