import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

export interface SegmentedOption<T extends string> {
  id: T;
  label: ReactNode;
  title?: string;
  disabled?: boolean;
}

interface SegmentedProps<T extends string> {
  value: T;
  options: SegmentedOption<T>[];
  onChange: (id: T) => void;
  ariaLabel?: string;
  className?: string;
  itemClassName?: string;
}

/** 分段控件：选中项的底色是一块可滑动的滑块，切换时平滑移动。 */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  className = '',
  itemClassName = '',
}: SegmentedProps<T>) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [thumb, setThumb] = useState<{ left: number; width: number } | null>(null);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return undefined;
    const measure = () => {
      const active = root.querySelector<HTMLElement>('.is-active');
      if (!active) {
        setThumb(null);
        return;
      }
      setThumb({ left: active.offsetLeft, width: active.offsetWidth });
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  }, [value, options.length]);

  return (
    <div ref={rootRef} className={`notos-seg ${className}`.trim()} role="tablist" aria-label={ariaLabel}>
      <span
        className="notos-seg-thumb"
        aria-hidden="true"
        style={
          thumb
            ? { width: thumb.width, transform: `translateX(${thumb.left}px)`, opacity: 1 }
            : { opacity: 0 }
        }
      />
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          role="tab"
          title={option.title}
          disabled={option.disabled}
          aria-selected={value === option.id}
          className={`notos-seg-item ${itemClassName} ${value === option.id ? 'is-active' : ''}`.trim()}
          onClick={() => onChange(option.id)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
