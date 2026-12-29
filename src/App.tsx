import { lazy, Suspense, useEffect } from 'react';
import { BrowserRouter, Route, Routes, useLocation as useRouterLocation } from 'react-router-dom';
import { AnimatePresence, MotionConfig } from 'framer-motion';
import { LocationProvider } from './context/LocationContext';
import { CompareProvider } from './context/CompareContext';
import { WatchlistProvider } from './context/WatchlistContext';
import { Navbar } from './components/layout/Navbar';
import { Footer } from './components/layout/Footer';
import { LocationModal } from './components/home/LocationModal';
import { SearchOverlay } from './components/home/SearchOverlay';
import { CompareTray } from './components/compare/CompareTray';
import { DemoSummaryDrawer } from './components/compare/DemoSummaryDrawer';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
import { RouteFallback } from './components/ui/RouteFallback';

// Route-level code splitting (each page loads in its own chunk)
const HomePage = lazy(() =>
  import('./pages/HomePage').then((m) => ({ default: m.HomePage }))
);
const MoviesPage = lazy(() =>
  import('./pages/MoviesPage').then((m) => ({ default: m.MoviesPage }))
);
const MovieDetailPage = lazy(() =>
  import('./pages/MovieDetailPage').then((m) => ({ default: m.MovieDetailPage }))
);
const ComparePage = lazy(() =>
  import('./pages/ComparePage').then((m) => ({ default: m.ComparePage }))
);
const CinemasPage = lazy(() =>
  import('./pages/CinemasPage').then((m) => ({ default: m.CinemasPage }))
);
const CinemaDetailPage = lazy(() =>
  import('./pages/CinemaDetailPage').then((m) => ({ default: m.CinemaDetailPage }))
);
const DealsPage = lazy(() =>
  import('./pages/DealsPage').then((m) => ({ default: m.DealsPage }))
);
const SavedPage = lazy(() =>
  import('./pages/SavedPage').then((m) => ({ default: m.SavedPage }))
);
const MetadataPreviewPage = lazy(() =>
  import('./pages/MetadataPreviewPage').then((m) => ({ default: m.MetadataPreviewPage }))
);
const MetadataReviewPage = lazy(() =>
  import('./pages/MetadataReviewPage').then((m) => ({ default: m.MetadataReviewPage }))
);
const PartnerDashboardPage = lazy(() =>
  import('./pages/PartnerDashboardPage').then((m) => ({ default: m.PartnerDashboardPage }))
);
const AdminPartnerReviewPage = lazy(() =>
  import('./pages/AdminPartnerReviewPage').then((m) => ({ default: m.AdminPartnerReviewPage }))
);

const ENABLE_METADATA_PREVIEW = import.meta.env?.VITE_ENABLE_METADATA_PREVIEW === 'true';
const ENABLE_METADATA_REVIEW = import.meta.env?.VITE_ENABLE_METADATA_REVIEW === 'true';
const ENABLE_PARTNER_DASHBOARD = import.meta.env?.VITE_ENABLE_PARTNER_DASHBOARD === 'true';

function ScrollManager() {
  const { pathname, hash } = useRouterLocation();
  useEffect(() => {
    if (hash) {
      const target = document.getElementById(hash.slice(1));
      if (target) {
        target.scrollIntoView({ behavior: 'smooth' });
        return;
      }
    }
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [pathname, hash]);
  return null;
}

function AnimatedRoutes() {
  const location = useRouterLocation();
  return (
    <ErrorBoundary resetKey={location.pathname}>
      <Suspense fallback={<RouteFallback />}>
        <AnimatePresence mode="wait">
          <Routes location={location} key={location.pathname}>
            <Route path="/" element={<HomePage />} />
            <Route path="/movies" element={<MoviesPage />} />
            <Route path="/movies/:slug" element={<MovieDetailPage />} />
            <Route path="/compare" element={<ComparePage />} />
            <Route path="/cinemas" element={<CinemasPage />} />
            <Route path="/cinemas/:id" element={<CinemaDetailPage />} />
            <Route path="/deals" element={<DealsPage />} />
            <Route path="/saved" element={<SavedPage />} />
            {ENABLE_METADATA_PREVIEW && (
              <Route path="/metadata-preview" element={<MetadataPreviewPage />} />
            )}
            {ENABLE_METADATA_REVIEW && (
              <Route path="/admin/metadata-review" element={<MetadataReviewPage />} />
            )}
            {ENABLE_PARTNER_DASHBOARD && (
              <>
                <Route path="/partner" element={<PartnerDashboardPage />} />
                <Route path="/admin/partner-review" element={<AdminPartnerReviewPage />} />
              </>
            )}
            <Route path="*" element={<HomePage />} />
          </Routes>
        </AnimatePresence>
      </Suspense>
    </ErrorBoundary>
  );
}

export default function App() {
  return (
    <MotionConfig reducedMotion="user">
      <LocationProvider>
        <WatchlistProvider>
          <CompareProvider>
            <BrowserRouter>
              <ScrollManager />
              <div className="flex min-h-screen flex-col bg-[#06070B] text-[#F5F6FA]">
                <Navbar />
                <main className="flex-1">
                  <AnimatedRoutes />
                </main>
                <Footer />
                <LocationModal />
                <SearchOverlay />
                <CompareTray />
                <DemoSummaryDrawer />
              </div>
            </BrowserRouter>
          </CompareProvider>
        </WatchlistProvider>
      </LocationProvider>
    </MotionConfig>
  );
}
