import { Capacitor, registerPlugin } from '@capacitor/core';
import initSqlJs, { Database as SqlJsDatabase, SqlJsStatic } from 'sql.js';
import type { SyncEntityType, SyncOutboxOp } from '../types';

// ============================================================================
// Unified Local SQLite Engine (Android Native SQLite WAL + Web/Node sql.js)
// Shared schema & command protocol 1:1 with ClassyLocalDbHelper.java
// ============================================================================

export type SqliteCommand =
  | { kind: 'upsertEntity'; entityType: string; userId: string; data: any }
  | { kind: 'deleteEntity'; entityType: string; userId: string; id: string }
  | { kind: 'deleteAttendanceBySession'; userId: string; sessionId: string }
  | {
      kind: 'deleteByField';
      entityType: string;
      userId: string;
      column: 'student_id' | 'group_id' | 'enrollment_id' | 'session_id' | 'assignment_id';
      value: string;
    }
  | { kind: 'clearUserEntities'; userId: string }
  | { kind: 'upsertTombstone'; userId: string; entityType: string; id: string; deletedAt?: string }
  | { kind: 'deleteTombstone'; userId: string; entityType: string; id: string }
  | { kind: 'upsertAccount'; account: any }
  | { kind: 'replaceAccounts'; accounts: any[] }
  | { kind: 'setKv'; key: string; userId?: string; value: string }
  | { kind: 'deleteKv'; key: string }
  | { kind: 'setMeta'; key: string; value: string }
  | { kind: 'enqueueOutbox'; op: SyncOutboxOp }
  | {
      kind: 'updateOutboxStatus';
      opIds: string[];
      status: SyncOutboxOp['status'];
      syncedAt?: string;
      lastError?: string;
      nextRetryAt?: string;
      httpStatus?: number;
      incrementRetry?: boolean;
    }
  | { kind: 'clearUserOutbox'; userId: string }
  | { kind: 'saveLegacyBackup'; id: string; checksum: string; snapshotJson: string; verified?: number };

export interface SqliteFullSnapshot {
  schemaMeta: Record<string, string>;
  kv: Record<string, string>;
  accounts: any[];
  students: any[];
  groups: any[];
  enrollments: any[];
  sessions: any[];
  attendance: any[];
  payments: any[];
  creditLogs: any[];
  behaviorLogs: any[];
  homeworkTests: any[];
  homeworkAssignments: any[];
  homeworkQuestionResults: any[];
  tombstones: any[];
  outboxOps: SyncOutboxOp[];
}

export interface LocalDbNativePlugin {
  initDb(): Promise<{ success: boolean; engine: string }>;
  commitBatch(options: { commands: SqliteCommand[] }): Promise<{ success: boolean }>;
  loadFullSnapshot(): Promise<{ success: boolean; snapshot: SqliteFullSnapshot }>;
  getOutboxOps(options: { userId?: string }): Promise<{ success: boolean; ops: SyncOutboxOp[] }>;
  saveAuthCredentials(options: {
    userId: string;
    authToken: string;
    refreshToken: string;
    serverUrl: string;
    authExpired?: boolean;
  }): Promise<{ success: boolean }>;
  clearAuthCredentials(options: { userId?: string }): Promise<{ success: boolean }>;
  getIntegrityStats(): Promise<{ success: boolean; stats: Record<string, number> }>;
}

export const LocalDbNative = registerPlugin<LocalDbNativePlugin>('LocalDb');

export interface WebSqlitePersistenceAdapter {
  readBytes(): Promise<Uint8Array | null>;
  writeBytes(bytes: Uint8Array): Promise<void>;
  clearBytes?(): Promise<void>;
}

const DB_VERSION = 1;
const IDB_SQLITE_NAME = 'ClassySqliteWasmDB';
const IDB_SQLITE_VERSION = 1;
const IDB_SQLITE_STORE = 'sqlite_files';
const IDB_SQLITE_KEY = 'classy_local_db_v1';

const ALLOWED_FILTER_COLUMNS = new Set([
  'student_id',
  'group_id',
  'enrollment_id',
  'session_id',
  'assignment_id',
]);

export function tableForEntityType(entityType: string): string | null {
  switch (entityType) {
    case 'student':
      return 'students';
    case 'group':
      return 'groups';
    case 'enrollment':
      return 'enrollments';
    case 'session':
      return 'sessions';
    case 'attendance':
      return 'attendance';
    case 'payment':
      return 'payments';
    case 'creditLog':
      return 'credit_logs';
    case 'behaviorLog':
      return 'behavior_logs';
    case 'homeworkTest':
      return 'homework_tests';
    case 'homeworkAssignment':
      return 'homework_assignments';
    case 'homeworkQuestionResult':
      return 'homework_question_results';
    default:
      return null;
  }
}

const DDL_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY,
    email TEXT,
    name TEXT,
    phone TEXT,
    offline_password_hash TEXT,
    recovery_pin TEXT,
    auth_token TEXT,
    refresh_token TEXT,
    data_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS app_kv (
    key TEXT PRIMARY KEY,
    user_id TEXT,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS students (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    status TEXT NOT NULL,
    grade_level TEXT,
    phone TEXT,
    parent_phone TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    data_json TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_students_user ON students(user_id, status)`,
  `CREATE TABLE IF NOT EXISTS groups (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    billing_type TEXT NOT NULL,
    default_price REAL NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    data_json TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_groups_user ON groups(user_id)`,
  `CREATE TABLE IF NOT EXISTS enrollments (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    student_id TEXT NOT NULL,
    group_id TEXT NOT NULL,
    service_type TEXT NOT NULL,
    billing_type TEXT NOT NULL,
    custom_price REAL NOT NULL,
    status TEXT NOT NULL,
    joined_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    data_json TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_enrollments_user ON enrollments(user_id, student_id, group_id)`,
  `CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    group_id TEXT NOT NULL,
    enrollment_id TEXT,
    student_id TEXT,
    title TEXT NOT NULL,
    date TEXT NOT NULL,
    start_time TEXT,
    status TEXT NOT NULL,
    session_units REAL,
    hours REAL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    data_json TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_user_date ON sessions(user_id, date)`,
  `CREATE TABLE IF NOT EXISTS attendance (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    student_id TEXT NOT NULL,
    enrollment_id TEXT,
    status TEXT NOT NULL,
    is_charged INTEGER NOT NULL DEFAULT 1,
    session_units REAL,
    hours REAL,
    recorded_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    data_json TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_attendance_unique ON attendance(user_id, session_id, student_id)`,
  `CREATE TABLE IF NOT EXISTS payments (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    student_id TEXT NOT NULL,
    enrollment_id TEXT,
    group_id TEXT,
    amount REAL NOT NULL,
    payment_type TEXT NOT NULL,
    date TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    data_json TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_payments_user ON payments(user_id, student_id)`,
  `CREATE TABLE IF NOT EXISTS credit_logs (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    enrollment_id TEXT NOT NULL,
    student_id TEXT NOT NULL,
    group_id TEXT NOT NULL,
    type TEXT NOT NULL,
    sessions_delta REAL NOT NULL,
    balance_after REAL NOT NULL,
    date TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    data_json TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_credit_logs_user ON credit_logs(user_id, enrollment_id)`,
  `CREATE TABLE IF NOT EXISTS behavior_logs (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    student_id TEXT NOT NULL,
    group_id TEXT,
    session_id TEXT,
    category TEXT NOT NULL,
    tag TEXT NOT NULL,
    timestamp TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    data_json TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_behavior_logs_user ON behavior_logs(user_id, student_id)`,
  `CREATE TABLE IF NOT EXISTS homework_tests (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    title TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    data_json TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS homework_assignments (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    test_id TEXT NOT NULL,
    student_id TEXT NOT NULL,
    group_id TEXT,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    data_json TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS homework_question_results (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    assignment_id TEXT NOT NULL,
    question_id TEXT NOT NULL,
    is_correct INTEGER NOT NULL,
    points_scored REAL NOT NULL,
    points_available REAL NOT NULL,
    data_json TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS tombstones (
    composite_key TEXT PRIMARY KEY,
    id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    deleted_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_tombstones_user ON tombstones(user_id)`,
  `CREATE TABLE IF NOT EXISTS outbox_ops (
    op_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    op_type TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    client_ts TEXT NOT NULL,
    local_seq INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    retry_count INTEGER NOT NULL DEFAULT 0,
    next_retry_at TEXT,
    last_error TEXT,
    last_http_status INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    synced_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_outbox_pending ON outbox_ops(user_id, status, local_seq)`,
  `CREATE TABLE IF NOT EXISTS legacy_backups (
    id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    checksum TEXT NOT NULL,
    snapshot_json TEXT NOT NULL,
    verified INTEGER NOT NULL DEFAULT 0
  )`,
];

// ============================================================================
// IndexedDB binary store for Web/WebView sql.js durable persistence
// ============================================================================

let sqliteIdbPromise: Promise<IDBDatabase | null> | null = null;

function openSqliteIdb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (sqliteIdbPromise) return sqliteIdbPromise;
  sqliteIdbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(IDB_SQLITE_NAME, IDB_SQLITE_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_SQLITE_STORE)) {
          db.createObjectStore(IDB_SQLITE_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return sqliteIdbPromise;
}

const defaultBrowserPersistenceAdapter: WebSqlitePersistenceAdapter = {
  async readBytes() {
    const idb = await openSqliteIdb();
    if (!idb) {
      return memoryFallbackBytes;
    }
    return await new Promise<Uint8Array | null>((resolve) => {
      try {
        const tx = idb.transaction(IDB_SQLITE_STORE, 'readonly');
        const req = tx.objectStore(IDB_SQLITE_STORE).get(IDB_SQLITE_KEY);
        req.onsuccess = () => {
          const val = req.result?.bytes;
          if (val instanceof Uint8Array) resolve(val);
          else if (val instanceof ArrayBuffer) resolve(new Uint8Array(val));
          else if (Array.isArray(val)) resolve(new Uint8Array(val));
          else resolve(null);
        };
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  },
  async writeBytes(bytes: Uint8Array) {
    memoryFallbackBytes = new Uint8Array(bytes);
    const idb = await openSqliteIdb();
    if (!idb) return;
    await new Promise<void>((resolve, reject) => {
      try {
        const tx = idb.transaction(IDB_SQLITE_STORE, 'readwrite');
        tx.objectStore(IDB_SQLITE_STORE).put({
          id: IDB_SQLITE_KEY,
          updatedAt: new Date().toISOString(),
          bytes: new Uint8Array(bytes),
        });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('IndexedDB sqlite commit error'));
        tx.onabort = () => reject(tx.error || new Error('IndexedDB sqlite commit aborted'));
      } catch (err) {
        reject(err);
      }
    });
  },
  async clearBytes() {
    memoryFallbackBytes = null;
    const idb = await openSqliteIdb();
    if (!idb) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = idb.transaction(IDB_SQLITE_STORE, 'readwrite');
        tx.objectStore(IDB_SQLITE_STORE).delete(IDB_SQLITE_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  },
};

let memoryFallbackBytes: Uint8Array | null = null;
let customWebAdapter: WebSqlitePersistenceAdapter | null = null;

export function setWebSqlitePersistenceAdapter(adapter: WebSqlitePersistenceAdapter | null): void {
  customWebAdapter = adapter;
}

function getWebAdapter(): WebSqlitePersistenceAdapter {
  return customWebAdapter || defaultBrowserPersistenceAdapter;
}

// ============================================================================
// Internal Web sql.js state & serialized write queue
// ============================================================================

let sqlJsStaticPromise: Promise<SqlJsStatic> | null = null;
let webDbInstance: SqlJsDatabase | null = null;
let initPromise: Promise<{ engine: string }> | null = null;
let writeQueue: Promise<void> = Promise.resolve();
let activeEngineName: string = 'uninitialized';

async function loadSqlJsStatic(): Promise<SqlJsStatic> {
  if (sqlJsStaticPromise) return sqlJsStaticPromise;
  sqlJsStaticPromise = (async () => {
    const isNode =
      typeof process !== 'undefined' &&
      Boolean((process as any).versions?.node);

    if (isNode) {
      // Load WASM directly from node_modules/public for headless Node/tsx/vitest tests
      const fs = await import(/* @vite-ignore */ 'node:fs');
      const path = await import(/* @vite-ignore */ 'node:path');
      const wasmPath = path.resolve(process.cwd(), 'node_modules/sql.js/dist/sql-wasm.wasm');
      const fallbackPublicPath = path.resolve(process.cwd(), 'public/sql-wasm.wasm');
      const resolvedPath = fs.existsSync(wasmPath) ? wasmPath : fallbackPublicPath;
      const wasmBinary = fs.readFileSync(resolvedPath);
      return await initSqlJs({ wasmBinary });
    }

    return await initSqlJs({
      locateFile: () => '/sql-wasm.wasm',
    });
  })();
  return sqlJsStaticPromise;
}

function ensureWebSchema(db: SqlJsDatabase): void {
  db.run('PRAGMA foreign_keys = ON;');
  for (const stmt of DDL_STATEMENTS) {
    db.run(stmt);
  }
  db.run(
    `INSERT OR REPLACE INTO schema_meta (key, value) VALUES (?, ?)`,
    ['schema_version', String(DB_VERSION)]
  );
}

function applyCommandWeb(db: SqlJsDatabase, cmd: SqliteCommand, now: string): void {
  switch (cmd.kind) {
    case 'upsertEntity': {
      upsertEntityRowWeb(db, cmd.entityType, cmd.userId, cmd.data, now);
      break;
    }
    case 'deleteEntity': {
      const table = tableForEntityType(cmd.entityType);
      if (table) {
        db.run(`DELETE FROM ${table} WHERE id = ? AND user_id = ?`, [cmd.id, cmd.userId]);
      }
      break;
    }
    case 'deleteAttendanceBySession': {
      db.run(`DELETE FROM attendance WHERE session_id = ? AND user_id = ?`, [
        cmd.sessionId,
        cmd.userId,
      ]);
      break;
    }
    case 'deleteByField': {
      const table = tableForEntityType(cmd.entityType);
      if (table && ALLOWED_FILTER_COLUMNS.has(cmd.column)) {
        db.run(`DELETE FROM ${table} WHERE ${cmd.column} = ? AND user_id = ?`, [
          cmd.value,
          cmd.userId,
        ]);
      }
      break;
    }
    case 'clearUserEntities': {
      const tables = [
        'students',
        'groups',
        'enrollments',
        'sessions',
        'attendance',
        'payments',
        'credit_logs',
        'behavior_logs',
        'homework_tests',
        'homework_assignments',
        'homework_question_results',
        'tombstones',
      ];
      for (const t of tables) {
        db.run(`DELETE FROM ${t} WHERE user_id = ?`, [cmd.userId]);
      }
      break;
    }
    case 'upsertTombstone': {
      const compositeKey = `${cmd.userId}:${cmd.entityType}:${cmd.id}`;
      db.run(
        `INSERT OR REPLACE INTO tombstones (composite_key, id, user_id, entity_type, deleted_at) VALUES (?, ?, ?, ?, ?)`,
        [compositeKey, cmd.id, cmd.userId, cmd.entityType, cmd.deletedAt || now]
      );
      break;
    }
    case 'deleteTombstone': {
      const compositeKey = `${cmd.userId}:${cmd.entityType}:${cmd.id}`;
      db.run(`DELETE FROM tombstones WHERE composite_key = ?`, [compositeKey]);
      break;
    }
    case 'upsertAccount': {
      const acc = cmd.account;
      db.run(
        `INSERT OR REPLACE INTO accounts (id, email, name, phone, offline_password_hash, recovery_pin, auth_token, refresh_token, data_json, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          acc.id,
          acc.email || '',
          acc.name || '',
          acc.phone || '',
          acc.offlinePasswordHash || '',
          acc.recoveryPin || '',
          acc.authToken || '',
          acc.refreshToken || '',
          JSON.stringify(acc),
          now,
        ]
      );
      break;
    }
    case 'replaceAccounts': {
      db.run(`DELETE FROM accounts`);
      for (const acc of cmd.accounts || []) {
        if (!acc || !acc.id) continue;
        db.run(
          `INSERT OR REPLACE INTO accounts (id, email, name, phone, offline_password_hash, recovery_pin, auth_token, refresh_token, data_json, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            acc.id,
            acc.email || '',
            acc.name || '',
            acc.phone || '',
            acc.offlinePasswordHash || '',
            acc.recoveryPin || '',
            acc.authToken || '',
            acc.refreshToken || '',
            JSON.stringify(acc),
            now,
          ]
        );
      }
      break;
    }
    case 'setKv': {
      db.run(
        `INSERT OR REPLACE INTO app_kv (key, user_id, value, updated_at) VALUES (?, ?, ?, ?)`,
        [cmd.key, cmd.userId || '', cmd.value, now]
      );
      break;
    }
    case 'deleteKv': {
      db.run(`DELETE FROM app_kv WHERE key = ?`, [cmd.key]);
      break;
    }
    case 'setMeta': {
      db.run(`INSERT OR REPLACE INTO schema_meta (key, value) VALUES (?, ?)`, [
        cmd.key,
        cmd.value,
      ]);
      break;
    }
    case 'enqueueOutbox': {
      const op = cmd.op;
      db.run(
        `INSERT OR REPLACE INTO outbox_ops (op_id, user_id, entity_type, entity_id, op_type, payload_json, client_ts, local_seq, status, retry_count, next_retry_at, last_error, last_http_status, created_at, updated_at, synced_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          op.opId,
          op.userId,
          op.entityType,
          op.entityId,
          op.opType,
          op.payloadJson,
          op.clientTs,
          op.localSeq,
          op.status || 'pending',
          op.retryCount || 0,
          op.nextRetryAt ?? null,
          op.lastError ?? null,
          op.lastHttpStatus ?? null,
          op.createdAt || now,
          op.updatedAt || now,
          op.syncedAt ?? null,
        ]
      );
      break;
    }
    case 'updateOutboxStatus': {
      for (const opId of cmd.opIds || []) {
        if (cmd.incrementRetry) {
          db.run(
            `UPDATE outbox_ops SET status = ?, retry_count = retry_count + 1, next_retry_at = ?, last_error = ?, last_http_status = ?, updated_at = ? WHERE op_id = ?`,
            [
              cmd.status,
              cmd.nextRetryAt || null,
              cmd.lastError || null,
              cmd.httpStatus && cmd.httpStatus > 0 ? cmd.httpStatus : null,
              now,
              opId,
            ]
          );
        } else {
          db.run(
            `UPDATE outbox_ops SET status = ?, synced_at = COALESCE(?, synced_at), last_error = ?, next_retry_at = ?, last_http_status = COALESCE(?, last_http_status), updated_at = ? WHERE op_id = ?`,
            [
              cmd.status,
              cmd.syncedAt || null,
              cmd.status === 'synced' ? null : cmd.lastError || null,
              cmd.status === 'synced' ? null : cmd.nextRetryAt || null,
              cmd.httpStatus && cmd.httpStatus > 0 ? cmd.httpStatus : null,
              now,
              opId,
            ]
          );
        }
      }
      break;
    }
    case 'clearUserOutbox': {
      db.run(`DELETE FROM outbox_ops WHERE user_id = ?`, [cmd.userId]);
      break;
    }
    case 'saveLegacyBackup': {
      db.run(
        `INSERT OR REPLACE INTO legacy_backups (id, created_at, checksum, snapshot_json, verified) VALUES (?, ?, ?, ?, ?)`,
        [cmd.id, now, cmd.checksum, cmd.snapshotJson, cmd.verified ?? 0]
      );
      break;
    }
    default:
      throw new Error(`Unknown sqlite command kind: ${(cmd as any).kind}`);
  }
}

function upsertEntityRowWeb(
  db: SqlJsDatabase,
  entityType: string,
  userId: string,
  data: any,
  now: string
): void {
  const id = String(data.id);
  const createdAt = String(data.createdAt || data.recordedAt || now);
  const updatedAt = String(data.updatedAt || data.recordedAt || now);
  const jsonStr = JSON.stringify({ ...data, userId: data.userId || userId });

  switch (entityType) {
    case 'student':
      db.run(
        `INSERT OR REPLACE INTO students (id, user_id, name, status, grade_level, phone, parent_phone, created_at, updated_at, data_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          userId,
          String(data.name || ''),
          String(data.status || 'active'),
          data.gradeLevel || '',
          data.phone || '',
          data.parentPhone || '',
          createdAt,
          updatedAt,
          jsonStr,
        ]
      );
      break;
    case 'group':
      db.run(
        `INSERT OR REPLACE INTO groups (id, user_id, name, type, billing_type, default_price, created_at, updated_at, data_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          userId,
          String(data.name || ''),
          String(data.type || 'group'),
          String(data.billingType || 'monthly'),
          Number(data.defaultPrice || 0),
          createdAt,
          updatedAt,
          jsonStr,
        ]
      );
      break;
    case 'enrollment':
      db.run(
        `INSERT OR REPLACE INTO enrollments (id, user_id, student_id, group_id, service_type, billing_type, custom_price, status, joined_at, updated_at, data_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          userId,
          String(data.studentId || ''),
          String(data.groupId || ''),
          String(data.serviceType || 'group'),
          String(data.billingType || 'monthly'),
          Number(data.customPrice || 0),
          String(data.status || 'active'),
          String(data.joinedAt || createdAt),
          updatedAt,
          jsonStr,
        ]
      );
      break;
    case 'session':
      db.run(
        `INSERT OR REPLACE INTO sessions (id, user_id, group_id, enrollment_id, student_id, title, date, start_time, status, session_units, hours, created_at, updated_at, data_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          userId,
          String(data.groupId || ''),
          data.enrollmentId ?? null,
          data.studentId ?? null,
          String(data.title || ''),
          String(data.date || ''),
          String(data.startTime || ''),
          String(data.status || 'scheduled'),
          data.sessionUnits !== undefined && data.sessionUnits !== null ? Number(data.sessionUnits) : null,
          data.hours !== undefined && data.hours !== null ? Number(data.hours) : null,
          createdAt,
          updatedAt,
          jsonStr,
        ]
      );
      break;
    case 'attendance':
      db.run(
        `INSERT OR REPLACE INTO attendance (id, user_id, session_id, student_id, enrollment_id, status, is_charged, session_units, hours, recorded_at, updated_at, data_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          userId,
          String(data.sessionId || ''),
          String(data.studentId || ''),
          data.enrollmentId ?? null,
          String(data.status || 'present'),
          data.isCharged === false ? 0 : 1,
          data.sessionUnits !== undefined && data.sessionUnits !== null ? Number(data.sessionUnits) : null,
          data.hours !== undefined && data.hours !== null ? Number(data.hours) : null,
          String(data.recordedAt || now),
          updatedAt,
          jsonStr,
        ]
      );
      break;
    case 'payment':
      db.run(
        `INSERT OR REPLACE INTO payments (id, user_id, student_id, enrollment_id, group_id, amount, payment_type, date, created_at, updated_at, data_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          userId,
          String(data.studentId || ''),
          data.enrollmentId ?? null,
          data.groupId ?? null,
          Number(data.amount || 0),
          String(data.paymentType || 'custom_amount'),
          String(data.date || ''),
          createdAt,
          updatedAt,
          jsonStr,
        ]
      );
      break;
    case 'creditLog':
      db.run(
        `INSERT OR REPLACE INTO credit_logs (id, user_id, enrollment_id, student_id, group_id, type, sessions_delta, balance_after, date, created_at, updated_at, data_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          userId,
          String(data.enrollmentId || ''),
          String(data.studentId || ''),
          String(data.groupId || ''),
          String(data.type || 'adjustment'),
          Number(data.sessionsDelta || 0),
          Number(data.balanceAfter || 0),
          String(data.date || ''),
          createdAt,
          updatedAt,
          jsonStr,
        ]
      );
      break;
    case 'behaviorLog':
      db.run(
        `INSERT OR REPLACE INTO behavior_logs (id, user_id, student_id, group_id, session_id, category, tag, timestamp, created_at, updated_at, data_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          userId,
          String(data.studentId || ''),
          data.groupId ?? null,
          data.sessionId ?? null,
          String(data.category || 'neutral'),
          String(data.tag || ''),
          String(data.timestamp || createdAt),
          createdAt,
          updatedAt,
          jsonStr,
        ]
      );
      break;
    case 'homeworkTest':
      db.run(
        `INSERT OR REPLACE INTO homework_tests (id, user_id, title, status, created_at, updated_at, data_json)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [id, userId, String(data.title || ''), String(data.status || 'active'), createdAt, updatedAt, jsonStr]
      );
      break;
    case 'homeworkAssignment':
      db.run(
        `INSERT OR REPLACE INTO homework_assignments (id, user_id, test_id, student_id, group_id, status, created_at, updated_at, data_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          userId,
          String(data.testId || ''),
          String(data.studentId || ''),
          data.groupId ?? null,
          String(data.status || 'PENDING'),
          createdAt,
          updatedAt,
          jsonStr,
        ]
      );
      break;
    case 'homeworkQuestionResult':
      db.run(
        `INSERT OR REPLACE INTO homework_question_results (id, user_id, assignment_id, question_id, is_correct, points_scored, points_available, data_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          userId,
          String(data.assignmentId || ''),
          String(data.questionId ?? ''),
          data.isCorrect ? 1 : 0,
          Number(data.pointsScored || 0),
          Number(data.pointsAvailable || 0),
          jsonStr,
        ]
      );
      break;
    default:
      break;
  }
}

function queryRows(db: SqlJsDatabase, sql: string, params: any[] = []): any[] {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const rows: any[] = [];
  while (stmt.step()) {
    rows.push(stmt.getAsObject());
  }
  stmt.free();
  return rows;
}

function readJsonListWeb(db: SqlJsDatabase, table: string): any[] {
  const rows = queryRows(db, `SELECT data_json FROM ${table}`);
  const out: any[] = [];
  for (const r of rows) {
    try {
      out.push(JSON.parse(String(r.data_json)));
    } catch {}
  }
  return out;
}

function loadFullSnapshotWeb(db: SqlJsDatabase): SqliteFullSnapshot {
  const schemaMeta: Record<string, string> = {};
  for (const r of queryRows(db, `SELECT key, value FROM schema_meta`)) {
    schemaMeta[String(r.key)] = String(r.value);
  }

  const kv: Record<string, string> = {};
  for (const r of queryRows(db, `SELECT key, value FROM app_kv`)) {
    kv[String(r.key)] = String(r.value);
  }

  const tombstones = queryRows(
    db,
    `SELECT id, user_id, entity_type, deleted_at FROM tombstones`
  ).map((r) => ({
    id: String(r.id),
    userId: String(r.user_id),
    entityType: String(r.entity_type),
    deletedAt: String(r.deleted_at),
  }));

  const outboxOps: SyncOutboxOp[] = queryRows(
    db,
    `SELECT op_id, user_id, entity_type, entity_id, op_type, payload_json, client_ts, local_seq, status, retry_count, next_retry_at, last_error, last_http_status, created_at, updated_at, synced_at
     FROM outbox_ops WHERE status != 'synced' ORDER BY local_seq ASC`
  ).map((r) => ({
    opId: String(r.op_id),
    userId: String(r.user_id),
    entityType: String(r.entity_type) as SyncEntityType,
    entityId: String(r.entity_id),
    opType: String(r.op_type) as SyncOutboxOp['opType'],
    payloadJson: String(r.payload_json),
    clientTs: String(r.client_ts),
    localSeq: Number(r.local_seq),
    status: String(r.status) as SyncOutboxOp['status'],
    retryCount: Number(r.retry_count || 0),
    nextRetryAt: r.next_retry_at ? String(r.next_retry_at) : null,
    lastError: r.last_error ? String(r.last_error) : null,
    lastHttpStatus: r.last_http_status !== null && r.last_http_status !== undefined ? Number(r.last_http_status) : null,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
    syncedAt: r.synced_at ? String(r.synced_at) : null,
  }));

  return {
    schemaMeta,
    kv,
    accounts: readJsonListWeb(db, 'accounts'),
    students: readJsonListWeb(db, 'students'),
    groups: readJsonListWeb(db, 'groups'),
    enrollments: readJsonListWeb(db, 'enrollments'),
    sessions: readJsonListWeb(db, 'sessions'),
    attendance: readJsonListWeb(db, 'attendance'),
    payments: readJsonListWeb(db, 'payments'),
    creditLogs: readJsonListWeb(db, 'credit_logs'),
    behaviorLogs: readJsonListWeb(db, 'behavior_logs'),
    homeworkTests: readJsonListWeb(db, 'homework_tests'),
    homeworkAssignments: readJsonListWeb(db, 'homework_assignments'),
    homeworkQuestionResults: readJsonListWeb(db, 'homework_question_results'),
    tombstones,
    outboxOps,
  };
}

// ============================================================================
// Public Unified SQLite API
// ============================================================================

export function isNativeSqlitePlatform(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export function getActiveSqliteEngineName(): string {
  return activeEngineName;
}

export async function initSqliteEngine(): Promise<{ engine: string }> {
  if (initPromise) return initPromise;

  initPromise = (async () => {
    if (isNativeSqlitePlatform()) {
      const res = await LocalDbNative.initDb();
      activeEngineName = res?.engine || 'android-sqlite-wal';
      return { engine: activeEngineName };
    }

    const SQL = await loadSqlJsStatic();
    const savedBytes = await getWebAdapter().readBytes();
    if (savedBytes && savedBytes.byteLength > 0) {
      webDbInstance = new SQL.Database(savedBytes);
    } else {
      webDbInstance = new SQL.Database();
    }
    ensureWebSchema(webDbInstance);
    await getWebAdapter().writeBytes(webDbInstance.export());
    activeEngineName = 'web-sqljs-indexeddb';
    return { engine: activeEngineName };
  })();

  try {
    return await initPromise;
  } catch (err) {
    initPromise = null;
    throw err;
  }
}

/**
 * Closes and reloads the Web sql.js instance from persistent storage (IndexedDB or test file/memory adapter)
 * so integration tests can truly simulate process termination and cold restart.
 */
export async function closeAndReopenWebSqliteForTests(): Promise<void> {
  if (webDbInstance) {
    try {
      webDbInstance.close();
    } catch {}
    webDbInstance = null;
  }
  initPromise = null;
  writeQueue = Promise.resolve();
  activeEngineName = 'uninitialized';
  await initSqliteEngine();
}

export async function resetWebSqliteForTests(clearPersistedBytes = true): Promise<void> {
  if (webDbInstance) {
    try {
      webDbInstance.close();
    } catch {}
    webDbInstance = null;
  }
  initPromise = null;
  writeQueue = Promise.resolve();
  activeEngineName = 'uninitialized';
  if (clearPersistedBytes) {
    memoryFallbackBytes = null;
    await getWebAdapter().clearBytes?.();
  }
}

export function commitSqliteBatch(commands: SqliteCommand[]): Promise<void> {
  if (!commands || commands.length === 0) return Promise.resolve();

  const runTask = async () => {
    await initSqliteEngine();
    if (isNativeSqlitePlatform()) {
      const res = await LocalDbNative.commitBatch({ commands });
      if (!res?.success) {
        throw new Error('Native SQLite batch commit returned false');
      }
      return;
    }

    if (!webDbInstance) {
      throw new Error('Web SQLite instance not initialized');
    }

    const now = new Date().toISOString();
    webDbInstance.run('BEGIN IMMEDIATE TRANSACTION;');
    try {
      for (const cmd of commands) {
        applyCommandWeb(webDbInstance, cmd, now);
      }
      webDbInstance.run('COMMIT;');
    } catch (err) {
      try {
        webDbInstance.run('ROLLBACK;');
      } catch {}
      throw err;
    }

    // Flush exported SQLite binary cleanly to durable storage BEFORE resolving
    const bytes = webDbInstance.export();
    await getWebAdapter().writeBytes(bytes);
  };

  // Serialize writes strictly in FIFO order; recover queue even if a previous batch failed
  const chained = writeQueue.then(runTask, runTask);
  writeQueue = chained.catch(() => {});
  return chained;
}

export async function loadSqliteFullSnapshot(): Promise<SqliteFullSnapshot> {
  await initSqliteEngine();
  if (isNativeSqlitePlatform()) {
    const res = await LocalDbNative.loadFullSnapshot();
    if (!res?.success || !res.snapshot) {
      throw new Error('Native SQLite snapshot load failed');
    }
    return res.snapshot;
  }

  // Wait for any pending write transaction to flush first
  await writeQueue;
  if (!webDbInstance) {
    throw new Error('Web SQLite instance not initialized');
  }
  return loadFullSnapshotWeb(webDbInstance);
}

export async function getSqliteIntegrityStats(): Promise<Record<string, number>> {
  await initSqliteEngine();
  if (isNativeSqlitePlatform()) {
    const res = await LocalDbNative.getIntegrityStats();
    return res?.stats || {};
  }
  await writeQueue;
  if (!webDbInstance) return {};
  const tables = [
    'students',
    'groups',
    'enrollments',
    'sessions',
    'attendance',
    'payments',
    'credit_logs',
    'behavior_logs',
    'homework_tests',
    'homework_assignments',
    'homework_question_results',
    'outbox_ops',
  ];
  const stats: Record<string, number> = {};
  for (const t of tables) {
    const rows = queryRows(webDbInstance, `SELECT COUNT(*) as cnt FROM ${t}`);
    stats[t] = Number(rows[0]?.cnt || 0);
  }
  return stats;
}

export async function saveNativeAuthCredentials(params: {
  userId: string;
  authToken: string;
  refreshToken: string;
  serverUrl: string;
  authExpired?: boolean;
}): Promise<void> {
  if (!isNativeSqlitePlatform()) return;
  try {
    await LocalDbNative.saveAuthCredentials(params);
  } catch (err) {
    console.warn('[SQLite] Failed saving native auth prefs:', err);
  }
}

export async function clearNativeAuthCredentials(userId?: string): Promise<void> {
  if (!isNativeSqlitePlatform()) return;
  try {
    await LocalDbNative.clearAuthCredentials({ userId });
  } catch (err) {
    console.warn('[SQLite] Failed clearing native auth prefs:', err);
  }
}
