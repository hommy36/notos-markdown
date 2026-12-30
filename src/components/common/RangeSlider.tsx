import type { CSSProperties } from 'react';

interface RangeSliderProps {
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
  ariaLabel?: string;
}

/** 滑块：长圆形滑条按钮，已填充部分跟随主题色。 */
export function RangeSlider({ value, min, max, step = 1, onChange, ariaLabel }: RangeSliderProps) {
  const percent = max > min ? ((value - min) / (max - min)) * 100 : 0;
  return (
    <input
      type="range"
      className="notos-range"
      min={min}
      max={max}
      step={step}
      value={value}
      aria-label={ariaLabel}
      style={{ '--notos-range-progress': percent.toFixed(2) + '%' } as CSSProperties}
      onChange={(event) => onChange(Number(event.target.value))}
    />
  );
}
