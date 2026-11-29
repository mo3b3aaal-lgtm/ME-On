import { getServerApiBaseUrl } from './network';
import {
  idbLoadUserPackage,
  logPersistenceDiag,
  purgeLeakedSessionBackups,
  PersistentSyncQueueState,
  createDefaultSyncQueueState,
  setDurableKvBridge,
} from './durableStorageHelper';
import {
  commitSqliteBatch,
  getSqliteIntegrityStats,
  initSqliteEngine,
  isNativeSqlitePlatform,
  loadSqliteFullSnapshot,
  resetWebSqliteForTests,
  saveNativeAuthCredentials,
  clearNativeAuthCredentials,
  SqliteCommand,
  SqliteFullSnapshot,
  tableForEntityType,
} from './sqliteDb';
import type {
  SyncDeltaRecord,
  SyncEntityType,
  SyncOutboxOp,
  SyncOutboxSummary,
  UserAccount,
  UserAccountDataPackage,
} from '../types';

export const CORE_KV_PREFIXES = [
  'tm_v2_teacher_profile',
  'tm_v2_notification_settings',
  'tm_v2_notification_states',
  'tm_v2_auto_sync_config',
  'tm_v2_auth_token_',
  'tm_v2_refresh_token_',
  'tm_v2_last_sync_',
  'tm_v2_reset_all_before',
  'tm_v2_pending_reset_',
  'tm_v2_pending_resets_list',
  'tm_v2_sync_queue_',
  'tm_v2_server_seq_',
  'tm_v2_current_session',
  'classy_smart_memory_quantity_',
  'classy_language',
];

export const ENTITY_STORAGE_KEY_MAP: Record<string, SyncEntityType> = {
  tm_v2_students: 'student',
  tm_v2_groups: 'group',
  tm_v2_enrollments: 'enrollment',
  tm_v2_sessions: 'session',
  tm_v2_attendance: 'attendance',
  tm_v2_payments: 'payment',
  tm_v2_session_credit_logs: 'creditLog',
  tm_v2_student_behavior_logs: 'behaviorLog',
  tm_v2_homework_tests: 'homeworkTest',
  tm_v2_homework_assignments: 'homeworkAssignment',
  tm_v2_homework_question_results: 'homeworkQuestionResult',
};

export const SNAPSHOT_KEY_MAP: Record<string, keyof SqliteFullSnapshot> = {
  tm_v2_accounts: 'accounts',
  tm_v2_students: 'students',
  tm_v2_groups: 'groups',
  tm_v2_enrollments: 'enrollments',
  tm_v2_sessions: 'sessions',
  tm_v2_attendance: 'attendance',
  tm_v2_payments: 'payments',
  tm_v2_session_credit_logs: 'creditLogs',
  tm_v2_student_behavior_logs: 'behaviorLogs',
  tm_v2_homework_tests: 'homeworkTests',
  tm_v2_homework_assignments: 'homeworkAssignments',
  tm_v2_homework_question_results: 'homeworkQuestionResults',
  tm_v2_deletion_tombstones: 'tombstones',
};

let sqliteBooted = false;
let sqliteBootPromise: Promise<{
  engine: string;
  migrated: boolean;
  stats: Record<string, number>;
}> | null = null;

const memoryKvStore = new Map<string, string>();
const memoryOutboxByUser = new Map<string, SyncOutboxOp[]>();
const lastLocalSeqByUser = new Map<string, number>();
const serverSeqByUser = new Map<string, number>();
let trackedCommitChain: Promise<void> = Promise.resolve();

function computeSimpleChecksum(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= ch + (i & 255);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

export function isSqliteBooted(): boolean {
  return sqliteBooted;
}

export function getKvFromSqliteCache(key: string): string | null {
  if (memoryKvStore.has(key)) {
    return memoryKvStore.get(key) ?? null;
  }
  if (typeof localStorage !== 'undefined') {
    try {
      const val = localStorage.getItem(key);
      if (val !== null) {
        memoryKvStore.set(key, val);
      }
      return val;
    } catch {}
  }
  return null;
}

export function setKvInSqliteCache(key: string, value: string, userId = '', persistImmediately = true): void {
  memoryKvStore.set(key, value);
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(key, value);
    } catch {}
  }
  if (sqliteBooted && persistImmediately) {
    trackSqliteCommit(commitSqliteBatch([{ kind: 'setKv', key, userId, value }]));
  }
}

export function deleteKvInSqliteCache(key: string, persistImmediately = true): void {
  memoryKvStore.delete(key);
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(key);
    } catch {}
  }
  if (sqliteBooted && persistImmediately) {
    trackSqliteCommit(commitSqliteBatch([{ kind: 'deleteKv', key }]));
  }
}

export function trackSqliteCommit(promise: Promise<void>): Promise<void> {
  const next = trackedCommitChain.then(
    () => promise,
    () => promise
  );
  trackedCommitChain = next.catch(() => {});
  return next;
}

export async function flushPendingSqliteWrites(): Promise<void> {
  await trackedCommitChain;
}

export function getUserServerSeq(userId: string): number {
  const uid = userId || 'acc_master_teacher';
  if (serverSeqByUser.has(uid)) {
    return serverSeqByUser.get(uid) || 0;
  }
  const kvVal = getKvFromSqliteCache(`tm_v2_server_seq_${uid}`);
  const num = kvVal ? Number(kvVal) || 0 : 0;
  serverSeqByUser.set(uid, num);
  return num;
}

export function setUserServerSeq(userId: string, seq: number): void {
  const uid = userId || 'acc_master_teacher';
  const safeSeq = Math.max(getUserServerSeq(uid), Number(seq) || 0);
  serverSeqByUser.set(uid, safeSeq);
  setKvInSqliteCache(`tm_v2_server_seq_${uid}`, String(safeSeq), uid);
}

export function nextUserLocalSeq(userId: string): number {
  const uid = userId || 'acc_master_teacher';
  const cur = lastLocalSeqByUser.get(uid) || 0;
  const next = cur + 1;
  lastLocalSeqByUser.set(uid, next);
  return next;
}

export function getMemoryOutboxOps(userId: string): SyncOutboxOp[] {
  const uid = userId || 'acc_master_teacher';
  return (memoryOutboxByUser.get(uid) || []).filter((o) => o.status !== 'synced');
}

export function upsertMemoryOutboxOps(userId: string, ops: SyncOutboxOp[]): void {
  const uid = userId || 'acc_master_teacher';
  const cur = (memoryOutboxByUser.get(uid) || []).filter((o) => o.status !== 'synced');
  const map = new Map<string, SyncOutboxOp>();
  for (const existing of cur) map.set(existing.opId, existing);
  for (const op of ops) {
    if (op.status !== 'synced') {
      map.set(op.opId, op);
    } else {
      map.delete(op.opId);
    }
    if (op.localSeq > (lastLocalSeqByUser.get(uid) || 0)) {
      lastLocalSeqByUser.set(uid, op.localSeq);
    }
  }
  const sorted = Array.from(map.values()).sort((a, b) => a.localSeq - b.localSeq);
  memoryOutboxByUser.set(uid, sorted);
}

export function updateMemoryOutboxStatus(
  userId: string,
  opIds: string[],
  status: SyncOutboxOp['status'],
  opts?: { lastError?: string; nextRetryAt?: string; httpStatus?: number; syncedAt?: string; incrementRetry?: boolean }
): void {
  const uid = userId || 'acc_master_teacher';
  const idSet = new Set(opIds);
  const now = new Date().toISOString();
  const cur = memoryOutboxByUser.get(uid) || [];
  const next: SyncOutboxOp[] = [];
  for (const op of cur) {
    if (!idSet.has(op.opId)) {
      if (op.status !== 'synced') next.push(op);
      continue;
    }
    if (status === 'synced') {
      // Remove from active unsynced outbox view
      continue;
    }
    next.push({
      ...op,
      status,
      retryCount: opts?.incrementRetry ? (op.retryCount || 0) + 1 : op.retryCount,
      nextRetryAt: opts?.nextRetryAt ?? op.nextRetryAt,
      lastError: opts?.lastError ?? op.lastError,
      lastHttpStatus: opts?.httpStatus ?? op.lastHttpStatus,
      updatedAt: now,
    });
  }
  memoryOutboxByUser.set(uid, next);
}

export function clearMemoryOutboxForUser(userId: string): void {
  const uid = userId || 'acc_master_teacher';
  memoryOutboxByUser.set(uid, []);
}

export function getOutboxSummaryForUser(userId: string, queueState?: PersistentSyncQueueState): SyncOutboxSummary {
  const uid = userId || 'acc_master_teacher';
  const ops = getMemoryOutboxOps(uid);
  let pendingCount = 0;
  let failedCount = 0;
  let syncingCount = 0;
  let lastError: string | null = queueState?.lastError || null;

  for (const op of ops) {
    if (op.status === 'failed') {
      failedCount++;
      if (!lastError && op.lastError) lastError = op.lastError;
    } else if (op.status === 'syncing') {
      syncingCount++;
    } else {
      pendingCount++;
    }
  }

  return {
    pendingCount,
    failedCount,
    syncingCount,
    totalUnsyncedCount: ops.length,
    lastServerSeq: getUserServerSeq(uid),
    authExpired: Boolean(queueState?.authExpired),
    lastError,
    lastAttemptAt: queueState?.lastAttemptAt || null,
  };
}

export function buildOutboxOp(params: {
  userId: string;
  entityType: SyncEntityType;
  entityId: string;
  opType: SyncOutboxOp['opType'];
  payload: any;
  clientTs?: string;
}): SyncOutboxOp {
  const now = new Date().toISOString();
  const localSeq = nextUserLocalSeq(params.userId);
  return {
    opId: `op_${Date.now()}_${localSeq}_${Math.random().toString(36).slice(2, 8)}`,
    userId: params.userId,
    entityType: params.entityType,
    entityId: params.entityId,
    opType: params.opType,
    payloadJson: JSON.stringify(params.payload ?? {}),
    clientTs: params.clientTs || now,
    localSeq,
    status: 'pending',
    retryCount: 0,
    nextRetryAt: null,
    lastError: null,
    lastHttpStatus: null,
    createdAt: now,
    updatedAt: now,
    syncedAt: null,
  };
}

// ============================================================================
// Phase 3: Legacy localStorage + IndexedDB -> SQLite Non-Destructive Migration
// ============================================================================

async function collectAllIdbMirrorPackages(): Promise<{
  packages: Map<string, UserAccountDataPackage>;
  queues: Map<string, PersistentSyncQueueState>;
}> {
  const packages = new Map<string, UserAccountDataPackage>();
  const queues = new Map<string, PersistentSyncQueueState>();
  if (typeof indexedDB === 'undefined') return { packages, queues };

  try {
    const idb = await new Promise<IDBDatabase | null>((resolve) => {
      try {
        const req = indexedDB.open('ClassyDurableMirrorDB', 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('user_packages')) {
            db.createObjectStore('user_packages', { keyPath: 'userId' });
          }
          if (!db.objectStoreNames.contains('sync_queues')) {
            db.createObjectStore('sync_queues', { keyPath: 'userId' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
        req.onblocked = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    if (!idb) return { packages, queues };

    await new Promise<void>((resolve) => {
      try {
        const tx = idb.transaction(['user_packages', 'sync_queues'], 'readonly');
        const req1 = tx.objectStore('user_packages').getAll();
        const req2 = tx.objectStore('sync_queues').getAll();
        req1.onsuccess = () => {
          const list = Array.isArray(req1.result) ? req1.result : [];
          for (const entry of list) {
            if (entry?.userId && entry?.pkg) {
              packages.set(entry.userId, entry.pkg);
            }
          }
        };
        req2.onsuccess = () => {
          const list = Array.isArray(req2.result) ? req2.result : [];
          for (const q of list) {
            if (q?.userId) queues.set(q.userId, q);
          }
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  } catch {}
  return { packages, queues };
}

function readLegacyJsonArray<T = any>(key: string): T[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function dedupeMergeById<T extends { id?: string; updatedAt?: string; createdAt?: string; recordedAt?: string }>(
  primary: T[],
  secondary: T[],
  fallbackUserId: string
): any[] {
  const map = new Map<string, any>();
  const pickNewer = (a: any, b: any) => {
    const ta = new Date(a.updatedAt || a.recordedAt || a.createdAt || 0).getTime() || 0;
    const tb = new Date(b.updatedAt || b.recordedAt || b.createdAt || 0).getTime() || 0;
    return tb > ta ? b : a;
  };
  for (const item of [...primary, ...secondary]) {
    if (!item || !item.id) continue;
    const normalized = { ...item, userId: (item as any).userId || fallbackUserId };
    const prev = map.get(normalized.id);
    map.set(normalized.id, prev ? pickNewer(prev, normalized) : normalized);
  }
  return Array.from(map.values());
}

async function runLegacyMigrationIfNeeded(
  snapshot: SqliteFullSnapshot
): Promise<{ migrated: boolean; snapshot: SqliteFullSnapshot }> {
  const alreadyMigrated = Boolean(snapshot.schemaMeta.migration_v1_completed_at);
  const sqliteTotalEntities =
    snapshot.students.length +
    snapshot.groups.length +
    snapshot.enrollments.length +
    snapshot.sessions.length +
    snapshot.attendance.length +
    snapshot.payments.length;

  // Check if localStorage or IndexedDB has legacy data
  const lsStudents = readLegacyJsonArray('tm_v2_students');
  const lsGroups = readLegacyJsonArray('tm_v2_groups');
  const lsEnrollments = readLegacyJsonArray('tm_v2_enrollments');
  const lsSessions = readLegacyJsonArray('tm_v2_sessions');
  const lsAttendance = readLegacyJsonArray('tm_v2_attendance');
  const lsPayments = readLegacyJsonArray('tm_v2_payments');
  const lsCreditLogs = readLegacyJsonArray('tm_v2_session_credit_logs');
  const lsBehaviorLogs = readLegacyJsonArray('tm_v2_student_behavior_logs');
  const lsHwTests = readLegacyJsonArray('tm_v2_homework_tests');
  const lsHwAssignments = readLegacyJsonArray('tm_v2_homework_assignments');
  const lsHwResults = readLegacyJsonArray('tm_v2_homework_question_results');
  const lsAccounts = readLegacyJsonArray<UserAccount>('tm_v2_accounts');
  const lsTombstones = readLegacyJsonArray('tm_v2_deletion_tombstones');

  const idbData = await collectAllIdbMirrorPackages();
  const hasIdbEntities = Array.from(idbData.packages.values()).some(
    (p) =>
      (p.students?.length || 0) +
        (p.groups?.length || 0) +
        (p.sessions?.length || 0) +
        (p.attendance?.length || 0) +
        (p.payments?.length || 0) >
      0
  );
  const hasLegacyLocalData =
    lsStudents.length +
      lsGroups.length +
      lsEnrollments.length +
      lsSessions.length +
      lsAttendance.length +
      lsPayments.length +
      lsAccounts.length >
      0 || hasIdbEntities;

  // Skip migration cleanly if already completed AND SQLite already has data (or nothing legacy exists)
  if (alreadyMigrated && (sqliteTotalEntities > 0 || !hasLegacyLocalData)) {
    return { migrated: false, snapshot };
  }

  // If no legacy data exists anywhere (brand-new clean install), just stamp migration_v1_completed_at
  if (!hasLegacyLocalData && sqliteTotalEntities === 0) {
    const kvCmds: SqliteCommand[] = [];
    if (typeof localStorage !== 'undefined') {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k) continue;
        if (CORE_KV_PREFIXES.some((p) => k === p || k.startsWith(p))) {
          const val = localStorage.getItem(k);
          if (val !== null) {
            kvCmds.push({ kind: 'setKv', key: k, userId: '', value: val });
          }
        }
      }
    }
    kvCmds.push({ kind: 'setMeta', key: 'migration_v1_completed_at', value: new Date().toISOString() });
    await commitSqliteBatch(kvCmds);
    const updatedSnap = await loadSqliteFullSnapshot();
    return { migrated: true, snapshot: updatedSnap };
  }

  // Gather active/default userId
  let activeUid = 'acc_master_teacher';
  if (typeof localStorage !== 'undefined') {
    try {
      const curRaw = localStorage.getItem('tm_v2_current_session');
      if (curRaw) {
        const parsed = JSON.parse(curRaw);
        if (parsed?.id) activeUid = parsed.id;
      }
    } catch {}
  }

  // Merge legacy localStorage + IDB mirror non-destructively (keeping SQLite rows if any exist)
  const idbStudents: any[] = [];
  const idbGroups: any[] = [];
  const idbEnrollments: any[] = [];
  const idbSessions: any[] = [];
  const idbAttendance: any[] = [];
  const idbPayments: any[] = [];
  const idbCreditLogs: any[] = [];
  const idbBehaviorLogs: any[] = [];
  const idbHwTests: any[] = [];
  const idbHwAssignments: any[] = [];
  const idbHwResults: any[] = [];
  const idbTombstones: any[] = [];

  idbData.packages.forEach((pkg, pkgUid) => {
    const uid = pkg.userId || pkgUid || activeUid;
    (pkg.students || []).forEach((x) => idbStudents.push({ ...x, userId: x.userId || uid }));
    (pkg.groups || []).forEach((x) => idbGroups.push({ ...x, userId: x.userId || uid }));
    (pkg.enrollments || []).forEach((x) => idbEnrollments.push({ ...x, userId: x.userId || uid }));
    (pkg.sessions || []).forEach((x) => idbSessions.push({ ...x, userId: x.userId || uid }));
    (pkg.attendance || []).forEach((x) => idbAttendance.push({ ...x, userId: x.userId || uid }));
    (pkg.payments || []).forEach((x) => idbPayments.push({ ...x, userId: x.userId || uid }));
    (pkg.creditLogs || []).forEach((x) => idbCreditLogs.push({ ...x, userId: x.userId || uid }));
    (pkg.behaviorLogs || []).forEach((x) => idbBehaviorLogs.push({ ...x, userId: x.userId || uid }));
    (pkg.homeworkTests || []).forEach((x) => idbHwTests.push({ ...x, userId: x.userId || uid }));
    (pkg.homeworkAssignments || []).forEach((x) => idbHwAssignments.push({ ...x, userId: x.userId || uid }));
    (pkg.homeworkQuestionResults || []).forEach((x) => idbHwResults.push({ ...x }));
    (pkg.tombstones || []).forEach((t) => idbTombstones.push({ ...t, userId: t.userId || uid }));
  });

  const mergedStudents = dedupeMergeById(lsStudents, [...idbStudents, ...snapshot.students], 'acc_master_teacher');
  const mergedGroups = dedupeMergeById(lsGroups, [...idbGroups, ...snapshot.groups], 'acc_master_teacher');
  const mergedEnrollments = dedupeMergeById(lsEnrollments, [...idbEnrollments, ...snapshot.enrollments], 'acc_master_teacher');
  const mergedSessions = dedupeMergeById(lsSessions, [...idbSessions, ...snapshot.sessions], 'acc_master_teacher');
  const mergedAttendance = dedupeMergeById(lsAttendance, [...idbAttendance, ...snapshot.attendance], 'acc_master_teacher');
  const mergedPayments = dedupeMergeById(lsPayments, [...idbPayments, ...snapshot.payments], 'acc_master_teacher');
  const mergedCreditLogs = dedupeMergeById(lsCreditLogs, [...idbCreditLogs, ...snapshot.creditLogs], 'acc_master_teacher');
  const mergedBehaviorLogs = dedupeMergeById(lsBehaviorLogs, [...idbBehaviorLogs, ...snapshot.behaviorLogs], 'acc_master_teacher');
  const mergedHwTests = dedupeMergeById(lsHwTests, [...idbHwTests, ...snapshot.homeworkTests], 'acc_master_teacher');
  const mergedHwAssignments = dedupeMergeById(lsHwAssignments, [...idbHwAssignments, ...snapshot.homeworkAssignments], 'acc_master_teacher');

  const assignmentUserMap = new Map<string, string>();
  mergedHwAssignments.forEach((a) => assignmentUserMap.set(a.id, a.userId || 'acc_master_teacher'));
  const mergedHwResults = dedupeMergeById(lsHwResults, [...idbHwResults, ...snapshot.homeworkQuestionResults], activeUid).map(
    (r) => ({ ...r, userId: r.userId || assignmentUserMap.get(r.assignmentId) || activeUid })
  );

  // Merge accounts & strip oversized embedded syncedData blobs
  const accMap = new Map<string, UserAccount>();
  for (const acc of [...snapshot.accounts, ...lsAccounts]) {
    if (!acc || !acc.id) continue;
    const { syncedData: _drop, ...clean } = acc;
    accMap.set(clean.id, clean);
  }
  const mergedAccounts = Array.from(accMap.values());

  // Archive raw legacy snapshot in legacy_backups BEFORE inserting/cleaning
  const backupSnapshotObj = {
    capturedAt: new Date().toISOString(),
    students: mergedStudents.length,
    groups: mergedGroups.length,
    enrollments: mergedEnrollments.length,
    sessions: mergedSessions.length,
    attendance: mergedAttendance.length,
    payments: mergedPayments.length,
    data: {
      accounts: mergedAccounts,
      students: mergedStudents,
      groups: mergedGroups,
      enrollments: mergedEnrollments,
      sessions: mergedSessions,
      attendance: mergedAttendance,
      payments: mergedPayments,
      creditLogs: mergedCreditLogs,
      behaviorLogs: mergedBehaviorLogs,
      homeworkTests: mergedHwTests,
      homeworkAssignments: mergedHwAssignments,
      homeworkQuestionResults: mergedHwResults,
      tombstones: [...lsTombstones, ...idbTombstones],
    },
  };
  const backupJson = JSON.stringify(backupSnapshotObj);
  const checksum = computeSimpleChecksum(backupJson);

  const commands: SqliteCommand[] = [];
  commands.push({
    kind: 'saveLegacyBackup',
    id: `legacy_mig_v1_${Date.now()}`,
    checksum,
    snapshotJson: backupJson,
    verified: 0,
  });

  if (mergedAccounts.length > 0) {
    commands.push({ kind: 'replaceAccounts', accounts: mergedAccounts });
  }

  const pushEntityBatch = (entityType: SyncEntityType, items: any[]) => {
    for (const item of items) {
      const uid = item.userId || 'acc_master_teacher';
      commands.push({ kind: 'upsertEntity', entityType, userId: uid, data: { ...item, userId: uid } });
    }
  };

  pushEntityBatch('student', mergedStudents);
  pushEntityBatch('group', mergedGroups);
  pushEntityBatch('enrollment', mergedEnrollments);
  pushEntityBatch('session', mergedSessions);
  pushEntityBatch('attendance', mergedAttendance);
  pushEntityBatch('payment', mergedPayments);
  pushEntityBatch('creditLog', mergedCreditLogs);
  pushEntityBatch('behaviorLog', mergedBehaviorLogs);
  pushEntityBatch('homeworkTest', mergedHwTests);
  pushEntityBatch('homeworkAssignment', mergedHwAssignments);
  pushEntityBatch('homeworkQuestionResult', mergedHwResults);

  // Tombstones
  for (const t of [...lsTombstones, ...idbTombstones, ...snapshot.tombstones]) {
    if (!t || !t.id || !t.entityType) continue;
    const uid = t.userId || 'acc_master_teacher';
    commands.push({ kind: 'upsertTombstone', userId: uid, entityType: t.entityType, id: t.id, deletedAt: t.deletedAt });
  }

  // Copy KV keys from localStorage
  const kvCopied = new Map<string, string>();
  if (typeof localStorage !== 'undefined') {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      if (CORE_KV_PREFIXES.some((p) => k === p || k.startsWith(p))) {
        const val = localStorage.getItem(k);
        if (val !== null) {
          kvCopied.set(k, val);
          commands.push({ kind: 'setKv', key: k, userId: '', value: val });
        }
      }
    }
  }

  // Merge sync_queues from IDB mirror if localStorage queue is missing or behind
  const allUserIds = new Set<string>([activeUid, ...mergedAccounts.map((a) => a.id)]);
  for (const uid of allUserIds) {
    let lsQ: PersistentSyncQueueState | null = null;
    try {
      const rawQ = kvCopied.get(`tm_v2_sync_queue_${uid}`);
      if (rawQ) lsQ = JSON.parse(rawQ);
    } catch {}
    const idbQ = idbData.queues.get(uid) || null;
    let bestQ: PersistentSyncQueueState = createDefaultSyncQueueState(uid);
    if (lsQ && idbQ) {
      bestQ = (Number(idbQ.localMutationSeq) || 0) > (Number(lsQ.localMutationSeq) || 0) ? idbQ : lsQ;
    } else if (lsQ || idbQ) {
      bestQ = (lsQ || idbQ)!;
    }

    const hadPendingLegacyChanges =
      bestQ.localMutationSeq > bestQ.lastSyncedMutationSeq ||
      (!kvCopied.get(`tm_v2_last_sync_${uid}`) && mergedSessions.some((s) => (s.userId || 'acc_master_teacher') === uid));

    if (hadPendingLegacyChanges) {
      let localSeq = Math.max(bestQ.localMutationSeq || 0, lastLocalSeqByUser.get(uid) || 0);
      const enqueueLegacy = (entityType: SyncEntityType, item: any) => {
        if ((item.userId || 'acc_master_teacher') !== uid) return;
        localSeq++;
        const op: SyncOutboxOp = {
          opId: `mig_${uid}_${entityType}_${item.id}_${localSeq}`,
          userId: uid,
          entityType,
          entityId: item.id,
          opType: 'upsert',
          payloadJson: JSON.stringify(item),
          clientTs: item.updatedAt || item.recordedAt || item.createdAt || new Date().toISOString(),
          localSeq,
          status: 'pending',
          retryCount: 0,
          nextRetryAt: null,
          lastError: null,
          lastHttpStatus: null,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          syncedAt: null,
        };
        commands.push({ kind: 'enqueueOutbox', op });
      };

      mergedStudents.forEach((x) => enqueueLegacy('student', x));
      mergedGroups.forEach((x) => enqueueLegacy('group', x));
      mergedEnrollments.forEach((x) => enqueueLegacy('enrollment', x));
      mergedSessions.forEach((x) => enqueueLegacy('session', x));
      mergedAttendance.forEach((x) => enqueueLegacy('attendance', x));
      mergedPayments.forEach((x) => enqueueLegacy('payment', x));
      mergedCreditLogs.forEach((x) => enqueueLegacy('creditLog', x));
      mergedBehaviorLogs.forEach((x) => enqueueLegacy('behaviorLog', x));
      mergedHwTests.forEach((x) => enqueueLegacy('homeworkTest', x));
      mergedHwAssignments.forEach((x) => enqueueLegacy('homeworkAssignment', x));

      bestQ = {
        ...bestQ,
        localMutationSeq: localSeq,
        dirtySince: bestQ.dirtySince || new Date().toISOString(),
      };
      commands.push({
        kind: 'setKv',
        key: `tm_v2_sync_queue_${uid}`,
        userId: uid,
        value: JSON.stringify(bestQ),
      });
    }
  }

  // Commit ALL migration data in ONE atomic SQLite transaction
  await commitSqliteBatch(commands);

  // Verify SQLite counts >= legacy counts before marking verified
  const stats = await getSqliteIntegrityStats();
  if (
    (stats.students ?? 0) < mergedStudents.length ||
    (stats.groups ?? 0) < mergedGroups.length ||
    (stats.sessions ?? 0) < mergedSessions.length ||
    (stats.attendance ?? 0) < mergedAttendance.length
  ) {
    throw new Error(
      `SQLite migration count verification mismatch: expected >= (${mergedStudents.length}/${mergedGroups.length}/${mergedSessions.length}/${mergedAttendance.length}), got (${stats.students}/${stats.groups}/${stats.sessions}/${stats.attendance})`
    );
  }

  const completedAt = new Date().toISOString();
  await commitSqliteBatch([
    {
      kind: 'saveLegacyBackup',
      id: `legacy_mig_v1_verified_${Date.now()}`,
      checksum,
      snapshotJson: JSON.stringify({ verifiedAt: completedAt, stats }),
      verified: 1,
    },
    { kind: 'setMeta', key: 'migration_v1_completed_at', value: completedAt },
  ]);

  // Free only overflow leaked backup keys from localStorage AFTER SQLite verified
  try {
    purgeLeakedSessionBackups(false);
  } catch {}

  logPersistenceDiag(
    'idb_recovery',
    `SQLite migration v1 verified: ${stats.students} students, ${stats.sessions} sessions, ${stats.attendance} attendance`,
    activeUid
  );

  const verifiedSnapshot = await loadSqliteFullSnapshot();
  return { migrated: true, snapshot: verifiedSnapshot };
}

// ============================================================================
// Boot & Hydrate Entry Point
// ============================================================================

export async function bootSqliteAndHydrate(
  hydrateStorageCallback: (snapshot: SqliteFullSnapshot) => void
): Promise<{
  engine: string;
  migrated: boolean;
  stats: Record<string, number>;
}> {
  if (sqliteBootPromise) {
    return sqliteBootPromise;
  }
  sqliteBootPromise = (async () => {
    setDurableKvBridge({
      get: getKvFromSqliteCache,
      set: setKvInSqliteCache,
    });
    const { engine } = await initSqliteEngine();
    let snapshot = await loadSqliteFullSnapshot();
    const migration = await runLegacyMigrationIfNeeded(snapshot);
    snapshot = migration.snapshot;

    // Populate KV, outbox, and sequence caches
    memoryKvStore.clear();
    memoryOutboxByUser.clear();
    lastLocalSeqByUser.clear();
    serverSeqByUser.clear();

    for (const [k, v] of Object.entries(snapshot.kv || {})) {
      memoryKvStore.set(k, v);
      if (k.startsWith('tm_v2_server_seq_')) {
        const uid = k.replace('tm_v2_server_seq_', '');
        serverSeqByUser.set(uid, Number(v) || 0);
      }
      if (k.startsWith('tm_v2_sync_queue_')) {
        const uid = k.replace('tm_v2_sync_queue_', '');
        try {
          const parsedQ = JSON.parse(v);
          lastLocalSeqByUser.set(uid, Number(parsedQ.localMutationSeq) || 0);
        } catch {}
      }
    }

    for (const op of snapshot.outboxOps || []) {
      upsertMemoryOutboxOps(op.userId || 'acc_master_teacher', [op]);
    }

    // Hydrate storage.ts in-memory rawListStore cleanly from SQLite snapshot
    hydrateStorageCallback(snapshot);

    // Sync active session credentials into Android TeacherManagerAuthPrefs if native
    if (isNativeSqlitePlatform()) {
      try {
        const curRaw = memoryKvStore.get('tm_v2_current_session');
        if (curRaw) {
          const curUser = JSON.parse(curRaw);
          if (curUser?.id) {
            const uid = String(curUser.id);
            const authToken = memoryKvStore.get(`tm_v2_auth_token_${uid}`) || curUser.authToken || '';
            const refreshToken = memoryKvStore.get(`tm_v2_refresh_token_${uid}`) || curUser.refreshToken || '';
            let authExpired = false;
            try {
              const rawQ = memoryKvStore.get(`tm_v2_sync_queue_${uid}`);
              if (rawQ) authExpired = Boolean(JSON.parse(rawQ).authExpired);
            } catch {}
            await saveNativeAuthCredentials({
              userId: uid,
              authToken,
              refreshToken,
              serverUrl: getServerApiBaseUrl(),
              authExpired,
            });
          }
        }
      } catch {}
    }

    const stats = await getSqliteIntegrityStats();
    sqliteBooted = true;
    return { engine, migrated: migration.migrated, stats };
  })();

  try {
    return await sqliteBootPromise;
  } catch (err) {
    sqliteBootPromise = null;
    sqliteBooted = false;
    throw err;
  }
}

export async function resetSqliteBridgeForTests(clearPersistedBytes = true): Promise<void> {
  sqliteBooted = false;
  sqliteBootPromise = null;
  setDurableKvBridge(null);
  memoryKvStore.clear();
  memoryOutboxByUser.clear();
  lastLocalSeqByUser.clear();
  serverSeqByUser.clear();
  trackedCommitChain = Promise.resolve();
  await resetWebSqliteForTests(clearPersistedBytes);
}

export async function syncNativeCredentialsHelper(params: {
  userId: string;
  authToken?: string;
  refreshToken?: string;
  authExpired?: boolean;
}): Promise<void> {
  if (!isNativeSqlitePlatform()) return;
  const uid = params.userId || 'acc_master_teacher';
  const authToken = params.authToken ?? getKvFromSqliteCache(`tm_v2_auth_token_${uid}`) ?? '';
  const refreshToken = params.refreshToken ?? getKvFromSqliteCache(`tm_v2_refresh_token_${uid}`) ?? '';
  await saveNativeAuthCredentials({
    userId: uid,
    authToken,
    refreshToken,
    serverUrl: getServerApiBaseUrl(),
    authExpired: Boolean(params.authExpired),
  });
}

export async function clearNativeCredentialsHelper(userId?: string): Promise<void> {
  await clearNativeAuthCredentials(userId);
}

export function buildDeltaReconcileCommands(
  userId: string,
  deltaRecords: SyncDeltaRecord[]
): { commands: SqliteCommand[]; affectedEntityTypes: Set<SyncEntityType> } {
  const commands: SqliteCommand[] = [];
  const affectedEntityTypes = new Set<SyncEntityType>();
  const activeOutbox = getMemoryOutboxOps(userId);
  const dirtyKeys = new Set(activeOutbox.map((o) => `${o.entityType}:${o.entityId}`));
  const now = new Date().toISOString();

  for (const rec of deltaRecords || []) {
    if (!rec || !rec.entityType || !rec.entityId) continue;
    // Never let an older/unchanged server delta clobber an un-synced pending local mutation
    if (dirtyKeys.has(`${rec.entityType}:${rec.entityId}`)) {
      continue;
    }

    if (rec.entityType === 'teacherProfile' && !rec.deleted && rec.data) {
      const profileJson = JSON.stringify(rec.data);
      memoryKvStore.set(`tm_v2_teacher_profile_${userId}`, profileJson);
      commands.push({
        kind: 'setKv',
        key: `tm_v2_teacher_profile_${userId}`,
        userId,
        value: profileJson,
      });
      affectedEntityTypes.add('teacherProfile');
      continue;
    }

    if (rec.entityType === 'systemReset') {
      continue;
    }

    const table = tableForEntityType(rec.entityType);
    if (!table) continue;

    if (rec.deleted) {
      commands.push({
        kind: 'deleteEntity',
        entityType: rec.entityType,
        userId,
        id: rec.entityId,
      });
      commands.push({
        kind: 'upsertTombstone',
        userId,
        entityType: rec.entityType,
        id: rec.entityId,
        deletedAt: rec.deletedAt || rec.updatedAt || now,
      });
    } else if (rec.data) {
      const dataWithUser = { ...rec.data, userId };
      commands.push({
        kind: 'upsertEntity',
        entityType: rec.entityType,
        userId,
        data: dataWithUser,
      });
      commands.push({
        kind: 'deleteTombstone',
        userId,
        entityType: rec.entityType,
        id: rec.entityId,
      });
    }
    affectedEntityTypes.add(rec.entityType);
  }

  return { commands, affectedEntityTypes };
}
