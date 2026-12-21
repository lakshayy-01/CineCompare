import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, Home, RefreshCw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: ReactNode;
  resetKey?: string;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

/**
 * Catches unexpected React render errors and lazy-route chunk load failures,
 * offering accessible recovery controls without losing app context.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    if (import.meta.env.DEV) {
      console.error('[CineCompare ErrorBoundary]', error, info.componentStack);
    }
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, error: null });
    }
  }

  handleRetry = () => {
    this.setState({ hasError: false, error: null });
  };

  handleReload = () => {
    window.location.reload();
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const msg = this.state.error?.message ?? 'An unexpected error occurred while loading this view.';
    const isChunkError =
      /loading chunk|dynamically imported module|failed to fetch/i.test(msg);

    return (
      <div
        role="alert"
        className="mx-auto flex min-h-[65vh] max-w-2xl flex-col items-center justify-center px-4 py-28 text-center"
      >
        <span className="flex h-14 w-14 items-center justify-center rounded-2xl border border-amber-400/35 bg-amber-400/10 text-[#FBBF24]">
          <AlertTriangle className="h-6 w-6" />
        </span>

        <p className="mt-5 text-[11px] font-semibold uppercase tracking-[0.2em] text-[#D4AF5F]">
          {isChunkError ? 'Module Load Issue' : 'View Unavailable'}
        </p>
        <h1 className="mt-2 font-display text-3xl font-semibold text-[#F5F6FA]">
          {isChunkError ? 'Could not load this page' : 'Something went wrong'}
        </h1>
        <p className="mt-3 max-w-md text-sm leading-relaxed text-[#9AA4BC]">
          {isChunkError
            ? 'A page bundle could not be retrieved. Check your connection or reload the application.'
            : msg}
        </p>

        <div className="mt-7 flex flex-wrap justify-center gap-3">
          <button
            type="button"
            onClick={isChunkError ? this.handleReload : this.handleRetry}
            className="bg-gold-gradient inline-flex items-center gap-2 rounded-full px-6 py-2.5 text-xs font-semibold text-[#080A12]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            {isChunkError ? 'Reload App' : 'Try Again'}
          </button>
          <a
            href="/"
            className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/[0.04] px-6 py-2.5 text-xs font-semibold text-[#F5F6FA] transition hover:border-[#D4AF5F]/50"
          >
            <Home className="h-3.5 w-3.5" />
            Go Home
          </a>
        </div>
      </div>
    );
  }
}
