import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check } from 'lucide-react';

export interface MenuItem {
  id: string;
  label: string;
  danger?: boolean;
  disabled?: boolean;
  separatorBefore?: boolean;
  /** 可选：单选/勾选态；同一组菜单中任一项设置了 checked 时会预留左侧勾选列。 */
  checked?: boolean;
  /** 子菜单：有子项的条目悬停/点击时在右侧展开 */
  children?: MenuItem[];
  onSelect?: () => void;
}

interface MenuState {
  x: number;
  y: number;
  items: MenuItem[];
}

interface SubMenuPosition {
  left: number;
  top: number;
}

export function useContextMenu() {
  const [menu, setMenu] = useState<MenuState | null>(null);

  const openMenu = useCallback((event: { clientX: number; clientY: number; preventDefault?: () => void }, items: MenuItem[]) => {
    event.preventDefault?.();
    setMenu({ x: event.clientX, y: event.clientY, items });
  }, []);

  const closeMenu = useCallback(() => setMenu(null), []);

  return { menu, openMenu, closeMenu };
}

export function ContextMenu({
  menu,
  onClose,
  keepFocus = false,
}: {
  menu: MenuState | null;
  onClose: () => void;
  /** 点击菜单时阻止焦点离开当前输入区（代码块编辑态等需要保持焦点的场景） */
  keepFocus?: boolean;
}) {
  const [openSub, setOpenSub] = useState<string | null>(null);
  const [subPos, setSubPos] = useState<SubMenuPosition | null>(null);
  const closeTimer = useRef<number | null>(null);

  const clearCloseTimer = useCallback(() => {
    if (closeTimer.current != null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  }, []);

  // 子菜单 portal 到 body 后不再是一级项的子节点：鼠标从一级项移向子菜单的间隙延迟收起，
  // 指针进入子菜单即取消关闭（原先靠嵌套 DOM 的 mouseleave 语义自动保持）
  const scheduleCloseSub = useCallback(() => {
    clearCloseTimer();
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null;
      setOpenSub(null);
    }, 160);
  }, [clearCloseTimer]);

  const openSubMenu = useCallback(
    (id: string, anchor: HTMLElement | null, rowCount: number) => {
      clearCloseTimer();
      setOpenSub(id);
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      const subW = 170;
      const subH = rowCount * 33 + 12;
      let leftPos = rect.right - 1;
      if (leftPos + subW > window.innerWidth - 8) leftPos = Math.max(8, rect.left - subW + 1);
      const topPos = Math.max(8, Math.min(rect.top - 6, window.innerHeight - subH - 8));
      setSubPos({ left: leftPos, top: topPos });
    },
    [clearCloseTimer],
  );

  useEffect(() => {
    if (!menu) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // 只关闭菜单：不再把 Esc 传给下面的输入框 / 编辑器（否则公式编辑框会被一并取消编辑）
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    const onScroll = (event: Event) => {
      // 菜单自身内容过长时的内部滚动不应把菜单关掉
      const target = event.target;
      if (target instanceof Element && target.closest('.notos-menu')) return;
      onClose();
    };
    // 捕获阶段监听 Esc：编辑器/输入框内可能拦截并停止冒泡，菜单仍应能关闭
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('mousedown', onScroll);
    window.addEventListener('resize', onScroll);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('mousedown', onScroll);
      window.removeEventListener('resize', onScroll);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [menu, onClose]);

  useEffect(() => {
    setOpenSub(null);
    setSubPos(null);
    return clearCloseTimer;
  }, [menu, clearCloseTimer]);

  if (!menu) return null;
  const hasSubmenu = menu.items.some((item) => (item.children?.length ?? 0) > 0);
  // 按整张主菜单的实际行数估算高度（子菜单单独 portal，不占主菜单高度），
  // 菜单变长后靠底部右键也不会被视口裁掉
  const menuHeight = menu.items.reduce(
    (sum, item) => sum + 33 + (item.separatorBefore ? 5 : 0),
    8,
  );
  const width = 220;
  const subWidth = hasSubmenu ? 180 : 0;
  const left = Math.max(8, Math.min(menu.x, window.innerWidth - width - subWidth));
  const top = Math.max(8, Math.min(menu.y, window.innerHeight - menuHeight - 8));

  const renderItem = (item: MenuItem, showCheckCol: boolean) => (
    <button
      key={item.id}
      type="button"
      disabled={item.disabled}
      role={item.checked !== undefined ? 'menuitemcheckbox' : undefined}
      aria-checked={item.checked !== undefined ? item.checked : undefined}
      className={`notos-menu-item ${item.danger ? 'is-danger' : ''} ${item.separatorBefore ? 'has-separator' : ''} ${item.checked ? 'is-checked' : ''}`}
      onClick={(event) => {
        if (item.children?.length) {
          // 悬停已经会展开子菜单，点击时保持展开（不要切换关闭）
          const entry = (event.currentTarget as HTMLElement).closest('.notos-menu-entry') as HTMLElement | null;
          openSubMenu(item.id, entry, item.children.length);
          return;
        }
        onClose();
        item.onSelect?.();
      }}
    >
      {showCheckCol ? (
        <span className="notos-menu-check" aria-hidden="true">
          {item.checked ? <Check size={13} strokeWidth={2.2} /> : null}
        </span>
      ) : null}
      <span className="notos-menu-label">{item.label}</span>
      {item.children?.length ? (
        <span className="notos-menu-caret" aria-hidden="true">
          ›
        </span>
      ) : null}
    </button>
  );

  const mainHasCheck = menu.items.some((item) => item.checked !== undefined);
  const openItem = menu.items.find((item) => item.id === openSub && item.children?.length);
  const subHasCheck = openItem?.children?.some((item) => item.checked !== undefined) ?? false;

  // 菜单是 position: fixed，统一 portal 到 body：
  // 1) 避免祖先的 backdrop-filter / transform 成为 fixed 包含块后把菜单裁进侧栏或编辑区；
  // 2) 子菜单若嵌在主菜单（带 backdrop-filter）内部，Chromium 下子级的 backdrop-filter
  //    取不到页面背景、只剩半透明，所以二级菜单同样单独 portal 到 body 并固定定位。
  return (
    <>
      {createPortal(
        <div
          className="notos-menu"
          style={{ left, top }}
          onMouseDown={(e) => {
            e.stopPropagation();
            if (keepFocus) e.preventDefault();
          }}
        >
          {menu.items.map((item) =>
            item.children?.length ? (
              <div
                key={item.id}
                className="notos-menu-entry"
                onMouseEnter={(e) => openSubMenu(item.id, e.currentTarget, item.children!.length)}
                onMouseLeave={scheduleCloseSub}
              >
                {renderItem(item, mainHasCheck)}
              </div>
            ) : (
              <div
                key={item.id}
                className="notos-menu-entry"
                onMouseEnter={() => {
                  clearCloseTimer();
                  setOpenSub(null);
                }}
              >
                {renderItem(item, mainHasCheck)}
              </div>
            ),
          )}
        </div>,
        document.body,
      )}
      {openItem && subPos
        ? createPortal(
            <div
              className="notos-menu notos-menu-submenu"
              style={{ left: subPos.left, top: subPos.top }}
              onMouseDown={(e) => {
                e.stopPropagation();
                if (keepFocus) e.preventDefault();
              }}
              onMouseEnter={clearCloseTimer}
              onMouseLeave={scheduleCloseSub}
            >
              {openItem.children!.map((child) => renderItem(child, subHasCheck))}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
