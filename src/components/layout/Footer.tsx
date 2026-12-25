import { Link } from 'react-router-dom';
import { ShieldCheck } from 'lucide-react';
import { useLocation } from '../../context/LocationContext';
import { activeAdapter } from '../../services/adapterFactory';
import { CineLogo } from '../ui/CineLogo';

export function Footer() {
  const { cities, setCityId } = useLocation();
  const isDemoMode = activeAdapter.sourceMode === 'illustrative-demo';
  const isUnconfiguredProxy = activeAdapter.sourceMode === 'unconfigured-proxy';

  return (
    <footer className="relative mt-24 border-t border-white/[0.07] bg-[#05060A]">
      <div
        className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-[#D4AF5F]/40 to-transparent"
        aria-hidden="true"
      />
      <div className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
        <div className="grid gap-12 lg:grid-cols-12">
          {/* Brand column */}
          <div className="lg:col-span-5">
            <CineLogo />
            <p className="mt-5 max-w-sm text-sm leading-relaxed text-[#949FB6]">
              India&apos;s movie discovery and transparent ticket-total comparison experience. Compare
              base price, convenience fees, and the true final payable amount before you step into
              the theatre.
            </p>
            <div className="mt-6 flex items-start gap-2.5 rounded-2xl border border-[#D4AF5F]/20 bg-[#D4AF5F]/[0.05] p-3.5 text-xs leading-relaxed text-[#CFC6B0]">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#D4AF5F]" />
              <span>{activeAdapter.disclaimer}</span>
            </div>
          </div>

          {/* Navigation */}
          <div className="grid grid-cols-2 gap-8 sm:grid-cols-3 lg:col-span-7">
            <div>
              <h3 className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[#D4AF5F]">
                Discover
              </h3>
              <ul className="mt-4 space-y-2.5 text-sm text-[#949FB6]">
                <li>
                  <Link to="/movies" className="transition hover:text-[#F5F6FA]">
                    Explore Movies
                  </Link>
                </li>
                <li>
                  <Link to="/compare" className="transition hover:text-[#F5F6FA]">
                    Compare Tickets
                  </Link>
                </li>
                <li>
                  <Link to="/cinemas" className="transition hover:text-[#F5F6FA]">
                    Nearby Cinemas
                  </Link>
                </li>
                <li>
                  <Link to="/deals" className="transition hover:text-[#F5F6FA]">
                    Best Ticket Deals
                  </Link>
                </li>
              </ul>
            </div>

            <div>
              <h3 className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[#D4AF5F]">
                {isDemoMode ? 'Demo Cities' : isUnconfiguredProxy ? 'Preview Cities' : 'Supported Cities'}
              </h3>
              <ul className="mt-4 space-y-2.5 text-sm text-[#949FB6]">
                {cities.map((city) => (
                  <li key={city.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setCityId(city.id);
                        window.scrollTo({ top: 0, behavior: 'smooth' });
                      }}
                      className="transition hover:text-[#F5F6FA]"
                    >
                      {city.name}
                    </button>
                  </li>
                ))}
              </ul>
            </div>

            <div className="col-span-2 sm:col-span-1">
              <h3 className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[#D4AF5F]">
                Platform Architecture
              </h3>
              <ul className="mt-4 space-y-2.5 text-sm text-[#949FB6]">
                <li>Adapter-ready data layer</li>
                <li>Future authorized API support</li>
                <li>No partner claims implied</li>
                <li>Reduced-motion accessible</li>
              </ul>
            </div>
          </div>
        </div>

        <div className="mt-12 flex flex-col items-start justify-between gap-3 border-t border-white/[0.06] pt-6 text-xs text-[#6C768E] sm:flex-row sm:items-center">
          <p>
            © {new Date().getFullYear()} CineCompare ·{' '}
            {isDemoMode ? 'Illustrative Frontend Preview.' : isUnconfiguredProxy ? 'Backend Proxy Preview (Provider Not Configured).' : 'Authorized Provider Connected.'}
          </p>
          <p>
            {isDemoMode
              ? 'All movies, cinemas, fees & showtimes shown are fictional demo samples in INR (₹).'
              : isUnconfiguredProxy
              ? 'No authorized cinema provider is connected; live showtimes and prices are unavailable.'
              : 'Source attribution reflects active server-configured provider metadata.'}
          </p>
        </div>
      </div>
    </footer>
  );
}
