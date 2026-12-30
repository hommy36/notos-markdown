import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ComponentProps } from 'react';
import { Select } from './Select';

describe('Select', () => {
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

  function renderSelect(props: Partial<ComponentProps<typeof Select>> = {}) {
    const onChange = vi.fn();
    const merged: ComponentProps<typeof Select> = {
      value: 'a',
      options: [
        { value: 'a', label: '选项 A', description: '说明 A' },
        { value: 'b', label: '选项 B', hint: '新' },
        { value: 'c', label: '选项 C', disabled: true },
      ],
      onChange,
      ariaLabel: '测试下拉',
      ...props,
    };
    act(() => {
      root.render(<Select {...merged} />);
    });
    return { onChange };
  }

  const triggerOf = () => container.querySelector<HTMLButtonElement>('.notos-picker');
  const menuOf = () => document.querySelector<HTMLElement>('.notos-select-menu');
  const optionsOf = () => Array.from(document.querySelectorAll<HTMLButtonElement>('[role="option"]'));

  it('uses a custom combobox instead of a native select', () => {
    renderSelect();
    expect(container.querySelector('select')).toBeNull();
    const trigger = triggerOf();
    expect(trigger?.getAttribute('role')).toBe('combobox');
    expect(trigger?.getAttribute('aria-expanded')).toBe('false');
    expect(trigger?.textContent).toContain('选项 A');
    expect(trigger?.querySelector('.notos-picker-caret')).toBeTruthy();
  });

  it('opens a portalled listbox and selects an option', () => {
    const { onChange } = renderSelect();
    const trigger = triggerOf()!;
    act(() => {
      trigger.click();
    });
    const menu = menuOf();
    expect(menu).toBeTruthy();
    expect(menu?.classList.contains('notos-menu')).toBe(true);
    expect(menu?.parentElement).toBe(document.body);
    const options = optionsOf();
    expect(options).toHaveLength(3);
    expect(options[0].getAttribute('aria-selected')).toBe('true');
    expect(options[0].textContent).toContain('说明 A');
    expect(options[1].textContent).toContain('新');
    expect(options[2].disabled).toBe(true);

    act(() => {
      options[1].click();
    });
    expect(onChange).toHaveBeenCalledWith('b');
    expect(menuOf()).toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('supports keyboard navigation, Enter and Escape', () => {
    const { onChange } = renderSelect();
    const trigger = triggerOf()!;
    act(() => {
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    });
    expect(menuOf()).toBeTruthy();
    // 打开时停在当前项 A；下移应跳过禁用项后停在 B
    act(() => {
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    });
    act(() => {
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(onChange).toHaveBeenCalledWith('b');
    expect(menuOf()).toBeNull();

    act(() => {
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    });
    expect(menuOf()).toBeTruthy();
    act(() => {
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(menuOf()).toBeNull();
  });

  it('closes when clicking outside and calls onOpen when opened', () => {
    const onOpen = vi.fn();
    renderSelect({ onOpen });
    const trigger = triggerOf()!;
    act(() => {
      trigger.click();
    });
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(menuOf()).toBeTruthy();
    act(() => {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(menuOf()).toBeNull();
  });

  it('does not open while disabled', () => {
    renderSelect({ disabled: true });
    const trigger = triggerOf()!;
    expect(trigger.disabled).toBe(true);
    act(() => {
      trigger.click();
    });
    expect(menuOf()).toBeNull();
  });
});
