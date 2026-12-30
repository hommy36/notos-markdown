import { Extension } from '@tiptap/core';
import { buildMoveBlockTransaction, type BlockMoveDirection } from '../utils/moveBlock';

/**
 * 块移动快捷键：Alt+↑ / Alt+↓ 把光标所在的顶层块与相邻块交换。
 * 块手柄菜单与正文右键菜单里的「上移块 / 下移块」使用同一套事务构建逻辑。
 */
export const BlockMove = Extension.create({
  name: 'notosBlockMove',
  addKeyboardShortcuts() {
    const move = (direction: BlockMoveDirection): boolean => {
      if (!this.editor.isEditable) return false;
      const tr = buildMoveBlockTransaction(this.editor.state, direction);
      if (!tr) return false;
      this.editor.view.dispatch(tr.scrollIntoView());
      return true;
    };
    return {
      'Alt-ArrowUp': () => move(-1),
      'Alt-ArrowDown': () => move(1),
    };
  },
});
