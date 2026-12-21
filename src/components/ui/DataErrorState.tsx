import { AlertCircle, RefreshCw } from 'lucide-react';

interface DataErrorStateProps {
  title?: string;
  message: string;
  onRetry?: () => void;
  className?: string;
}

/**
 * Reusable in-page error card for adapter, network, or mock-harness failures.
 */
export function DataErrorState({
  title = 'Unable to load demo data',
  message,
  onRetry,
  className = '',
}: DataErrorStateProps) {
  return (
    <div
      role="alert"
      className={`rounded-3xl border border-red-400/25 bg-red-500/[0.06] px-6 py-10 text-center ${className}`}
    >
      <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-red-400/30 bg-red-500/10 text-red-300">
        <AlertCircle className="h-5 w-5" />
      </span>
      <h2 className="mt-4 font-display text-2xl font-semibold text-[#F5F6FA]">{title}</h2>
      <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-[#D8B4B4]">{message}</p>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="bg-gold-gradient mt-6 inline-flex items-center gap-2 rounded-full px-6 py-2.5 text-xs font-semibold text-[#080A12]"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Retry
        </button>
      )}
    </div>
  );
}
