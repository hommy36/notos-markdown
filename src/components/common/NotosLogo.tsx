import { useId } from 'react';
import { NOTOS_LOGO_MARK, NOTOS_LOGO_VIEWBOX, NOTOS_LOGO_WORDMARK } from '../../assets/notosLogo';

interface NotosLogoProps {
  className?: string;
  size?: number;
  label?: string;
}

/** Notos 标识（图形 + 字标）。字标跟随主题文字色，蓝色渐变取自主题变量。 */
export function NotosLogo({ className = '', size = 120, label = 'Notos' }: NotosLogoProps) {
  const gradientId = useId();
  return (
    <svg
      className={`notos-logo ${className}`}
      viewBox={NOTOS_LOGO_VIEWBOX}
      width={size}
      height={size}
      role="img"
      aria-label={label}
    >
      <defs>
        <linearGradient id={gradientId} gradientUnits="userSpaceOnUse" x1="0" y1="223" x2="0" y2="897">
          <stop offset="0" style={{ stopColor: 'var(--notos-logo-a)' }} />
          <stop offset="0.7" style={{ stopColor: 'var(--notos-logo-b)' }} />
          <stop offset="1" style={{ stopColor: 'var(--notos-logo-c)' }} />
        </linearGradient>
      </defs>
      <path d={NOTOS_LOGO_WORDMARK} fill="currentColor" />
      <path d={NOTOS_LOGO_MARK} fill={`url(#${gradientId})`} />
    </svg>
  );
}
