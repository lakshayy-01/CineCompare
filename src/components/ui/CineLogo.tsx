export function CineLogo({ compact = false }: { compact?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2.5 select-none">
      <span className="relative flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-[#F3DCAB] via-[#D4AF5F] to-[#8C6A23] p-[1px] shadow-[0_6px_22px_-8px_rgba(212,175,95,0.65)]">
        <span className="flex h-full w-full items-center justify-center rounded-[11px] bg-[#070910]">
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            aria-hidden="true"
          >
            <path
              d="M15.8 6.4A7.5 7.5 0 1 0 15.8 17.6"
              stroke="url(#cc-gold-1)"
              strokeWidth="2.1"
              strokeLinecap="round"
            />
            <path
              d="M19.2 8.8L13.4 12L19.2 15.2V8.8Z"
              fill="url(#cc-gold-2)"
            />
            <defs>
              <linearGradient id="cc-gold-1" x1="4" y1="4" x2="18" y2="20" gradientUnits="userSpaceOnUse">
                <stop stopColor="#F5E1B5" />
                <stop offset="1" stopColor="#C29A45" />
              </linearGradient>
              <linearGradient id="cc-gold-2" x1="13" y1="8.8" x2="19.5" y2="15.2" gradientUnits="userSpaceOnUse">
                <stop stopColor="#F5E1B5" />
                <stop offset="1" stopColor="#B88D38" />
              </linearGradient>
            </defs>
          </svg>
        </span>
      </span>
      {!compact && (
        <span className="flex flex-col leading-none">
          <span className="font-display text-[1.18rem] font-semibold tracking-tight text-[#F5F6FA]">
            Cine<span className="text-gold-gradient">Compare</span>
          </span>
          <span className="mt-0.5 text-[9.5px] font-medium uppercase tracking-[0.2em] text-[#8E98B2]">
            Demo Preview
          </span>
        </span>
      )}
    </span>
  );
}
