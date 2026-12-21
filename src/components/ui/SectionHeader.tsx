import type { ReactNode } from 'react';

interface SectionHeaderProps {
  eyebrow: string;
  title: string;
  description?: string;
  action?: ReactNode;
  align?: 'left' | 'center';
}

export function SectionHeader({
  eyebrow,
  title,
  description,
  action,
  align = 'left',
}: SectionHeaderProps) {
  const isCenter = align === 'center';
  return (
    <div
      className={`flex flex-col gap-4 ${
        isCenter
          ? 'items-center text-center'
          : 'md:flex-row md:items-end md:justify-between'
      }`}
    >
      <div className={isCenter ? 'max-w-2xl' : 'max-w-2xl'}>
        <p className="inline-flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.22em] text-[#D4AF5F]">
          <span className="h-[1px] w-6 bg-[#D4AF5F]/60" aria-hidden="true" />
          {eyebrow}
          {isCenter && (
            <span className="h-[1px] w-6 bg-[#D4AF5F]/60" aria-hidden="true" />
          )}
        </p>
        <h2 className="mt-3 font-display text-3xl font-semibold tracking-tight text-[#F5F6FA] sm:text-4xl lg:text-[2.65rem] lg:leading-[1.12]">
          {title}
        </h2>
        {description && (
          <p className="mt-3 text-sm leading-relaxed text-[#A4ADC2] sm:text-base">
            {description}
          </p>
        )}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}
