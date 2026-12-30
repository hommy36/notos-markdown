import { describe, expect, it } from 'vitest';
import { loadCodeLanguage, normalizeCodeLang } from './codeLanguages';

describe('normalizeCodeLang', () => {
  it('识别常见别名', () => {
    expect(normalizeCodeLang('ts')).toBe('typescript');
    expect(normalizeCodeLang('JS')).toBe('javascript');
    expect(normalizeCodeLang('tsx')).toBe('typescript');
    expect(normalizeCodeLang('py')).toBe('python');
    expect(normalizeCodeLang('c++')).toBe('cpp');
    expect(normalizeCodeLang('yml')).toBe('yaml');
    expect(normalizeCodeLang('bash')).toBe('shell');
    expect(normalizeCodeLang('ps1')).toBe('powershell');
    expect(normalizeCodeLang('vue')).toBe('html');
  });

  it('text / 空 / 未知语言返回 null', () => {
    expect(normalizeCodeLang('text')).toBeNull();
    expect(normalizeCodeLang('')).toBeNull();
    expect(normalizeCodeLang('plaintext')).toBeNull();
    expect(normalizeCodeLang('brainfuck-unknown')).toBeNull();
  });
});

describe('loadCodeLanguage', () => {
  it('text / 未知语言返回 null', async () => {
    await expect(loadCodeLanguage('text')).resolves.toBeNull();
    await expect(loadCodeLanguage('nope')).resolves.toBeNull();
  });

  it('按需加载真实语言扩展并缓存（别名共享同一结果）', async () => {
    const [js, jsAlias, py, legacy] = await Promise.all([
      loadCodeLanguage('javascript'),
      loadCodeLanguage('js'),
      loadCodeLanguage('python'),
      loadCodeLanguage('bash'),
    ]);
    expect(js).not.toBeNull();
    expect(jsAlias).toBe(js);
    expect(py).not.toBeNull();
    expect(legacy).not.toBeNull();
  });
});
