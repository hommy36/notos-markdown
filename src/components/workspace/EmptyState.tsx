import { useState } from 'react';
import { FileText, Folder, LayoutTemplate, Pin, X } from 'lucide-react';
import { createUntitled, openFileDialog, openFolder, openFolderDialog, openPath } from '../../services/documentService';
import { useSettingsStore } from '../../stores/settingsStore';
import { useUiStore } from '../../stores/uiStore';
import { basename, dirname, samePath } from '../../utils/path';
import { NotosLogo } from '../common/NotosLogo';

const iconProps = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.7,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
} as const;

/** 文档 + 文字行：打开单个文件 */
function IconOpenFile() {
  return (
    <svg {...iconProps}>
      <path
        d="M13.5 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8.5z"
        fill="currentColor"
        fillOpacity={0.16}
      />
      <path d="M13.5 3v5.5H19" />
      <path d="M9 13h6M9 16.5h4" />
    </svg>
  );
}

/** 掀开的文件夹：打开整个目录 */
function IconOpenFolder() {
  return (
    <svg {...iconProps}>
      <path
        d="M3 7.5A2.5 2.5 0 0 1 5.5 5h3.1a2 2 0 0 1 1.5.68l1 1.14a1 1 0 0 0 .75.34h6.65A2.5 2.5 0 0 1 21 9.66v6.84a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5z"
        fill="currentColor"
        fillOpacity={0.16}
      />
      <path d="M3 11.5h18" />
    </svg>
  );
}

/** 文档 + 加号：新建空白文档 */
function IconNewDocument() {
  return (
    <svg {...iconProps}>
      <path
        d="M13.5 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8.5z"
        fill="currentColor"
        fillOpacity={0.16}
      />
      <path d="M13.5 3v5.5H19" />
      <path d="M12 12v6M9 15h6" />
    </svg>
  );
}

export function EmptyState() {
  const pinnedFiles = useSettingsStore((s) => s.pinnedFiles);
  const recentWorkspaces = useSettingsStore((s) => s.recentWorkspaces);
  const recentFiles = useSettingsStore((s) => s.recentFiles);
  const togglePinFile = useSettingsStore((s) => s.togglePinFile);
  const removeRecentWorkspace = useSettingsStore((s) => s.removeRecentWorkspace);
  const removeRecentFile = useSettingsStore((s) => s.removeRecentFile);
  const [recentTab, setRecentTab] = useState<'files' | 'workspaces'>('files');

  const unpinnedRecents = recentFiles.filter(
    (entry) => !pinnedFiles.some((p) => samePath(p, entry.path)),
  );
  const hasAnyRecent =
    pinnedFiles.length > 0 || recentWorkspaces.length > 0 || unpinnedRecents.length > 0;
  const showWorkspaces =
    recentTab === 'workspaces' || (pinnedFiles.length === 0 && unpinnedRecents.length === 0 && recentWorkspaces.length > 0);

  return (
    <div className="notos-empty">
      <div className="notos-empty-card">
        <NotosLogo className="notos-empty-logo" size={216} />
        <div className="notos-empty-actions">
          <button type="button" className="notos-empty-action" onClick={() => void openFileDialog()}>
            <IconOpenFile />
            打开文件
          </button>
          <button type="button" className="notos-empty-action" onClick={() => void openFolderDialog()}>
            <IconOpenFolder />
            打开文件夹
          </button>
          <button type="button" className="notos-empty-action" onClick={() => createUntitled()}>
            <IconNewDocument />
            新建文档
          </button>
          <button
            type="button"
            className="notos-empty-action"
            onClick={() => useUiStore.getState().openTemplatePicker(null)}
          >
            <LayoutTemplate size={16} strokeWidth={1.7} aria-hidden />
            从模板新建
          </button>
        </div>

        {hasAnyRecent ? (
          <div className="notos-empty-recent">
            <div className="notos-empty-recent-head">
              <div className="notos-empty-recent-tabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={!showWorkspaces}
                  className={`notos-empty-recent-tab ${!showWorkspaces ? 'is-active' : ''}`}
                  onClick={() => setRecentTab('files')}
                >
                  文档
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={showWorkspaces}
                  className={`notos-empty-recent-tab ${showWorkspaces ? 'is-active' : ''}`}
                  onClick={() => setRecentTab('workspaces')}
                >
                  工作区
                </button>
              </div>
              <span className="notos-empty-recent-hint">Ctrl+P 跳转 · Ctrl+Shift+P 命令</span>
            </div>

            <div className="notos-empty-recent-list">
              {showWorkspaces ? (
                recentWorkspaces.length === 0 ? (
                  <div className="notos-empty-recent-empty">暂无最近工作区</div>
                ) : (
                  recentWorkspaces.slice(0, 6).map((entry) => (
                    <div
                      key={entry.path}
                      className="notos-empty-recent-row"
                      onClick={() => void openFolder(entry.path)}
                      title={entry.path}
                    >
                      <Folder size={14} className="notos-empty-recent-icon" aria-hidden />
                      <span className="notos-empty-recent-name">{entry.name}</span>
                      <span className="notos-empty-recent-dir">{dirname(entry.path)}</span>
                      <button
                        type="button"
                        className="notos-empty-recent-remove"
                        aria-label="移除最近工作区"
                        onClick={(e) => {
                          e.stopPropagation();
                          removeRecentWorkspace(entry.path);
                        }}
                      >
                        <X size={12} />
                      </button>
                    </div>
                  ))
                )
              ) : (
                <>
                  {pinnedFiles.slice(0, 6).map((path) => (
                    <div
                      key={'pin:' + path}
                      className="notos-empty-recent-row is-pinned"
                      onClick={() => void openPath(path)}
                      title={path}
                    >
                      <Pin size={13} className="notos-empty-recent-icon is-pin" aria-hidden />
                      <span className="notos-empty-recent-name">{basename(path)}</span>
                      <span className="notos-empty-recent-dir">{dirname(path)}</span>
                      <button
                        type="button"
                        className="notos-empty-recent-remove"
                        aria-label="取消置顶"
                        onClick={(e) => {
                          e.stopPropagation();
                          togglePinFile(path);
                        }}
                      >
                        <X size={12} />
                      </button>
                    </div>
                  ))}
                  {unpinnedRecents.slice(0, Math.max(0, 8 - Math.min(pinnedFiles.length, 6))).map((entry) => (
                    <div
                      key={entry.path}
                      className="notos-empty-recent-row"
                      onClick={() => void openPath(entry.path)}
                      title={entry.path}
                    >
                      <FileText size={14} className="notos-empty-recent-icon" aria-hidden />
                      <span className="notos-empty-recent-name">{entry.name}</span>
                      <span className="notos-empty-recent-dir">{dirname(entry.path)}</span>
                      <button
                        type="button"
                        className="notos-empty-recent-remove"
                        aria-label="移除最近文档"
                        onClick={(e) => {
                          e.stopPropagation();
                          removeRecentFile(entry.path);
                        }}
                      >
                        <X size={12} />
                      </button>
                    </div>
                  ))}
                  {pinnedFiles.length === 0 && unpinnedRecents.length === 0 ? (
                    <div className="notos-empty-recent-empty">暂无最近文档</div>
                  ) : null}
                </>
              )}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
