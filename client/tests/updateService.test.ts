import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
const state = vi.hoisted(() => ({ backendOS: 'windows', backendArch: 'x86_64' }));
vi.mock('@/stores/appStore', () => ({ useAppStore: { getState: () => state } }));
vi.mock('@/services/configService', () => ({ backupConfigBeforeUpdate: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
import { matchGitHubAsset, extractChangelogForVersion, resolveUpdateCompletion, peekUpdateCompleteInfo,
  saveUpdateCompleteInfo, clearUpdateCompleteInfo, consumeUpdateCompleteInfo, getLastSeenAppVersion, setLastSeenAppVersion } from '../src/services/updateService';
const info = { previousVersion: '0.2.1', newVersion: '0.2.2', releaseNote: '', timestamp: 1 };
beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) });
});
afterEach(() => vi.unstubAllGlobals());
describe('runtime package selection', () => {
  it.each([0, 100])('prefers the runtime archive even when setup comes first and size=%s', async size => {
    const asset = (name: string, bytes = size) => ({ name, size: bytes, browser_download_url: 'https://example.invalid/' + name });
    const assets = [asset('MaaPetit-v0.2.2-win-x86_64-setup.exe', size * 2), asset('MaaPetit-v0.2.2-source.zip'),
      asset('MaaPetit-v0.2.2-from-v0.2.1.patch.zip'), asset('MaaPetit-v0.2.2-win-x86_64.zip')];
    expect((await matchGitHubAsset(assets))?.name).toBe('MaaPetit-v0.2.2-win-x86_64.zip');
    expect((await matchGitHubAsset([assets[0]]))?.name).toContain('-setup.exe');
  });
});
describe('post-upgrade release notes', () => {
  it('keeps startup IPC paths relative and guards empty/debug version recording', () => {
    const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
    expect(app).toMatch(/invoke<string>\('read_local_file', \{ filename: 'CHANGELOG\.md' \}\)/);
    expect(app).toMatch(/else if \(currentVersionNow && !isDebugVersion\(currentVersionNow\)\)\s*\{\s*setLastSeenAppVersion\(currentVersionNow\)/);
  });
  const changelog = '\uFEFF# Changes\r\n\r\n## [v0.2.2] - today\r\n### Added\r\n- **Silent** updates\r\n\r\n## [0.2.1]\r\n- old\r\n';
  it('extracts only the matching version with BOM, CRLF and v prefix support', () => {
    expect(extractChangelogForVersion(changelog, '0.2.2')).toBe('### Added\n- **Silent** updates');
    expect(extractChangelogForVersion(changelog, 'v0.2.1')).toBe('- old');
    expect(extractChangelogForVersion(changelog, '0.3.0')).toBe('');
  });
  it('covers internal update, installer upgrade, first install, downgrade and version-check mismatch', () => {
    expect(resolveUpdateCompletion('0.2.2', '0.2.1', info, changelog, false)?.releaseNote).toContain('Silent');
    expect(resolveUpdateCompletion('0.2.2', '0.2.1', null, changelog, false)).toMatchObject({ previousVersion: '0.2.1', newVersion: '0.2.2' });
    expect(resolveUpdateCompletion('0.2.2', null, null, changelog, false)).toBeNull();
    expect(resolveUpdateCompletion('0.2.2', '0.2.2', null, changelog, false)).toBeNull();
    expect(resolveUpdateCompletion('0.2.1', '0.2.2', null, changelog, false)).toBeNull();
    expect(resolveUpdateCompletion('0.2.1', '0.2.1', { ...info, requireVersionCheck: true }, changelog, false)).toBeNull();
  });
  it('peeks without consuming and preserves both keys on unattended autostart', () => {
    saveUpdateCompleteInfo(info); setLastSeenAppVersion('0.2.1');
    expect(peekUpdateCompleteInfo()).toEqual(info);
    expect(resolveUpdateCompletion('0.2.2', getLastSeenAppVersion(), peekUpdateCompleteInfo(), changelog, true)).toBeNull();
    expect(peekUpdateCompleteInfo()).toEqual(info); expect(getLastSeenAppVersion()).toBe('0.2.1');
    expect(consumeUpdateCompleteInfo()).toEqual(info); expect(peekUpdateCompleteInfo()).toBeNull();
    saveUpdateCompleteInfo(info); clearUpdateCompleteInfo(); expect(peekUpdateCompleteInfo()).toBeNull();
  });
});
