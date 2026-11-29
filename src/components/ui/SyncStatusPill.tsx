import React from 'react';
import { AppIcon } from './AppIcon';
import { useTranslation } from '../../utils/i18n';
import type { AutoSyncStatus } from '../../types';
import type { NetworkStatusReason } from '../../utils/network';

export interface SyncStatusPillProps {
  isOnline: boolean;
  syncStatus?: AutoSyncStatus;
  lastSyncTime?: string;
  pendingCount?: number;
  failedCount?: number;
  statusReason?: NetworkStatusReason;
  className?: string;
  onClick?: () => void;
}

/**
 * Sync/offline indicators: small slate pill; saved_locally amber; error state coral.
 */
export const SyncStatusPill: React.FC<SyncStatusPillProps> = ({
  isOnline,
  syncStatus = 'idle',
  lastSyncTime,
  pendingCount = 0,
  failedCount = 0,
  statusReason,
  className = '',
  onClick,
}) => {
  const { language } = useTranslation();
  const isEn = language.startsWith('en');

  const isAuthExpired = syncStatus === 'auth_expired';
  const isError = syncStatus === 'error' || isAuthExpired || failedCount > 0;
  const isOffline = !isOnline || syncStatus === 'offline_deferred';
  const isSyncing = syncStatus === 'syncing';
  const isSavedLocally =
    !isSyncing &&
    !isError &&
    (syncStatus === 'saved_locally' || pendingCount > 0);

  let label = isEn ? 'Synced' : 'متصل ومحدث';
  if (isAuthExpired) {
    label = isEn ? 'Re-login Needed' : 'يرجى تجديد الدخول';
  } else if (isError) {
    label =
      failedCount > 0
        ? isEn
          ? `Sync Retry (${failedCount})`
          : `تعذر المزامنة (${failedCount})`
        : isEn
        ? 'Sync Error'
        : 'تعذر المزامنة';
  } else if (isSyncing) {
    label = isEn ? 'Syncing...' : 'جاري المزامنة...';
  } else if (isOffline) {
    label =
      statusReason === 'api_unreachable'
        ? isEn
          ? 'Saved Locally · Server Unreachable'
          : 'محفوظ محلياً · بانتظار السيرفر'
        : pendingCount > 0
        ? isEn
          ? `Saved Locally (${pendingCount})`
          : `محفوظ محلياً (${pendingCount})`
        : isEn
        ? 'Offline'
        : 'غير متصل';
  } else if (isSavedLocally) {
    label =
      pendingCount > 0
        ? isEn
          ? `Saved Locally (${pendingCount})`
          : `محفوظ محلياً (${pendingCount})`
        : isEn
        ? 'Saved Locally'
        : 'محفوظ محلياً';
  }

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={!onClick}
      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold border transition-colors ${
        onClick ? 'cursor-pointer active:scale-95' : 'cursor-default'
      } ${
        isError
          ? 'bg-coral/10 text-coral border-coral/30'
          : isSavedLocally
          ? 'bg-amber-500/10 text-amber-800 border-amber-500/30'
          : isOffline
          ? 'bg-slate/10 text-slate border-slate/30'
          : 'bg-mint-soft text-navy border-line'
      } ${className}`.trim()}
      title={lastSyncTime ? `${isEn ? 'Last sync:' : 'آخر مزامنة:'} ${lastSyncTime}` : undefined}
    >
      <span
        className={`w-1.5 h-1.5 rounded-full ${
          isError
            ? 'bg-coral'
            : isSavedLocally
            ? 'bg-amber-500'
            : isOffline
            ? 'bg-slate'
            : isSyncing
            ? 'bg-navy animate-pulse'
            : 'bg-teal'
        }`}
      />
      <span>{label}</span>
      {isSyncing && (
        <AppIcon name="spinner" size={11} className="animate-spin text-navy" />
      )}
    </button>
  );
};

export default SyncStatusPill;
