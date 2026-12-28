import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Info, RefreshCw } from 'lucide-react';
import { PageTransition } from '../components/layout/PageTransition';
import { SectionHeader } from '../components/ui/SectionHeader';
import { SkeletonMovieCard } from '../components/ui/SkeletonCard';
import { DataErrorState } from '../components/ui/DataErrorState';
import { SourceAttribution } from '../components/ui/SourceAttribution';
import { MetadataPreviewCard } from '../components/metadata/MetadataPreviewCard';
import { isAbortError } from '../services/cinemaAdapter';
import {
  fetchMetadataPreview,
  MetadataPreviewError,
} from '../services/metadataPreviewClient';
import type { MetadataPreviewResponse } from '../types/metadataPreview';

type LoadState =
  | { status: 'loading' }
  | { status: 'ready'; data: MetadataPreviewResponse }
  | { status: 'error'; error: MetadataPreviewError };

function formatTimestamp(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  return new Date(ms).toLocaleString('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

/**
 * Internal feature-flagged metadata preview page (`VITE_ENABLE_METADATA_PREVIEW=true`).
 * Displays external movie metadata strictly as returned by `/api/preview/tmdb/movies`.
 * Never falls back to demo movies and never displays prices, showtimes, seats, or booking.
 */
export function MetadataPreviewPage() {
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const abortRef = useRef<AbortController | null>(null);

  const loadPreview = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setState({ status: 'loading' });

    try {
      const data = await fetchMetadataPreview({ signal: controller.signal });
      if (abortRef.current === controller) {
        setState({ status: 'ready', data });
      }
    } catch (err) {
      if (isAbortError(err) || abortRef.current !== controller) return;
      if (err instanceof MetadataPreviewError) {
        setState({ status: 'error', error: err });
      } else {
        setState({
          status: 'error',
          error: new MetadataPreviewError({
            status: 0,
            code: 'UNKNOWN_ERROR',
            message: 'Unable to load external metadata preview.',
            isStale: true,
            fetchedAt: null,
          }),
        });
      }
    }
  }, []);

  useEffect(() => {
    void loadPreview();
    return () => {
      abortRef.current?.abort();
    };
  }, [loadPreview]);

  return (
    <PageTransition>
      <section className="mx-auto max-w-7xl px-4 pb-20 pt-28 sm:px-6 lg:px-8">
        <SectionHeader
          eyebrow="Internal Preview"
          title="External Movie Metadata Preview"
          description="Read-only preview from the server-side metadata endpoint. Does not alter demo listings, canonical movies, showtimes, or prices."
          action={
            <button
              type="button"
              onClick={() => void loadPreview()}
              disabled={state.status === 'loading'}
              className="inline-flex items-center gap-2 rounded-full border border-[#D4AF5F]/45 bg-[#D4AF5F]/10 px-5 py-2.5 text-xs font-semibold text-[#F0D59B] transition hover:bg-[#D4AF5F]/20 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${state.status === 'loading' ? 'animate-spin' : ''}`}
              />
              Refresh Preview
            </button>
          }
        />

        <div className="mt-6 flex items-start gap-3 rounded-2xl border border-[#D4AF5F]/25 bg-[#D4AF5F]/[0.06] px-4 py-3 text-xs leading-relaxed text-[#E6D7B3]">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#D4AF5F]" aria-hidden="true" />
          <p>
            <strong>Metadata Only:</strong> This preview intentionally excludes cinema showtimes,
            ticket prices, convenience fees, taxes, seat availability, and booking links. Missing
            fields are displayed as <em>Not provided</em> or <em>Unverified</em>.
          </p>
        </div>

        {state.status === 'loading' && (
          <div className="mt-8 grid gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {Array.from({ length: 4 }).map((_, idx) => (
              <SkeletonMovieCard key={idx} />
            ))}
          </div>
        )}

        {state.status === 'error' && (
          <div className="mt-8 space-y-4">
            {state.error.isStale && state.error.fetchedAt && (
              <div
                role="status"
                className="flex items-center gap-2 rounded-2xl border border-amber-400/30 bg-amber-500/[0.08] px-4 py-3 text-xs text-amber-200"
              >
                <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>
                  Upstream refresh failed (stale state). Last successful fetch:{' '}
                  <strong>{formatTimestamp(state.error.fetchedAt) ?? state.error.fetchedAt}</strong>
                </span>
              </div>
            )}
            <DataErrorState
              title={
                state.error.isUnconfigured
                  ? 'Metadata preview is not configured'
                  : 'External metadata preview unavailable'
              }
              message={`${state.error.message} (HTTP ${state.error.status || 'network'} · ${state.error.code})`}
              onRetry={() => void loadPreview()}
            />
          </div>
        )}

        {state.status === 'ready' && (
          <div className="mt-8 space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/10 bg-white/[0.03] px-4 py-3 text-xs text-[#B8C0D4]">
              <div className="flex flex-wrap items-center gap-3">
                <span className="rounded-full border border-emerald-400/30 bg-emerald-500/10 px-2.5 py-0.5 font-medium text-emerald-300">
                  {state.data.cache.hit ? 'Cache Hit' : 'Fresh Fetch'}
                </span>
                {state.data.sourceMeta.isStale && (
                  <span className="rounded-full border border-amber-400/30 bg-amber-500/10 px-2.5 py-0.5 font-medium text-amber-200">
                    Stale
                  </span>
                )}
                <span>
                  Fetched:{' '}
                  <strong className="text-[#E6EAF4]">
                    {formatTimestamp(state.data.fetchedAt) ?? state.data.fetchedAt}
                  </strong>
                </span>
                <span>
                  Movies: <strong className="text-[#E6EAF4]">{state.data.movies.length}</strong>
                </span>
                {state.data.duplicatesSkipped > 0 && (
                  <span>Duplicates skipped: {state.data.duplicatesSkipped}</span>
                )}
                {state.data.invalidRecords.length > 0 && (
                  <span className="text-amber-300">
                    Invalid skipped: {state.data.invalidRecords.length}
                  </span>
                )}
              </div>
              <span className="text-[11px] uppercase tracking-wider text-[#8E98B2]">
                Provider: {state.data.providerName}
              </span>
            </div>

            {state.data.movies.length === 0 ? (
              <div className="rounded-3xl border border-white/10 bg-white/[0.02] px-6 py-12 text-center text-sm text-[#A4ADC2]">
                No movies were returned by the metadata preview endpoint.
              </div>
            ) : (
              <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {state.data.movies.map((movie) => (
                  <MetadataPreviewCard key={movie.externalId} movie={movie} />
                ))}
              </div>
            )}

            <div className="rounded-2xl border border-white/[0.08] bg-white/[0.02] px-4 py-3">
              <SourceAttribution sourceMeta={state.data.sourceMeta} />
            </div>
          </div>
        )}
      </section>
    </PageTransition>
  );
}
