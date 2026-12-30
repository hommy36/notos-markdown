import { convertFileSrc } from '@tauri-apps/api/core';
import { ipc } from './ipc';
import { isRemote } from '../utils/path';
import { useSettingsStore } from '../stores/settingsStore';
import { notify } from '../stores/toastStore';

export async function resolveAssetUrl(docPath: string | null, src: string): Promise<string> {
  if (!src) return src;
  if (isRemote(src)) return src;
  if (!docPath) return src;
  try {
    const abs = await ipc.resolveAssetPath(docPath, src);
    if (isRemote(abs)) return abs;
    return convertFileSrc(abs);
  } catch {
    return src;
  }
}

async function fileToBase64(file: File): Promise<string> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.onload = () => resolve(String(reader.result));
    reader.readAsDataURL(file);
  });
  const comma = dataUrl.indexOf(',');
  return comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
}

const IMAGE_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
};

export function isSupportedImage(file: File): boolean {
  return file.type in IMAGE_EXT || /\.(png|jpe?g|webp|gif|svg)$/i.test(file.name);
}

function uploaderPayload() {
  const settings = useSettingsStore.getState();
  return {
    kind: settings.imageUploader,
    picgo: { endpoint: settings.picgoEndpoint.trim() },
    s3: {
      endpoint: settings.s3Endpoint.trim(),
      region: settings.s3Region.trim() || 'auto',
      bucket: settings.s3Bucket.trim(),
      pathPrefix: settings.s3PathPrefix.trim(),
      publicBaseUrl: settings.s3PublicBaseUrl.trim(),
      forcePathStyle: settings.s3ForcePathStyle,
    },
  };
}

/**
 * 保存粘贴 / 拖入的图片：
 * - 若启用了 PicGo 或 S3 / R2 图床，优先上传并返回远端 URL；
 * - 若图床上传失败，弹提示并自动降级保存到本地 `./assets/`，确保绝不丢图。
 */
export async function saveImageFile(docPath: string, file: File): Promise<string> {
  const ext = IMAGE_EXT[file.type] ?? (file.name.split('.').pop()?.toLowerCase() || 'png');
  const base64 = await fileToBase64(file);
  const cfg = uploaderPayload();

  if (cfg.kind !== 'local') {
    try {
      const url = await ipc.uploadImageBytes(
        docPath,
        base64,
        ext,
        cfg.kind,
        cfg.kind === 'picgo' ? cfg.picgo : null,
        cfg.kind === 's3' ? cfg.s3 : null,
      );
      if (url && url.trim()) return url.trim();
    } catch (error) {
      notify(
        '图床上传失败，已自动保存到本地：' + (error instanceof Error ? error.message : String(error)),
        'error',
      );
    }
  }

  const saved = await ipc.savePastedImage(
    docPath,
    base64,
    ext,
    useSettingsStore.getState().imageTemplate,
  );
  return saved.rel_path;
}

/** 将文档内已存在的本地图片上传到当前配置的图床，返回远端 URL。 */
export async function uploadLocalImageToHost(docPath: string, src: string): Promise<string> {
  const cfg = uploaderPayload();
  if (cfg.kind === 'local') {
    throw new Error('请先在设置 → 导出与图片中启用 PicGo 或 S3 / R2 图床');
  }
  return ipc.uploadLocalImage(
    docPath,
    src,
    cfg.kind,
    cfg.kind === 'picgo' ? cfg.picgo : null,
    cfg.kind === 's3' ? cfg.s3 : null,
  );
}
