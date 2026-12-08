import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import { useAppStore } from '@/stores/appStore';
import { applyUpdateAndRestart, startUpdateDownload } from '@/services/silentUpdater';
import { cancelDownload } from '@/services/updateService';
import { DownloadProgressBar, useOpenUpdateSettings } from './UpdateInfoCard';
import { ModalPortal } from './ui/Modal';

export function UpdatePanel({ anchorRef, onClose }: { anchorRef: React.RefObject<HTMLButtonElement | null>; onClose: () => void }) {
  const { t } = useTranslation(), panel = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ top: 40, right: 8 });
  const { updateInfo, downloadStatus, downloadProgress, downloadError, installError } = useAppStore();
  const settings = useOpenUpdateSettings();
  useEffect(() => {
    const rect = anchorRef.current?.getBoundingClientRect();
    if (rect) setPosition({ top: rect.bottom + 6, right: Math.max(8, window.innerWidth - rect.right) });
    const outside = (event: MouseEvent) => { if (!panel.current?.contains(event.target as Node) && !anchorRef.current?.contains(event.target as Node)) onClose(); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { onClose(); anchorRef.current?.focus(); } };
    document.addEventListener('mousedown', outside); document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('mousedown', outside); document.removeEventListener('keydown', escape); };
  }, [anchorRef, onClose]);
  return <ModalPortal><div ref={panel} role="dialog" aria-label={t('mirrorChyan.title')}
    className="mxu-overlay-surface fixed z-50 w-80 max-w-[calc(100vw-16px)] rounded-xl border border-border bg-bg-secondary text-text-primary shadow-xl overflow-hidden" style={position}>
    <header className="px-4 py-3 flex items-center justify-between border-b border-border"><span className="text-sm font-medium">{updateInfo?.versionName}</span><button type="button" onClick={onClose} aria-label={t('common.close')}><X className="w-4 h-4" /></button></header>
    <div className="p-4 space-y-3">
      <DownloadProgressBar downloadStatus={downloadStatus} downloadProgress={downloadProgress} downloadError={downloadError || installError}
        fileSize={updateInfo?.fileSize} downloadSource={updateInfo?.downloadSource} onInstallClick={() => { onClose(); void applyUpdateAndRestart(); }}
        onRetryClick={() => { void startUpdateDownload(); }} onSlowDownloadHintClick={() => { settings(); onClose(); }} />
      {downloadStatus === 'downloading' && <button type="button" onClick={() => { void cancelDownload().then(() => useAppStore.getState().resetDownloadState()); }} className="text-xs text-text-secondary hover:underline">{t('common.cancel')}</button>}
      <button type="button" className="block text-xs text-accent hover:underline" onClick={() => { settings(); onClose(); }}>{t('silentUpdate.settings')}</button>
    </div>
  </div></ModalPortal>;
}
