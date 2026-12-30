import { EditorState, type Extension } from '@codemirror/state';

/**
 * CodeMirror 搜索面板的中文短语：默认面板按钮与占位符是英文，与 Notos 中文界面不一致。
 * 源码模式与代码块编辑态共用。
 */
const PHRASES: Record<string, string> = {
  Find: '查找',
  Replace: '替换',
  next: '下一个',
  previous: '上一个',
  all: '全部',
  'match case': '区分大小写',
  regexp: '正则',
  'by word': '全词匹配',
  replace: '替换',
  'replace all': '全部替换',
  close: '关闭',
  'current match': '当前匹配',
  'on line': '行',
  'Go to line': '跳转到行',
  go: '跳转',
  'replaced match on line $': '已替换第 $ 行的匹配项',
  'replaced $ matches': '已替换 $ 处匹配',
};

export function cmSearchPhrases(): Extension {
  return EditorState.phrases.of(PHRASES);
}
