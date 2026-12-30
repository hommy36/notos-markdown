import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import {
  EVENTS,
  type CustomThemeMeta,
  type FileEntry,
  type FsChangeEvent,
  type GitCommandOutput,
  type GitFileStatus,
  type GitRepoInfo,
  type GraphData,
  type HistoryEntry,
  type HistoryReason,
  type ImageUploadTestResult,
  type IndexProgressPayload,
  type IndexStatus,
  type IndexUpdatedPayload,
  type LinkRef,
  type PicGoConfig,
  type ReadMarkdownResult,
  type S3Config,
  type SavedImage,
  type SearchHit,
  type TagCount,
  type TemplateMeta,
  type TrashAssetsResult,
  type TreeNode,
  type WindowEffect,
  type WorkspaceAssetsReport,
  type WriteMarkdownResult,
} from '../types/ipc';
import type {
  AiEvent,
  AiTurnRequest,
  CliInfo,
  CliKind,
  CliModelCatalog,
  DirectTestResult,
  OpencodeState,
  PermissionModeOption,
} from '../types/ai';

/**
 * 唯一允许直接调用 invoke 的模块。组件与 stores 一律通过这里访问后端。
 */
export const ipc = {
  pickOpenFile(): Promise<string | null> {
    return invoke('pick_open_file');
  },
  pickOpenFolder(): Promise<string | null> {
    return invoke('pick_open_folder');
  },
  pickSaveMarkdown(defaultPath?: string): Promise<string | null> {
    return invoke('pick_save_markdown', { defaultPath: defaultPath ?? null });
  },
  pickExportHtml(defaultPath?: string): Promise<string | null> {
    return invoke('pick_export_html', { defaultPath: defaultPath ?? null });
  },
  readMarkdown(path: string): Promise<ReadMarkdownResult> {
    return invoke('read_markdown', { path });
  },
  writeMarkdownAtomic(
    path: string,
    text: string,
    expectedMtimeMs: number | null,
  ): Promise<WriteMarkdownResult> {
    return invoke('write_markdown_atomic', {
      path,
      text,
      expectedMtimeMs: expectedMtimeMs ?? null,
    });
  },
  watchPath(path: string, recursive: boolean): Promise<void> {
    return invoke('watch_path', { path, recursive });
  },
  unwatchPath(path: string): Promise<void> {
    return invoke('unwatch_path', { path });
  },
  readBinaryBase64(path: string): Promise<string> {
    return invoke('read_binary_base64', { path });
  },
  revealInExplorer(path: string): Promise<void> {
    return invoke('reveal_in_explorer', { path });
  },
  openFolderTree(root: string): Promise<TreeNode> {
    return invoke('open_folder_tree', { root });
  },
  createEntry(parent: string, name: string, kind: 'file' | 'dir'): Promise<string> {
    return invoke('create_entry', { parent, name, kind });
  },
  renameEntry(from: string, to: string): Promise<string> {
    return invoke('rename_entry', { from, to });
  },
  deleteToTrash(path: string): Promise<void> {
    return invoke('delete_to_trash', { path });
  },
  listTemplates(workspaceRoot?: string | null): Promise<TemplateMeta[]> {
    return invoke('list_templates', { workspaceRoot: workspaceRoot ?? null });
  },
  readTemplate(path: string): Promise<string> {
    return invoke('read_template', { path });
  },
  saveGlobalTemplate(name: string, content: string): Promise<TemplateMeta> {
    return invoke('save_global_template', { name, content });
  },
  deleteGlobalTemplate(name: string): Promise<void> {
    return invoke('delete_global_template', { name });
  },
  openTemplatesDir(): Promise<string> {
    return invoke('open_templates_dir');
  },
  savePastedImage(
    docPath: string,
    base64: string,
    ext: string,
    template?: string,
  ): Promise<SavedImage> {
    return invoke('save_pasted_image', { docPath, base64, ext, template: template ?? null });
  },
  resolveAssetPath(docPath: string, src: string): Promise<string> {
    return invoke('resolve_asset_path', { docPath, src });
  },
  scanWorkspaceAssets(root: string): Promise<WorkspaceAssetsReport> {
    return invoke('scan_workspace_assets', { root });
  },
  trashWorkspaceAssets(paths: string[]): Promise<TrashAssetsResult> {
    return invoke('trash_workspace_assets', { paths });
  },
  uploadImageBytes(
    docPath: string,
    base64: string,
    ext: string,
    uploaderKind: string,
    picgo?: PicGoConfig | null,
    s3?: S3Config | null,
  ): Promise<string> {
    return invoke('upload_image_bytes', {
      docPath,
      base64,
      ext,
      uploaderKind,
      picgo: picgo ?? null,
      s3: s3 ?? null,
    });
  },
  uploadLocalImage(
    docPath: string,
    src: string,
    uploaderKind: string,
    picgo?: PicGoConfig | null,
    s3?: S3Config | null,
  ): Promise<string> {
    return invoke('upload_local_image', {
      docPath,
      src,
      uploaderKind,
      picgo: picgo ?? null,
      s3: s3 ?? null,
    });
  },
  imageS3HasKeys(): Promise<boolean> {
    return invoke('image_s3_has_keys');
  },
  imageS3SetKeys(accessKey: string, secretKey: string): Promise<void> {
    return invoke('image_s3_set_keys', { accessKey, secretKey });
  },
  imageS3DeleteKeys(): Promise<void> {
    return invoke('image_s3_delete_keys');
  },
  testImageUploader(
    uploaderKind: string,
    picgo?: PicGoConfig | null,
    s3?: S3Config | null,
  ): Promise<ImageUploadTestResult> {
    return invoke('test_image_uploader', {
      uploaderKind,
      picgo: picgo ?? null,
      s3: s3 ?? null,
    });
  },
  listSystemFonts(): Promise<string[]> {
    return invoke('list_system_fonts');
  },
  listCustomThemes(): Promise<CustomThemeMeta[]> {
    return invoke('list_custom_themes');
  },
  readCustomTheme(id: string): Promise<string> {
    return invoke('read_custom_theme', { id });
  },
  saveCustomTheme(name: string, css: string): Promise<CustomThemeMeta> {
    return invoke('save_custom_theme', { name, css });
  },
  pickImportThemeCss(): Promise<CustomThemeMeta | null> {
    return invoke('pick_import_theme_css');
  },
  deleteCustomTheme(id: string): Promise<void> {
    return invoke('delete_custom_theme', { id });
  },
  openThemesDir(): Promise<string> {
    return invoke('open_themes_dir');
  },
  watchThemesDir(): Promise<string> {
    return invoke('watch_themes_dir');
  },
  /* ---------- 本地历史快照（C1） ---------- */
  historyCreateSnapshot(
    path: string,
    content: string,
    reason: HistoryReason,
    maxSnapshots: number,
    maxDays: number,
  ): Promise<HistoryEntry | null> {
    return invoke('history_create_snapshot', {
      path,
      content,
      reason,
      maxSnapshots,
      maxDays,
    });
  },
  historyListSnapshots(path: string): Promise<HistoryEntry[]> {
    return invoke('history_list_snapshots', { path });
  },
  historyReadSnapshot(path: string, snapshotId: string): Promise<string> {
    return invoke('history_read_snapshot', { path, snapshotId });
  },
  historyClear(path: string): Promise<void> {
    return invoke('history_clear', { path });
  },
  /* ---------- 轻量 Git 集成（C2） ---------- */
  gitRepoInfo(root: string): Promise<GitRepoInfo> {
    return invoke('git_repo_info', { root });
  },
  gitStatus(root: string): Promise<GitFileStatus[]> {
    return invoke('git_status', { root });
  },
  gitFileHead(root: string, path: string): Promise<string> {
    return invoke('git_file_head', { root, path });
  },
  gitDiscardFile(root: string, path: string): Promise<void> {
    return invoke('git_discard_file', { root, path });
  },
  gitCommit(root: string, paths: string[], message: string): Promise<GitCommandOutput> {
    return invoke('git_commit', { root, paths, message });
  },
  gitPull(root: string): Promise<GitCommandOutput> {
    return invoke('git_pull', { root });
  },
  gitPush(root: string): Promise<GitCommandOutput> {
    return invoke('git_push', { root });
  },
  getLaunchArgs(): Promise<string[]> {
    return invoke('get_launch_args');
  },
  setWindowEffect(effect: WindowEffect, dark?: boolean): Promise<void> {
    return invoke('set_window_effect', { effect, dark: dark ?? null });
  },
  openNewWindow(path?: string): Promise<void> {
    return invoke('open_new_window', { path: path ?? null });
  },
  exportHtml(path: string, html: string): Promise<void> {
    return invoke('export_html', { path, html });
  },
  confirmWindowClose(): Promise<void> {
    return invoke('confirm_window_close');
  },

  /* ---------- 本地知识库索引（v0.2） ---------- */

  indexWorkspace(root: string, force?: boolean): Promise<IndexStatus> {
    return invoke('index_workspace', { root, force: force ?? false });
  },
  indexStatus(root: string): Promise<IndexStatus> {
    return invoke('index_status', { root });
  },
  listWorkspaceFiles(root: string, limit?: number): Promise<FileEntry[]> {
    return invoke('list_workspace_files', { root, limit: limit ?? null });
  },
  searchWorkspace(root: string, query: string, limit?: number): Promise<SearchHit[]> {
    return invoke('search_workspace', { root, query, limit: limit ?? null });
  },
  getBacklinks(root: string, path: string): Promise<LinkRef[]> {
    return invoke('get_backlinks', { root, path });
  },
  getOutlinks(root: string, path: string): Promise<LinkRef[]> {
    return invoke('get_outlinks', { root, path });
  },
  getTags(root: string): Promise<TagCount[]> {
    return invoke('get_tags', { root });
  },
  getGraphData(root: string, limit?: number): Promise<GraphData> {
    return invoke('get_graph_data', { root, limit: limit ?? null });
  },

  /* ---------- AI 助手（本地 CLI Agent） ---------- */

  aiDetectClis(): Promise<CliInfo[]> {
    return invoke('ai_detect_clis');
  },
  aiPermissionOptions(): Promise<Record<CliKind, PermissionModeOption[]>> {
    return invoke('ai_permission_options');
  },
  aiListModels(cli: CliKind, dir?: string | null): Promise<CliModelCatalog> {
    return invoke('ai_list_models', { cli, dir: dir ?? null });
  },
  aiStartTurn(req: AiTurnRequest): Promise<void> {
    return invoke('ai_start_turn', { req });
  },
  aiCancelTurn(turnId: string): Promise<boolean> {
    return invoke('ai_cancel_turn', { turnId });
  },
  aiReplyPermission(turnId: string, requestId: string, decision: string): Promise<void> {
    return invoke('ai_reply_permission', { turnId, requestId, decision });
  },
  aiReplyForm(turnId: string, formId: string, answer: unknown | null): Promise<void> {
    return invoke('ai_reply_form', { turnId, formId, answer: answer ?? null });
  },
  aiOpencodeState(): Promise<OpencodeState> {
    return invoke('ai_opencode_state');
  },
  aiRestartOpencode(): Promise<void> {
    return invoke('ai_restart_opencode');
  },
  aiLoadThreads(): Promise<unknown[]> {
    return invoke('ai_load_threads');
  },
  aiSaveThreads(threads: unknown[]): Promise<void> {
    return invoke('ai_save_threads', { threads });
  },
  aiDirectHasKey(): Promise<boolean> {
    return invoke('ai_direct_has_key');
  },
  aiDirectSetKey(key: string): Promise<void> {
    return invoke('ai_direct_set_key', { key });
  },
  aiDirectDeleteKey(): Promise<void> {
    return invoke('ai_direct_delete_key');
  },
  aiDirectTest(baseUrl: string, model?: string | null): Promise<DirectTestResult> {
    return invoke('ai_direct_test', { baseUrl, model: model ?? null });
  },
};

export function onOpenFiles(handler: (paths: string[]) => void): Promise<UnlistenFn> {
  return listen<string[]>(EVENTS.openFiles, (event) => handler(event.payload));
}

export function onFsChanged(handler: (change: FsChangeEvent) => void): Promise<UnlistenFn> {
  return listen<FsChangeEvent>(EVENTS.fsChanged, (event) => handler(event.payload));
}

export function onCloseRequested(handler: () => void): Promise<UnlistenFn> {
  return listen(EVENTS.closeRequested, () => handler());
}

export function onIndexProgress(
  handler: (payload: IndexProgressPayload) => void,
): Promise<UnlistenFn> {
  return listen<IndexProgressPayload>(EVENTS.indexProgress, (event) => handler(event.payload));
}

export function onIndexUpdated(
  handler: (payload: IndexUpdatedPayload) => void,
): Promise<UnlistenFn> {
  return listen<IndexUpdatedPayload>(EVENTS.indexUpdated, (event) => handler(event.payload));
}

export function onAiEvent(handler: (event: AiEvent) => void): Promise<UnlistenFn> {
  return listen<AiEvent>(EVENTS.aiEvent, (event) => handler(event.payload));
}
