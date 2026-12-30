import { useEffect, useState } from 'react';
import { FolderOpen, Image as ImageIcon, KeyRound, RefreshCw, Trash2 } from 'lucide-react';
import { useSettingsStore, type ImageUploaderKind } from '../../stores/settingsStore';
import { useUiStore } from '../../stores/uiStore';
import { ipc } from '../../services/ipc';
import { notify } from '../../stores/toastStore';
import { Button } from '../common/Button';
import { Select } from '../common/Select';
import { SettingsCard, SettingsGroup, SettingsRow, SettingsToggleRow } from './SettingsLayout';

const UPLOADER_OPTIONS: { value: ImageUploaderKind; label: string }[] = [
  { value: 'local', label: '仅本地（默认）' },
  { value: 'picgo', label: 'PicGo Server' },
  { value: 's3', label: 'S3 / Cloudflare R2' },
];

/** 设置页「导出与图片」里的 B1 图片管理入口与 B2 图床配置卡片。 */
export function ImageHostSettingsSection() {
  const settings = useSettingsStore();
  const [hasS3Keys, setHasS3Keys] = useState(false);
  const [accessKey, setAccessKey] = useState('');
  const [secretKey, setSecretKey] = useState('');
  const [testing, setTesting] = useState(false);
  const [testMessage, setTestMessage] = useState<string | null>(null);

  useEffect(() => {
    void ipc
      .imageS3HasKeys()
      .then((ok) => setHasS3Keys(Boolean(ok)))
      .catch(() => setHasS3Keys(false));
  }, []);

  const saveS3Keys = async () => {
    if (!accessKey.trim() || !secretKey.trim()) return;
    try {
      await ipc.imageS3SetKeys(accessKey.trim(), secretKey.trim());
      setHasS3Keys(true);
      setAccessKey('');
      setSecretKey('');
      notify('S3 / R2 密钥已安全写入系统凭据管理器', 'success');
    } catch (err) {
      notify('保存密钥失败：' + String(err), 'error');
    }
  };

  const deleteS3Keys = async () => {
    try {
      await ipc.imageS3DeleteKeys();
      setHasS3Keys(false);
      setAccessKey('');
      setSecretKey('');
      notify('已清除保存的 S3 / R2 密钥', 'info');
    } catch (err) {
      notify('清除密钥失败：' + String(err), 'error');
    }
  };

  const testUploader = async () => {
    if (testing) return;
    setTesting(true);
    setTestMessage(null);
    try {
      const res = await ipc.testImageUploader(
        settings.imageUploader,
        settings.imageUploader === 'picgo' ? { endpoint: settings.picgoEndpoint.trim() } : null,
        settings.imageUploader === 's3'
          ? {
              endpoint: settings.s3Endpoint.trim(),
              region: settings.s3Region.trim() || 'auto',
              bucket: settings.s3Bucket.trim(),
              pathPrefix: settings.s3PathPrefix.trim(),
              publicBaseUrl: settings.s3PublicBaseUrl.trim(),
              forcePathStyle: settings.s3ForcePathStyle,
            }
          : null,
      );
      setTestMessage(res.message);
      notify(res.message, res.ok ? 'success' : 'error');
    } catch (err) {
      const msg = String(err);
      setTestMessage(msg);
      notify('测试失败：' + msg, 'error');
    } finally {
      setTesting(false);
    }
  };

  return (
    <>
      <SettingsGroup title="工作区图片资产" desc="扫描孤立未引用图片与失效引用，清理一律移入系统回收站">
        <SettingsCard>
          <SettingsRow title="管理工作区图片" desc="支持缩略图预览、引用跳转与批量清理孤立图片">
            <Button
              onClick={() => {
                useUiStore.getState().setSettingsOpen(false);
                useUiStore.getState().openAssetsModal();
              }}
            >
              <ImageIcon size={13} />
              打开图片管理
            </Button>
          </SettingsRow>
        </SettingsCard>
      </SettingsGroup>

      <SettingsGroup
        title="图床上传"
        desc="粘贴或拖入图片时优先上传至图床并写入标准 Markdown 链接；失败自动降级到本地，绝不丢图"
      >
        <SettingsCard>
          <SettingsRow title="默认上传方式" desc="S3 / R2 密钥仅存放在 Windows 凭据管理器中">
            <Select
              className="notos-select notos-settings-picker"
              ariaLabel="默认上传方式"
              value={settings.imageUploader}
              align="end"
              options={UPLOADER_OPTIONS}
              onChange={(val) => {
                settings.set('imageUploader', val as ImageUploaderKind);
                setTestMessage(null);
              }}
            />
          </SettingsRow>

          {settings.imageUploader === 'picgo' ? (
            <SettingsRow stack title="PicGo Server 地址" desc="默认 http://127.0.0.1:36677/upload">
              <input
                className="notos-input"
                value={settings.picgoEndpoint}
                placeholder="http://127.0.0.1:36677/upload"
                onChange={(e) => settings.set('picgoEndpoint', e.target.value)}
              />
            </SettingsRow>
          ) : null}

          {settings.imageUploader === 's3' ? (
            <>
              <SettingsRow
                stack
                title="Endpoint"
                desc="AWS S3 / Cloudflare R2 / MinIO 接口根地址"
              >
                <input
                  className="notos-input"
                  value={settings.s3Endpoint}
                  placeholder="https://<account_id>.r2.cloudflarestorage.com"
                  onChange={(e) => settings.set('s3Endpoint', e.target.value)}
                />
              </SettingsRow>
              <SettingsRow title="Bucket 名称" desc="目标存储桶">
                <input
                  className="notos-input notos-settings-input-sm"
                  value={settings.s3Bucket}
                  placeholder="my-notes"
                  onChange={(e) => settings.set('s3Bucket', e.target.value)}
                />
              </SettingsRow>
              <SettingsRow title="Region" desc="R2 可填 auto">
                <input
                  className="notos-input notos-settings-input-sm"
                  value={settings.s3Region}
                  placeholder="auto"
                  onChange={(e) => settings.set('s3Region', e.target.value)}
                />
              </SettingsRow>
              <SettingsRow title="对象路径前缀" desc="如 notos/（可留空）">
                <input
                  className="notos-input notos-settings-input-sm"
                  value={settings.s3PathPrefix}
                  placeholder="notos/"
                  onChange={(e) => settings.set('s3PathPrefix', e.target.value)}
                />
              </SettingsRow>
              <SettingsRow
                stack
                title="公开访问域名（CDN）"
                desc="选填；填写后生成的图片链接将使用该域名前缀"
              >
                <input
                  className="notos-input"
                  value={settings.s3PublicBaseUrl}
                  placeholder="https://img.example.com"
                  onChange={(e) => settings.set('s3PublicBaseUrl', e.target.value)}
                />
              </SettingsRow>
              <SettingsToggleRow
                title="Path-Style 访问"
                desc="Cloudflare R2 与 MinIO 建议开启；AWS S3 可关闭"
                checked={settings.s3ForcePathStyle}
                onChange={(checked) => settings.set('s3ForcePathStyle', checked)}
              />
              <SettingsRow
                stack
                title="Access Key & Secret Key"
                desc={
                  hasS3Keys
                    ? '已安全保存在 Windows 凭据管理器（输入新值可覆盖）'
                    : '尚未保存密钥'
                }
              >
                <div className="notos-s3-keys-stack">
                  <input
                    type="password"
                    className="notos-input"
                    value={accessKey}
                    placeholder="Access Key ID"
                    onChange={(e) => setAccessKey(e.target.value)}
                  />
                  <div className="notos-ai-key-row">
                    <input
                      type="password"
                      className="notos-input"
                      value={secretKey}
                      placeholder="Secret Access Key"
                      onChange={(e) => setSecretKey(e.target.value)}
                    />
                    <Button
                      onClick={() => void saveS3Keys()}
                      disabled={!accessKey.trim() || !secretKey.trim()}
                    >
                      <KeyRound size={13} />
                      保存
                    </Button>
                    {hasS3Keys ? (
                      <Button onClick={() => void deleteS3Keys()} title="从凭据管理器删除">
                        <Trash2 size={13} />
                        清除
                      </Button>
                    ) : null}
                  </div>
                </div>
              </SettingsRow>
            </>
          ) : null}

          {settings.imageUploader !== 'local' ? (
            <SettingsRow
              title="连通性测试"
              desc={testMessage ?? '检查当前图床配置是否可用'}
            >
              <div className="notos-modal-actions">
                <Button onClick={() => void testUploader()} disabled={testing}>
                  <RefreshCw size={13} />
                  {testing ? '测试中…' : '测试连接'}
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => {
                    useUiStore.getState().setSettingsOpen(false);
                    useUiStore.getState().openAssetsModal();
                  }}
                >
                  <FolderOpen size={13} />
                  图片管理
                </Button>
              </div>
            </SettingsRow>
          ) : null}
        </SettingsCard>
      </SettingsGroup>
    </>
  );
}
