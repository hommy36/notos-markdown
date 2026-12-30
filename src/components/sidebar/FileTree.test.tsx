import { afterEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { FileTree } from './FileTree';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { usePanesStore } from '../../stores/panesStore';
import { useDocumentsStore, type DocumentSession } from '../../stores/documentsStore';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ROOT = 'C:\\ws';
const A = ROOT + '\\a.md';
const B = ROOT + '\\b.md';
const SUB = ROOT + '\\sub';
const C = SUB + '\\c.md';

function session(id: string, path: string | null): DocumentSession {
  return {
    id,
    path,
    title: path ? (path.split('\\').pop() ?? id) : '未命名',
    diskMtime: null,
    dirty: false,
    version: 0,
    text: '',
    docJSON: null,
    pmStale: false,
    textStale: false,
    snapshots: [],
    style: {
      eol: 'lf',
      bom: false,
      finalNewline: true,
      bullet: '-',
      orderedMarker: '.',
      emphasis: '*',
      strong: '*',
      fence: '`',
      thematicBreak: '---',
      tablePadding: true,
      listIndent: 2,
    } as unknown as DocumentSession['style'],
    conflict: null,
    deletedOnDisk: false,
  };
}

let container: HTMLDivElement | null = null;
let root: Root | null = null;

async function renderTree(): Promise<HTMLDivElement> {
  useWorkspaceStore.getState().setRoot(ROOT);
  useWorkspaceStore.getState().setTree({
    path: ROOT,
    name: 'ws',
    is_dir: true,
    children: [
      { path: A, name: 'a.md', is_dir: false },
      { path: B, name: 'b.md', is_dir: false },
      {
        path: SUB,
        name: 'sub',
        is_dir: true,
        children: [{ path: C, name: 'c.md', is_dir: false }],
      },
    ],
  });
  useWorkspaceStore.getState().setExpanded({ [ROOT]: true, [SUB]: true });
  useDocumentsStore.setState({ documents: {} });
  for (const [id, path] of [
    ['d1', A],
    ['d2', B],
    ['d3', C],
    ['d4', null],
  ] as const) {
    useDocumentsStore.getState().add(session(id, path));
  }
  usePanesStore.getState().hydrate(
    {
      kind: 'pane',
      id: 'pane-1',
      tabIds: ['d1', 'd2', 'd3', 'd4'],
      activeTabId: 'd1',
      viewModes: {},
    },
    'pane-1',
  );
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(<FileTree />);
  });
  return container;
}

function selectedNames(el: HTMLElement): string[] {
  return Array.from(el.querySelectorAll('.notos-tree-row.is-selected .notos-tree-name')).map(
    (node) => node.textContent ?? '',
  );
}

afterEach(async () => {
  if (root) {
    await act(async () => {
      root!.unmount();
    });
    root = null;
  }
  if (container) {
    container.remove();
    container = null;
  }
});

describe('FileTree 活动文件高亮', () => {
  it('高亮跟随活动窗格的活动标签：切换标签 / 快速打开 / 未命名文档', async () => {
    const el = await renderTree();
    expect(selectedNames(el)).toEqual(['a.md']);

    await act(async () => {
      usePanesStore.getState().activate('pane-1', 'd2');
    });
    expect(selectedNames(el)).toEqual(['b.md']);

    // 打开子目录里已展开的文件
    await act(async () => {
      usePanesStore.getState().openTab('d3');
    });
    expect(selectedNames(el)).toEqual(['c.md']);

    // 未命名文档没有磁盘路径，不高亮任何文件
    await act(async () => {
      usePanesStore.getState().openTab('d4');
    });
    expect(selectedNames(el)).toEqual([]);
  });

  it('路径大小写不同仍能匹配同一文件', async () => {
    const el = await renderTree();
    await act(async () => {
      usePanesStore.getState().openTab('d1');
      useDocumentsStore.getState().update('d1', { path: 'c:\\WS\\A.MD' });
    });
    expect(selectedNames(el)).toEqual(['a.md']);
  });

  it('文件夹被点选时文件夹行高亮，同时保留活动文件高亮', async () => {
    const el = await renderTree();
    await act(async () => {
      useWorkspaceStore.getState().select(SUB);
    });
    expect(selectedNames(el)).toEqual(['a.md', 'sub']);
    await act(async () => {
      useWorkspaceStore.getState().select(null);
    });
    expect(selectedNames(el)).toEqual(['a.md']);
  });
});
