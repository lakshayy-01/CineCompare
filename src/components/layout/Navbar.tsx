import { useEffect, useState } from 'react';
import { Link, NavLink, useLocation as useRouterLocation } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { Bookmark, ChevronDown, MapPin, Menu, Scale, Search, X } from 'lucide-react';
import { useLocation } from '../../context/LocationContext';
import { useCompare } from '../../context/CompareContext';
import { useWatchlist } from '../../context/WatchlistContext';
import { CineLogo } from '../ui/CineLogo';

const NAV_LINKS = [
  { to: '/movies', label: 'Explore' },
  { to: '/compare', label: 'Compare' },
  { to: '/cinemas', label: 'Cinemas' },
  { to: '/deals', label: 'Deals' },
  { to: '/saved', label: 'Saved' },
  { to: '/#how-it-works', label: 'How It Works' },
];

export function Navbar() {
  const {
    selectedCity,
    displayLocationLabel,
    isDetectedCityUnsupported,
    detectedLocation,
    openLocationModal,
  } = useLocation();
  const { items, openSearch } = useCompare();
  const { totalSavedCount } = useWatchlist();
  const { pathname } = useRouterLocation();
  const [scrolled, setScrolled] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 24);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  return (
    <header
      className={`fixed inset-x-0 top-0 z-40 transition-all duration-300 ${
        scrolled
          ? 'border-b border-white/[0.08] bg-[#06070B]/80 py-3 backdrop-blur-2xl shadow-[0_12px_40px_rgba(0,0,0,0.45)]'
          : 'bg-gradient-to-b from-[#06070B]/85 via-[#06070B]/40 to-transparent py-4'
      }`}
    >
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
        {/* Brand */}
        <Link to="/" className="shrink-0" aria-label="CineCompare home">
          <CineLogo />
        </Link>

        {/* Desktop Nav */}
        <nav className="hidden items-center gap-1 lg:flex" aria-label="Primary navigation">
          {NAV_LINKS.map((link) => {
            if (link.to.startsWith('/#')) {
              return (
                <a
                  key={link.to}
                  href={link.to}
                  className="rounded-full px-3.5 py-2 text-[13px] font-medium text-[#B8C0D4] transition hover:bg-white/[0.05] hover:text-[#F5F6FA]"
                >
                  {link.label}
                </a>
              );
            }
            return (
              <NavLink
                key={link.to}
                to={link.to}
                className={({ isActive }) =>
                  `relative rounded-full px-3.5 py-2 text-[13px] font-medium transition ${
                    isActive
                      ? 'text-[#F0D59B]'
                      : 'text-[#B8C0D4] hover:bg-white/[0.05] hover:text-[#F5F6FA]'
                  }`
                }
              >
                {({ isActive }) => (
                  <>
                    {link.label}
                    {isActive && (
                      <motion.span
                        layoutId="nav-active-dot"
                        className="absolute bottom-1 left-1/2 h-1 w-1 -translate-x-1/2 rounded-full bg-[#D4AF5F]"
                        transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                      />
                    )}
                  </>
                )}
              </NavLink>
            );
          })}
        </nav>

        {/* Right Controls */}
        <div className="flex items-center gap-2 sm:gap-2.5">
          {/* City picker */}
          <button
            type="button"
            onClick={openLocationModal}
            aria-label={`Selected demo preview location: ${displayLocationLabel}. Click to change.`}
            className="hidden max-w-[200px] items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-3 py-2 text-xs font-medium text-[#E6EAF4] backdrop-blur-md transition hover:border-[#D4AF5F]/45 hover:bg-white/[0.07] sm:inline-flex"
          >
            <MapPin className="h-3.5 w-3.5 shrink-0 text-[#D4AF5F]" />
            <span className="truncate">{displayLocationLabel}</span>
            {isDetectedCityUnsupported && (
              <span
                title={`Detected ${detectedLocation?.city} (unsupported for demo preview)`}
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#FBBF24]"
                aria-hidden="true"
              />
            )}
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#8E98B2]" />
          </button>

          {/* Compact mobile location trigger */}
          <button
            type="button"
            onClick={openLocationModal}
            aria-label={`Selected demo preview location: ${displayLocationLabel}. Click to change.`}
            className="relative inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/10 bg-white/[0.04] text-[#E6EAF4] backdrop-blur-md transition hover:border-[#D4AF5F]/45 sm:hidden"
          >
            <MapPin className="h-4 w-4 text-[#D4AF5F]" />
            {isDetectedCityUnsupported && (
              <span
                className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-[#FBBF24]"
                aria-hidden="true"
              />
            )}
          </button>

          {/* Search trigger */}
          <button
            type="button"
            onClick={openSearch}
            aria-label="Search movies and cinemas"
            className="inline-flex h-9 items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] px-3 text-xs text-[#B8C0D4] backdrop-blur-md transition hover:border-[#D4AF5F]/45 hover:text-[#F5F6FA]"
          >
            <Search className="h-3.5 w-3.5 text-[#D4AF5F]" />
            <span className="hidden md:inline">Search</span>
            <kbd className="hidden rounded border border-white/10 bg-white/[0.05] px-1.5 py-0.5 text-[10px] text-[#8E98B2] xl:inline">
              ⌘K
            </kbd>
          </button>

          {/* Saved watchlist link (also shown inside mobile drawer with count) */}
          <Link
            to="/saved"
            aria-label={`Saved watchlist (${totalSavedCount} saved on this device)`}
            title="Saved on this device"
            className="relative hidden h-9 w-9 items-center justify-center rounded-full border border-white/10 bg-white/[0.04] text-[#E6EAF4] backdrop-blur-md transition hover:border-[#D4AF5F]/50 hover:text-[#F0D59B] sm:inline-flex"
          >
            <Bookmark className="h-4 w-4" />
            {totalSavedCount > 0 && (
              <span className="absolute -right-1 -top-1 flex h-4.5 min-w-4.5 items-center justify-center rounded-full border border-[#D4AF5F]/60 bg-[#0D1325] px-1 text-[10px] font-bold text-[#F0D59B]">
                {totalSavedCount}
              </span>
            )}
          </Link>

          {/* Compare badge link */}
          <Link
            to="/compare"
            aria-label={`Compare list (${items.length} selected)`}
            className="relative inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/10 bg-white/[0.04] text-[#E6EAF4] backdrop-blur-md transition hover:border-[#D4AF5F]/50 hover:text-[#F0D59B]"
          >
            <Scale className="h-4 w-4" />
            {items.length > 0 && (
              <span className="absolute -right-1 -top-1 flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-gold-gradient px-1 text-[10px] font-bold text-[#080A12]">
                {items.length}
              </span>
            )}
          </Link>

          {/* Mobile menu toggle */}
          <button
            type="button"
            onClick={() => setMobileOpen((prev) => !prev)}
            aria-label="Toggle navigation menu"
            aria-expanded={mobileOpen}
            className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/10 bg-white/[0.04] text-[#E6EAF4] lg:hidden"
          >
            {mobileOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {/* Mobile Drawer */}
      <AnimatePresence>
        {mobileOpen && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.25, ease: [0.22, 1, 0.36, 1] }}
            className="overflow-hidden border-t border-white/[0.08] bg-[#070B16]/96 backdrop-blur-2xl lg:hidden"
          >
            <nav className="mx-auto flex max-w-7xl flex-col gap-1 px-4 py-4 sm:px-6">
              <button
                type="button"
                onClick={() => {
                  setMobileOpen(false);
                  openLocationModal();
                }}
                className="mb-2 flex items-center justify-between rounded-2xl border border-[#D4AF5F]/30 bg-[#D4AF5F]/10 px-4 py-3 text-sm font-medium text-[#F0D59B]"
              >
                <span className="inline-flex items-center gap-2 truncate">
                  <MapPin className="h-4 w-4 shrink-0" />
                  <span className="truncate">{displayLocationLabel}</span>
                </span>
                <span className="shrink-0 text-xs opacity-80">Change</span>
              </button>
              {isDetectedCityUnsupported && detectedLocation && (
                <p className="mb-2 rounded-xl border border-amber-400/25 bg-amber-400/[0.08] px-3 py-2 text-[11px] text-[#F5E6C3]">
                  Detected: <strong>{detectedLocation.city}</strong> (not supported for demo
                  preview; showing {selectedCity.name})
                </p>
              )}
              {NAV_LINKS.map((link) =>
                link.to.startsWith('/#') ? (
                  <a
                    key={link.to}
                    href={link.to}
                    onClick={() => setMobileOpen(false)}
                    className="rounded-xl px-4 py-2.5 text-sm font-medium text-[#D2D8E6] hover:bg-white/[0.05]"
                  >
                    {link.label}
                  </a>
                ) : (
                  <NavLink
                    key={link.to}
                    to={link.to}
                    className={({ isActive }) =>
                      `flex items-center justify-between rounded-xl px-4 py-2.5 text-sm font-medium ${
                        isActive
                          ? 'bg-[#D4AF5F]/12 text-[#F0D59B]'
                          : 'text-[#D2D8E6] hover:bg-white/[0.05]'
                      }`
                    }
                  >
                    <span>{link.label}</span>
                    {link.to === '/saved' && totalSavedCount > 0 && (
                      <span className="tabular-nums rounded-full border border-[#D4AF5F]/50 bg-[#D4AF5F]/15 px-2 py-0.5 text-[10px] font-bold text-[#F0D59B]">
                        {totalSavedCount}
                      </span>
                    )}
                    {link.to === '/compare' && items.length > 0 && (
                      <span className="tabular-nums rounded-full bg-gold-gradient px-2 py-0.5 text-[10px] font-bold text-[#080A12]">
                        {items.length}
                      </span>
                    )}
                  </NavLink>
                )
              )}
            </nav>
          </motion.div>
        )}
      </AnimatePresence>
    </header>
  );
}
