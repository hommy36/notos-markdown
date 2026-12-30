import type { ButtonHTMLAttributes, ReactNode } from 'react';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'default' | 'primary' | 'danger' | 'ghost';
  children: ReactNode;
}

export function Button({ variant = 'default', className = '', children, ...rest }: ButtonProps) {
  const variantClass =
    variant === 'primary'
      ? 'is-primary'
      : variant === 'danger'
        ? 'is-danger'
        : variant === 'ghost'
          ? 'is-ghost'
          : '';
  return (
    <button type="button" className={`notos-btn ${variantClass} ${className}`} {...rest}>
      {children}
    </button>
  );
}

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  children: ReactNode;
}

export function IconButton({ label, className = '', children, ...rest }: IconButtonProps) {
  return (
    <button type="button" title={label} aria-label={label} className={`notos-icon-btn ${className}`} {...rest}>
      {children}
    </button>
  );
}
