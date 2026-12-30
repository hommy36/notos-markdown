import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { FormCard } from './FormCard';
import type { FormRequest } from '../../types/ai';

function makeForm(optionCount: number, required = false): FormRequest {
  return {
    id: 'form-1',
    session_id: 'session-1',
    title: '选择输出格式',
    fields: [
      {
        name: 'format',
        label: '输出格式',
        kind: 'string',
        options: Array.from({ length: optionCount }, (_, i) => '格式' + (i + 1)),
        multiple: false,
        required,
        description: '长列表使用下拉',
      },
    ],
  };
}

describe('FormCard', () => {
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

  it('renders a custom dropdown instead of a native select for long option lists', () => {
    const onSubmit = vi.fn();
    act(() => {
      root.render(<FormCard form={makeForm(7)} onSubmit={onSubmit} onSkip={() => undefined} />);
    });
    expect(container.querySelector('select')).toBeNull();
    const trigger = container.querySelector<HTMLButtonElement>('.notos-ai-form-select');
    expect(trigger?.getAttribute('role')).toBe('combobox');
    expect(trigger?.textContent).toContain('请选择…');

    act(() => {
      trigger!.click();
    });
    const options = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="option"]'));
    expect(options).toHaveLength(8);
    act(() => {
      options[7].click();
    });
    expect(trigger?.textContent).toContain('格式7');

    const submit = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('提交'));
    act(() => {
      submit!.click();
    });
    expect(onSubmit).toHaveBeenCalledWith({ format: '格式7' });
  });

  it('keeps pills for short option lists', () => {
    act(() => {
      root.render(<FormCard form={makeForm(3)} onSubmit={() => undefined} onSkip={() => undefined} />);
    });
    expect(container.querySelector('.notos-ai-form-select')).toBeNull();
    expect(container.querySelectorAll('.notos-ai-pill')).toHaveLength(3);
  });
});
