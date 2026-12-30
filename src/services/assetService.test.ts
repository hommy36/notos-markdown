import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isSupportedImage, saveImageFile } from './assetService';
import { ipc } from './ipc';
import { useSettingsStore } from '../stores/settingsStore';

vi.mock('./ipc', async () => {
  const actual = await vi.importActual<typeof import('./ipc')>('./ipc');
  return {
    ...actual,
    ipc: {
      ...actual.ipc,
      uploadImageBytes: vi.fn(),
      savePastedImage: vi.fn(),
    },
  };
});

describe('saveImageFile 图床上传与本地降级', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useSettingsStore.setState({
      imageUploader: 'local',
      picgoEndpoint: 'http://127.0.0.1:36677/upload',
      imageTemplate: './assets/{doc_slug}-{timestamp}.{ext}',
    });
  });

  it('图床启用且上传成功时直接返回远端 URL', async () => {
    useSettingsStore.setState({ imageUploader: 'picgo' });
    vi.mocked(ipc.uploadImageBytes).mockResolvedValue('https://cdn.example.com/demo.png');
    const file = new File([new Uint8Array([137, 80, 78, 71])], 'demo.png', { type: 'image/png' });

    const result = await saveImageFile('D:\\notes\\a.md', file);
    expect(result).toBe('https://cdn.example.com/demo.png');
    expect(ipc.savePastedImage).not.toHaveBeenCalled();
  });

  it('图床上传失败时自动降级到本地保存，不丢图', async () => {
    useSettingsStore.setState({ imageUploader: 'picgo' });
    vi.mocked(ipc.uploadImageBytes).mockRejectedValue(new Error('PicGo offline'));
    vi.mocked(ipc.savePastedImage).mockResolvedValue({
      rel_path: './assets/a-123.png',
      abs_path: 'D:\\notes\\assets\\a-123.png',
    });
    const file = new File([new Uint8Array([137, 80, 78, 71])], 'demo.png', { type: 'image/png' });

    const result = await saveImageFile('D:\\notes\\a.md', file);
    expect(result).toBe('./assets/a-123.png');
    expect(ipc.savePastedImage).toHaveBeenCalledTimes(1);
  });

  it('isSupportedImage 支持 image/svg+xml 与 .svg 文件', () => {
    expect(isSupportedImage(new File(['<svg></svg>'], 'icon', { type: 'image/svg+xml' }))).toBe(true);
    expect(isSupportedImage(new File(['<svg></svg>'], 'icon.SVG', { type: '' }))).toBe(true);
    expect(isSupportedImage(new File(['hello'], 'note.txt', { type: 'text/plain' }))).toBe(false);
  });
});
