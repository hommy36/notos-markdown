import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';

export interface SelectOption {
  value: string;
  label: string;
  /** 弹层条目中的次级说明 */
  description?: string;
  /** 左侧彩点（如 Agent 标识色） */
  dot?: string;
  /** 左侧小图标 */
  icon?: ReactNode;
  /** 右侧弱化标记，例如「未安装」 */
  hint?: string;
  disabled?: boolean;
  /** 警示等强调色调 */
  tone?: 'warning';
}

interface SelectProps {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  ariaLabel: string;
  title?: string;
  disabled?: boolean;
  placeholder?: string;
  /** 触发器附加类名（兼容既有 .notos-select / .notos-ai-* 选择器） */
  className?: string;
  menuClassName?: string;
  menuMinWidth?: number;
  menuMaxWidth?: number;
  align?: 'start' | 'end';
  /** 打开弹层时回调（例如模型目录的延迟加载） */
  onOpen?: () => void;
}

interface MenuPos {
  left: number;
  top: number;
  minWidth: number;
}

function firstEnabledIndex(options: SelectOption[], from = 0, step = 1): number {
  const n = options.length;
  if (n === 0) return -1;
  let idx = from < 0 || from >= n ? (step > 0 ? 0 : n - 1) : from;
  for (let i = 0; i < n; i += 1) {
    if (!options[idx].disabled) return idx;
    idx += step;
    if (idx >= n) idx = 0;
    if (idx < 0) idx = n - 1;
  }
  return -1;
}

function selectedIndexOf(options: SelectOption[], value: string): number {
  const hit = options.findIndex((o) => o.value === value && !o.disabled);
  if (hit >= 0) return hit;
  return options.findIndex((o) => o.value === value);
}

/**
 * 自绘下拉选择器：替代原生 <select>，弹层 portal 到 body 并用 fixed 定位，
 * 沿用 Notos 的 .notos-menu 浮层风格；支持键盘导航与点击外部关闭。
 */
export function Select({
  value,
  options,
  onChange,
  ariaLabel,
  title,
  disabled = false,
  placeholder,
  className = '',
  menuClassName = '',
  menuMinWidth,
  menuMaxWidth = 320,
  align = 'start',
  onOpen,
}: SelectProps) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [pos, setPos] = useState<MenuPos | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const listId = useId().replace(/:/g, '');
  const selectedIndex = selectedIndexOf(options, value);
  const selected = selectedIndex >= 0 ? options[selectedIndex] : undefined;

  const place = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const r = trigger.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const maxW = Math.max(120, Math.min(menuMaxWidth, vw - 16));
    const minW = Math.min(maxW, Math.max(r.width, menuMinWidth ?? 0, 96));
    // 弹层入场动画带 scale 变换，getBoundingClientRect 会报缩放后的尺寸；用布局尺寸定位才准
    const menuEl = menuRef.current;
    const guessW = menuEl && menuEl.offsetWidth > 0 ? menuEl.offsetWidth : Math.min(maxW, minW);
    const menuH = menuEl && menuEl.offsetHeight > 0 ? menuEl.offsetHeight : Math.min(300, options.length * 32 + 8);
    let left = align === 'end' ? r.right - guessW : r.left;
    left = Math.max(8, Math.min(left, Math.max(8, vw - 8 - guessW)));
    const belowTop = r.bottom + 4;
    const aboveTop = r.top - 4 - menuH;
    let top = belowTop;
    if (belowTop + menuH > vh - 4 && aboveTop >= 4) top = aboveTop;
    top = Math.max(4, Math.min(top, Math.max(4, vh - 4 - menuH)));
    const next: MenuPos = {
      left: Math.round(left),
      top: Math.round(top),
      minWidth: Math.round(minW),
    };
    setPos((prev) =>
      prev && prev.left === next.left && prev.top === next.top && prev.minWidth === next.minWidth
        ? prev
        : next,
    );
  }, [align, menuMaxWidth, menuMinWidth, options.length]);

  const openMenu = useCallback(() => {
    if (disabled) return;
    const trigger = triggerRef.current;
    if (!trigger) return;
    const r = trigger.getBoundingClientRect();
    setPos({
      left: Math.round(r.left),
      top: Math.round(r.bottom + 4),
      minWidth: Math.round(Math.max(r.width, menuMinWidth ?? 0, 96)),
    });
    const idx = selectedIndexOf(options, value);
    setActive(idx >= 0 && !options[idx]?.disabled ? idx : firstEnabledIndex(options));
    setOpen(true);
    onOpen?.();
  }, [disabled, menuMinWidth, onOpen, options, value]);

  useLayoutEffect(() => {
    if (!open) return;
    place();
  }, [open, options.length, place]);

  useEffect(() => {
    if (!open || active < 0) return;
    const el = menuRef.current?.querySelector<HTMLElement>('[data-option-index="' + active + '"]');
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [open, active]);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onScroll = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onResize = () => setOpen(false);
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }, [open]);

  const commit = (index: number) => {
    const opt = options[index];
    if (!opt || opt.disabled) return;
    setOpen(false);
    if (opt.value !== value) onChange(opt.value);
    triggerRef.current?.focus();
  };

  const onTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (!open) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        openMenu();
      }
      return;
    }
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        setActive((prev) => firstEnabledIndex(options, prev < 0 ? 0 : prev + 1, 1));
        break;
      case 'ArrowUp':
        event.preventDefault();
        setActive((prev) => firstEnabledIndex(options, prev < 0 ? options.length - 1 : prev - 1, -1));
        break;
      case 'Home':
        event.preventDefault();
        setActive(firstEnabledIndex(options, 0, 1));
        break;
      case 'End':
        event.preventDefault();
        setActive(firstEnabledIndex(options, options.length - 1, -1));
        break;
      case 'Enter':
      case ' ':
        event.preventDefault();
        commit(active);
        break;
      case 'Escape':
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        break;
      case 'Tab':
        setOpen(false);
        break;
      default:
        break;
    }
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && active >= 0 ? listId + '-opt-' + active : undefined}
        aria-label={ariaLabel}
        title={title}
        disabled={disabled}
        className={('notos-picker' + (open ? ' is-open' : '') + (className ? ' ' + className : '')).trim()}
        onClick={() => {
          if (open) setOpen(false);
          else openMenu();
        }}
        onKeyDown={onTriggerKeyDown}
      >
        <span className="notos-picker-value">
          {selected?.dot ? (
            <span className="notos-picker-dot" style={{ backgroundColor: selected.dot }} aria-hidden="true" />
          ) : null}
          {selected?.icon ? (
            <span className="notos-picker-icon" aria-hidden="true">
              {selected.icon}
            </span>
          ) : null}
          <span className="notos-picker-label">{selected ? selected.label : (placeholder ?? '')}</span>
        </span>
        <ChevronDown size={13} className="notos-picker-caret" aria-hidden="true" />
      </button>
      {open && pos
        ? createPortal(
            <div
              ref={menuRef}
              id={listId}
              role="listbox"
              aria-label={ariaLabel}
              className={('notos-menu notos-select-menu' + (menuClassName ? ' ' + menuClassName : '')).trim()}
              style={{
                left: pos.left,
                top: pos.top,
                minWidth: pos.minWidth,
                maxWidth: Math.min(menuMaxWidth, window.innerWidth - 16),
              }}
              onMouseDown={(event) => {
                event.preventDefault();
                event.stopPropagation();
              }}
            >
              {options.map((opt, i) => {
                const isSelected = i === selectedIndex;
                const isActive = i === active;
                return (
                  <button
                    key={opt.value + '#' + i}
                    id={listId + '-opt-' + i}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    disabled={opt.disabled}
                    data-option-index={i}
                    className={
                      'notos-select-item' +
                      (isActive ? ' is-active' : '') +
                      (isSelected ? ' is-selected' : '') +
                      (opt.tone === 'warning' ? ' is-warning' : '')
                    }
                    onMouseEnter={() => {
                      if (!opt.disabled) setActive(i);
                    }}
                    onClick={() => commit(i)}
                  >
                    {opt.dot ? (
                      <span className="notos-picker-dot" style={{ backgroundColor: opt.dot }} aria-hidden="true" />
                    ) : null}
                    {opt.icon ? (
                      <span className="notos-select-item-icon" aria-hidden="true">
                        {opt.icon}
                      </span>
                    ) : null}
                    <span className="notos-select-item-text">
                      <span className="notos-select-item-label">{opt.label}</span>
                      {opt.description ? (
                        <span className="notos-select-item-desc">{opt.description}</span>
                      ) : null}
                    </span>
                    {opt.hint ? <span className="notos-select-item-hint">{opt.hint}</span> : null}
                    <span className="notos-select-check" aria-hidden="true">
                      {isSelected ? <Check size={13} strokeWidth={2.2} /> : null}
                    </span>
                  </button>
                );
              })}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
