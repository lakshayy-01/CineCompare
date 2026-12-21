import { useEffect, useMemo, useState } from 'react';
import { PageTransition } from '../components/layout/PageTransition';
import { HeroSection } from '../components/home/HeroSection';
import { TrendingSection } from '../components/home/TrendingSection';
import { NowShowingSection } from '../components/home/NowShowingSection';
import { ComingSoonSection } from '../components/home/ComingSoonSection';
import { BrowseLanguagesSection } from '../components/home/BrowseLanguagesSection';
import { BrowseGenresSection } from '../components/home/BrowseGenresSection';
import { NearbyCinemasSection } from '../components/home/NearbyCinemasSection';
import { BestDealsSection } from '../components/home/BestDealsSection';
import { HowItWorksSection } from '../components/home/HowItWorksSection';
import { useLocation } from '../context/LocationContext';
import { activeAdapter } from '../services/adapterFactory';
import { isAbortError } from '../services/cinemaAdapter';
import { DataErrorState } from '../components/ui/DataErrorState';
import { RouteFallback } from '../components/ui/RouteFallback';
import {
  getComingSoonMovies,
  getFeaturedMovies,
  getNowShowingInCity,
} from '../utils/movieDiscovery';
import type { Cinema, DealHighlight, Movie } from '../types/cinecompare';

export function HomePage() {
  const { selectedCity, selectedLocality, activeDistanceOrigin } = useLocation();
  const [movies, setMovies] = useState<Movie[]>([]);
  const [cinemas, setCinemas] = useState<Cinema[]>([]);
  const [deals, setDeals] = useState<DealHighlight[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    activeAdapter
      .getMovies({ cityId: selectedCity.id, signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted) return;
        setMovies(data);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || isAbortError(err)) return;
        setError(err instanceof Error ? err.message : 'Could not load featured demo movies.');
        setLoading(false);
      });

    return () => {
      controller.abort();
    };
  }, [selectedCity.id, retryCount]);

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      activeAdapter.getCinemasByCity({
        cityId: selectedCity.id,
        locality: selectedLocality,
        coordinates: activeDistanceOrigin.coordinates,
        originLabel: activeDistanceOrigin.originLabel,
        signal: controller.signal,
      }),
      activeAdapter.getDealsByCity(selectedCity.id, selectedLocality, {
        signal: controller.signal,
      }),
    ])
      .then(([cityCinemas, cityDeals]) => {
        if (controller.signal.aborted) return;
        setCinemas(cityCinemas);
        setDeals(cityDeals);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || isAbortError(err)) return;
        setError((prev) =>
          prev ?? (err instanceof Error ? err.message : 'Could not load city demo data.')
        );
      });
    return () => {
      controller.abort();
    };
  }, [
    selectedCity.id,
    selectedLocality,
    activeDistanceOrigin.coordinates,
    activeDistanceOrigin.originLabel,
    retryCount,
  ]);

  const featuredMovies = useMemo(() => {
    const feat = getFeaturedMovies(movies);
    return feat.length > 0 ? feat : movies.slice(0, 4);
  }, [movies]);

  const nowShowingMovies = useMemo(
    () => getNowShowingInCity(movies, selectedCity.id),
    [movies, selectedCity.id]
  );

  const comingSoonMovies = useMemo(() => getComingSoonMovies(movies), [movies]);

  if (loading && movies.length === 0) {
    return <RouteFallback />;
  }

  if (error && movies.length === 0) {
    return (
      <PageTransition>
        <div className="mx-auto max-w-4xl px-4 py-32 sm:px-6 lg:px-8">
          <DataErrorState
            title="Could not load homepage showcase"
            message={error}
            onRetry={() => setRetryCount((n) => n + 1)}
          />
        </div>
      </PageTransition>
    );
  }

  return (
    <PageTransition>
      {error && (
        <div className="mx-auto max-w-7xl px-4 pt-24 sm:px-6 lg:px-8">
          <DataErrorState
            title="Some city listings could not load"
            message={error}
            onRetry={() => setRetryCount((n) => n + 1)}
          />
        </div>
      )}
      <HeroSection featuredMovies={featuredMovies} />
      <TrendingSection movies={movies} />
      <NowShowingSection movies={nowShowingMovies} />
      <ComingSoonSection movies={comingSoonMovies} />
      <BrowseLanguagesSection movies={movies} />
      <BrowseGenresSection movies={movies} />
      <NearbyCinemasSection cinemas={cinemas} />
      <BestDealsSection deals={deals} />
      <HowItWorksSection />
    </PageTransition>
  );
}
