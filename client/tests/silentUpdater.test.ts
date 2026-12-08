import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
const fixture = vi.hoisted(() => ({ state: {} as Record<string, any>, busy: false, fishing: false, desktop: true,
  install: vi.fn(), restart: vi.fn(), save: vi.fn(), clear: vi.fn(), warning: vi.fn(), error: vi.fn(), download: vi.fn() }));
vi.mock('@/stores/appStore', () => ({ useAppStore: Object.assign((select?: (s: any) => unknown) => select ? select(fixture.state) : fixture.state, { getState: () => fixture.state }) }));
vi.mock('@/utils/paths', () => ({ isTauri: () => fixture.desktop }));
vi.mock('@/services/explorationService', () => ({ explorationOwnsWindow: () => fixture.busy }));
vi.mock('@/services/fishingService', () => ({ fishingBusy: () => fixture.fishing }));
vi.mock('@/i18n', () => ({ default: { t: (key: string) => key } }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('sonner', () => ({ toast: { warning: fixture.warning, error: fixture.error, info: vi.fn() } }));
vi.mock('@/services/proxyService', () => ({ proxySettingsForUpdateDownload: () => undefined }));
vi.mock('@/services/updateService', () => ({ installUpdate: fixture.install, restartApp: fixture.restart,
  saveUpdateCompleteInfo: fixture.save, clearPendingUpdateInfo: fixture.clear, downloadUpdate: fixture.download,
  getUpdateSavePath: async () => 'cache/update.zip', savePendingUpdateInfo: vi.fn(), isExecutableInstaller: () => false,
  isDebugVersion: () => false, checkAndPrepareDownload: vi.fn() }));
import { applyUpdateAndRestart, startUpdateDownload, scheduleAutoUpdateChecks } from '../src/services/silentUpdater';
import { TopBarUpdateIndicator, updateIndicatorState } from '../src/components/TopBarUpdateIndicator';
beforeEach(() => {
  vi.clearAllMocks(); fixture.busy = false; fixture.fishing = false; fixture.desktop = true;
  fixture.state = { downloadStatus: 'completed', installStatus: 'idle', downloadSavePath: 'cache/update.zip', basePath: 'C:/MaaPetit', instances: [],
    projectInterface: { name: 'MaaPetit', version: '0.2.1' }, updateInfo: { hasUpdate: true, versionName: '0.2.2', releaseNote: 'notes', downloadUrl: 'https://example.invalid/update.zip' },
    setInstallStatus: (value: string) => { fixture.state.installStatus = value; }, setDownloadStatus: (value: string) => { fixture.state.downloadStatus = value; },
    setInstallError: vi.fn(), setShowUpdateDialog: vi.fn(), setDownloadError: vi.fn(), setDownloadSavePath: vi.fn(), setDownloadProgress: vi.fn() };
  vi.stubGlobal('navigator', { userAgent: 'Windows NT 10.0' });
  fixture.install.mockResolvedValue(true); fixture.restart.mockResolvedValue(undefined);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
describe('explicit apply and silent download controller', () => {
  it.each(['task', 'exploration', 'fishing'])('refuses to interrupt %s', async kind => {
    fixture.state.instances = kind === 'task' ? [{ isRunning: true }] : [];
    fixture.busy = kind === 'exploration'; fixture.fishing = kind === 'fishing';
    await applyUpdateAndRestart(); expect(fixture.warning).toHaveBeenCalledOnce(); expect(fixture.install).not.toHaveBeenCalled();
  });
  it('applies only on explicit call and serializes duplicate clicks, then saves notes and restarts', async () => {
    expect(fixture.install).not.toHaveBeenCalled();
    await Promise.all([applyUpdateAndRestart(), applyUpdateAndRestart()]);
    expect(fixture.install).toHaveBeenCalledOnce(); expect(fixture.save).toHaveBeenCalledWith(expect.objectContaining({ previousVersion: '0.2.1', newVersion: '0.2.2', releaseNote: 'notes' }));
    expect(fixture.clear).toHaveBeenCalledOnce(); expect(fixture.restart).toHaveBeenCalledOnce();
    expect(fixture.state.setShowUpdateDialog).not.toHaveBeenCalledWith(true);
  });
  it('reports install failure without restarting and allows another click', async () => {
    fixture.install.mockRejectedValueOnce(new Error('fallback directory C:/new-version'));
    await applyUpdateAndRestart(); expect(fixture.error).toHaveBeenCalledWith('fallback directory C:/new-version');
    expect(fixture.state.installStatus).toBe('failed'); expect(fixture.restart).not.toHaveBeenCalled();
    await applyUpdateAndRestart(); expect(fixture.restart).toHaveBeenCalledOnce();
  });
  it('finishes a background download without applying or opening any panel', async () => {
    fixture.state.downloadStatus = 'idle'; fixture.download.mockResolvedValue({ success: true, actualSavePath: 'cache/update.zip' });
    await startUpdateDownload(); expect(fixture.state.downloadStatus).toBe('completed'); expect(fixture.install).not.toHaveBeenCalled();
    expect(fixture.state.setShowUpdateDialog).not.toHaveBeenCalled();
  });
});
describe('indicator states and exclusive placement', () => {
  it('renders the download ring, then a download arrow, without a bell or automatic dialog', () => {
    fixture.state.downloadStatus = 'downloading'; fixture.state.downloadProgress = { totalSize: 100, progress: 42 };
    const ring = renderToStaticMarkup(createElement(TopBarUpdateIndicator, { placement: 'titlebar' }));
    expect(ring).toContain('stroke-dashoffset'); expect(ring).toContain('data-update-state="downloading"'); expect(ring).not.toContain('role="dialog"');
    fixture.state.downloadStatus = 'completed';
    const ready = renderToStaticMarkup(createElement(TopBarUpdateIndicator, { placement: 'titlebar' }));
    expect(ready).toContain('arrow-down-to-line');
    expect(ready).toContain('w-7 h-7 mx-0.5');
    expect(ready).toContain('focus-visible:outline-offset-[-2px]');
    expect(ready).toContain('style="outline-offset:-2px"');
    expect(ready).toContain('bg-accent/15 ring-1 ring-accent/30');
    expect(renderToStaticMarkup(createElement(TopBarUpdateIndicator, { placement: 'tabbar' }))).toBe('');
    fixture.desktop = false;
    const fallback = renderToStaticMarkup(createElement(TopBarUpdateIndicator, { placement: 'tabbar' }));
    expect(fallback).toContain('data-testid="topbar-update"'); expect(fallback).toContain('w-8 h-8');
    expect(updateIndicatorState('idle', 'idle')).toBe('hidden'); expect(updateIndicatorState('completed', 'installing')).toBe('applying');
  });
});
describe('background scheduler', () => {
  it.each([15, 30, 60, 360])('focus/visibility wait for the configured %s-minute period; online may retry after 60s', async minutes => {
    vi.useFakeTimers(); const start = 1_000_000; vi.setSystemTime(start);
    const target = Object.assign(new EventTarget(), { setInterval, clearInterval }) as unknown as Window;
    const visibility = Object.assign(new EventTarget(), { visibilityState: 'visible' }) as unknown as Document;
    const check = vi.fn(async () => {}), stop = scheduleAutoUpdateChecks(check, minutes, target, visibility);
    await vi.advanceTimersByTimeAsync(0); expect(check).toHaveBeenCalledTimes(1);
    vi.setSystemTime(start + 60_000);
    target.dispatchEvent(new Event('focus')); visibility.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0); expect(check).toHaveBeenCalledTimes(1);
    vi.setSystemTime(start + minutes * 60_000 - 1); target.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(0); expect(check).toHaveBeenCalledTimes(1);
    vi.setSystemTime(start + minutes * 60_000); visibility.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0); expect(check).toHaveBeenCalledTimes(2);
    target.dispatchEvent(new Event('online')); expect(check).toHaveBeenCalledTimes(2);
    vi.setSystemTime(start + minutes * 60_000 + 60_000); target.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(0); expect(check).toHaveBeenCalledTimes(3);
    stop(); vi.setSystemTime(start + minutes * 120_000);
    target.dispatchEvent(new Event('focus')); target.dispatchEvent(new Event('online')); visibility.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0); expect(check).toHaveBeenCalledTimes(3);
  });
  it('keeps periodic background checks active when the app is in the tray', async () => {
    vi.useFakeTimers(); vi.setSystemTime(1_000_000);
    const target = Object.assign(new EventTarget(), { setInterval, clearInterval }) as unknown as Window;
    const visibility = Object.assign(new EventTarget(), { visibilityState: 'hidden' }) as unknown as Document;
    const check = vi.fn(async () => {}), stop = scheduleAutoUpdateChecks(check, 30, target, visibility);
    await vi.advanceTimersByTimeAsync(0); expect(check).toHaveBeenCalledTimes(1);
    visibility.dispatchEvent(new Event('visibilitychange')); expect(check).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30 * 60_000); expect(check).toHaveBeenCalledTimes(2); stop();
  });
  it('checks on startup/interval/wake with a 60s cooldown and cleans every listener', async () => {
    vi.useFakeTimers(); vi.setSystemTime(1_000_000);
    const target = Object.assign(new EventTarget(), { setInterval, clearInterval }) as unknown as Window;
    const visibility = Object.assign(new EventTarget(), { visibilityState: 'visible' }) as unknown as Document;
    const check = vi.fn(async () => {}), stop = scheduleAutoUpdateChecks(check, 15, target, visibility);
    await vi.advanceTimersByTimeAsync(0); expect(check).toHaveBeenCalledTimes(1);
    target.dispatchEvent(new Event('focus')); target.dispatchEvent(new Event('online')); expect(check).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000); target.dispatchEvent(new Event('online')); await vi.advanceTimersByTimeAsync(0); expect(check).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(14 * 60_000); expect(check).toHaveBeenCalledTimes(3);
    stop(); target.dispatchEvent(new Event('focus')); await vi.advanceTimersByTimeAsync(30 * 60_000); expect(check).toHaveBeenCalledTimes(3);
  });
});
