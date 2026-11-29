import { Firestore } from "@google-cloud/firestore";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";

// Load configuration for project and named database
let projectId = "corded-elevator-cf6jr";
let databaseId = "ai-studio-teacherskdb-2ab7b23f-628d-4bc7-9c38-f649ca7153f9";

try {
  const configPath = path.join(process.cwd(), "firebase-applet-config.json");
  if (fs.existsSync(configPath)) {
    const config = JSON.parse(fs.readFileSync(configPath, "utf-8"));
    if (config.projectId) projectId = config.projectId;
    if (config.firestoreDatabaseId) databaseId = config.firestoreDatabaseId;
  }
} catch {}

// Initialize official @google-cloud/firestore Server SDK with Application Default Credentials (ADC)
export const db = new Firestore({
  projectId,
  databaseId,
});

export interface ServerUser {
  id: string;
  email: string;
  name: string;
  phone?: string;
  subject?: string;
  centerOrSchool?: string;
  password_hash?: string;
  auth_token: string;
  active_tokens?: string[];
  active_refresh_token_hashes?: string[];
  recovery_pin?: string;
  created_at: string;
  updated_at: string;
  last_login_at?: string;
}

// -----------------------------------------------------------------------------
// Connectivity Gate: Probes Firestore with cooldown retry so transient cold-start
// timeouts do not permanently disable Firestore for the process lifetime.
// -----------------------------------------------------------------------------
let firestoreAccessible: boolean | null = null;
let lastFirestoreProbeAt = 0;
const FIRESTORE_FAILURE_RETRY_COOLDOWN_MS = 15000;

export async function isFirestoreConnected(): Promise<boolean> {
  const now = Date.now();
  if (firestoreAccessible === true) {
    return true;
  }
  if (firestoreAccessible === false && now - lastFirestoreProbeAt < FIRESTORE_FAILURE_RETRY_COOLDOWN_MS) {
    return false;
  }
  lastFirestoreProbeAt = now;
  try {
    const testQuery = db.collection("users").limit(1);
    await Promise.race([
      testQuery.get(),
      new Promise((_, reject) => setTimeout(() => reject(new Error("Timeout")), 4000)),
    ]);
    firestoreAccessible = true;
    return true;
  } catch {
    firestoreAccessible = false;
    return false;
  }
}

// -----------------------------------------------------------------------------
// Persistent Local Store (Seamless Zero-Downtime Fallback for Cloud Run & AI Studio)
// -----------------------------------------------------------------------------
export interface NormalizedCloudRecord {
  entityType: string;
  entityId: string;
  deleted: boolean;
  deletedAt?: string | null;
  clientUpdatedAt: string;
  updatedAt: string;
  serverSeq: number;
  data: any | null;
}

export interface NormalizedAppliedOp {
  opId: string;
  entityType: string;
  entityId: string;
  opType: string;
  serverSeq: number;
  appliedAt: string;
  clientTs: string;
}

export interface NormalizedSyncMeta {
  serverSeq: number;
  resetAllBefore?: string | null;
  teacherProfile?: Record<string, any> | null;
  migratedFromLegacyAt?: string | null;
  updatedAt: string;
  version?: string;
}

export interface NormalizedUserStore {
  meta: NormalizedSyncMeta;
  records: Record<string, NormalizedCloudRecord>;
  appliedOps: Record<string, NormalizedAppliedOp>;
}

interface LocalDatabaseStore {
  users: Record<string, ServerUser>;
  syncPackages: Record<string, any>;
  normalizedStores?: Record<string, NormalizedUserStore>;
}

const dataDir = path.join(process.cwd(), ".data");
const storeFilePath = path.join(dataDir, "db_store.json");

function loadLocalStore(): LocalDatabaseStore {
  try {
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    if (fs.existsSync(storeFilePath)) {
      const content = fs.readFileSync(storeFilePath, "utf-8");
      const parsed = JSON.parse(content);
      return {
        users: parsed?.users || {},
        syncPackages: parsed?.syncPackages || {},
        normalizedStores: parsed?.normalizedStores || {},
      };
    }
  } catch {}
  return { users: {}, syncPackages: {}, normalizedStores: {} };
}

const localStore = loadLocalStore();
if (!localStore.normalizedStores) {
  localStore.normalizedStores = {};
}

function persistLocalStore(): void {
  try {
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    const tmpPath = `${storeFilePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(localStore, null, 2), "utf-8");
    fs.renameSync(tmpPath, storeFilePath);
  } catch (err: any) {
    console.error("[Server DB] Failed persisting local store:", err?.message || "IO_ERROR");
  }
}

// Default pre-seeded demo teacher user
const DEFAULT_DEMO_USER: ServerUser = {
  id: "acc_master_teacher",
  email: "teacher@classy.app",
  name: "أ. محمد أحمد",
  phone: "01000000000",
  subject: "رياضيات",
  centerOrSchool: "سنتر التفوق التعليمي",
  password_hash: crypto.createHash("sha256").update("123456").digest("hex"),
  auth_token: "tok_master_teacher_demo_token_123456",
  recovery_pin: "123456",
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
};

if (!localStore.users[DEFAULT_DEMO_USER.id]) {
  localStore.users[DEFAULT_DEMO_USER.id] = DEFAULT_DEMO_USER;
  persistLocalStore();
}

// Fast In-Memory Lookup Caches
const localUserMemoryCache = new Map<string, ServerUser>();
const localUserTokenCache = new Map<string, ServerUser>();

function populateCaches() {
  for (const u of Object.values(localStore.users)) {
    localUserMemoryCache.set(u.id, u);
    if (u.email) localUserMemoryCache.set(u.email.toLowerCase(), u);
    if (u.phone) localUserMemoryCache.set(u.phone, u);
    if (u.name) localUserMemoryCache.set(u.name, u);
    if (u.auth_token) localUserTokenCache.set(u.auth_token, u);
    if (Array.isArray(u.active_tokens)) {
      for (const tok of u.active_tokens) {
        if (tok) localUserTokenCache.set(tok, u);
      }
    }
  }
}
populateCaches();

export function generateRandomSessionToken(): string {
  return crypto.randomBytes(32).toString("hex");
}

export function generateDeterministicToken(_userId: string, _salt = "teachermanager_secret_seed"): string {
  return crypto.randomBytes(32).toString("hex");
}

function hashRefreshToken(refreshToken: string): string {
  return crypto.createHash("sha256").update(refreshToken).digest("hex");
}

function hashPasswordScrypt(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${derived}`;
}

function verifyPasswordRecord(password: string, userData: ServerUser): { valid: boolean; needsRehash: boolean } {
  const storedHash = userData.password_hash || "";
  const storedPlain = (userData as any).password || "";

  if (!storedHash && !storedPlain) {
    return { valid: true, needsRehash: false };
  }

  if (storedHash.startsWith("scrypt:")) {
    const parts = storedHash.split(":");
    if (parts.length === 3) {
      const [, salt, hexDigest] = parts;
      try {
        const expected = Buffer.from(hexDigest, "hex");
        const actual = crypto.scryptSync(password, salt, expected.length);
        if (actual.length === expected.length && crypto.timingSafeEqual(actual, expected)) {
          return { valid: true, needsRehash: false };
        }
      } catch {}
    }
    return { valid: false, needsRehash: false };
  }

  if (storedHash) {
    try {
      const inputHash = Buffer.from(crypto.createHash("sha256").update(password).digest("hex"), "hex");
      const expected = Buffer.from(storedHash, "hex");
      if (inputHash.length === expected.length && crypto.timingSafeEqual(inputHash, expected)) {
        return { valid: true, needsRehash: true };
      }
    } catch {}
  }

  if (storedPlain && storedPlain === password) {
    return { valid: true, needsRehash: true };
  }

  return { valid: false, needsRehash: false };
}

export async function authenticateUser(
  identifierOrParams: string | { identifier?: string; email?: string; phone?: string; password?: string },
  explicitPassword?: string
): Promise<{ user: ServerUser; token: string; refreshToken: string }> {
  let clean = "";
  let password = explicitPassword;

  if (typeof identifierOrParams === "object" && identifierOrParams !== null) {
    clean = (identifierOrParams.identifier || identifierOrParams.email || identifierOrParams.phone || "").trim();
    if (!password) {
      password = identifierOrParams.password;
    }
  } else if (typeof identifierOrParams === "string") {
    clean = identifierOrParams.trim();
  }

  if (!clean) {
    throw new Error("يرجى إدخال البريد الإلكتروني أو رقم الهاتف أو اسم المستخدم");
  }

  let matchedDoc: any = null;
  const canUseFirestore = await isFirestoreConnected();

  if (canUseFirestore) {
    const usersColl = db.collection("users");
    // 1. Direct document lookup in Firestore
    try {
      const directDoc = await usersColl.doc(clean).get();
      if (directDoc.exists) {
        matchedDoc = directDoc;
      }
    } catch {}

    // 2. Query by email (lowercase)
    if (!matchedDoc) {
      try {
        const snap = await usersColl.where("email", "==", clean.toLowerCase()).get();
        if (!snap.empty) {
          matchedDoc = snap.docs[0];
        }
      } catch {}
    }

    // 3. Query by exact email
    if (!matchedDoc) {
      try {
        const snap = await usersColl.where("email", "==", clean).get();
        if (!snap.empty) {
          matchedDoc = snap.docs[0];
        }
      } catch {}
    }

    // 4. Query by phone
    if (!matchedDoc) {
      try {
        const snap = await usersColl.where("phone", "==", clean).get();
        if (!snap.empty) {
          matchedDoc = snap.docs[0];
        }
      } catch {}
    }

    // 5. Query by name
    if (!matchedDoc) {
      try {
        const snap = await usersColl.where("name", "==", clean).get();
        if (!snap.empty) {
          matchedDoc = snap.docs[0];
        }
      } catch {}
    }
  }

  let userData: ServerUser | null = null;
  if (matchedDoc) {
    userData = matchedDoc.data() as ServerUser;
  } else {
    // Seamless local fallback check
    const cleanLower = clean.toLowerCase();
    const localMatched =
      localStore.users[clean] ||
      localUserMemoryCache.get(clean) ||
      localUserMemoryCache.get(cleanLower) ||
      Object.values(localStore.users).find(
        (u) =>
          u.id === clean ||
          (u.email && u.email.toLowerCase() === cleanLower) ||
          (u.phone && u.phone === clean) ||
          (u.name && u.name.toLowerCase() === cleanLower)
      );

    if (localMatched) {
      userData = localMatched;
    } else if (cleanLower === "teacher@classy.app" || cleanLower === "teacher") {
      userData = DEFAULT_DEMO_USER;
      localStore.users[DEFAULT_DEMO_USER.id] = DEFAULT_DEMO_USER;
      persistLocalStore();
    }
  }

  if (!userData) {
    throw new Error("لم يتم العثور على حساب مسجل بهذا البريد الإلكتروني أو الهاتف في السيرفر السحابي");
  }

  let shouldUpgradePasswordHash = false;

  // Authenticate password if provided
  if (password) {
    const check = verifyPasswordRecord(password, userData);
    if (!check.valid) {
      throw new Error("كلمة المرور غير صحيحة، يرجى التأكد والمحاولة مجدداً");
    }
    shouldUpgradePasswordHash = check.needsRehash;
  }

  const token = generateRandomSessionToken();
  const refreshToken = generateRandomSessionToken();
  const refreshTokenHash = hashRefreshToken(refreshToken);
  const now = new Date().toISOString();
  const prevTokens = Array.isArray(userData.active_tokens) ? userData.active_tokens : [];
  const nextActiveTokens = [
    token,
    ...(userData.auth_token ? [userData.auth_token] : []),
    ...prevTokens,
  ]
    .filter((t, idx, arr) => Boolean(t) && arr.indexOf(t) === idx)
    .slice(0, 25);

  const prevRefreshHashes = Array.isArray(userData.active_refresh_token_hashes)
    ? userData.active_refresh_token_hashes
    : [];
  const nextRefreshHashes = [refreshTokenHash, ...prevRefreshHashes]
    .filter((h, idx, arr) => Boolean(h) && arr.indexOf(h) === idx)
    .slice(0, 25);

  const upgradedHash =
    shouldUpgradePasswordHash && password ? hashPasswordScrypt(password) : userData.password_hash;

  // Update in Firestore if available
  if (matchedDoc && canUseFirestore) {
    try {
      const firestorePatch: Record<string, any> = {
        auth_token: token,
        active_tokens: nextActiveTokens,
        active_refresh_token_hashes: nextRefreshHashes,
        last_login_at: now,
        updated_at: now,
      };
      if (upgradedHash && shouldUpgradePasswordHash) {
        firestorePatch.password_hash = upgradedHash;
      }
      await matchedDoc.ref.set(firestorePatch, { merge: true });
    } catch (err: any) {
      console.error(`[Auth] Firestore login session update failed for ${userData.id}:`, err?.message || "FIRESTORE_WRITE_ERROR");
      throw new Error("تعذر حفظ جلسة الدخول في قاعدة البيانات السحابية، يرجى المحاولة مجدداً.");
    }
  }

  const { password: _dropLegacyPlain, ...sanitizedBase } = userData as any;
  const updatedUser: ServerUser = {
    ...sanitizedBase,
    ...(upgradedHash ? { password_hash: upgradedHash } : {}),
    auth_token: token,
    active_tokens: nextActiveTokens,
    active_refresh_token_hashes: nextRefreshHashes,
    last_login_at: now,
    updated_at: now,
  };

  // Update local persistent store and caches
  localStore.users[updatedUser.id] = updatedUser;
  localUserMemoryCache.set(updatedUser.id, updatedUser);
  if (updatedUser.email) localUserMemoryCache.set(updatedUser.email.toLowerCase(), updatedUser);
  if (updatedUser.phone) localUserMemoryCache.set(updatedUser.phone, updatedUser);
  if (updatedUser.name) localUserMemoryCache.set(updatedUser.name, updatedUser);
  for (const t of nextActiveTokens) {
    localUserTokenCache.set(t, updatedUser);
  }
  persistLocalStore();

  return { user: updatedUser, token, refreshToken };
}

export async function registerUser(account: {
  id?: string;
  name?: string;
  email: string;
  phone?: string;
  subject?: string;
  centerOrSchool?: string;
  password?: string;
  recoveryPin?: string;
}): Promise<{ user: ServerUser; token: string; refreshToken: string }> {
  const cleanEmail = (account.email || "").trim().toLowerCase();
  const cleanPhone = (account.phone || "").trim();
  const canUseFirestore = await isFirestoreConnected();

  // Check if email already exists in Firestore
  if (cleanEmail && canUseFirestore) {
    try {
      const snap = await db.collection("users").where("email", "==", cleanEmail).get();
      if (!snap.empty) {
        const existing = snap.docs[0].data() as ServerUser;
        if (account.password && existing.password_hash) {
          const check = verifyPasswordRecord(account.password, existing);
          if (!check.valid) {
            throw new Error("البريد الإلكتروني مسجل بالفعل بحساب آخر بكلمة مرور مختلفة.");
          }
        }
        const token = generateRandomSessionToken();
        const refreshToken = generateRandomSessionToken();
        const refreshTokenHash = hashRefreshToken(refreshToken);
        const now = new Date().toISOString();
        const nextActiveTokens = [
          token,
          ...(existing.auth_token ? [existing.auth_token] : []),
          ...(Array.isArray(existing.active_tokens) ? existing.active_tokens : []),
        ]
          .filter((t, idx, arr) => Boolean(t) && arr.indexOf(t) === idx)
          .slice(0, 25);
        const nextRefreshHashes = [
          refreshTokenHash,
          ...(Array.isArray(existing.active_refresh_token_hashes) ? existing.active_refresh_token_hashes : []),
        ]
          .filter((h, idx, arr) => Boolean(h) && arr.indexOf(h) === idx)
          .slice(0, 25);

        await snap.docs[0].ref.set(
          {
            auth_token: token,
            active_tokens: nextActiveTokens,
            active_refresh_token_hashes: nextRefreshHashes,
            last_login_at: now,
            updated_at: now,
          },
          { merge: true }
        );
        const updatedExisting: ServerUser = {
          ...existing,
          auth_token: token,
          active_tokens: nextActiveTokens,
          active_refresh_token_hashes: nextRefreshHashes,
          last_login_at: now,
          updated_at: now,
        };
        localStore.users[updatedExisting.id] = updatedExisting;
        for (const t of nextActiveTokens) {
          localUserTokenCache.set(t, updatedExisting);
        }
        persistLocalStore();
        return { user: updatedExisting, token, refreshToken };
      }
    } catch (err: any) {
      if (err.message && err.message.includes("مسجل بالفعل")) {
        throw err;
      }
      console.error("[Auth] Firestore register existing-user lookup/update error:", err?.message || "FIRESTORE_ERROR");
      throw new Error("تعذر الوصول لقاعدة البيانات السحابية أثناء التحقق من الحساب.");
    }
  }

  // Check local store for existing email
  if (cleanEmail) {
    const localExisting = Object.values(localStore.users).find(
      (u) => u.email && u.email.toLowerCase() === cleanEmail
    );
    if (localExisting) {
      if (account.password && localExisting.password_hash) {
        const check = verifyPasswordRecord(account.password, localExisting);
        if (!check.valid) {
          throw new Error("البريد الإلكتروني مسجل بالفعل بحساب آخر بكلمة مرور مختلفة.");
        }
      }
      const token = generateRandomSessionToken();
      const refreshToken = generateRandomSessionToken();
      const refreshTokenHash = hashRefreshToken(refreshToken);
      const now = new Date().toISOString();
      const nextActiveTokens = [
        token,
        ...(localExisting.auth_token ? [localExisting.auth_token] : []),
        ...(Array.isArray(localExisting.active_tokens) ? localExisting.active_tokens : []),
      ]
        .filter((t, idx, arr) => Boolean(t) && arr.indexOf(t) === idx)
        .slice(0, 25);
      const nextRefreshHashes = [
        refreshTokenHash,
        ...(Array.isArray(localExisting.active_refresh_token_hashes) ? localExisting.active_refresh_token_hashes : []),
      ]
        .filter((h, idx, arr) => Boolean(h) && arr.indexOf(h) === idx)
        .slice(0, 25);

      localExisting.auth_token = token;
      localExisting.active_tokens = nextActiveTokens;
      localExisting.active_refresh_token_hashes = nextRefreshHashes;
      localExisting.last_login_at = now;
      localExisting.updated_at = now;
      localStore.users[localExisting.id] = localExisting;
      for (const t of nextActiveTokens) {
        localUserTokenCache.set(t, localExisting);
      }
      persistLocalStore();
      return { user: localExisting, token, refreshToken };
    }
  }

  const userId = account.id || `acc_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
  const now = new Date().toISOString();
  const token = generateRandomSessionToken();
  const refreshToken = generateRandomSessionToken();
  const refreshTokenHash = hashRefreshToken(refreshToken);
  const pwdHash = account.password ? hashPasswordScrypt(account.password) : "";

  const newUser: ServerUser = {
    id: userId,
    email: cleanEmail || `${userId}@teachermanager.local`,
    name: account.name || "معلم",
    phone: cleanPhone || "",
    subject: account.subject || "عام",
    centerOrSchool: account.centerOrSchool || "",
    password_hash: pwdHash,
    auth_token: token,
    active_tokens: [token],
    active_refresh_token_hashes: [refreshTokenHash],
    recovery_pin: account.recoveryPin || "123456",
    created_at: now,
    updated_at: now,
  };

  if (canUseFirestore) {
    try {
      await db.collection("users").doc(userId).set({
        ...newUser,
        subject: account.subject || "عام",
        centerOrSchool: account.centerOrSchool || "",
      });
    } catch (err: any) {
      console.error(`[Auth] Firestore user create failed for ${userId}:`, err?.message || "FIRESTORE_WRITE_ERROR");
      throw new Error("تعذر إنشاء الحساب في قاعدة البيانات السحابية، يرجى المحاولة مجدداً.");
    }
  }

  // Save in local persistent store and caches
  localStore.users[userId] = newUser;
  localUserMemoryCache.set(userId, newUser);
  if (cleanEmail) localUserMemoryCache.set(cleanEmail, newUser);
  if (cleanPhone) localUserMemoryCache.set(cleanPhone, newUser);
  localUserTokenCache.set(token, newUser);
  persistLocalStore();

  return { user: newUser, token, refreshToken };
}

export async function resetUserPasswordInFirestore(
  identifier: string,
  newPassword: string,
  recoveryPin?: string
): Promise<{ success: boolean; message: string }> {
  const clean = (identifier || "").trim().toLowerCase();
  const canUseFirestore = await isFirestoreConnected();
  let matchedDoc: any = null;

  if (canUseFirestore) {
    try {
      const snapEmail = await db.collection("users").where("email", "==", clean).get();
      if (!snapEmail.empty) {
        matchedDoc = snapEmail.docs[0];
      } else {
        const snapPhone = await db.collection("users").where("phone", "==", clean).get();
        if (!snapPhone.empty) {
          matchedDoc = snapPhone.docs[0];
        }
      }
    } catch {}
  }

  let user: ServerUser | null = matchedDoc ? (matchedDoc.data() as ServerUser) : null;
  if (!user) {
    user =
      localStore.users[clean] ||
      Object.values(localStore.users).find(
        (u) =>
          u.id === clean ||
          (u.email && u.email.toLowerCase() === clean) ||
          (u.phone && u.phone === clean)
      ) ||
      null;
  }

  if (!user) {
    throw new Error("لم يتم العثور على حساب بهذا البريد الإلكتروني أو الهاتف في الخادم السحابي.");
  }

  if (recoveryPin && user.recovery_pin && user.recovery_pin.trim() !== recoveryPin.trim()) {
    throw new Error("كود الاسترداد السري (PIN) غير صحيح.");
  }

  const newHash = hashPasswordScrypt(newPassword);
  const newToken = generateRandomSessionToken();
  const newRefreshToken = generateRandomSessionToken();
  const newRefreshHash = hashRefreshToken(newRefreshToken);
  const now = new Date().toISOString();

  // Evict old tokens from memory cache for this user
  for (const [tok, cachedUser] of localUserTokenCache.entries()) {
    if (cachedUser.id === user.id) {
      localUserTokenCache.delete(tok);
    }
  }

  if (matchedDoc && canUseFirestore) {
    try {
      await matchedDoc.ref.set(
        {
          password_hash: newHash,
          auth_token: newToken,
          active_tokens: [newToken],
          active_refresh_token_hashes: [newRefreshHash],
          updated_at: now,
        },
        { merge: true }
      );
    } catch (err: any) {
      console.error(`[Auth] Firestore password reset failed for ${user.id}:`, err?.message || "FIRESTORE_WRITE_ERROR");
      throw new Error("تعذر تحديث كلمة المرور في قاعدة البيانات السحابية.");
    }
  }

  // Update in local persistent store
  const updatedUser: ServerUser = {
    ...user,
    password_hash: newHash,
    auth_token: newToken,
    active_tokens: [newToken],
    active_refresh_token_hashes: [newRefreshHash],
    updated_at: now,
  };
  localStore.users[updatedUser.id] = updatedUser;
  localUserMemoryCache.set(updatedUser.id, updatedUser);
  if (updatedUser.email) localUserMemoryCache.set(updatedUser.email.toLowerCase(), updatedUser);
  localUserTokenCache.set(newToken, updatedUser);
  persistLocalStore();

  return { success: true, message: "تم تحديث كلمة المرور بنجاح في السيرفر السحابي وتجديد جلسة الأمان." };
}

export async function invalidateUserToken(userId: string): Promise<boolean> {
  if (!userId) return false;
  const newToken = generateRandomSessionToken();
  const now = new Date().toISOString();
  const canUseFirestore = await isFirestoreConnected();

  // Evict old tokens from memory cache for this user
  for (const [tok, cachedUser] of localUserTokenCache.entries()) {
    if (cachedUser.id === userId) {
      localUserTokenCache.delete(tok);
    }
  }

  if (canUseFirestore) {
    try {
      const userRef = db.collection("users").doc(userId);
      await userRef.set(
        {
          auth_token: newToken,
          active_tokens: [newToken],
          active_refresh_token_hashes: [],
          updated_at: now,
        },
        { merge: true }
      );
    } catch {}
  }

  const user = localStore.users[userId];
  if (user) {
    user.auth_token = newToken;
    user.active_tokens = [newToken];
    user.active_refresh_token_hashes = [];
    user.updated_at = now;
    localStore.users[userId] = user;
    localUserTokenCache.set(newToken, user);
    persistLocalStore();
  }

  return true;
}

export async function refreshSessionToken(
  refreshToken: string
): Promise<{ user: ServerUser; token: string; refreshToken: string } | null> {
  if (!refreshToken || typeof refreshToken !== "string") return null;
  const cleanRt = refreshToken.trim();
  if (cleanRt.length < 16) return null;
  const rtHash = hashRefreshToken(cleanRt);
  const canUseFirestore = await isFirestoreConnected();

  let matchedDoc: any = null;
  let userData: ServerUser | null = null;

  if (canUseFirestore) {
    try {
      const snap = await db
        .collection("users")
        .where("active_refresh_token_hashes", "array-contains", rtHash)
        .get();
      if (!snap.empty) {
        matchedDoc = snap.docs[0];
        userData = matchedDoc.data() as ServerUser;
      }
    } catch {}
  }

  if (!userData) {
    userData =
      Object.values(localStore.users).find(
        (u) => Array.isArray(u.active_refresh_token_hashes) && u.active_refresh_token_hashes.includes(rtHash)
      ) || null;
  }

  if (!userData) return null;

  const newToken = generateRandomSessionToken();
  const newRefreshToken = generateRandomSessionToken();
  const newRtHash = hashRefreshToken(newRefreshToken);
  const now = new Date().toISOString();

  const nextActiveTokens = [
    newToken,
    ...(userData.auth_token ? [userData.auth_token] : []),
    ...(Array.isArray(userData.active_tokens) ? userData.active_tokens : []),
  ]
    .filter((t, idx, arr) => Boolean(t) && arr.indexOf(t) === idx)
    .slice(0, 25);

  const nextRefreshHashes = [
    newRtHash,
    ...(Array.isArray(userData.active_refresh_token_hashes)
      ? userData.active_refresh_token_hashes.filter((h) => h !== rtHash)
      : []),
  ]
    .filter((h, idx, arr) => Boolean(h) && arr.indexOf(h) === idx)
    .slice(0, 25);

  if (matchedDoc && canUseFirestore) {
    try {
      await matchedDoc.ref.set(
        {
          auth_token: newToken,
          active_tokens: nextActiveTokens,
          active_refresh_token_hashes: nextRefreshHashes,
          last_login_at: now,
          updated_at: now,
        },
        { merge: true }
      );
    } catch (err: any) {
      console.error(`[Auth] Firestore token refresh failed for ${userData.id}:`, err?.message || "FIRESTORE_WRITE_ERROR");
      throw new Error("Firestore refresh write failed");
    }
  }

  const updatedUser: ServerUser = {
    ...userData,
    auth_token: newToken,
    active_tokens: nextActiveTokens,
    active_refresh_token_hashes: nextRefreshHashes,
    last_login_at: now,
    updated_at: now,
  };

  localStore.users[updatedUser.id] = updatedUser;
  localUserMemoryCache.set(updatedUser.id, updatedUser);
  for (const t of nextActiveTokens) {
    localUserTokenCache.set(t, updatedUser);
  }
  persistLocalStore();

  return { user: updatedUser, token: newToken, refreshToken: newRefreshToken };
}

export async function registerOrAuthenticateUser(account: {
  id: string;
  email: string;
  name?: string;
  phone?: string;
  password?: string;
  recoveryPin?: string;
}): Promise<{ user: ServerUser; token: string; refreshToken: string }> {
  return registerUser(account);
}

export async function getUserByToken(token: string): Promise<ServerUser | null> {
  if (!token || typeof token !== "string") return null;
  const cleanToken = token.trim();

  // Fast memory cache check
  const cached = localUserTokenCache.get(cleanToken);
  if (cached) return cached;

  const canUseFirestore = await isFirestoreConnected();
  if (canUseFirestore) {
    try {
      const snap = await db.collection("users").where("auth_token", "==", cleanToken).get();
      if (!snap.empty) {
        const u = snap.docs[0].data() as ServerUser;
        localUserTokenCache.set(cleanToken, u);
        return u;
      }
      const multiSnap = await db.collection("users").where("active_tokens", "array-contains", cleanToken).get();
      if (!multiSnap.empty) {
        const u = multiSnap.docs[0].data() as ServerUser;
        localUserTokenCache.set(cleanToken, u);
        return u;
      }
    } catch {}
  }

  // Local store scan
  const fromLocal = Object.values(localStore.users).find(
    (u) => u.auth_token === cleanToken || (Array.isArray(u.active_tokens) && u.active_tokens.includes(cleanToken))
  );
  if (fromLocal) {
    localUserTokenCache.set(cleanToken, fromLocal);
    return fromLocal;
  }

  return null;
}

export async function getUserById(userId: string): Promise<ServerUser | null> {
  if (!userId) return null;

  const localUser = localStore.users[userId];
  if (localUser) return localUser;

  const canUseFirestore = await isFirestoreConnected();
  if (canUseFirestore) {
    try {
      const snap = await db.collection("users").doc(userId).get();
      if (snap.exists) return snap.data() as ServerUser;
    } catch {}
  }

  return null;
}

export interface ServerDeletionTombstone {
  id: string;
  entityType:
    | "student"
    | "group"
    | "enrollment"
    | "session"
    | "attendance"
    | "payment"
    | "creditLog"
    | "homeworkAssignment"
    | "homeworkTest"
    | "homeworkQuestionResult"
    | "behaviorLog"
    | "monthlyInvoice";
  userId: string;
  deletedAt: string;
}

export interface IncomingSyncOperation {
  opId: string;
  entityType: string;
  entityId: string;
  opType: "upsert" | "delete" | "profile" | "reset";
  payload?: any;
  payloadJson?: string;
  clientTs?: string;
  localSeq?: number;
}

const ENTITY_COLLECTION_MAP: ReadonlyArray<{ entityType: string; field: string }> = [
  { entityType: "student", field: "students" },
  { entityType: "group", field: "groups" },
  { entityType: "enrollment", field: "enrollments" },
  { entityType: "session", field: "sessions" },
  { entityType: "attendance", field: "attendance" },
  { entityType: "payment", field: "payments" },
  { entityType: "creditLog", field: "creditLogs" },
  { entityType: "behaviorLog", field: "behaviorLogs" },
  { entityType: "homeworkTest", field: "homeworkTests" },
  { entityType: "homeworkAssignment", field: "homeworkAssignments" },
  { entityType: "homeworkQuestionResult", field: "homeworkQuestionResults" },
  { entityType: "monthlyInvoice", field: "monthlyInvoices" },
];

const SUPPORTED_RECORD_ENTITY_TYPES = new Set<string>([
  ...ENTITY_COLLECTION_MAP.map((m) => m.entityType),
  "teacherProfile",
  "systemReset",
]);

const userSyncLocks = new Map<string, Promise<void>>();

async function withUserSyncLock<T>(userId: string, task: () => Promise<T>): Promise<T> {
  const previous = userSyncLocks.get(userId) || Promise.resolve();
  let releaseNext!: () => void;
  const current = new Promise<void>((resolve) => {
    releaseNext = resolve;
  });
  const chained = previous.then(() => current, () => current);
  userSyncLocks.set(userId, chained);
  await previous.catch(() => {});
  try {
    return await task();
  } finally {
    releaseNext();
    if (userSyncLocks.get(userId) === chained) {
      userSyncLocks.delete(userId);
    }
  }
}

function parseSafeTime(str?: string | null): number {
  if (!str || typeof str !== "string") return 0;
  const ms = new Date(str).getTime();
  return Number.isNaN(ms) ? 0 : ms;
}

function makeRecordDocId(entityType: string, entityId: string): string {
  const safeType = String(entityType || "").replace(/[\/~*[\]]/g, "_");
  const safeId = String(entityId || "").replace(/[\/~*[\]]/g, "_");
  return `${safeType}__${safeId}`;
}

function sanitizeForFirestore(val: any): any {
  if (val === undefined) return null;
  if (val === null) return null;
  if (Array.isArray(val)) {
    return val.map((item) => sanitizeForFirestore(item));
  }
  if (typeof val === "object") {
    const res: any = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) {
        res[k] = sanitizeForFirestore(v);
      }
    }
    return res;
  }
  return val;
}

function getOrCreateLocalNormalizedStore(userId: string): NormalizedUserStore {
  if (!localStore.normalizedStores) {
    localStore.normalizedStores = {};
  }
  if (!localStore.normalizedStores[userId]) {
    localStore.normalizedStores[userId] = {
      meta: {
        serverSeq: 0,
        resetAllBefore: null,
        teacherProfile: null,
        migratedFromLegacyAt: null,
        updatedAt: new Date().toISOString(),
        version: "2.0",
      },
      records: {},
      appliedOps: {},
    };
  }
  return localStore.normalizedStores[userId];
}

function mergeTeacherProfiles(
  existingProfile: Record<string, any> | null | undefined,
  incomingProfile: Record<string, any> | null | undefined
): Record<string, any> | null {
  if (!incomingProfile && !existingProfile) return null;
  const base: Record<string, any> = { ...(existingProfile || {}) };
  if (incomingProfile && typeof incomingProfile === "object") {
    for (const [k, v] of Object.entries(incomingProfile)) {
      if (v !== undefined && v !== null && v !== "") {
        base[k] = v;
      } else if (!(k in base)) {
        base[k] = v;
      }
    }
  }
  return sanitizeForFirestore(base);
}

function resolveUpsertMerge(
  entityType: string,
  existing: NormalizedCloudRecord | undefined,
  incomingData: any,
  incomingTsStr: string,
  resetAllBefore?: string | null
): { accept: boolean; data: any; clientUpdatedAt: string } {
  const incomingTime = parseSafeTime(incomingTsStr);
  const resetTime = parseSafeTime(resetAllBefore);
  if (resetTime > 0 && incomingTime > 0 && incomingTime <= resetTime) {
    return { accept: false, data: existing?.data ?? null, clientUpdatedAt: existing?.clientUpdatedAt || incomingTsStr };
  }

  if (!existing) {
    return { accept: true, data: sanitizeForFirestore(incomingData), clientUpdatedAt: incomingTsStr };
  }

  if (existing.deleted) {
    const delTime = parseSafeTime(existing.deletedAt || existing.updatedAt);
    if (delTime > 0 && (incomingTime === 0 || incomingTime <= delTime)) {
      return { accept: false, data: null, clientUpdatedAt: existing.clientUpdatedAt };
    }
    return { accept: true, data: sanitizeForFirestore(incomingData), clientUpdatedAt: incomingTsStr };
  }

  const existingTime = parseSafeTime(existing.clientUpdatedAt || existing.data?.updatedAt || existing.data?.recordedAt || existing.data?.createdAt || existing.updatedAt);
  const existingData = existing.data || {};

  if (existingTime > incomingTime && incomingTime > 0) {
    // Server holds strictly newer state, EXCEPT preserve completed session upgrade
    if (entityType === "session" && incomingData?.status === "completed" && existingData?.status !== "completed") {
      const upgraded = sanitizeForFirestore({ ...existingData, ...incomingData, status: "completed" });
      return { accept: true, data: upgraded, clientUpdatedAt: incomingTsStr };
    }
    return { accept: false, data: existingData, clientUpdatedAt: existing.clientUpdatedAt };
  }

  let mergedObj = sanitizeForFirestore({ ...existingData, ...incomingData });
  if (entityType === "session" && existingData?.status === "completed" && incomingData?.status === "scheduled") {
    mergedObj = { ...mergedObj, status: "completed" };
  }
  return { accept: true, data: mergedObj, clientUpdatedAt: incomingTsStr || existing.clientUpdatedAt };
}

function resolveDeleteMerge(
  existing: NormalizedCloudRecord | undefined,
  deletedAtStr: string,
  resetAllBefore?: string | null
): { accept: boolean; deletedAt: string } {
  const delTime = parseSafeTime(deletedAtStr) || Date.now();
  const resetTime = parseSafeTime(resetAllBefore);
  if (resetTime > 0 && delTime <= resetTime) {
    return { accept: false, deletedAt: deletedAtStr };
  }
  if (!existing) {
    return { accept: true, deletedAt: deletedAtStr };
  }
  if (existing.deleted) {
    const prevDel = parseSafeTime(existing.deletedAt || existing.updatedAt);
    if (prevDel >= delTime) {
      return { accept: false, deletedAt: existing.deletedAt || deletedAtStr };
    }
    return { accept: true, deletedAt: deletedAtStr };
  }
  const existingTime = parseSafeTime(existing.clientUpdatedAt || existing.data?.updatedAt || existing.data?.recordedAt || existing.data?.createdAt);
  if (existingTime > delTime) {
    return { accept: false, deletedAt: deletedAtStr };
  }
  return { accept: true, deletedAt: deletedAtStr };
}

function buildSeedStoreFromLegacyPackage(userId: string, rawPkg: any): NormalizedUserStore {
  const now = new Date().toISOString();
  const store: NormalizedUserStore = {
    meta: {
      serverSeq: 0,
      resetAllBefore: rawPkg?.resetAllBefore || null,
      teacherProfile: rawPkg?.teacherProfile ? sanitizeForFirestore(rawPkg.teacherProfile) : null,
      migratedFromLegacyAt: now,
      updatedAt: now,
      version: rawPkg?.version || "2.0",
    },
    records: {},
    appliedOps: {},
  };

  let seq = 0;
  const resetTime = parseSafeTime(rawPkg?.resetAllBefore);

  // 1. Seed tombstones
  const tombstoneMap = new Map<string, string>();
  for (const t of rawPkg?.tombstones || []) {
    if (!t || !t.id || !t.entityType) continue;
    const key = makeRecordDocId(t.entityType, t.id);
    const prev = tombstoneMap.get(key);
    if (!prev || parseSafeTime(t.deletedAt) > parseSafeTime(prev)) {
      tombstoneMap.set(key, t.deletedAt || now);
    }
    seq++;
    store.records[key] = {
      entityType: t.entityType,
      entityId: String(t.id),
      deleted: true,
      deletedAt: tombstoneMap.get(key) || now,
      clientUpdatedAt: tombstoneMap.get(key) || now,
      updatedAt: now,
      serverSeq: seq,
      data: null,
    };
  }

  // 2. Seed all collections preserving active records while respecting tombstones & resetAllBefore
  for (const { entityType, field } of ENTITY_COLLECTION_MAP) {
    const list = Array.isArray(rawPkg?.[field]) ? rawPkg[field] : [];
    for (const item of list) {
      if (!item || !item.id) continue;
      const itemId = String(item.id);
      const itemTsStr = item.updatedAt || item.recordedAt || item.createdAt || now;
      const itemTime = parseSafeTime(itemTsStr);
      if (resetTime > 0 && itemTime > 0 && itemTime <= resetTime) {
        continue;
      }
      const key = makeRecordDocId(entityType, itemId);
      const tombTime = parseSafeTime(tombstoneMap.get(key));
      if (tombTime > 0 && (itemTime === 0 || itemTime <= tombTime)) {
        continue;
      }
      seq++;
      store.records[key] = {
        entityType,
        entityId: itemId,
        deleted: false,
        deletedAt: null,
        clientUpdatedAt: itemTsStr,
        updatedAt: now,
        serverSeq: seq,
        data: sanitizeForFirestore({ ...item, userId }),
      };
    }
  }

  if (store.meta.teacherProfile) {
    seq++;
    store.records[makeRecordDocId("teacherProfile", "profile")] = {
      entityType: "teacherProfile",
      entityId: "profile",
      deleted: false,
      deletedAt: null,
      clientUpdatedAt: now,
      updatedAt: now,
      serverSeq: seq,
      data: store.meta.teacherProfile,
    };
  }

  store.meta.serverSeq = seq;
  return store;
}

async function readRawCloudPackageFromFirestore(userId: string): Promise<any | null> {
  const docRef = db.collection("user_sync_stores").doc(userId);
  const snap = await docRef.get();
  if (!snap.exists) return null;
  const data = snap.data();
  if (!data) return null;

  if (data.storage_encoding === "gzip_chunks" && Number(data.chunk_count) > 0) {
    const chunksSnap = await docRef.collection("chunks").get();
    if (chunksSnap.empty) {
      throw new Error(`Missing chunk subcollection for ${userId} (expected ${data.chunk_count} chunks)`);
    }
    const targetGen = typeof data.chunk_gen === "string" && data.chunk_gen.length > 0 ? data.chunk_gen : null;
    const matchingDocs = targetGen
      ? chunksSnap.docs.filter((d) => d.data()?.gen === targetGen)
      : chunksSnap.docs.filter((d) => !d.data()?.gen);
    const docsToAssemble = targetGen
      ? matchingDocs
      : matchingDocs.length > 0
      ? matchingDocs
      : chunksSnap.docs;
    const sortedDocs = docsToAssemble
      .slice()
      .sort((a, b) => Number(a.data()?.index ?? 0) - Number(b.data()?.index ?? 0));
    if (sortedDocs.length < Number(data.chunk_count)) {
      throw new Error(`Incomplete chunk snapshot for ${userId}: found ${sortedDocs.length}/${data.chunk_count}`);
    }
    const b64 = sortedDocs
      .slice(0, Number(data.chunk_count))
      .map((d) => String(d.data()?.data || ""))
      .join("");
    if (b64) {
      const jsonBuf = gunzipSync(Buffer.from(b64, "base64"));
      return JSON.parse(jsonBuf.toString("utf8"));
    }
  }

  if (typeof data.package_gzip_b64 === "string" && data.package_gzip_b64.length > 0) {
    const jsonBuf = gunzipSync(Buffer.from(data.package_gzip_b64, "base64"));
    return JSON.parse(jsonBuf.toString("utf8"));
  }

  return data.package || data.data_package || null;
}

function reconstructPackageFromNormalizedStore(userId: string, store: NormalizedUserStore): any {
  const lists: Record<string, any[]> = {};
  for (const { field } of ENTITY_COLLECTION_MAP) {
    lists[field] = [];
  }
  const tombstones: ServerDeletionTombstone[] = [];
  const resetTime = parseSafeTime(store.meta.resetAllBefore);

  for (const rec of Object.values(store.records)) {
    if (!rec || !rec.entityType || !rec.entityId) continue;
    if (rec.entityType === "teacherProfile" || rec.entityType === "systemReset") {
      continue;
    }
    if (rec.deleted) {
      tombstones.push({
        id: rec.entityId,
        entityType: rec.entityType as any,
        userId,
        deletedAt: rec.deletedAt || rec.updatedAt,
      });
      continue;
    }
    if (!rec.data) continue;
    const itemTime = parseSafeTime(rec.data.updatedAt || rec.data.recordedAt || rec.data.createdAt || rec.clientUpdatedAt);
    if (resetTime > 0 && itemTime > 0 && itemTime <= resetTime) {
      continue;
    }
    const mapping = ENTITY_COLLECTION_MAP.find((m) => m.entityType === rec.entityType);
    if (mapping) {
      lists[mapping.field].push(rec.data);
    }
  }

  return {
    version: store.meta.version || "2.0",
    userId,
    serverSeq: store.meta.serverSeq || 0,
    lastSyncTime: store.meta.updatedAt || new Date().toISOString(),
    students: lists.students,
    groups: lists.groups,
    enrollments: lists.enrollments,
    sessions: lists.sessions,
    attendance: lists.attendance,
    payments: lists.payments,
    creditLogs: lists.creditLogs,
    behaviorLogs: lists.behaviorLogs,
    homeworkTests: lists.homeworkTests,
    homeworkAssignments: lists.homeworkAssignments,
    homeworkQuestionResults: lists.homeworkQuestionResults,
    monthlyInvoices: lists.monthlyInvoices,
    teacherProfile: store.meta.teacherProfile || null,
    tombstones,
    resetAllBefore: store.meta.resetAllBefore || undefined,
    stats: {
      totalStudents: lists.students.length,
      totalGroups: lists.groups.length,
      totalSessions: lists.sessions.length,
      totalPayments: lists.payments.length,
      totalHomeworkAssignments: lists.homeworkAssignments.length,
    },
  };
}

async function writeRecordsBatchToFirestore(
  userId: string,
  records: NormalizedCloudRecord[],
  meta: NormalizedSyncMeta
): Promise<void> {
  const userRef = db.collection("users").doc(userId);
  const recordsColl = userRef.collection("records");
  const BATCH_SIZE = 380;

  for (let i = 0; i < records.length; i += BATCH_SIZE) {
    const slice = records.slice(i, i + BATCH_SIZE);
    const batch = db.batch();
    for (const rec of slice) {
      const docRef = recordsColl.doc(makeRecordDocId(rec.entityType, rec.entityId));
      batch.set(docRef, sanitizeForFirestore(rec));
    }
    await batch.commit();
  }

  await userRef.collection("sync_state").doc("meta").set(sanitizeForFirestore(meta), { merge: true });
}

/**
 * Ensures the normalized per-record collection (`users/{userId}/records` + `sync_state/meta`)
 * has been non-destructively hydrated from any legacy `user_sync_stores/{userId}` snapshot.
 */
async function ensureNormalizedStoreReady(userId: string): Promise<{ canUseFirestore: boolean; hasAnyState: boolean }> {
  const canUseFirestore = await isFirestoreConnected();

  if (canUseFirestore) {
    const userRef = db.collection("users").doc(userId);
    const metaRef = userRef.collection("sync_state").doc("meta");
    const metaSnap = await metaRef.get();

    if (metaSnap.exists) {
      const metaData = metaSnap.data() as NormalizedSyncMeta;
      if (metaData.migratedFromLegacyAt || Number(metaData.serverSeq || 0) > 0 || metaData.resetAllBefore) {
        return { canUseFirestore: true, hasAnyState: true };
      }
    }

    // Check if records collection already contains records from an earlier write
    const existingRecSnap = await userRef.collection("records").limit(1).get();
    if (!existingRecSnap.empty) {
      const now = new Date().toISOString();
      await metaRef.set(
        {
          migratedFromLegacyAt: now,
          updatedAt: now,
        },
        { merge: true }
      );
      return { canUseFirestore: true, hasAnyState: true };
    }

    // Attempt non-destructive migration from legacy `user_sync_stores/{userId}` or local `syncPackages[userId]`
    let legacyPkg: any = null;
    try {
      legacyPkg = await readRawCloudPackageFromFirestore(userId);
    } catch (err: any) {
      console.error(`[Server Sync] Failed inspecting legacy cloud package for ${userId}:`, err?.message || err);
    }
    if (!legacyPkg && localStore.syncPackages[userId]) {
      legacyPkg = localStore.syncPackages[userId];
    }

    if (legacyPkg) {
      const seeded = buildSeedStoreFromLegacyPackage(userId, legacyPkg);
      await writeRecordsBatchToFirestore(userId, Object.values(seeded.records), seeded.meta);
      if (!localStore.normalizedStores) localStore.normalizedStores = {};
      localStore.normalizedStores[userId] = seeded;
      persistLocalStore();
      return { canUseFirestore: true, hasAnyState: true };
    }

    return { canUseFirestore: true, hasAnyState: false };
  }

  // Offline / local fallback store check
  const existingLocalNorm = localStore.normalizedStores?.[userId];
  if (existingLocalNorm && (existingLocalNorm.meta.migratedFromLegacyAt || existingLocalNorm.meta.serverSeq > 0 || Object.keys(existingLocalNorm.records).length > 0)) {
    return { canUseFirestore: false, hasAnyState: true };
  }

  if (localStore.syncPackages[userId]) {
    const seeded = buildSeedStoreFromLegacyPackage(userId, localStore.syncPackages[userId]);
    if (!localStore.normalizedStores) localStore.normalizedStores = {};
    localStore.normalizedStores[userId] = seeded;
    persistLocalStore();
    return { canUseFirestore: false, hasAnyState: true };
  }

  return { canUseFirestore: false, hasAnyState: false };
}

async function readAllNormalizedFromFirestore(userId: string): Promise<NormalizedUserStore | null> {
  const userRef = db.collection("users").doc(userId);
  const [metaSnap, recordsSnap] = await Promise.all([
    userRef.collection("sync_state").doc("meta").get(),
    userRef.collection("records").get(),
  ]);

  if (!metaSnap.exists && recordsSnap.empty) {
    return null;
  }

  const metaData = metaSnap.exists ? (metaSnap.data() as NormalizedSyncMeta) : null;
  const records: Record<string, NormalizedCloudRecord> = {};
  let maxSeq = Number(metaData?.serverSeq || 0);

  for (const docSnap of recordsSnap.docs) {
    const rec = docSnap.data() as NormalizedCloudRecord;
    if (rec && rec.entityType && rec.entityId) {
      records[docSnap.id] = rec;
      if (Number(rec.serverSeq || 0) > maxSeq) {
        maxSeq = Number(rec.serverSeq || 0);
      }
    }
  }

  const normalized: NormalizedUserStore = {
    meta: {
      serverSeq: maxSeq,
      resetAllBefore: metaData?.resetAllBefore ?? null,
      teacherProfile: metaData?.teacherProfile ?? null,
      migratedFromLegacyAt: metaData?.migratedFromLegacyAt ?? null,
      updatedAt: metaData?.updatedAt || new Date().toISOString(),
      version: metaData?.version || "2.0",
    },
    records,
    appliedOps: localStore.normalizedStores?.[userId]?.appliedOps || {},
  };

  if (!localStore.normalizedStores) localStore.normalizedStores = {};
  localStore.normalizedStores[userId] = normalized;
  return normalized;
}

export async function applySyncOperations(
  userId: string,
  ops: IncomingSyncOperation[],
  sinceSeq = 0
): Promise<{
  ackedOpIds: string[];
  rejectedOps: Array<{ opId: string; error: string }>;
  serverSeq: number;
  deltaRecords: NormalizedCloudRecord[];
}> {
  if (!userId) {
    throw new Error("Missing authenticated userId");
  }
  if (!Array.isArray(ops)) {
    throw new Error("Invalid ops payload: expected an array");
  }

  return withUserSyncLock(userId, async () => {
    const { canUseFirestore } = await ensureNormalizedStoreReady(userId);
    const ackedOpIds: string[] = [];
    const rejectedOps: Array<{ opId: string; error: string }> = [];
    const now = new Date().toISOString();

    const parsedOps: Array<{
      op: IncomingSyncOperation;
      payload: any;
      valid: boolean;
      error?: string;
    }> = ops.map((op) => {
      if (!op || !op.opId || !op.entityType || !op.entityId || !op.opType) {
        return { op, payload: null, valid: false, error: "Malformed operation fields" };
      }
      if (!SUPPORTED_RECORD_ENTITY_TYPES.has(op.entityType)) {
        return { op, payload: null, valid: false, error: `Unsupported entityType: ${op.entityType}` };
      }
      let payload = op.payload;
      if (payload === undefined && typeof op.payloadJson === "string") {
        try {
          payload = JSON.parse(op.payloadJson);
        } catch {
          return { op, payload: null, valid: false, error: "Malformed payloadJson" };
        }
      }
      return { op, payload: payload ?? {}, valid: true };
    });

    for (const item of parsedOps) {
      if (!item.valid && item.op?.opId) {
        rejectedOps.push({ opId: item.op.opId, error: item.error || "Invalid operation" });
      }
    }

    const validOps = parsedOps.filter((x) => x.valid);
    let finalServerSeq = 0;

    if (canUseFirestore) {
      const userRef = db.collection("users").doc(userId);
      const metaRef = userRef.collection("sync_state").doc("meta");
      const recordsColl = userRef.collection("records");
      const appliedColl = userRef.collection("applied_ops");

      // Process in chunks of 50 ops so Firestore transaction read/write limits (max 500) are safely respected
      const TX_CHUNK = 50;
      for (let start = 0; start < validOps.length; start += TX_CHUNK) {
        const chunk = validOps.slice(start, start + TX_CHUNK);
        await db.runTransaction(async (tx) => {
          const metaSnap = await tx.get(metaRef);
          const meta: NormalizedSyncMeta = metaSnap.exists
            ? {
                serverSeq: Number(metaSnap.data()?.serverSeq || 0),
                resetAllBefore: metaSnap.data()?.resetAllBefore ?? null,
                teacherProfile: metaSnap.data()?.teacherProfile ?? null,
                migratedFromLegacyAt: metaSnap.data()?.migratedFromLegacyAt || now,
                updatedAt: now,
                version: metaSnap.data()?.version || "2.0",
              }
            : {
                serverSeq: 0,
                resetAllBefore: null,
                teacherProfile: null,
                migratedFromLegacyAt: now,
                updatedAt: now,
                version: "2.0",
              };

          // Read applied_ops & current records BEFORE writes (Firestore transaction invariant)
          const uniqueOpIds = Array.from(new Set(chunk.map((c) => c.op.opId)));
          const appliedRefs = uniqueOpIds.map((id) => appliedColl.doc(id));
          const appliedSnaps = await Promise.all(appliedRefs.map((ref) => tx.get(ref)));
          const alreadyAppliedSet = new Set<string>();
          appliedSnaps.forEach((snap, idx) => {
            if (snap.exists) alreadyAppliedSet.add(uniqueOpIds[idx]);
          });

          const uniqueEntityKeys = Array.from(
            new Set(chunk.map((c) => makeRecordDocId(c.op.entityType, c.op.entityId)))
          );
          const recordSnaps = await Promise.all(
            uniqueEntityKeys.map((key) => tx.get(recordsColl.doc(key)))
          );
          const recordState = new Map<string, NormalizedCloudRecord>();
          recordSnaps.forEach((snap, idx) => {
            if (snap.exists) {
              recordState.set(uniqueEntityKeys[idx], snap.data() as NormalizedCloudRecord);
            }
          });

          let seq = Number(meta.serverSeq || 0);
          let hasResetOp = false;
          let latestResetIso = meta.resetAllBefore || "";

          const dirtyRecordsToWrite = new Map<string, NormalizedCloudRecord>();
          const opsToWrite: Array<{ opId: string; data: NormalizedAppliedOp }> = [];

          for (const { op, payload } of chunk) {
            if (alreadyAppliedSet.has(op.opId)) {
              ackedOpIds.push(op.opId);
              continue;
            }
            alreadyAppliedSet.add(op.opId);

            const clientTs = op.clientTs || payload?.updatedAt || payload?.recordedAt || payload?.createdAt || now;
            const recKey = makeRecordDocId(op.entityType, op.entityId);

            if (op.opType === "reset" || op.entityType === "systemReset") {
              const resetIso = String(payload?.resetAllBefore || clientTs || now);
              if (!latestResetIso || parseSafeTime(resetIso) > parseSafeTime(latestResetIso)) {
                latestResetIso = resetIso;
                meta.resetAllBefore = resetIso;
              }
              hasResetOp = true;
              seq++;
              opsToWrite.push({
                opId: op.opId,
                data: {
                  opId: op.opId,
                  entityType: op.entityType,
                  entityId: op.entityId,
                  opType: op.opType,
                  serverSeq: seq,
                  appliedAt: now,
                  clientTs,
                },
              });
              ackedOpIds.push(op.opId);
              continue;
            }

            if (op.opType === "profile" || op.entityType === "teacherProfile") {
              const mergedProfile = mergeTeacherProfiles(meta.teacherProfile, payload);
              meta.teacherProfile = mergedProfile;
              seq++;
              const nextRec: NormalizedCloudRecord = {
                entityType: "teacherProfile",
                entityId: "profile",
                deleted: false,
                deletedAt: null,
                clientUpdatedAt: clientTs,
                updatedAt: now,
                serverSeq: seq,
                data: mergedProfile,
              };
              recordState.set(recKey, nextRec);
              dirtyRecordsToWrite.set(recKey, nextRec);
              opsToWrite.push({
                opId: op.opId,
                data: {
                  opId: op.opId,
                  entityType: "teacherProfile",
                  entityId: "profile",
                  opType: op.opType,
                  serverSeq: seq,
                  appliedAt: now,
                  clientTs,
                },
              });
              ackedOpIds.push(op.opId);
              continue;
            }

            const existing = recordState.get(recKey);
            if (op.opType === "delete") {
              const delRes = resolveDeleteMerge(existing, clientTs, meta.resetAllBefore);
              if (delRes.accept) {
                seq++;
                const nextRec: NormalizedCloudRecord = {
                  entityType: op.entityType,
                  entityId: op.entityId,
                  deleted: true,
                  deletedAt: delRes.deletedAt,
                  clientUpdatedAt: delRes.deletedAt,
                  updatedAt: now,
                  serverSeq: seq,
                  data: null,
                };
                recordState.set(recKey, nextRec);
                dirtyRecordsToWrite.set(recKey, nextRec);
              }
            } else {
              const enrichedPayload = { ...payload, id: payload?.id || op.entityId, userId };
              const upsertRes = resolveUpsertMerge(op.entityType, existing, enrichedPayload, clientTs, meta.resetAllBefore);
              if (upsertRes.accept) {
                seq++;
                const nextRec: NormalizedCloudRecord = {
                  entityType: op.entityType,
                  entityId: op.entityId,
                  deleted: false,
                  deletedAt: null,
                  clientUpdatedAt: upsertRes.clientUpdatedAt,
                  updatedAt: now,
                  serverSeq: seq,
                  data: upsertRes.data,
                };
                recordState.set(recKey, nextRec);
                dirtyRecordsToWrite.set(recKey, nextRec);
              }
            }

            opsToWrite.push({
              opId: op.opId,
              data: {
                opId: op.opId,
                entityType: op.entityType,
                entityId: op.entityId,
                opType: op.opType,
                serverSeq: seq,
                appliedAt: now,
                clientTs,
              },
            });
            ackedOpIds.push(op.opId);
          }

          meta.serverSeq = seq;
          meta.updatedAt = now;
          finalServerSeq = seq;

          // Execute writes after all reads
          for (const [recKey, recVal] of dirtyRecordsToWrite.entries()) {
            tx.set(recordsColl.doc(recKey), sanitizeForFirestore(recVal));
          }
          for (const entry of opsToWrite) {
            tx.set(appliedColl.doc(entry.opId), sanitizeForFirestore(entry.data));
          }
          tx.set(metaRef, sanitizeForFirestore(meta), { merge: true });

          // Keep local cache consistent in memory
          const localNorm = getOrCreateLocalNormalizedStore(userId);
          localNorm.meta = meta;
          for (const [recKey, recVal] of dirtyRecordsToWrite.entries()) {
            localNorm.records[recKey] = recVal;
          }
          for (const entry of opsToWrite) {
            localNorm.appliedOps[entry.opId] = entry.data;
          }

          // If a systemReset op arrived, tombstone all pre-reset records right after tx via existing helper
          if (hasResetOp && latestResetIso) {
            // Handled below outside tx cleanly
          }
        });
      }

      const resetOps = validOps.filter((v) => v.op.opType === "reset" || v.op.entityType === "systemReset");
      if (resetOps.length > 0) {
        const lastResetTs = resetOps[resetOps.length - 1].payload?.resetAllBefore || resetOps[resetOps.length - 1].op.clientTs || now;
        const resetOutcome = await resetUserCloudDataInternal(userId, lastResetTs, true);
        finalServerSeq = Math.max(finalServerSeq, resetOutcome.serverSeq);
      } else if (validOps.length === 0) {
        const metaSnap = await metaRef.get();
        finalServerSeq = Number(metaSnap.data()?.serverSeq || 0);
      }

      // Query deltas strictly > sinceSeq
      const deltaSnap = await recordsColl
        .where("serverSeq", ">", Number(sinceSeq) || 0)
        .orderBy("serverSeq", "asc")
        .limit(250)
        .get();
      const deltaRecords = deltaSnap.docs.map((d) => d.data() as NormalizedCloudRecord);
      persistLocalStore();

      return {
        ackedOpIds: Array.from(new Set(ackedOpIds)),
        rejectedOps,
        serverSeq: finalServerSeq,
        deltaRecords,
      };
    }

    // Local Fallback Atomic Store Path (when Firestore is offline / sandbox)
    const localNorm = getOrCreateLocalNormalizedStore(userId);
    let seq = Number(localNorm.meta.serverSeq || 0);

    for (const { op, payload } of validOps) {
      if (localNorm.appliedOps[op.opId]) {
        ackedOpIds.push(op.opId);
        continue;
      }
      const clientTs = op.clientTs || payload?.updatedAt || payload?.recordedAt || payload?.createdAt || now;
      const recKey = makeRecordDocId(op.entityType, op.entityId);

      if (op.opType === "reset" || op.entityType === "systemReset") {
        const resetIso = String(payload?.resetAllBefore || clientTs || now);
        const resetOutcome = await resetUserCloudDataInternal(userId, resetIso, false);
        seq = Math.max(seq, resetOutcome.serverSeq);
        localNorm.appliedOps[op.opId] = {
          opId: op.opId,
          entityType: op.entityType,
          entityId: op.entityId,
          opType: op.opType,
          serverSeq: seq,
          appliedAt: now,
          clientTs,
        };
        ackedOpIds.push(op.opId);
        continue;
      }

      if (op.opType === "profile" || op.entityType === "teacherProfile") {
        const mergedProfile = mergeTeacherProfiles(localNorm.meta.teacherProfile, payload);
        localNorm.meta.teacherProfile = mergedProfile;
        seq++;
        localNorm.records[recKey] = {
          entityType: "teacherProfile",
          entityId: "profile",
          deleted: false,
          deletedAt: null,
          clientUpdatedAt: clientTs,
          updatedAt: now,
          serverSeq: seq,
          data: mergedProfile,
        };
        localNorm.appliedOps[op.opId] = {
          opId: op.opId,
          entityType: "teacherProfile",
          entityId: "profile",
          opType: op.opType,
          serverSeq: seq,
          appliedAt: now,
          clientTs,
        };
        ackedOpIds.push(op.opId);
        continue;
      }

      const existing = localNorm.records[recKey];
      if (op.opType === "delete") {
        const delRes = resolveDeleteMerge(existing, clientTs, localNorm.meta.resetAllBefore);
        if (delRes.accept) {
          seq++;
          localNorm.records[recKey] = {
            entityType: op.entityType,
            entityId: op.entityId,
            deleted: true,
            deletedAt: delRes.deletedAt,
            clientUpdatedAt: delRes.deletedAt,
            updatedAt: now,
            serverSeq: seq,
            data: null,
          };
        }
      } else {
        const enrichedPayload = { ...payload, id: payload?.id || op.entityId, userId };
        const upsertRes = resolveUpsertMerge(op.entityType, existing, enrichedPayload, clientTs, localNorm.meta.resetAllBefore);
        if (upsertRes.accept) {
          seq++;
          localNorm.records[recKey] = {
            entityType: op.entityType,
            entityId: op.entityId,
            deleted: false,
            deletedAt: null,
            clientUpdatedAt: upsertRes.clientUpdatedAt,
            updatedAt: now,
            serverSeq: seq,
            data: upsertRes.data,
          };
        }
      }

      localNorm.appliedOps[op.opId] = {
        opId: op.opId,
        entityType: op.entityType,
        entityId: op.entityId,
        opType: op.opType,
        serverSeq: seq,
        appliedAt: now,
        clientTs,
      };
      ackedOpIds.push(op.opId);
    }

    localNorm.meta.serverSeq = seq;
    localNorm.meta.updatedAt = now;
    localNorm.meta.migratedFromLegacyAt = localNorm.meta.migratedFromLegacyAt || now;
    persistLocalStore();

    const deltaRecords = Object.values(localNorm.records)
      .filter((r) => Number(r.serverSeq || 0) > (Number(sinceSeq) || 0))
      .sort((a, b) => a.serverSeq - b.serverSeq)
      .slice(0, 250);

    return {
      ackedOpIds: Array.from(new Set(ackedOpIds)),
      rejectedOps,
      serverSeq: seq,
      deltaRecords,
    };
  });
}

export async function getSyncDeltaSince(
  userId: string,
  sinceSeq = 0,
  limit = 250
): Promise<{
  records: NormalizedCloudRecord[];
  serverSeq: number;
  hasMore: boolean;
  resetAllBefore: string | null;
}> {
  if (!userId) {
    return { records: [], serverSeq: 0, hasMore: false, resetAllBefore: null };
  }
  const safeLimit = Math.max(1, Math.min(500, Number(limit) || 250));
  const safeSince = Math.max(0, Number(sinceSeq) || 0);

  return withUserSyncLock(userId, async () => {
    const { canUseFirestore } = await ensureNormalizedStoreReady(userId);

    if (canUseFirestore) {
      const userRef = db.collection("users").doc(userId);
      const [metaSnap, deltaSnap] = await Promise.all([
        userRef.collection("sync_state").doc("meta").get(),
        userRef
          .collection("records")
          .where("serverSeq", ">", safeSince)
          .orderBy("serverSeq", "asc")
          .limit(safeLimit + 1)
          .get(),
      ]);

      const metaData = metaSnap.exists ? (metaSnap.data() as NormalizedSyncMeta) : null;
      const docs = deltaSnap.docs.map((d) => d.data() as NormalizedCloudRecord);
      const hasMore = docs.length > safeLimit;
      const records = hasMore ? docs.slice(0, safeLimit) : docs;
      const topRecordSeq = records.length > 0 ? Number(records[records.length - 1].serverSeq || 0) : 0;
      const serverSeq = Math.max(Number(metaData?.serverSeq || 0), topRecordSeq);

      return {
        records,
        serverSeq,
        hasMore,
        resetAllBefore: metaData?.resetAllBefore ?? null,
      };
    }

    const localNorm = getOrCreateLocalNormalizedStore(userId);
    const matching = Object.values(localNorm.records)
      .filter((r) => Number(r.serverSeq || 0) > safeSince)
      .sort((a, b) => a.serverSeq - b.serverSeq);
    const hasMore = matching.length > safeLimit;
    const records = hasMore ? matching.slice(0, safeLimit) : matching;
    return {
      records,
      serverSeq: Number(localNorm.meta.serverSeq || 0),
      hasMore,
      resetAllBefore: localNorm.meta.resetAllBefore ?? null,
    };
  });
}

export async function getCloudDataPackage(userId: string): Promise<any | null> {
  if (!userId) return null;

  return withUserSyncLock(userId, async () => {
    const { canUseFirestore, hasAnyState } = await ensureNormalizedStoreReady(userId);
    if (canUseFirestore) {
      const store = await readAllNormalizedFromFirestore(userId);
      if (!store) return null;
      return reconstructPackageFromNormalizedStore(userId, store);
    }

    if (!hasAnyState && !localStore.normalizedStores?.[userId]) {
      return null;
    }
    const localNorm = getOrCreateLocalNormalizedStore(userId);
    if (!localNorm.meta.migratedFromLegacyAt && localNorm.meta.serverSeq === 0 && Object.keys(localNorm.records).length === 0) {
      return null;
    }
    return reconstructPackageFromNormalizedStore(userId, localNorm);
  });
}

export async function saveCloudDataPackage(userId: string, dataPackage: any): Promise<{ lastSyncTime: string; stats?: any }> {
  return withUserSyncLock(userId, async () => {
    const canUseFirestore = await isFirestoreConnected();
    const now = new Date().toISOString();
    const seeded = buildSeedStoreFromLegacyPackage(userId, dataPackage);

    // Preserve monotonic serverSeq higher than any previously issued seq
    let baseSeq = 0;
    if (canUseFirestore) {
      const metaSnap = await db.collection("users").doc(userId).collection("sync_state").doc("meta").get();
      if (metaSnap.exists) {
        baseSeq = Number(metaSnap.data()?.serverSeq || 0);
      }
      // Tombstone previously existing records omitted in full push
      const existingSnap = await db.collection("users").doc(userId).collection("records").get();
      let seq = baseSeq;
      for (const rec of Object.values(seeded.records)) {
        seq++;
        rec.serverSeq = seq;
      }
      for (const existingDoc of existingSnap.docs) {
        if (!seeded.records[existingDoc.id]) {
          const oldRec = existingDoc.data() as NormalizedCloudRecord;
          if (!oldRec.deleted && oldRec.entityType !== "teacherProfile") {
            seq++;
            seeded.records[existingDoc.id] = {
              entityType: oldRec.entityType,
              entityId: oldRec.entityId,
              deleted: true,
              deletedAt: now,
              clientUpdatedAt: now,
              updatedAt: now,
              serverSeq: seq,
              data: null,
            };
          }
        }
      }
      seeded.meta.serverSeq = seq;
      seeded.meta.updatedAt = now;
      await writeRecordsBatchToFirestore(userId, Object.values(seeded.records), seeded.meta);

      try {
        const auditRef = db.collection("sync_audit_logs").doc();
        const totalRecords =
          (dataPackage.students?.length || 0) +
          (dataPackage.groups?.length || 0) +
          (dataPackage.sessions?.length || 0) +
          (dataPackage.payments?.length || 0);
        auditRef
          .set({
            id: auditRef.id,
            user_id: userId,
            action: "sync_push",
            client_ip: "cloud_server",
            timestamp: now,
            records_count: totalRecords,
          })
          .catch(() => {});
      } catch {}
    } else {
      const prevNorm = localStore.normalizedStores?.[userId];
      baseSeq = Number(prevNorm?.meta?.serverSeq || 0);
      let seq = baseSeq;
      for (const rec of Object.values(seeded.records)) {
        seq++;
        rec.serverSeq = seq;
      }
      if (prevNorm) {
        for (const [docId, oldRec] of Object.entries(prevNorm.records)) {
          if (!seeded.records[docId] && !oldRec.deleted && oldRec.entityType !== "teacherProfile") {
            seq++;
            seeded.records[docId] = {
              entityType: oldRec.entityType,
              entityId: oldRec.entityId,
              deleted: true,
              deletedAt: now,
              clientUpdatedAt: now,
              updatedAt: now,
              serverSeq: seq,
              data: null,
            };
          }
        }
      }
      seeded.meta.serverSeq = seq;
      seeded.meta.updatedAt = now;
    }

    if (!localStore.normalizedStores) localStore.normalizedStores = {};
    localStore.normalizedStores[userId] = seeded;
    const reconstructed = reconstructPackageFromNormalizedStore(userId, seeded);
    persistLocalStore();

    return { lastSyncTime: now, stats: reconstructed.stats };
  });
}

export async function mergeCloudDataPackage(userId: string, incomingPackage: any): Promise<{ dataPackage: any; merged: boolean }> {
  return withUserSyncLock(userId, async () => {
    const { canUseFirestore } = await ensureNormalizedStoreReady(userId);
    const now = new Date().toISOString();

    let store: NormalizedUserStore;
    if (canUseFirestore) {
      store = (await readAllNormalizedFromFirestore(userId)) || getOrCreateLocalNormalizedStore(userId);
    } else {
      store = getOrCreateLocalNormalizedStore(userId);
    }

    const hadExisting = Object.keys(store.records).length > 0 || Number(store.meta.serverSeq || 0) > 0 || Boolean(store.meta.resetAllBefore);

    // Resolve resetAllBefore
    const localReset = incomingPackage?.resetAllBefore;
    const cloudReset = store.meta.resetAllBefore;
    if (localReset && cloudReset) {
      store.meta.resetAllBefore = parseSafeTime(localReset) >= parseSafeTime(cloudReset) ? localReset : cloudReset;
    } else {
      store.meta.resetAllBefore = localReset || cloudReset || null;
    }

    let seq = Number(store.meta.serverSeq || 0);
    const dirtyRecords: NormalizedCloudRecord[] = [];

    // Merge incoming tombstones
    for (const t of incomingPackage?.tombstones || []) {
      if (!t || !t.id || !t.entityType) continue;
      const key = makeRecordDocId(t.entityType, t.id);
      const existing = store.records[key];
      const delTs = t.deletedAt || now;
      const res = resolveDeleteMerge(existing, delTs, store.meta.resetAllBefore);
      if (res.accept) {
        seq++;
        const nextRec: NormalizedCloudRecord = {
          entityType: t.entityType,
          entityId: String(t.id),
          deleted: true,
          deletedAt: res.deletedAt,
          clientUpdatedAt: res.deletedAt,
          updatedAt: now,
          serverSeq: seq,
          data: null,
        };
        store.records[key] = nextRec;
        dirtyRecords.push(nextRec);
      }
    }

    // Merge incoming entity collections
    for (const { entityType, field } of ENTITY_COLLECTION_MAP) {
      const list = Array.isArray(incomingPackage?.[field]) ? incomingPackage[field] : [];
      for (const item of list) {
        if (!item || !item.id) continue;
        const itemId = String(item.id);
        const key = makeRecordDocId(entityType, itemId);
        const existing = store.records[key];
        const tsStr = item.updatedAt || item.recordedAt || item.createdAt || now;
        const res = resolveUpsertMerge(entityType, existing, { ...item, userId }, tsStr, store.meta.resetAllBefore);
        if (res.accept) {
          seq++;
          const nextRec: NormalizedCloudRecord = {
            entityType,
            entityId: itemId,
            deleted: false,
            deletedAt: null,
            clientUpdatedAt: res.clientUpdatedAt,
            updatedAt: now,
            serverSeq: seq,
            data: res.data,
          };
          store.records[key] = nextRec;
          dirtyRecords.push(nextRec);
        }
      }
    }

    // Merge teacherProfile
    if (incomingPackage?.teacherProfile && typeof incomingPackage.teacherProfile === "object") {
      const mergedProfile = mergeTeacherProfiles(store.meta.teacherProfile, incomingPackage.teacherProfile);
      store.meta.teacherProfile = mergedProfile;
      seq++;
      const profRec: NormalizedCloudRecord = {
        entityType: "teacherProfile",
        entityId: "profile",
        deleted: false,
        deletedAt: null,
        clientUpdatedAt: now,
        updatedAt: now,
        serverSeq: seq,
        data: mergedProfile,
      };
      store.records[makeRecordDocId("teacherProfile", "profile")] = profRec;
      dirtyRecords.push(profRec);
    }

    store.meta.serverSeq = seq;
    store.meta.updatedAt = now;
    store.meta.migratedFromLegacyAt = store.meta.migratedFromLegacyAt || now;
    store.meta.version = incomingPackage?.version || store.meta.version || "2.0";

    if (canUseFirestore) {
      await writeRecordsBatchToFirestore(userId, dirtyRecords, store.meta);
    }

    if (!localStore.normalizedStores) localStore.normalizedStores = {};
    localStore.normalizedStores[userId] = store;
    persistLocalStore();

    const mergedPackage = reconstructPackageFromNormalizedStore(userId, store);
    return { dataPackage: mergedPackage, merged: hadExisting };
  });
}

async function resetUserCloudDataInternal(
  userId: string,
  resetAllBefore: string | undefined,
  canUseFirestore: boolean
): Promise<{
  success: boolean;
  acknowledged: boolean;
  resetAllBefore: string;
  serverSeq: number;
  verifiedActiveStudents: number;
  verifiedActiveGroups: number;
  verifiedActiveSessions: number;
}> {
  const resetTimestamp = resetAllBefore || new Date().toISOString();
  const resetTime = parseSafeTime(resetTimestamp) || Date.now();
  const now = new Date().toISOString();

  let store: NormalizedUserStore;
  if (canUseFirestore) {
    store = (await readAllNormalizedFromFirestore(userId)) || getOrCreateLocalNormalizedStore(userId);
  } else {
    store = getOrCreateLocalNormalizedStore(userId);
  }

  let effectiveReset = resetTimestamp;
  if (store.meta.resetAllBefore && parseSafeTime(store.meta.resetAllBefore) > resetTime) {
    effectiveReset = store.meta.resetAllBefore;
  }
  const effectiveResetTime = parseSafeTime(effectiveReset);

  let seq = Number(store.meta.serverSeq || 0);
  const dirtyRecords: NormalizedCloudRecord[] = [];

  for (const [docKey, rec] of Object.entries(store.records)) {
    if (!rec || rec.entityType === "teacherProfile" || rec.entityType === "systemReset") continue;
    if (rec.deleted) continue;
    const itemTs = parseSafeTime(
      rec.data?.updatedAt || rec.data?.recordedAt || rec.data?.createdAt || rec.clientUpdatedAt || rec.updatedAt
    );
    if (itemTs <= effectiveResetTime) {
      seq++;
      const tombRec: NormalizedCloudRecord = {
        entityType: rec.entityType,
        entityId: rec.entityId,
        deleted: true,
        deletedAt: effectiveReset,
        clientUpdatedAt: effectiveReset,
        updatedAt: now,
        serverSeq: seq,
        data: null,
      };
      store.records[docKey] = tombRec;
      dirtyRecords.push(tombRec);
    }
  }

  store.meta = {
    ...store.meta,
    serverSeq: seq,
    resetAllBefore: effectiveReset,
    updatedAt: now,
    migratedFromLegacyAt: store.meta.migratedFromLegacyAt || now,
  };

  if (canUseFirestore) {
    await writeRecordsBatchToFirestore(userId, dirtyRecords, store.meta);
  }

  if (!localStore.normalizedStores) localStore.normalizedStores = {};
  localStore.normalizedStores[userId] = store;
  persistLocalStore();

  const reconstructed = reconstructPackageFromNormalizedStore(userId, store);
  return {
    success: true,
    acknowledged: true,
    resetAllBefore: effectiveReset,
    serverSeq: seq,
    verifiedActiveStudents: reconstructed.students?.length || 0,
    verifiedActiveGroups: reconstructed.groups?.length || 0,
    verifiedActiveSessions: reconstructed.sessions?.length || 0,
  };
}

export async function resetUserCloudData(
  userId: string,
  resetAllBefore?: string
): Promise<{
  success: boolean;
  acknowledged: boolean;
  resetAllBefore: string;
  verifiedActiveStudents: number;
  verifiedActiveGroups: number;
  verifiedActiveSessions: number;
}> {
  return withUserSyncLock(userId, async () => {
    const { canUseFirestore } = await ensureNormalizedStoreReady(userId);
    const res = await resetUserCloudDataInternal(userId, resetAllBefore, canUseFirestore);
    return {
      success: res.success,
      acknowledged: res.acknowledged,
      resetAllBefore: res.resetAllBefore,
      verifiedActiveStudents: res.verifiedActiveStudents,
      verifiedActiveGroups: res.verifiedActiveGroups,
      verifiedActiveSessions: res.verifiedActiveSessions,
    };
  });
}
