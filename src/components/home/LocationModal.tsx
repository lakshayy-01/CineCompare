import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertCircle,
  Check,
  Compass,
  Info,
  Loader2,
  MapPin,
  Navigation,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import { useLocation } from '../../context/LocationContext';

interface SearchSuggestion {
  id: string;
  kind: 'city' | 'locality';
  cityId: string;
  cityName: string;
  state: string;
  locality: string;
  label: string;
  subtitle: string;
}

export function LocationModal() {
  const {
    cities,
    citiesLoading,
    citiesError,
    reloadCities,
    selectedCity,
    selectedLocality,
    detectedLocation,
    isDetectedCityUnsupported,
    isPreviewingDifferentCity,
    displayLocationLabel,
    geoStatus,
    geoError,
    setCityId,
    setLocality,
    selectCityAndLocality,
    requestCurrentLocation,
    clearDetectedLocation,
    clearGeoError,
    resetLocation,
    isLocationModalOpen,
    closeLocationModal,
  } = useLocation();

  const [query, setQuery] = useState('');
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isLocationModalOpen) {
      setQuery('');
      setHighlightedIndex(-1);
      return;
    }
    const focusTimer = window.setTimeout(() => inputRef.current?.focus(), 60);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeLocationModal();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('keydown', onKey);
    };
  }, [isLocationModalOpen, closeLocationModal]);

  const suggestions = useMemo<SearchSuggestion[]>(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];

    const cityHits: SearchSuggestion[] = [];
    const localityHits: SearchSuggestion[] = [];

    for (const city of cities) {
      const matchesCity =
        city.name.toLowerCase().includes(q) ||
        city.state.toLowerCase().includes(q) ||
        (city.aliases?.some((alias) => alias.toLowerCase().includes(q)) ?? false);

      if (matchesCity) {
        cityHits.push({
          id: `city-${city.id}`,
          kind: 'city',
          cityId: city.id,
          cityName: city.name,
          state: city.state,
          locality: 'All areas',
          label: city.name,
          subtitle: `${city.state} · ${city.cinemaCountLabel}`,
        });
      }

      for (const area of city.popularLocalities) {
        if (area.toLowerCase().includes(q)) {
          localityHits.push({
            id: `loc-${city.id}-${area}`,
            kind: 'locality',
            cityId: city.id,
            cityName: city.name,
            state: city.state,
            locality: area,
            label: area,
            subtitle: `${city.name}, ${city.state}`,
          });
        }
      }
    }

    return [...cityHits, ...localityHits].slice(0, 10);
  }, [cities, query]);

  const filteredCities = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return cities;
    return cities.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.state.toLowerCase().includes(q) ||
        (c.aliases?.some((alias) => alias.toLowerCase().includes(q)) ?? false) ||
        c.popularLocalities.some((l) => l.toLowerCase().includes(q))
    );
  }, [cities, query]);

  const handleSelectSuggestion = (item: SearchSuggestion) => {
    selectCityAndLocality(item.cityId, item.locality);
    setQuery('');
    setHighlightedIndex(-1);
    if (item.kind === 'locality') {
      closeLocationModal();
    }
  };

  const handleInputKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (suggestions.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightedIndex((prev) => (prev + 1) % suggestions.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedIndex((prev) => (prev <= 0 ? suggestions.length - 1 : prev - 1));
    } else if (e.key === 'Enter' && highlightedIndex >= 0 && suggestions[highlightedIndex]) {
      e.preventDefault();
      handleSelectSuggestion(suggestions[highlightedIndex]);
    }
  };

  const isLocating = geoStatus === 'locating' || geoStatus === 'geocoding';
  const detectedFullText = detectedLocation
    ? [detectedLocation.locality, detectedLocation.city, detectedLocation.state]
        .filter(Boolean)
        .join(', ')
    : '';
  const matchedDetectedCity = detectedLocation?.matchedDemoCityId
    ? cities.find((c) => c.id === detectedLocation.matchedDemoCityId) ?? null
    : null;

  return (
    <AnimatePresence>
      {isLocationModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="location-modal-title"
        >
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.22 }}
            onClick={closeLocationModal}
            className="absolute inset-0 bg-black/78 backdrop-blur-md"
          />

          <motion.div
            initial={{ opacity: 0, scale: 0.95, y: 16 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 10 }}
            transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
            className="relative z-10 flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-3xl border border-white/12 bg-[#0A0F1F]/97 shadow-[0_32px_100px_-16px_rgba(0,0,0,0.92)] backdrop-blur-2xl"
          >
            {/* Header */}
            <div className="flex shrink-0 items-start justify-between border-b border-white/[0.08] px-5 py-4 sm:px-6 sm:py-5">
              <div>
                <p className="text-[10.5px] font-semibold uppercase tracking-[0.22em] text-[#D4AF5F]">
                  Location &amp; Demo Preview
                </p>
                <h2
                  id="location-modal-title"
                  className="mt-1 font-display text-2xl font-semibold text-[#F5F6FA]"
                >
                  Where are you watching?
                </h2>
              </div>
              <button
                type="button"
                onClick={closeLocationModal}
                aria-label="Close location selector"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-white/10 text-[#A4ADC2] transition hover:border-[#D4AF5F]/50 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Scrollable Body */}
            <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5 sm:px-6">
              {/* Currently Selected Demo Preview Summary */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#D4AF5F]/35 bg-[#D4AF5F]/[0.08] px-4 py-3">
                <div className="flex items-center gap-3">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#D4AF5F]/18 text-[#F0D59B]">
                    <MapPin className="h-4 w-4" />
                  </span>
                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-[#D4AF5F]">
                      Active demo preview
                    </p>
                    <p className="text-sm font-semibold text-[#F5F6FA]">
                      {displayLocationLabel}
                      <span className="ml-2 text-xs font-normal text-[#C6CDE0]">
                        · {selectedCity.cinemaCountLabel}
                      </span>
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => inputRef.current?.focus()}
                    className="rounded-full border border-white/15 bg-white/[0.05] px-3 py-1 text-[11px] font-medium text-[#E8ECF5] transition hover:border-[#D4AF5F]/50 hover:text-[#F0D59B]"
                  >
                    Change
                  </button>
                  <button
                    type="button"
                    onClick={resetLocation}
                    title="Reset demo location to default"
                    className="inline-flex items-center gap-1 rounded-full border border-white/10 px-2.5 py-1 text-[11px] font-medium text-[#9AA4BC] transition hover:border-white/25 hover:text-white"
                  >
                    <RotateCcw className="h-3 w-3" />
                    Reset
                  </button>
                </div>
              </div>

              {/* Search input + Use Current Location */}
              <div className="space-y-3">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#D4AF5F]" />
                  <input
                    ref={inputRef}
                    type="text"
                    role="combobox"
                    aria-expanded={suggestions.length > 0}
                    aria-controls="location-suggestions-listbox"
                    aria-activedescendant={
                      highlightedIndex >= 0 && suggestions[highlightedIndex]
                        ? suggestions[highlightedIndex].id
                        : undefined
                    }
                    aria-label="Search city or area"
                    value={query}
                    onChange={(e) => {
                      setQuery(e.target.value);
                      setHighlightedIndex(-1);
                    }}
                    onKeyDown={handleInputKeyDown}
                    placeholder="Search city or area"
                    className="w-full rounded-2xl border border-white/12 bg-white/[0.045] py-3 pl-10 pr-10 text-sm text-[#F5F6FA] placeholder-[#7C86A0] transition focus:border-[#D4AF5F]/65 focus:bg-white/[0.07] focus:outline-none"
                  />
                  {query && (
                    <button
                      type="button"
                      onClick={() => {
                        setQuery('');
                        setHighlightedIndex(-1);
                        inputRef.current?.focus();
                      }}
                      aria-label="Clear location search"
                      className="absolute right-3 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full bg-white/[0.08] text-[#C6CDE0] transition hover:bg-white/[0.16] hover:text-white"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}

                  {/* Responsive Live Search Suggestions */}
                  <AnimatePresence>
                    {query.trim().length > 0 && (
                      <motion.div
                        initial={{ opacity: 0, y: -4 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -4 }}
                        transition={{ duration: 0.16 }}
                        id="location-suggestions-listbox"
                        role="listbox"
                        aria-label="Location search suggestions"
                        className="absolute inset-x-0 top-[calc(100%+6px)] z-20 max-h-64 overflow-y-auto rounded-2xl border border-white/12 bg-[#0D1325]/98 p-1.5 shadow-[0_22px_60px_rgba(0,0,0,0.85)] backdrop-blur-xl"
                      >
                        {suggestions.length === 0 ? (
                          <div className="px-4 py-5 text-center">
                            <p className="text-sm font-medium text-[#E2E7F2]">
                              No demo cities or areas found for &ldquo;{query.trim()}&rdquo;
                            </p>
                            <p className="mt-1 text-xs text-[#8E98B2]">
                              Try Delhi, Mumbai, Bengaluru, Gurugram, Noida, Bahadurgarh, or Kolkata.
                            </p>
                            <button
                              type="button"
                              onClick={() => {
                                setQuery('');
                                inputRef.current?.focus();
                              }}
                              className="mt-3 rounded-full border border-[#D4AF5F]/45 bg-[#D4AF5F]/12 px-4 py-1.5 text-xs font-semibold text-[#F0D59B] transition hover:bg-[#D4AF5F]/22"
                            >
                              Clear search
                            </button>
                          </div>
                        ) : (
                          suggestions.map((item, idx) => {
                            const activeHighlight = idx === highlightedIndex;
                            const isCurrent =
                              item.cityId === selectedCity.id &&
                              (item.kind === 'city'
                                ? selectedLocality === 'All areas'
                                : selectedLocality === item.locality);
                            return (
                              <button
                                key={item.id}
                                id={item.id}
                                type="button"
                                role="option"
                                aria-selected={activeHighlight || isCurrent}
                                onMouseEnter={() => setHighlightedIndex(idx)}
                                onClick={() => handleSelectSuggestion(item)}
                                className={`flex w-full items-center justify-between gap-3 rounded-xl px-3.5 py-2.5 text-left transition ${
                                  activeHighlight
                                    ? 'bg-[#D4AF5F]/18 text-[#F5F6FA]'
                                    : 'hover:bg-white/[0.06]'
                                }`}
                              >
                                <span className="flex min-w-0 items-center gap-3">
                                  {item.kind === 'city' ? (
                                    <MapPin className="h-4 w-4 shrink-0 text-[#D4AF5F]" />
                                  ) : (
                                    <Compass className="h-4 w-4 shrink-0 text-[#8FA2CA]" />
                                  )}
                                  <span className="min-w-0">
                                    <span className="block truncate text-sm font-medium text-[#F5F6FA]">
                                      {item.label}
                                    </span>
                                    <span className="block truncate text-[11px] text-[#8E98B2]">
                                      {item.subtitle}
                                    </span>
                                  </span>
                                </span>
                                <span className="flex shrink-0 items-center gap-2">
                                  <span className="rounded-full border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[10px] uppercase tracking-wider text-[#9AA4BC]">
                                    {item.kind === 'city' ? 'City' : 'Area'}
                                  </span>
                                  {isCurrent && <Check className="h-3.5 w-3.5 text-[#F0D59B]" />}
                                </span>
                              </button>
                            );
                          })
                        )}
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>

                {/* Use My Current Location Button */}
                <button
                  type="button"
                  onClick={requestCurrentLocation}
                  disabled={isLocating}
                  className="flex w-full items-center justify-between gap-3 rounded-2xl border border-white/10 bg-white/[0.03] px-4 py-3 text-left transition hover:border-[#D4AF5F]/45 hover:bg-white/[0.06] disabled:cursor-wait disabled:opacity-80"
                >
                  <span className="flex items-center gap-3">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#D4AF5F]/15 text-[#F0D59B]">
                      {isLocating ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Navigation className="h-4 w-4" />
                      )}
                    </span>
                    <span>
                      <span className="block text-sm font-semibold text-[#F5F6FA]">
                        {geoStatus === 'locating'
                          ? 'Requesting browser location...'
                          : geoStatus === 'geocoding'
                            ? 'Identifying your city & area...'
                            : 'Use my current location'}
                      </span>
                      <span className="block text-[11px] text-[#8E98B2]">
                        Permission requested only when clicked · Reverse geocoded via BigDataCloud
                      </span>
                    </span>
                  </span>
                </button>

                {/* Geolocation Error Banner */}
                <AnimatePresence>
                  {geoError && (
                    <motion.div
                      initial={{ opacity: 0, y: -6 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -6 }}
                      role="alert"
                      className="flex items-start justify-between gap-3 rounded-2xl border border-red-400/30 bg-red-500/[0.08] px-4 py-3 text-xs text-red-100"
                    >
                      <div className="flex items-start gap-2.5">
                        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-300" />
                        <div>
                          <p className="font-semibold text-red-200">{geoError.title}</p>
                          <p className="mt-0.5 leading-relaxed text-red-200/85">
                            {geoError.message}
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={clearGeoError}
                        aria-label="Dismiss location error"
                        className="rounded-full p-1 text-red-200/70 hover:bg-white/10 hover:text-white"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </motion.div>
                  )}
                </AnimatePresence>

                {/* Separate Detected Location Card */}
                <AnimatePresence>
                  {detectedLocation && (
                    <motion.div
                      initial={{ opacity: 0, y: -6 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -6 }}
                      className={`rounded-2xl border px-4 py-3 text-xs ${
                        isDetectedCityUnsupported
                          ? 'border-amber-400/35 bg-amber-400/[0.08] text-[#F5E6C3]'
                          : 'border-emerald-400/30 bg-emerald-400/[0.08] text-[#D1FAE5]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-start gap-2.5">
                          {isDetectedCityUnsupported ? (
                            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#FBBF24]" />
                          ) : (
                            <Check className="mt-0.5 h-4 w-4 shrink-0 text-[#34D399]" />
                          )}
                          <div className="space-y-1">
                            <p className="font-semibold">
                              Detected location: {detectedFullText}
                            </p>
                            {isDetectedCityUnsupported ? (
                              <p className="leading-relaxed text-[#E7D8B4]">
                                <strong>{detectedLocation.city}</strong> is not currently supported
                                for demo cinema previews. Your detected location is preserved here
                                separately — please manually select one of the 10 supported demo
                                cities below to explore sample cinemas and prices.
                              </p>
                            ) : isPreviewingDifferentCity && matchedDetectedCity ? (
                              <div className="flex flex-wrap items-center gap-2 text-[#B7EAD3]">
                                <span>
                                  You are currently previewing{' '}
                                  <strong>{selectedCity.name}</strong> instead.
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    selectCityAndLocality(
                                      matchedDetectedCity.id,
                                      detectedLocation.matchedLocality ?? 'All areas'
                                    )
                                  }
                                  className="underline decoration-[#34D399]/70 underline-offset-2 hover:text-white"
                                >
                                  Switch to {matchedDetectedCity.name}
                                </button>
                              </div>
                            ) : (
                              <p className="text-[#B7EAD3]">
                                Matched with the {selectedCity.name} demo preview dataset. Demo
                                cinema distances now calculate from your current coordinates.
                              </p>
                            )}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={clearDetectedLocation}
                          aria-label="Clear detected location"
                          className="shrink-0 rounded-full p-1 opacity-75 transition hover:bg-white/10 hover:opacity-100"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>

              {/* 10 Popular Indian Demo Cities Grid */}
              <div>
                <div className="flex items-center justify-between">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[#9AA4BC]">
                    Supported Demo Cities ({cities.length})
                  </p>
                  <span className="text-[10.5px] text-[#7C86A0]">Demo suggestions</span>
                </div>

                <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-5">
                  {citiesLoading ? (
                    <div className="col-span-full flex items-center justify-center gap-2 rounded-2xl border border-white/10 py-6 text-xs text-[#9AA4BC]">
                      <Loader2 className="h-4 w-4 text-[#D4AF5F] motion-safe:animate-spin" />
                      Loading supported cities...
                    </div>
                  ) : citiesError ? (
                    <div className="col-span-full rounded-2xl border border-red-400/25 bg-red-500/[0.06] px-4 py-5 text-center">
                      <p className="text-xs text-red-200">{citiesError}</p>
                      <button
                        type="button"
                        onClick={reloadCities}
                        className="mt-3 rounded-full border border-red-300/35 bg-red-400/10 px-4 py-1.5 text-xs font-semibold text-red-100 hover:bg-red-400/20"
                      >
                        Retry loading cities
                      </button>
                    </div>
                  ) : (
                    filteredCities.map((city) => {
                      const active = city.id === selectedCity.id;
                      return (
                        <button
                          key={city.id}
                          type="button"
                          onClick={() => {
                            setCityId(city.id);
                            setQuery('');
                          }}
                          className={`group relative flex flex-col items-start rounded-2xl border p-3 text-left transition-all ${
                            active
                              ? 'border-[#D4AF5F]/70 bg-[#D4AF5F]/14 shadow-[0_0_24px_-10px_rgba(212,175,95,0.55)]'
                              : 'border-white/[0.08] bg-white/[0.025] hover:border-white/22 hover:bg-white/[0.055]'
                          }`}
                        >
                          <div className="flex w-full items-center justify-between">
                            <MapPin
                              className={`h-3.5 w-3.5 ${
                                active ? 'text-[#F0D59B]' : 'text-[#6C768E] group-hover:text-[#D4AF5F]'
                              }`}
                            />
                            {active && <Check className="h-3.5 w-3.5 text-[#F0D59B]" />}
                          </div>
                          <span className="mt-2 text-xs font-semibold text-[#F5F6FA] sm:text-[13px]">
                            {city.name}
                          </span>
                          <span className="mt-0.5 text-[10px] text-[#8E98B2]">
                            {city.cinemaCountLabel}
                          </span>
                        </button>
                      );
                    })
                  )}
                  {!citiesLoading && !citiesError && filteredCities.length === 0 && (
                    <div className="col-span-full rounded-2xl border border-dashed border-white/12 py-6 text-center">
                      <p className="text-sm text-[#9AA4BC]">
                        No demo cities match &ldquo;{query.trim()}&rdquo;.
                      </p>
                      <button
                        type="button"
                        onClick={() => setQuery('')}
                        className="mt-2.5 text-xs font-semibold text-[#F0D59B] underline underline-offset-2"
                      >
                        Clear search
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* Popular localities for selected city */}
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[#9AA4BC]">
                  Areas in {selectedCity.name}
                </p>
                <div className="mt-2.5 flex flex-wrap gap-2">
                  {['All areas', ...selectedCity.popularLocalities].map((area) => {
                    const active = selectedLocality === area;
                    return (
                      <button
                        key={area}
                        type="button"
                        onClick={() => {
                          setLocality(area);
                          closeLocationModal();
                        }}
                        className={`rounded-full border px-3.5 py-1.5 text-xs font-medium transition ${
                          active
                            ? 'border-[#D4AF5F]/65 bg-gold-gradient font-semibold text-[#080A12]'
                            : 'border-white/10 bg-white/[0.03] text-[#B4BED4] hover:border-white/25 hover:text-white'
                        }`}
                      >
                        {area}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Demo honesty footer */}
              <div className="flex items-start gap-2.5 rounded-2xl border border-white/[0.08] bg-white/[0.025] px-3.5 py-3 text-[11.5px] leading-relaxed text-[#A4ADC2]">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#D4AF5F]" />
                <span>
                  These 10 cities are initial demo suggestions — not a complete live location
                  database. Cinema listings, distances, fees, and showtimes shown are illustrative
                  demo data for previewing CineCompare.
                </span>
              </div>
            </div>

            {/* Footer Action */}
            <div className="flex shrink-0 items-center justify-between gap-3 border-t border-white/[0.08] bg-[#070B16]/80 px-5 py-3.5 sm:px-6">
              <p className="truncate text-[11px] text-[#8E98B2]">
                Saved automatically for future visits
              </p>
              <button
                type="button"
                onClick={closeLocationModal}
                className="bg-gold-gradient shrink-0 rounded-full px-5 py-2 text-xs font-semibold text-[#080A12] shadow-[0_8px_22px_-8px_rgba(212,175,95,0.65)] transition"
              >
                Explore {selectedCity.name}
              </button>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
