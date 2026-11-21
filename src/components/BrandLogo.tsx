import React from 'react';

interface BrandLogoProps {
  size?: 'sm' | 'md' | 'lg';
  variant?: 'mark' | 'lockup';
  subtitle?: string;
  inverted?: boolean;
  className?: string;
}

const SIZE_MAP = {
  sm: 'h-8 w-8 rounded-lg',
  md: 'h-10 w-10 rounded-xl',
  lg: 'h-14 w-14 rounded-2xl',
};

export function BrandLogo({
  size = 'md',
  variant = 'mark',
  subtitle,
  inverted = false,
  className = '',
}: BrandLogoProps) {
  const iconBox = (
    <div
      className={`${SIZE_MAP[size]} shrink-0 overflow-hidden shadow-sm flex items-center justify-center ${
        inverted
          ? 'bg-white text-neutral-900'
          : 'bg-neutral-900 dark:bg-white text-white dark:text-neutral-900'
      }`}
    >
      <svg
        viewBox="0 0 40 40"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="h-full w-full"
        aria-hidden="true"
      >
        {/* Clean architectural F-beam */}
        <path
          d="M10.5 10.5H27.5V15.2H15.6V18.8H23V23.2H15.6V29.5H10.5V10.5Z"
          fill="currentColor"
        />
        {/* Precision safety-amber T-square / corner gauge */}
        <path
          d="M21 18.8H30.5V23.2H28V29.5H23.4V23.2H21V18.8Z"
          fill="#F59E0B"
        />
        <rect x="25.8" y="10.5" width="4.7" height="4.7" rx="1" fill="#F59E0B" />
      </svg>
    </div>
  );

  if (variant === 'mark') {
    return <div className={`inline-flex items-center ${className}`}>{iconBox}</div>;
  }

  return (
    <div className={`inline-flex items-center gap-3 ${className}`}>
      {iconBox}
      <div className="min-w-0 text-left">
        <span className="block font-bold tracking-tight text-neutral-900 dark:text-white leading-none whitespace-nowrap">
          Field Tech
        </span>
        {subtitle && (
          <span className="block text-[10px] text-neutral-400 font-bold uppercase tracking-widest mt-1 truncate max-w-[150px]">
            {subtitle}
          </span>
        )}
      </div>
    </div>
  );
}
