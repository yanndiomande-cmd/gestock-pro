import React from 'react';

interface LogoProps {
  variant?: 'light' | 'dark';
  compact?: boolean;
}

export const Logo: React.FC<LogoProps> = ({ variant = 'dark', compact = false }) => {
  const titleColor = variant === 'light' ? 'text-white' : 'text-[#0F2747]';
  const subtitleColor = variant === 'light' ? 'text-blue-200' : 'text-slate-500';

  return (
    <div className="flex items-center gap-2.5 shrink-0">
      <div className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-blue-700 text-white shadow-xs">
        <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" aria-hidden="true">
          <path
            d="M4 7.5L12 3L20 7.5V16.5L12 21L4 16.5V7.5Z"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinejoin="round"
          />
          <path d="M12 12L20 7.5M12 12V21M12 12L4 7.5" stroke="currentColor" strokeWidth="1.75" />
        </svg>
        <span className="absolute -right-1 -top-1 h-3 w-3 rounded-full border-2 border-white bg-red-600" />
      </div>
      <div className="leading-tight">
        <span className={`block font-display text-base font-extrabold tracking-tight whitespace-nowrap ${titleColor}`}>
          GESTOCK <span className="text-red-600">PRO</span>
        </span>
        {!compact && (
          <span className={`block text-[11px] font-medium whitespace-nowrap ${subtitleColor}`}>
            Gestion Commerciale Multi-Sites
          </span>
        )}
      </div>
    </div>
  );
};
