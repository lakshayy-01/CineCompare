import { AlertCircle } from 'lucide-react';
import { useLocation } from '../../context/LocationContext';

/**
 * Shown only when browser geolocation detected a real city outside the 10
 * supported demo preview cities, keeping detected location visibly separate
 * from the active demo preview city.
 */
export function DetectedLocationBanner({ className = '' }: { className?: string }) {
  const { detectedLocation, isDetectedCityUnsupported, selectedCity, openLocationModal } =
    useLocation();

  if (!isDetectedCityUnsupported || !detectedLocation) return null;

  const detectedName = [detectedLocation.locality, detectedLocation.city]
    .filter(Boolean)
    .join(', ');

  return (
    <div
      className={`flex flex-col gap-3 rounded-2xl border border-amber-400/30 bg-amber-400/[0.07] px-4 py-3 text-xs text-[#F5E6C3] sm:flex-row sm:items-center sm:justify-between ${className}`}
    >
      <div className="flex items-start gap-2.5">
        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#FBBF24]" />
        <p className="leading-relaxed">
          Detected location: <strong>{detectedName}</strong> (not currently supported for demo
          cinema previews). Showing illustrative demo data for{' '}
          <strong>{selectedCity.name}</strong>.
        </p>
      </div>
      <button
        type="button"
        onClick={openLocationModal}
        className="shrink-0 self-start rounded-full border border-amber-300/40 bg-amber-300/12 px-3.5 py-1.5 text-[11px] font-semibold text-[#FDE68A] transition hover:bg-amber-300/20 sm:self-auto"
      >
        Choose Demo City
      </button>
    </div>
  );
}
