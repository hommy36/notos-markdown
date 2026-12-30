import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Switch } from './Switch';

describe('Switch', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  function renderSwitch(props: Partial<{ checked: boolean; disabled: boolean }> = {}) {
    const onChange = vi.fn();
    act(() => {
      root.render(
        <Switch
          checked={props.checked ?? false}
          onChange={onChange}
          ariaLabel="测试开关"
          title="测试开关"
          disabled={props.disabled}
        />,
      );
    });
    return { onChange };
  }

  const switchOf = () => container.querySelector<HTMLButtonElement>('.notos-switch');

  it('renders as a role=switch button instead of a checkbox', () => {
    renderSwitch();
    const el = switchOf();
    expect(el?.tagName).toBe('BUTTON');
    expect(el?.getAttribute('role')).toBe('switch');
    expect(el?.getAttribute('aria-label')).toBe('测试开关');
    expect(el?.getAttribute('aria-checked')).toBe('false');
    expect(el?.classList.contains('is-on')).toBe(false);
    expect(el?.querySelector('.notos-switch-thumb')).toBeTruthy();
    expect(container.querySelector('input[type="checkbox"]')).toBeNull();
  });

  it('reflects checked state and toggles on click', () => {
    const { onChange } = renderSwitch({ checked: true });
    const el = switchOf()!;
    expect(el.getAttribute('aria-checked')).toBe('true');
    expect(el.classList.contains('is-on')).toBe(true);
    act(() => {
      el.click();
    });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(false);
  });

  it('does not toggle while disabled', () => {
    const { onChange } = renderSwitch({ disabled: true });
    const el = switchOf()!;
    expect(el.disabled).toBe(true);
    act(() => {
      el.click();
    });
    expect(onChange).not.toHaveBeenCalled();
  });
});
