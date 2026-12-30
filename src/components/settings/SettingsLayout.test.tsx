import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { SettingsCard, SettingsGroup, SettingsRow, SettingsToggleRow } from './SettingsLayout';

describe('SettingsLayout', () => {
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

  it('puts the group title and description above the list card', () => {
    act(() => {
      root.render(
        <SettingsGroup title="外观" desc="主题与窗口材质">
          <SettingsCard>
            <SettingsRow title="深浅模式" desc="跟随系统">
              <span className="control-stub">控件</span>
            </SettingsRow>
          </SettingsCard>
        </SettingsGroup>,
      );
    });
    const group = container.querySelector('.notos-settings-group')!;
    const head = group.querySelector('.notos-settings-group-head')!;
    const card = group.querySelector('.notos-settings-card')!;
    expect(group.firstElementChild).toBe(head);
    expect(head.textContent).toContain('外观');
    expect(head.textContent).toContain('主题与窗口材质');
    expect(group.children[1]).toBe(card);
    expect(card.querySelector('.notos-settings-row .notos-settings-label')?.textContent).toContain('深浅模式');
    expect(card.querySelector('.notos-settings-control .control-stub')).toBeTruthy();
  });

  it('renders stack rows with a full-width control area', () => {
    act(() => {
      root.render(
        <SettingsCard>
          <SettingsRow stack title="图片保存路径模板" desc="可用占位符">
            <input className="notos-input" aria-label="图片保存路径模板" />
          </SettingsRow>
        </SettingsCard>,
      );
    });
    const row = container.querySelector('.notos-settings-row')!;
    expect(row.classList.contains('is-stack')).toBe(true);
    expect(row.querySelector('.notos-settings-control .notos-input')).toBeTruthy();
    expect(row.querySelector('.notos-settings-label small')?.textContent).toBe('可用占位符');
  });

  it('renders toggle rows with a Switch that reports changes', () => {
    const onChange = vi.fn();
    act(() => {
      root.render(
        <SettingsCard>
          <SettingsToggleRow title="自动保存" desc="停止输入后写入磁盘" checked onChange={onChange} />
        </SettingsCard>,
      );
    });
    const row = container.querySelector('.notos-settings-row.is-toggle')!;
    expect(row.querySelector('.notos-settings-label')?.textContent).toContain('自动保存');
    const sw = row.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(sw.getAttribute('aria-checked')).toBe('true');
    expect(sw.getAttribute('aria-label')).toBe('自动保存');
    act(() => {
      sw.click();
    });
    expect(onChange).toHaveBeenCalledWith(false);
  });
});
