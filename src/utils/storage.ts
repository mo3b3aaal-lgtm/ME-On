import { registerPlugin, Capacitor } from '@capacitor/core';
import {
  getServerApiBaseUrl,
  getFullApiUrl,
  universalApiFetch,
  checkOverallConnectivity,
  onNetworkReconnected,
  NetworkStatusReason,
  DEPLOYED_SERVER_API_URL,
} from './network';
import {
  Student,
  Group,
  Enrollment,
  Session,
  Attendance,
  AttendanceStatus,
  BehaviorRating,
  HomeworkRating,
  Payment,
  SessionCreditLog,
  BillingType,
  BillingMode,
  PaymentTargetType,
  PricingModifierType,
  MonthBillStatus,
  EnrollmentFinancialSummary,
  StudentGrandFinancialSummary,
  GroupFinancialSummary,
  TeacherOverallFinancialSummary,
  MonthFinancialRecord,
  YearFinancialRecord,
  LifetimeFinancialSummary,
  PeriodFinancialBreakdown,
  MonthlyBillingLedgerItem,
  FinancialCredit,
  TeacherProfile,
  UserAccount,
  UserAccountDataPackage,
  ReportPeriodFilter,
  AutoSyncFrequency,
  AutoSyncStatus,
  AutoSyncConfig,
  AuthDiagnostics,
  DeletionTombstone,
  PendingResetRecord,
  BulkStudentSessionTarget,
  BulkCreateSessionsParams,
  BulkCreateSessionsResult,
  BulkStudentResultItem,
  HomeworkTest,
  HomeworkAssignment,
  HomeworkQuestionResult,
  HomeworkAssignmentStatus,
  NotificationSettings,
  NotificationStateItem,
  StudentBehaviorLog,
  TodayPrivateSessionItem,
  TodayStudentPrivateSummary,
  CategoryFinancialBreakdown,
  VacationPeriod,
} from '../types';
import { getAppLanguage } from './i18n';
import { getLocalDateString, toLocalISODate, parseLocalDateStr } from './localDate';
import {
  formatTimeDisplay,
  parseTimeToMinutes,
  getScheduledClassesForDate,
  isEnrollmentActiveOnDate,
  getEffectiveEnrollmentPeriod,
  isExplicitPrivateSessionOperationalOnDate,
} from './schedule';
import {
  roundMoney,
  multiplyMoney,
  divideMoney,
  addMoney,
  subtractMoney,
  calculateCoveredSessions,
  calculateMoneyRemainder,
  formatMoney,
} from './money';

import {
  StoragePersistenceError,
  isQuotaExceededError,
  logPersistenceDiag,
  getPersistenceDiagLogs,
  purgeLeakedSessionBackups,
  stripEmbeddedSyncedDataFromAccounts,
  pruneNotificationStateMaps,
  reclaimLocalStorageQuota,
  getSyncQueueState,
  saveSyncQueueState,
  hasPendingCloudSync,
  markLocalMutationDirty,
  idbMirrorUserPackage,
  idbLoadUserPackage,
  idbDeleteUserPackage,
  PersistentSyncQueueState,
  setDurableKvBridge,
} from './durableStorageHelper';
import {
  SyncEntityType,
  SyncOutboxOp,
  SyncOutboxSummary,
  SyncDeltaRecord,
} from '../types';
import {
  commitSqliteBatch,
  loadSqliteFullSnapshot,
  getSqliteIntegrityStats,
  closeAndReopenWebSqliteForTests,
  SqliteCommand,
  SqliteFullSnapshot,
} from './sqliteDb';
import {
  bootSqliteAndHydrate,
  isSqliteBooted,
  getKvFromSqliteCache,
  setKvInSqliteCache,
  deleteKvInSqliteCache,
  trackSqliteCommit,
  flushPendingSqliteWrites,
  getUserServerSeq,
  setUserServerSeq,
  getMemoryOutboxOps,
  upsertMemoryOutboxOps,
  updateMemoryOutboxStatus,
  clearMemoryOutboxForUser,
  getOutboxSummaryForUser,
  buildOutboxOp,
  syncNativeCredentialsHelper,
  clearNativeCredentialsHelper,
  buildDeltaReconcileCommands,
  resetSqliteBridgeForTests,
  ENTITY_STORAGE_KEY_MAP,
  SNAPSHOT_KEY_MAP,
} from './sqliteSyncBridge';

export {
  getServerApiBaseUrl,
  getFullApiUrl,
  DEPLOYED_SERVER_API_URL,
  roundMoney,
  multiplyMoney,
  divideMoney,
  addMoney,
  subtractMoney,
  calculateCoveredSessions,
  calculateMoneyRemainder,
  formatMoney,
  StoragePersistenceError,
  getPersistenceDiagLogs,
  getSyncQueueState,
  hasPendingCloudSync,
  idbLoadUserPackage,
  flushPendingSqliteWrites,
  getSqliteIntegrityStats,
  isSqliteBooted,
  getOutboxSummaryForUser,
  getMemoryOutboxOps,
};
export type { PersistentSyncQueueState, SyncOutboxOp, SyncOutboxSummary };

/**
 * Universal Formatter for Session Quantity / Duration
 * Enforces THE GOLDEN RULE: NEVER MIX LESSONS WITH HOURS
 */
export function formatSessionQuantityDisplay(
  item: {
    sessionUnits?: number | null;
    hours?: number | null;
    billingMode?: BillingMode | string | null;
    billingType?: BillingType | string | null;
    isHourly?: boolean;
  },
  isRTLOrLang?: boolean | string
): string {
  const isRTL =
    typeof isRTLOrLang === 'boolean'
      ? isRTLOrLang
      : typeof isRTLOrLang === 'string'
      ? isRTLOrLang.startsWith('ar')
      : getAppLanguage().startsWith('ar');
  const isHourlyMode =
    item.isHourly === true ||
    item.billingMode === 'hourly' ||
    item.billingType === 'hourly';

  if (isHourlyMode) {
    const rawHours =
      item.hours !== undefined && item.hours !== null && Number(item.hours) > 0
        ? Number(item.hours)
        : 1;
    const hrs = roundMoney(rawHours, 2);

    if (!isRTL) {
      return hrs === 1 ? '1 Hour' : `${hrs} Hours`;
    }
    // Arabic formatted
    if (hrs === 0.5) return 'نصف ساعة';
    if (hrs === 1) return 'ساعة واحدة';
    if (hrs === 1.5) return 'ساعة ونصف';
    if (hrs === 2) return 'ساعتان';
    if (hrs === 2.5) return 'ساعتان ونصف';
    if (hrs === 3) return '3 ساعات';
    if (hrs > 2 && hrs <= 10 && Number.isInteger(hrs)) return `${hrs} ساعات`;
    return `${hrs} ساعة`;
  }

  // Session-based billing (Package, Postpaid, Prepaid, Monthly, Per-session)
  const rawUnits =
    item.sessionUnits !== undefined && item.sessionUnits !== null && Number(item.sessionUnits) > 0
      ? Number(item.sessionUnits)
      : 1;
  const units = roundMoney(rawUnits, 2);

  if (!isRTL) {
    return units === 1 ? '1 Lesson' : `${units} Lessons`;
  }
  // Arabic formatted
  if (units === 0.5) return 'نصف حصة';
  if (units === 1) return 'حصة واحدة';
  if (units === 1.5) return 'حصة ونصف';
  if (units === 2) return 'حصتان';
  if (units === 2.5) return 'حصتان ونصف';
  if (units === 3) return '3 حصص';
  if (units > 2 && units <= 10 && Number.isInteger(units)) return `${units} حصص`;
  return `${units} حصة`;
}

/**
 * Central Single Source of Truth for Lesson Quantity Calculation
 * Absolute Rule: ONE SESSION RECORD DOES NOT NECESSARILY EQUAL ONE LESSON
 */
export function getSessionLessonQuantity(
  session?: { sessionUnits?: number | null; sessionCount?: number | null } | null,
  attendance?: { sessionUnits?: number | null } | null
): number {
  if (attendance?.sessionUnits !== undefined && attendance?.sessionUnits !== null && Number(attendance.sessionUnits) > 0) {
    return Number(attendance.sessionUnits);
  }
  if (session?.sessionUnits !== undefined && session?.sessionUnits !== null && Number(session.sessionUnits) > 0) {
    return Number(session.sessionUnits);
  }
  if (session?.sessionCount !== undefined && session?.sessionCount !== null && Number(session.sessionCount) > 0) {
    return Number(session.sessionCount);
  }
  return 1;
}

/**
 * Calculates total completed lesson units for a list of attendance records
 */
export function calculateAttendanceLessonUnits(
  attendanceList: Attendance[],
  sessions: Session[],
  filterStatus?: (status: string) => boolean
): number {
  const sessionMap = new Map<string, Session>();
  sessions.forEach((s) => sessionMap.set(s.id, s));

  return roundMoney(
    attendanceList.reduce((sum, att) => {
      if (filterStatus && !filterStatus(att.status)) return sum;
      const sess = sessionMap.get(att.sessionId);
      const isHourly = sess?.isHourly === true || (att.hours !== undefined && Number(att.hours) > 0);
      if (isHourly) return sum; // Do not mix hours into lesson counts

      const qty = getSessionLessonQuantity(sess, att);
      return sum + qty;
    }, 0),
    2
  );
}

export interface WorkloadSummary {
  totalAppointments: number;
  completedAppointments: number;
  scheduledAppointments: number;
  cancelledAppointments: number;
  completedLessonUnits: number;
  presentLessonUnits: number;
  absentChargedLessonUnits: number;
  completedHours: number;
  totalWorkloadValue: number;
  workloadDisplayLabel: string;
}

/**
 * Universal Central Workload and Quantity Calculator
 * Strictest Separation: Appointments (Sessions) vs Lessons (Units) vs Hours (Duration)
 */
export function calculateWorkloadSummary(
  sessions: Session[],
  attendanceList: Attendance[],
  isRTL: boolean = true
): WorkloadSummary {
  const sessionMap = new Map<string, Session>();
  sessions.forEach((s) => sessionMap.set(s.id, s));

  let totalAppointments = sessions.length;
  let completedAppointments = 0;
  let scheduledAppointments = 0;
  let cancelledAppointments = 0;

  let completedLessonUnits = 0;
  let presentLessonUnits = 0;
  let absentChargedLessonUnits = 0;
  let completedHours = 0;
  let totalWorkloadValue = 0;

  sessions.forEach((s) => {
    if (s.status === 'completed') completedAppointments++;
    else if (s.status === 'scheduled') scheduledAppointments++;
    else if (s.status === 'cancelled') cancelledAppointments++;
  });

  const processedSessionIds = new Set<string>();

  attendanceList.forEach((att) => {
    const s = sessionMap.get(att.sessionId);
    if (!s || s.status === 'cancelled') return;

    const isHourly = s.isHourly === true || (att.hours !== undefined && Number(att.hours) > 0);
    const isPresent = att.status === 'present' || att.status === 'late';
    const isAbsentCharged = att.status === 'absent_charged' || (att.status === 'absent' && att.isCharged !== false);

    if (isPresent || isAbsentCharged) {
      if (isHourly) {
        const hrs = att.hours !== undefined && att.hours !== null ? Number(att.hours) : (s.hours !== undefined ? Number(s.hours) : 1);
        completedHours = roundMoney(completedHours + hrs, 2);
        const rate = att.hourlyRate || s.hourlyRate || 100;
        totalWorkloadValue = addMoney(totalWorkloadValue, multiplyMoney(hrs, rate));
      } else {
        const qty = getSessionLessonQuantity(s, att);
        completedLessonUnits = roundMoney(completedLessonUnits + qty, 2);
        if (isPresent) presentLessonUnits = roundMoney(presentLessonUnits + qty, 2);
        if (isAbsentCharged) absentChargedLessonUnits = roundMoney(absentChargedLessonUnits + qty, 2);
        const unitPrice = s.effectiveSessionPrice || (s.sessionUnits && s.sessionUnits > 0 ? divideMoney(s.pricePerStudent || 100, s.sessionUnits) : (s.pricePerStudent || 100));
        totalWorkloadValue = addMoney(totalWorkloadValue, multiplyMoney(qty, unitPrice));
      }
    }
    processedSessionIds.add(att.sessionId);
  });

  // For any completed sessions with no individual attendance record yet (e.g. legacy/batch completed)
  sessions.filter((s) => s.status === 'completed' && !processedSessionIds.has(s.id)).forEach((s) => {
    const isHourly = s.isHourly === true || (s.hours !== undefined && Number(s.hours) > 0);
    if (isHourly) {
      const hrs = s.hours !== undefined ? Number(s.hours) : 1;
      completedHours = roundMoney(completedHours + hrs, 2);
      totalWorkloadValue = addMoney(totalWorkloadValue, s.totalSessionValue || multiplyMoney(hrs, s.hourlyRate || 100));
    } else {
      const qty = getSessionLessonQuantity(s, null);
      completedLessonUnits = roundMoney(completedLessonUnits + qty, 2);
      presentLessonUnits = roundMoney(presentLessonUnits + qty, 2);
      totalWorkloadValue = addMoney(totalWorkloadValue, s.totalSessionValue || s.pricePerStudent || 100);
    }
  });

  let workloadDisplayLabel = '';
  if (completedHours > 0 && completedLessonUnits === 0) {
    workloadDisplayLabel = formatSessionQuantityDisplay({ hours: completedHours, isHourly: true }, isRTL);
  } else if (completedLessonUnits > 0 && completedHours === 0) {
    workloadDisplayLabel = formatSessionQuantityDisplay({ sessionUnits: completedLessonUnits, isHourly: false }, isRTL);
  } else if (completedLessonUnits > 0 && completedHours > 0) {
    workloadDisplayLabel = `${formatSessionQuantityDisplay({ sessionUnits: completedLessonUnits, isHourly: false }, isRTL)} + ${formatSessionQuantityDisplay({ hours: completedHours, isHourly: true }, isRTL)}`;
  } else {
    workloadDisplayLabel = isRTL ? '0 حصة' : '0 Lessons';
  }

  return {
    totalAppointments,
    completedAppointments,
    scheduledAppointments,
    cancelledAppointments,
    completedLessonUnits,
    presentLessonUnits,
    absentChargedLessonUnits,
    completedHours,
    totalWorkloadValue,
    workloadDisplayLabel,
  };
}

let lastAuthDiagnosticsRecord: AuthDiagnostics | null = null;
const executedBulkBatches = new Map<string, BulkCreateSessionsResult>();

const STORAGE_KEYS = {
  STUDENTS: 'tm_v2_students',
  GROUPS: 'tm_v2_groups',
  ENROLLMENTS: 'tm_v2_enrollments',
  SESSIONS: 'tm_v2_sessions',
  ATTENDANCE: 'tm_v2_attendance',
  PAYMENTS: 'tm_v2_payments',
  CREDIT_LOGS: 'tm_v2_session_credit_logs',
  BEHAVIOR_LOGS: 'tm_v2_student_behavior_logs',
  HOMEWORK_TESTS: 'tm_v2_homework_tests',
  HOMEWORK_ASSIGNMENTS: 'tm_v2_homework_assignments',
  HOMEWORK_QUESTION_RESULTS: 'tm_v2_homework_question_results',
  TEACHER_PROFILE: 'tm_v2_teacher_profile',
  NOTIFICATION_SETTINGS: 'tm_v2_notification_settings',
  NOTIFICATION_STATES: 'tm_v2_notification_states',
  ACCOUNTS: 'tm_v2_accounts',
  CURRENT_SESSION: 'tm_v2_current_session',
  AUTO_SYNC_CONFIG: 'tm_v2_auto_sync_config',
  TOMBSTONES: 'tm_v2_deletion_tombstones',
  RESET_ALL_BEFORE: 'tm_v2_reset_all_before',
  PENDING_RESET_PREFIX: 'tm_v2_pending_reset_',
  PENDING_RESETS_LIST: 'tm_v2_pending_resets_list',
};

const ARABIC_MONTH_NAMES = [
  'يناير',
  'فبراير',
  'مارس',
  'أبريل',
  'مايو',
  'يونيو',
  'يوليو',
  'أغسطس',
  'سبتمبر',
  'أكتوبر',
  'نوفمبر',
  'ديسمبر',
];

const ENGLISH_MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export function getArabicMonthName(monthIndex1to12: number): string {
  const isEn = getAppLanguage().startsWith('en');
  if (monthIndex1to12 >= 1 && monthIndex1to12 <= 12) {
    return isEn ? ENGLISH_MONTH_NAMES[monthIndex1to12 - 1] : ARABIC_MONTH_NAMES[monthIndex1to12 - 1];
  }
  return isEn ? `Month ${monthIndex1to12}` : `شهر ${monthIndex1to12}`;
}

const ARABIC_DAY_NAMES = [
  'الأحد',
  'الإثنين',
  'الثلاثاء',
  'الأربعاء',
  'الخميس',
  'الجمعة',
  'السبت',
];

const ENGLISH_DAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];

export function getArabicDayName(dateString: string): string {
  const isEn = getAppLanguage().startsWith('en');
  const d = parseLocalDateStr(dateString);
  if (isNaN(d.getTime())) return isEn ? 'Saturday' : 'السبت';
  return isEn ? (ENGLISH_DAY_NAMES[d.getDay()] || 'Saturday') : (ARABIC_DAY_NAMES[d.getDay()] || 'السبت');
}

export function getBillingModeLabel(billingType?: string, billingMode?: string): string {
  const mode = billingMode || billingType;
  const isEn = getAppLanguage().startsWith('en');

  if (isEn) {
    switch (mode) {
      case 'monthly':
        return 'Monthly Subscription';
      case 'prepaid':
        return 'Prepaid (Per Session)';
      case 'postpaid':
        return 'Postpaid (Per Session)';
      case 'per_session':
        return 'Per Session';
      case 'package':
        return 'Session Package';
      case 'hourly':
        return 'Hourly Billing';
      default:
        return 'Per Session';
    }
  }

  switch (mode) {
    case 'monthly':
      return 'اشتراك شهري (Monthly)';
    case 'prepaid':
      return 'دفع بالحصة - دفع مسبق (Prepaid)';
    case 'postpaid':
      return 'دفع بالحصة - دفع بعد الحصة (Postpaid)';
    case 'per_session':
      return 'نظام الدفع بالحصة (Per Session)';
    case 'package':
      return 'باقة عدد حصص (Session Package)';
    case 'hourly':
      return 'محاسبة بالساعة (Hourly Billing)';
    default:
      return 'نظام الدفع بالحصة';
  }
}

/**
 * دالة مساعدة مركزية لاحتساب سعر الحصة الفعلي (Effective Session Price)
 * للباقة: Package Total Price ÷ Package Session Count
 * للمحاسبة بالساعة: hourlyRate أو customPrice
 * لغير الباقة: customPrice أو defaultPrice
 */
export function getEffectiveSessionPrice(
  enrollment?: Enrollment | null,
  group?: Group | null
): number {
  if (!enrollment && !group) return 100;

  const isHourly =
    enrollment?.billingMode === 'hourly' ||
    enrollment?.billingType === 'hourly' ||
    group?.billingMode === 'hourly' ||
    group?.billingType === 'hourly';

  if (isHourly) {
    const rawRate = enrollment?.hourlyRate || enrollment?.customPrice || group?.hourlyRate || group?.defaultPrice || 100;
    return roundMoney(rawRate, 2);
  }

  const isPackage =
    enrollment?.billingMode === 'package' ||
    enrollment?.billingType === 'package' ||
    group?.billingMode === 'package' ||
    group?.billingType === 'package';

  if (isPackage) {
    const pkgSessions = enrollment?.packageSessionsCount || group?.packageSessionsCount || 10;
    const pkgPrice =
      enrollment?.packagePrice ||
      (group?.billingMode === 'package' || group?.billingType === 'package' ? group.defaultPrice : undefined) ||
      enrollment?.customPrice ||
      1000;
    if (pkgSessions > 0) {
      return divideMoney(pkgPrice, pkgSessions);
    }
  }

  const rawPrice = enrollment?.customPrice || group?.defaultPrice || 100;
  return roundMoney(rawPrice, 2);
}

const DEFAULT_TEACHER_PROFILE: TeacherProfile = {
  name: 'أستاذ المادة',
  subject: 'المادة الدراسية',
  phone: '',
  centerOrSchool: 'سنتر التفوق التعليمي',
  academicYear: '2025 - 2026',
  currency: 'ج.م',
};

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  enableNotifications: true,
  enableMobileNotifications: true,
  enableInAppNotifications: true,
  enableNotificationSound: true,
  enableNotificationVibration: true,
  quietHoursEnabled: false,
  quietHoursStart: '22:00',
  quietHoursEnd: '07:00',
  quietHoursDays: [],
  allowCriticalDuringQuietHours: false,
  enableLessonReminders: true,
  lessonReminderLeadMinutes: 15,
  enableDayOfLessonReminder: false,
  dayOfLessonReminderTime: '08:00',
  enableGroupLessonReminders: true,
  enablePrivateLessonReminders: true,
  enableAttendanceReminders: true,
  enableStudentAbsenceAlerts: true,
  enableAbsenceReminders: true,
  enablePostLessonCompletionReminder: true,
  postLessonReminderDelayMinutes: 30,
  enableDailyAttendanceReminder: true,
  dailyAttendanceReminderTime: '22:00',
  enableOverdueReminders: true,
  enablePaymentRecordedAlerts: false,
  enableBalanceThresholdAlert: false,
  balanceThresholdAmount: 500,
  enableTodayLessonDebtAlerts: true,
  enablePackageCompletedAlerts: true,
  enableOneSessionRemainingAlert: true,
  enableEarlyPackageWarning: true,
  earlyWarningLessonThreshold: 2,
  enablePrepaidCreditExhaustedAlerts: true,
  enableFinancialFollowUpAlerts: true,
  enableIncompleteLessonAlerts: true,
  enableSyncFailureAlerts: true,
  enableBackupFailureAlerts: true,
  enableBackupCompletionAlerts: false,
  enableSystemPermissionAlerts: true,
  soundPreset: 'default',
  notificationSoundUri: 'default',
  notificationSoundName: 'Default Device Sound',
  historyRetentionDays: 30,
};

export interface NotificationDomainHooks {
  onScheduleChanged?: (userId: string) => void;
  onAttendanceBatchSaved?: (params: {
    sessionId: string;
    session?: Session;
    newRecords: Attendance[];
    oldRecords: Attendance[];
    userId: string;
  }) => void;
  onPaymentRecorded?: (params: { payment: Payment; userId: string }) => void;
  onFinancialsMutated?: (userId: string) => void;
  onSyncOutcome?: (params: {
    outcome: 'success' | 'server_failure';
    errorReason?: string;
    isManual?: boolean;
    userId: string;
  }) => void;
  onUserSessionChanged?: (params: {
    prevUserId: string;
    nextUserId: string;
    isLogout: boolean;
  }) => void;
  onNotificationSettingsChanged?: (userId: string) => void;
  onNotificationStateMutated?: (userId: string) => void;
  onDataCleared?: (userId: string) => void;
}

let notificationDomainHooks: NotificationDomainHooks | null = null;

export function registerNotificationDomainHooks(hooks: NotificationDomainHooks): void {
  notificationDomainHooks = hooks;
}

// ==========================================
// Homework Launch URL & Share Message Helpers
// ==========================================

export function buildHomeworkLaunchUrl(params: {
  test: HomeworkTest | string;
  student?: Student;
  assignmentId?: string;
}): string {
  const { test } = params;
  let baseUrl = '';

  if (typeof test === 'string') {
    baseUrl = test.trim();
  } else if (test && test.directUrlTemplate && test.directUrlTemplate.trim()) {
    baseUrl = test.directUrlTemplate.trim();
  }

  return baseUrl || '';
}

export function generateAssignmentShareMessage(
  paramsOrAssignment:
    | {
        assignment: HomeworkAssignment;
        student?: Student | { name: string; phone?: string; parentPhone?: string };
        teacherName?: string;
        subject?: string;
      }
    | HomeworkAssignment,
  optionalStudentName?: string
): string {
  let assignment: HomeworkAssignment;
  let studentName = 'طالب';
  let teacherName = 'معلم المادة';
  let subject = 'المادة';

  if ('title' in paramsOrAssignment || 'launchUrl' in paramsOrAssignment) {
    assignment = paramsOrAssignment as HomeworkAssignment;
    studentName = optionalStudentName || assignment.studentName || 'طالب';
    const profile = db.getTeacherProfile();
    teacherName = profile.name || teacherName;
    subject = profile.subject || subject;
  } else {
    const p = paramsOrAssignment as {
      assignment: HomeworkAssignment;
      student?: Student | { name: string };
      teacherName?: string;
      subject?: string;
    };
    assignment = p.assignment;
    studentName = p.student?.name || assignment.studentName || 'طالب';
    teacherName = p.teacherName || db.getTeacherProfile().name || teacherName;
    subject = p.subject || db.getTeacherProfile().subject || subject;
  }

  const deadlineStr = assignment.dueAt
    ? `\n⏰ موعد التسليم: ${new Date(assignment.dueAt).toLocaleDateString('ar-EG', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`
    : '';

  return `السلام عليكم ورحمة الله وبركاته 🌸
مرحباً بالبطل/ة: *${studentName}*

تم إسناد واجب/اختبار إلكتروني جديد بعنوان:
📝 *${assignment.title}*
📚 المادة: *${subject}*
👨‍🏫 إعداد: *${teacherName}*${deadlineStr}

🔗 رابط الاختبار المباشر الخاص بك:
${assignment.launchUrl}

نتمنى لك كل التوفيق والتميز دائماً ✨`;
}

// ==========================================
// Base Generic Storage Helper
// ==========================================

const rawListStore = new Map<string, unknown[]>();
const keyRevisions = new Map<string, number>();
let dbDomainRevision = 1;
let syncDirtyCounter = 1;
const lastSyncedAccountSnapshot = new Map<string, { rev: number; pkg: UserAccountDataPackage }>();
let activeUserIdMemo: string | null = null;

interface StudentsDomainSnapshot {
  rev: number;
  list: Student[];
  activeList: Student[];
  archivedList: Student[];
  byId: Map<string, Student>;
}

interface GroupsDomainSnapshot {
  rev: number;
  list: Group[];
  byId: Map<string, Group>;
}

interface EnrollmentsDomainSnapshot {
  rev: number;
  list: Enrollment[];
  byId: Map<string, Enrollment>;
  activeByStudentId: Map<string, Enrollment[]>;
  activeByGroupId: Map<string, Enrollment[]>;
}

interface SessionsDomainSnapshot {
  rev: number;
  list: Session[];
  byId: Map<string, Session>;
  byGroupId: Map<string, Session[]>;
  byStudentId: Map<string, Session[]>;
  byEnrollmentId: Map<string, Session[]>;
}

interface AttendanceDomainSnapshot {
  rev: number;
  list: Attendance[];
  bySessionId: Map<string, Attendance[]>;
  byStudentId: Map<string, Attendance[]>;
}

interface PaymentsDomainSnapshot {
  rev: number;
  list: Payment[];
  byStudentId: Map<string, Payment[]>;
  byEnrollmentId: Map<string, Payment[]>;
}

interface CreditLogsDomainSnapshot {
  rev: number;
  list: SessionCreditLog[];
  byEnrollmentId: Map<string, SessionCreditLog[]>;
}

const studentsSnapshotByUser = new Map<string, StudentsDomainSnapshot>();
const groupsSnapshotByUser = new Map<string, GroupsDomainSnapshot>();
const enrollmentsSnapshotByUser = new Map<string, EnrollmentsDomainSnapshot>();
const sessionsSnapshotByUser = new Map<string, SessionsDomainSnapshot>();
const attendanceSnapshotByUser = new Map<string, AttendanceDomainSnapshot>();
const paymentsSnapshotByUser = new Map<string, PaymentsDomainSnapshot>();
const creditLogsSnapshotByUser = new Map<string, CreditLogsDomainSnapshot>();

const enrollmentFinancialsCache = new Map<string, EnrollmentFinancialSummary | undefined>();
const studentGrandFinancialsCache = new Map<string, StudentGrandFinancialSummary>();
const groupFinancialsCache = new Map<string, GroupFinancialSummary | undefined>();
const financialHistoryCache = new Map<string, LifetimeFinancialSummary>();

function clearDerivedFinancialCaches(): void {
  enrollmentFinancialsCache.clear();
  studentGrandFinancialsCache.clear();
  groupFinancialsCache.clear();
  financialHistoryCache.clear();
}

function getKeyRevision(key: string): number {
  return keyRevisions.get(key) ?? 0;
}

function bumpKeyRevision(key: string): void {
  keyRevisions.set(key, (keyRevisions.get(key) ?? 0) + 1);
  if (key !== STORAGE_KEYS.ACCOUNTS) {
    dbDomainRevision++;
    syncDirtyCounter++;
    clearDerivedFinancialCaches();
  }
}

function getCurrentYearMonthCacheToken(): string {
  const d = new Date();
  return `${d.getFullYear()}-${d.getMonth() + 1}`;
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (!e.key) {
      rawListStore.clear();
      activeUserIdMemo = null;
      studentsSnapshotByUser.clear();
      groupsSnapshotByUser.clear();
      enrollmentsSnapshotByUser.clear();
      sessionsSnapshotByUser.clear();
      attendanceSnapshotByUser.clear();
      paymentsSnapshotByUser.clear();
      creditLogsSnapshotByUser.clear();
      dbDomainRevision++;
      syncDirtyCounter++;
      lastSyncedAccountSnapshot.clear();
      clearDerivedFinancialCaches();
      return;
    }
    if (e.key === STORAGE_KEYS.CURRENT_SESSION) {
      activeUserIdMemo = null;
      dbDomainRevision++;
      syncDirtyCounter++;
      clearDerivedFinancialCaches();
      return;
    }
    if (e.key.startsWith('tm_v2_user_backup_') || e.key.startsWith('tm_v2_last_sync_')) {
      lastSyncedAccountSnapshot.clear();
    }
    rawListStore.delete(e.key);
    bumpKeyRevision(e.key);
  });
}

let sqliteScopeDepth = 0;
let stagedSqliteCommands: SqliteCommand[] = [];
let stagedOutboxOps: SyncOutboxOp[] = [];
const stagedDeleteOpKeys = new Set<string>();

function readKv(key: string): string | null {
  if (isSqliteBooted()) {
    return getKvFromSqliteCache(key);
  }
  if (typeof localStorage !== 'undefined') {
    try {
      return localStorage.getItem(key);
    } catch {}
  }
  return null;
}

function writeKv(key: string, value: string, userId = ''): void {
  const insideScope = isSqliteBooted() && sqliteScopeDepth > 0;
  if (insideScope) {
    // Stage KV mutation into the enclosing atomic SQLite transaction
    stagedSqliteCommands.push({ kind: 'setKv', key, userId, value });
  }
  setKvInSqliteCache(key, value, userId, !insideScope);
}

function removeKv(key: string): void {
  const insideScope = isSqliteBooted() && sqliteScopeDepth > 0;
  if (insideScope) {
    stagedSqliteCommands.push({ kind: 'deleteKv', key });
  }
  deleteKvInSqliteCache(key, !insideScope);
}

export function runInSqliteScope<T>(fn: () => T): T {
  sqliteScopeDepth++;
  try {
    return fn();
  } finally {
    sqliteScopeDepth--;
    if (sqliteScopeDepth === 0 && (stagedSqliteCommands.length > 0 || stagedOutboxOps.length > 0)) {
      const cmds = stagedSqliteCommands.slice();
      for (const op of stagedOutboxOps) {
        cmds.push({ kind: 'enqueueOutbox', op });
      }
      stagedSqliteCommands = [];
      stagedOutboxOps = [];
      stagedDeleteOpKeys.clear();
      if (isSqliteBooted() && cmds.length > 0) {
        trackSqliteCommit(commitSqliteBatch(cmds));
      }
    } else if (sqliteScopeDepth === 0) {
      stagedDeleteOpKeys.clear();
    }
  }
}

export async function runInSqliteScopeAsync<T>(fn: () => T): Promise<T> {
  const result = runInSqliteScope(fn);
  await flushPendingSqliteWrites();
  return result;
}

function hydrateFromSqliteSnapshot(snapshot: SqliteFullSnapshot): void {
  rawListStore.clear();
  for (const [storageKey, snapshotProp] of Object.entries(SNAPSHOT_KEY_MAP)) {
    const arr = snapshot[snapshotProp];
    rawListStore.set(storageKey, Array.isArray(arr) ? arr.slice() : []);
    keyRevisions.set(storageKey, (keyRevisions.get(storageKey) ?? 0) + 1);
  }
  activeUserIdMemo = null;
  studentsSnapshotByUser.clear();
  groupsSnapshotByUser.clear();
  enrollmentsSnapshotByUser.clear();
  sessionsSnapshotByUser.clear();
  attendanceSnapshotByUser.clear();
  paymentsSnapshotByUser.clear();
  creditLogsSnapshotByUser.clear();
  lastSyncedAccountSnapshot.clear();
  clearDerivedFinancialCaches();
  dbDomainRevision++;
  syncDirtyCounter++;
}

export async function initLocalDatabase(): Promise<{
  engine: string;
  migrated: boolean;
  stats: Record<string, number>;
}> {
  setDurableKvBridge({
    get: getKvFromSqliteCache,
    set: (key: string, value: string, userId?: string) => writeKv(key, value, userId || ''),
  });
  const res = await bootSqliteAndHydrate(hydrateFromSqliteSnapshot);
  // Trigger initial sync check AFTER SQLite hydration completes
  setTimeout(() => {
    runAutoSyncSchedulerTick(true).catch(() => {});
  }, 250);
  return res;
}

export async function closeAndReopenLocalDbForTests(): Promise<void> {
  resetInMemoryStorageCachesForTests();
  await resetSqliteBridgeForTests(false);
  await closeAndReopenWebSqliteForTests();
  await initLocalDatabase();
}

export async function resetAllStorageForTests(): Promise<void> {
  resetInMemoryStorageCachesForTests();
  await resetSqliteBridgeForTests(true);
}

function stageSqliteDiffForSaveList<T>(key: string, prevList: readonly T[], nextList: T[]): void {
  if (!isSqliteBooted()) return;

  const commands: SqliteCommand[] = [];
  const outboxOps: SyncOutboxOp[] = [];
  const activeUserId = getActiveUserId();
  const isUserMutation = suppressMutationDirtyDepth === 0;

  if (key === STORAGE_KEYS.ACCOUNTS) {
    commands.push({
      kind: 'replaceAccounts',
      accounts: (nextList as any[]).map((a) => sanitizeStoredAccount(a)),
    });
  } else if (key === STORAGE_KEYS.TOMBSTONES) {
    const prevMap = new Map<string, DeletionTombstone>();
    for (const t of prevList as readonly DeletionTombstone[]) {
      if (!t || !t.id || !t.entityType) continue;
      const uid = t.userId || activeUserId;
      prevMap.set(`${uid}:${t.entityType}:${t.id}`, t);
    }
    const nextMap = new Map<string, DeletionTombstone>();
    for (const t of nextList as readonly DeletionTombstone[]) {
      if (!t || !t.id || !t.entityType) continue;
      const uid = t.userId || activeUserId;
      const comp = `${uid}:${t.entityType}:${t.id}`;
      nextMap.set(comp, t);
      const prev = prevMap.get(comp);
      if (!prev || prev !== t) {
        commands.push({
          kind: 'upsertTombstone',
          userId: uid,
          entityType: t.entityType,
          id: t.id,
          deletedAt: t.deletedAt,
        });
        if (isUserMutation && t.entityType !== 'any') {
          const delKey = `${uid}:${t.entityType}:${t.id}`;
          if (!stagedDeleteOpKeys.has(delKey)) {
            stagedDeleteOpKeys.add(delKey);
            outboxOps.push(
              buildOutboxOp({
                userId: uid,
                entityType: t.entityType as SyncEntityType,
                entityId: t.id,
                opType: 'delete',
                payload: { id: t.id, entityType: t.entityType, deletedAt: t.deletedAt },
                clientTs: t.deletedAt,
              })
            );
          }
        }
      }
    }
    for (const [comp, oldT] of prevMap.entries()) {
      if (!nextMap.has(comp)) {
        const uid = oldT.userId || activeUserId;
        commands.push({
          kind: 'deleteTombstone',
          userId: uid,
          entityType: oldT.entityType,
          id: oldT.id,
        });
      }
    }
  } else {
    const entityType = ENTITY_STORAGE_KEY_MAP[key];
    if (entityType) {
      const prevMap = new Map<string, any>();
      for (const item of prevList as any[]) {
        if (item && item.id) prevMap.set(String(item.id), item);
      }
      const nextMap = new Map<string, any>();
      for (const item of nextList as any[]) {
        if (!item || !item.id) continue;
        const id = String(item.id);
        nextMap.set(id, item);
        const prev = prevMap.get(id);
        if (!prev || prev !== item) {
          const uid = item.userId || activeUserId;
          commands.push({
            kind: 'upsertEntity',
            entityType,
            userId: uid,
            data: { ...item, userId: uid },
          });
          if (isUserMutation) {
            outboxOps.push(
              buildOutboxOp({
                userId: uid,
                entityType,
                entityId: id,
                opType: 'upsert',
                payload: { ...item, userId: uid },
                clientTs: item.updatedAt || item.recordedAt || item.createdAt,
              })
            );
          }
        }
      }
      for (const [id, oldItem] of prevMap.entries()) {
        if (!nextMap.has(id)) {
          const uid = oldItem.userId || activeUserId;
          commands.push({
            kind: 'deleteEntity',
            entityType,
            userId: uid,
            id,
          });
          const delKey = `${uid}:${entityType}:${id}`;
          if (isUserMutation && !stagedDeleteOpKeys.has(delKey)) {
            stagedDeleteOpKeys.add(delKey);
            outboxOps.push(
              buildOutboxOp({
                userId: uid,
                entityType,
                entityId: id,
                opType: 'delete',
                payload: { id, entityType, deletedAt: new Date().toISOString() },
              })
            );
          }
        }
      }
    }
  }

  if (outboxOps.length > 0) {
    const byUid = new Map<string, SyncOutboxOp[]>();
    for (const op of outboxOps) {
      const arr = byUid.get(op.userId) || [];
      arr.push(op);
      byUid.set(op.userId, arr);
    }
    byUid.forEach((ops, uid) => upsertMemoryOutboxOps(uid, ops));
  }

  if (sqliteScopeDepth > 0) {
    stagedSqliteCommands.push(...commands);
    stagedOutboxOps.push(...outboxOps);
  } else {
    for (const op of outboxOps) {
      commands.push({ kind: 'enqueueOutbox', op });
    }
    stagedDeleteOpKeys.clear();
    if (commands.length > 0) {
      trackSqliteCommit(commitSqliteBatch(commands));
    }
  }
}

function getListReadOnly<T>(key: string, fallback: T[] = []): readonly T[] {
  if (rawListStore.has(key)) {
    return rawListStore.get(key) as T[];
  }
  if (isSqliteBooted()) {
    rawListStore.set(key, fallback);
    return fallback;
  }
  try {
    if (typeof localStorage === 'undefined') {
      rawListStore.set(key, fallback);
      return fallback;
    }
    const raw = localStorage.getItem(key);
    if (!raw) {
      rawListStore.set(key, fallback);
      return fallback;
    }
    const parsed = JSON.parse(raw) as T[];
    if (Array.isArray(parsed)) {
      rawListStore.set(key, parsed);
      return parsed;
    }
    return fallback;
  } catch (err) {
    console.error(`Error reading key ${key} from storage:`, err);
    return fallback;
  }
}

function getList<T>(key: string, fallback: T[] = []): T[] {
  return getListReadOnly<T>(key, fallback).slice();
}

function saveList<T>(key: string, data: T[]): void {
  const prevList = (rawListStore.get(key) as T[]) || [];
  const snapshot = data.slice();

  // When SQLite is booted, SQLite WAL (native Android or IndexedDB-persisted sql.js)
  // is the authoritative persistent store for all entity collections & accounts, avoiding WebView 5MB localStorage limits.
  if (isSqliteBooted()) {
    stageSqliteDiffForSaveList(key, prevList, snapshot);
    rawListStore.set(key, snapshot);
    bumpKeyRevision(key);
    return;
  }

  if (typeof localStorage === 'undefined') {
    throw new StoragePersistenceError('STORAGE_UNAVAILABLE', key, 'localStorage is unavailable in this environment');
  }
  const serialized = JSON.stringify(snapshot);

  const attemptWrite = () => {
    localStorage.setItem(key, serialized);
    if (localStorage.getItem(key) === null) {
      throw new StoragePersistenceError('WRITE_VERIFY_FAILED', key, `Verified readback failed for key ${key}`);
    }
  };

  try {
    attemptWrite();
  } catch (err) {
    if (isQuotaExceededError(err)) {
      reclaimLocalStorageQuota(key, true);
      try {
        attemptWrite();
      } catch (retryErr) {
        const msg = `Persistent write failed after quota reclamation for key ${key}`;
        logPersistenceDiag('commit_fail', msg);
        console.error(msg, retryErr);
        throw new StoragePersistenceError(
          isQuotaExceededError(retryErr) ? 'QUOTA_EXCEEDED' : 'WRITE_VERIFY_FAILED',
          key,
          msg,
          retryErr
        );
      }
    } else if (err instanceof StoragePersistenceError) {
      logPersistenceDiag('commit_fail', err.message);
      throw err;
    } else {
      const msg = `Error saving key ${key} to storage`;
      logPersistenceDiag('commit_fail', msg);
      console.error(msg, err);
      throw new StoragePersistenceError('STORAGE_UNAVAILABLE', key, msg, err);
    }
  }

  // Only update in-memory state AFTER disk commit is verified
  rawListStore.set(key, snapshot);
  bumpKeyRevision(key);
}

export function resetInMemoryStorageCachesForTests(): void {
  rawListStore.clear();
  keyRevisions.clear();
  activeUserIdMemo = null;
  studentsSnapshotByUser.clear();
  groupsSnapshotByUser.clear();
  enrollmentsSnapshotByUser.clear();
  sessionsSnapshotByUser.clear();
  attendanceSnapshotByUser.clear();
  paymentsSnapshotByUser.clear();
  creditLogsSnapshotByUser.clear();
  lastSyncedAccountSnapshot.clear();
  clearDerivedFinancialCaches();
  inFlightSyncMap.clear();
  executedBulkBatches.clear();
  pendingAccountSyncUsers.clear();
  stagedSqliteCommands = [];
  stagedOutboxOps = [];
  stagedDeleteOpKeys.clear();
  sqliteScopeDepth = 0;
  if (pendingAccountSyncTimer !== null) {
    clearTimeout(pendingAccountSyncTimer);
    pendingAccountSyncTimer = null;
  }
  if (backgroundCloudSyncTimer !== null) {
    clearTimeout(backgroundCloudSyncTimer);
    backgroundCloudSyncTimer = null;
  }
  backgroundCloudSyncUserId = null;
  suppressMutationDirtyDepth = 0;
  dbDomainRevision++;
  syncDirtyCounter++;
}

// Active User Context Resolver (O(1) in-memory memoized to avoid multi-MB CURRENT_SESSION IPC reads)
export function getActiveUserId(): string {
  if (activeUserIdMemo !== null) {
    return activeUserIdMemo;
  }
  try {
    const raw = readKv(STORAGE_KEYS.CURRENT_SESSION);
    let resolved = 'acc_master_teacher';
    if (raw) {
      const user = JSON.parse(raw);
      if (user && user.id) {
        resolved = user.id;
      }
    }
    activeUserIdMemo = resolved;
    return resolved;
  } catch {}
  activeUserIdMemo = 'acc_master_teacher';
  return 'acc_master_teacher';
}

// Deletion Tombstone & Sync Management Helpers
export function getDeletionTombstones(userId?: string): DeletionTombstone[] {
  const targetUserId = userId || getActiveUserId();
  const all = getList<DeletionTombstone>(STORAGE_KEYS.TOMBSTONES, []);
  return all.filter((t) => (t.userId ? t.userId === targetUserId : targetUserId === 'acc_master_teacher'));
}

export function addDeletionTombstone(
  entityType: DeletionTombstone['entityType'],
  entityId: string,
  userId?: string
): void {
  const targetUserId = userId || getActiveUserId();
  const now = new Date().toISOString();
  const all = getList<DeletionTombstone>(STORAGE_KEYS.TOMBSTONES, []);

  const existingIdx = all.findIndex(
    (t) => t.id === entityId && t.entityType === entityType && (t.userId === targetUserId || !t.userId)
  );

  const newTombstone: DeletionTombstone = {
    id: entityId,
    entityType,
    userId: targetUserId,
    deletedAt: now,
  };

  if (existingIdx >= 0) {
    all[existingIdx] = newTombstone;
  } else {
    all.push(newTombstone);
  }
  saveList(STORAGE_KEYS.TOMBSTONES, all);
}

export function removeDeletionTombstone(
  entityType: DeletionTombstone['entityType'],
  entityId: string,
  userId?: string
): void {
  const targetUserId = userId || getActiveUserId();
  const all = getList<DeletionTombstone>(STORAGE_KEYS.TOMBSTONES, []);
  const remaining = all.filter(
    (t) => !(t.id === entityId && t.entityType === entityType && (t.userId === targetUserId || (!t.userId && targetUserId === 'acc_master_teacher')))
  );
  saveList(STORAGE_KEYS.TOMBSTONES, remaining);
}

export function saveDeletionTombstones(tombstones: DeletionTombstone[], userId?: string): void {
  const targetUserId = userId || getActiveUserId();
  const all = getList<DeletionTombstone>(STORAGE_KEYS.TOMBSTONES, []).filter(
    (t) => (t.userId ? t.userId !== targetUserId : targetUserId !== 'acc_master_teacher')
  );

  const map = new Map<string, DeletionTombstone>();
  for (const t of tombstones || []) {
    if (t && t.id && t.entityType) {
      const key = `${t.entityType}:${t.id}`;
      const existing = map.get(key);
      if (!existing || new Date(t.deletedAt).getTime() > new Date(existing.deletedAt).getTime()) {
        map.set(key, { ...t, userId: targetUserId });
      }
    }
  }

  saveList(STORAGE_KEYS.TOMBSTONES, [...all, ...Array.from(map.values())]);
}

export function getResetAllBefore(userId?: string): string | undefined {
  const targetUserId = userId || getActiveUserId();
  try {
    const val = readKv(`${STORAGE_KEYS.RESET_ALL_BEFORE}_${targetUserId}`);
    if (val) return val;
  } catch {}
  return undefined;
}

export function setResetAllBefore(timestampIso: string, userId?: string): void {
  const targetUserId = userId || getActiveUserId();
  syncDirtyCounter++;
  try {
    writeKv(`${STORAGE_KEYS.RESET_ALL_BEFORE}_${targetUserId}`, timestampIso, targetUserId);
  } catch {}
}

export function getPendingReset(userId?: string): PendingResetRecord | null {
  const targetUserId = userId || getActiveUserId();
  try {
    const raw = readKv(`${STORAGE_KEYS.PENDING_RESET_PREFIX}${targetUserId}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.resetAllBefore) return parsed;
    }
  } catch {}

  // Check accounts list fallback
  try {
    const accounts = getList<UserAccount>(STORAGE_KEYS.ACCOUNTS, []);
    const acc = accounts.find((a) => a.id === targetUserId);
    if (acc?.pendingReset && acc.pendingReset.resetAllBefore) {
      return acc.pendingReset;
    }
  } catch {}

  return null;
}

export function getAllPendingResets(): PendingResetRecord[] {
  const map = new Map<string, PendingResetRecord>();
  try {
    const rawList = readKv(STORAGE_KEYS.PENDING_RESETS_LIST);
    if (rawList) {
      const list: PendingResetRecord[] = JSON.parse(rawList);
      for (const item of list) {
        if (item && item.userId && item.resetAllBefore) {
          map.set(item.userId, item);
        }
      }
    }
  } catch {}

  try {
    const accounts = getList<UserAccount>(STORAGE_KEYS.ACCOUNTS, []);
    for (const acc of accounts) {
      if (acc.pendingReset && acc.pendingReset.userId && acc.pendingReset.resetAllBefore) {
        map.set(acc.pendingReset.userId, acc.pendingReset);
      }
    }
  } catch {}

  return Array.from(map.values());
}

export function setPendingReset(record: PendingResetRecord): void {
  try {
    writeKv(
      `${STORAGE_KEYS.PENDING_RESET_PREFIX}${record.userId}`,
      JSON.stringify(record),
      record.userId
    );
  } catch {}

  try {
    const all = getAllPendingResets().filter((r) => r.userId !== record.userId);
    writeKv(STORAGE_KEYS.PENDING_RESETS_LIST, JSON.stringify([record, ...all]));
  } catch {}

  // Also sync into accounts
  try {
    const accounts = getList<UserAccount>(STORAGE_KEYS.ACCOUNTS, []);
    const updated = accounts.map((acc) => {
      if (acc.id === record.userId) {
        return {
          ...acc,
          resetAllBefore: record.resetAllBefore,
          pendingReset: record,
        };
      }
      return acc;
    });
    saveList(STORAGE_KEYS.ACCOUNTS, updated);
  } catch {}
}

export function clearPendingReset(userId: string): void {
  try {
    removeKv(`${STORAGE_KEYS.PENDING_RESET_PREFIX}${userId}`);
  } catch {}

  try {
    const all = getAllPendingResets().filter((r) => r.userId !== userId);
    writeKv(STORAGE_KEYS.PENDING_RESETS_LIST, JSON.stringify(all));
  } catch {}

  try {
    const accounts = getList<UserAccount>(STORAGE_KEYS.ACCOUNTS, []);
    const updated = accounts.map((acc) => {
      if (acc.id === userId) {
        const { pendingReset, ...rest } = acc;
        return rest;
      }
      return acc;
    });
    saveList(STORAGE_KEYS.ACCOUNTS, updated);
  } catch {}
}

export async function syncResetToCloud(
  userId: string,
  resetAllBefore: string,
  explicitToken?: string
): Promise<{
  success: boolean;
  acknowledged: boolean;
  verifiedActiveStudents?: number;
  error?: string;
}> {
  const resetUrl = getFullApiUrl('/api/sync/reset');
  let token = explicitToken || getAuthTokenForUser(userId) || undefined;

  const dispatchReset = (authTok?: string) =>
    universalApiFetch(resetUrl, {
      method: 'POST',
      headers: authTok
        ? {
            Authorization: `Bearer ${authTok}`,
            'x-auth-token': authTok,
          }
        : undefined,
      body: {
        resetAllBefore,
      },
      timeoutMs: 15000,
    });

  try {
    let res = await dispatchReset(token);
    if (res.status === 401) {
      const refreshed = await trySilentTokenRefresh(userId);
      if (refreshed.refreshed && refreshed.token) {
        token = refreshed.token;
        res = await dispatchReset(token);
      }
    }

    if (res.ok && res.data && res.data.success && res.data.acknowledged) {
      clearPendingReset(userId);
      setResetAllBefore(res.data.resetAllBefore || resetAllBefore, userId);
      if (isSqliteBooted() && typeof res.data.serverSeq === 'number') {
        setUserServerSeq(userId, res.data.serverSeq);
      }
      return {
        success: true,
        acknowledged: true,
        verifiedActiveStudents: res.data.verifiedActiveStudents ?? 0,
      };
    } else {
      const err = res.data?.error || res.error || 'Server did not acknowledge reset';
      console.warn(`[Storage -> Cloud Reset] Server reset failed or not acknowledged:`, err);
      return {
        success: false,
        acknowledged: false,
        error: err,
      };
    }
  } catch (err: any) {
    console.warn(`[Storage -> Cloud Reset] Network exception during cloud reset:`, err);
    return {
      success: false,
      acknowledged: false,
      error: err.message || 'Network error during cloud reset',
    };
  }
}

export async function processPendingResets(targetUserId?: string): Promise<void> {
  const resets = targetUserId
    ? [getPendingReset(targetUserId)].filter(Boolean) as PendingResetRecord[]
    : getAllPendingResets();

  for (const record of resets) {
    if (!record || !record.userId || !record.resetAllBefore) continue;
    try {
      console.log(`[Storage -> Process Pending Resets] Retrying cloud reset for ${record.userId}...`);
      const res = await syncResetToCloud(record.userId, record.resetAllBefore);
      if (res.acknowledged) {
        console.log(`[Storage -> Process Pending Resets] Successfully cleared pending reset for ${record.userId}`);
      }
    } catch (e) {
      console.warn(`[Storage -> Process Pending Resets] Failed retry for ${record.userId}:`, e);
    }
  }
}

// Legacy Data Migration: Ensures all existing pre-auth records are assigned to the master account
export function ensureDataMigrated(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    // Self-heal leaked backups, bloated account syncedData blobs, and unbounded notification maps BEFORE writes
    purgeLeakedSessionBackups(false);
    stripEmbeddedSyncedDataFromAccounts();
    pruneNotificationStateMaps(150);

    const defaultUserId = 'acc_master_teacher';

    // Migrate students
    const rawStudents = getList<Student>(STORAGE_KEYS.STUDENTS, []);
    let studentsChanged = false;
    const migratedStudents = rawStudents.map((s) => {
      if (!s.userId) {
        studentsChanged = true;
        return { ...s, userId: defaultUserId };
      }
      return s;
    });
    if (studentsChanged) saveList(STORAGE_KEYS.STUDENTS, migratedStudents);

    // Migrate groups
    const rawGroups = getList<Group>(STORAGE_KEYS.GROUPS, []);
    let groupsChanged = false;
    const migratedGroups = rawGroups.map((g) => {
      if (!g.userId) {
        groupsChanged = true;
        return { ...g, userId: defaultUserId };
      }
      return g;
    });
    if (groupsChanged) saveList(STORAGE_KEYS.GROUPS, migratedGroups);

    // Migrate enrollments
    const rawEnrollments = getList<Enrollment>(STORAGE_KEYS.ENROLLMENTS, []);
    let enrollmentsChanged = false;
    const migratedEnrollments = rawEnrollments.map((e) => {
      if (!e.userId) {
        enrollmentsChanged = true;
        return { ...e, userId: defaultUserId };
      }
      return e;
    });
    if (enrollmentsChanged) saveList(STORAGE_KEYS.ENROLLMENTS, migratedEnrollments);

    // Migrate sessions
    const rawSessions = getList<Session>(STORAGE_KEYS.SESSIONS, []);
    let sessionsChanged = false;
    const migratedSessions = rawSessions.map((ses) => {
      if (!ses.userId) {
        sessionsChanged = true;
        return { ...ses, userId: defaultUserId };
      }
      return ses;
    });
    if (sessionsChanged) saveList(STORAGE_KEYS.SESSIONS, migratedSessions);

    // Migrate attendance
    const rawAttendance = getList<Attendance>(STORAGE_KEYS.ATTENDANCE, []);
    let attendanceChanged = false;
    const migratedAttendance = rawAttendance.map((a) => {
      if (!a.userId) {
        attendanceChanged = true;
        return { ...a, userId: defaultUserId };
      }
      return a;
    });
    if (attendanceChanged) saveList(STORAGE_KEYS.ATTENDANCE, migratedAttendance);

    // Migrate payments
    const rawPayments = getList<Payment>(STORAGE_KEYS.PAYMENTS, []);
    let paymentsChanged = false;
    const migratedPayments = rawPayments.map((p) => {
      if (!p.userId) {
        paymentsChanged = true;
        return { ...p, userId: defaultUserId };
      }
      return p;
    });
    if (paymentsChanged) saveList(STORAGE_KEYS.PAYMENTS, migratedPayments);

    // Migrate credit logs
    const rawLogs = getList<SessionCreditLog>(STORAGE_KEYS.CREDIT_LOGS, []);
    let logsChanged = false;
    const migratedLogs = rawLogs.map((l) => {
      if (!l.userId) {
        logsChanged = true;
        return { ...l, userId: defaultUserId };
      }
      return l;
    });
    if (logsChanged) saveList(STORAGE_KEYS.CREDIT_LOGS, migratedLogs);

    // Migrate homework tests
    const rawHwTests = getList<HomeworkTest>(STORAGE_KEYS.HOMEWORK_TESTS, []);
    let hwTestsChanged = false;
    const migratedHwTests = rawHwTests.map((t) => {
      if (!t.userId) {
        hwTestsChanged = true;
        return { ...t, userId: defaultUserId };
      }
      return t;
    });
    if (hwTestsChanged) saveList(STORAGE_KEYS.HOMEWORK_TESTS, migratedHwTests);

    // Migrate homework assignments
    const rawHwAssignments = getList<HomeworkAssignment>(STORAGE_KEYS.HOMEWORK_ASSIGNMENTS, []);
    let hwAssignmentsChanged = false;
    const migratedHwAssignments = rawHwAssignments.map((a) => {
      if (!a.userId) {
        hwAssignmentsChanged = true;
        return { ...a, userId: defaultUserId };
      }
      return a;
    });
    if (hwAssignmentsChanged) saveList(STORAGE_KEYS.HOMEWORK_ASSIGNMENTS, migratedHwAssignments);

    // Migrate behavior logs
    const rawBehaviorLogs = getList<StudentBehaviorLog>(STORAGE_KEYS.BEHAVIOR_LOGS, []);
    let behaviorLogsChanged = false;
    const migratedBehaviorLogs = rawBehaviorLogs.map((b) => {
      if (!b.userId) {
        behaviorLogsChanged = true;
        return { ...b, userId: defaultUserId };
      }
      return b;
    });
    if (behaviorLogsChanged) saveList(STORAGE_KEYS.BEHAVIOR_LOGS, migratedBehaviorLogs);

    // Safe, non-destructive, idempotent cleanup of duplicated session records
    cleanupDuplicateSessions();
  } catch (err) {
    console.error('Migration error:', err);
  }
}

/**
 * Safe, idempotent cleanup of duplicated session records.
 * Complies with strict data protection safeguards:
 * 1. Creates full recoverable backup in localStorage before any modification.
 * 2. Deterministically identifies true duplicates by scheduling context (userId, date, entity, startTime in minutes).
 * 3. Never deletes distinct legitimate appointments at different times or different entities.
 * 4. Preserves the canonical session (prioritizing records with attendance, completed status, notes, custom intake).
 * 5. Re-points any attendance records, credit logs, and behavior logs referencing duplicate IDs to the canonical ID.
 * 6. Discards only redundant empty/scheduled placeholder duplicates.
 */
export function cleanupDuplicateSessions(): {
  cleanedCount: number;
  preservedCount: number;
  backedUp: boolean;
} {
  if (!isSqliteBooted() && typeof localStorage === 'undefined') {
    return { cleanedCount: 0, preservedCount: 0, backedUp: false };
  }
  try {
    const sessions = getList<Session>(STORAGE_KEYS.SESSIONS, []);
    if (!Array.isArray(sessions) || sessions.length <= 1) {
      return { cleanedCount: 0, preservedCount: sessions?.length || 0, backedUp: false };
    }

    // Load references to check attendance & logs BEFORE creating any backup
    const rawAttendance = getList<Attendance>(STORAGE_KEYS.ATTENDANCE, []);
    const rawCreditLogs = getList<SessionCreditLog>(STORAGE_KEYS.CREDIT_LOGS, []);
    const rawBehaviorLogs = getList<StudentBehaviorLog>(STORAGE_KEYS.BEHAVIOR_LOGS, []);

    // Group sessions by occurrence identity
    const occurrenceMap = new Map<string, Session[]>();
    for (const ses of sessions) {
      if (!ses || !ses.date) continue;
      const sMins = parseTimeToMinutes(ses.startTime || '16:00');
      const uId = ses.userId || 'acc_master_teacher';
      const entityKey = (ses.studentId || !ses.groupId)
        ? `priv_${ses.studentId || 'unknown'}`
        : `grp_${ses.groupId || ses.title || 'academic'}`;
      const occKey = `${uId}|${ses.date}|${entityKey}|${sMins}`;

      const list = occurrenceMap.get(occKey) || [];
      list.push(ses);
      occurrenceMap.set(occKey, list);
    }

    let cleanedCount = 0;
    const finalCleanSessions: Session[] = [];
    const sessionIdRemap = new Map<string, string>(); // duplicateId -> canonicalId

    occurrenceMap.forEach((groupSessions) => {
      if (groupSessions.length === 1) {
        finalCleanSessions.push(groupSessions[0]);
        return;
      }

      const sessionData = groupSessions.map((s) => {
        const attCount = rawAttendance.filter((a) => a.sessionId === s.id).length;
        const creditCount = rawCreditLogs.filter((c) => c.sessionId === s.id).length;
        const behaviorCount = rawBehaviorLogs.filter((b) => b.sessionId === s.id).length;
        const isCompleted = s.status === 'completed';
        const isCancelled = s.status === 'cancelled';
        const hasNotes = Boolean(s.notes && s.notes.trim().length > 0);
        const hasCustomUnits = (s.sessionUnits !== undefined || s.hours !== undefined);
        const hasData = attCount > 0 || creditCount > 0 || behaviorCount > 0 || isCompleted || isCancelled || hasNotes || hasCustomUnits;
        return {
          session: s,
          attCount,
          creditCount,
          behaviorCount,
          hasData,
          isCompleted,
        };
      });

      const legitimateSessions = sessionData.filter((item) => item.hasData);
      const emptyPlaceholders = sessionData.filter((item) => !item.hasData);

      if (legitimateSessions.length > 0) {
        legitimateSessions.forEach((item) => {
          finalCleanSessions.push(item.session);
        });

        const canonicalId = legitimateSessions[0].session.id;
        emptyPlaceholders.forEach((placeholder) => {
          sessionIdRemap.set(placeholder.session.id, canonicalId);
          cleanedCount++;
        });
      } else {
        finalCleanSessions.push(emptyPlaceholders[0].session);
        const canonicalId = emptyPlaceholders[0].session.id;
        for (let i = 1; i < emptyPlaceholders.length; i++) {
          sessionIdRemap.set(emptyPlaceholders[i].session.id, canonicalId);
          cleanedCount++;
        }
      }
    });

    if (cleanedCount > 0) {
      let backedUp = false;
      if (!isSqliteBooted() && typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem('tm_v2_sessions_pre_cleanup_backup', JSON.stringify(sessions));
          backedUp = true;
        } catch (e) {
          console.warn('[Session Cleanup] Non-fatal backup warning:', e);
        }
      }

      console.log(`[Session Cleanup] Removed ${cleanedCount} duplicate sessions. Preserved ${finalCleanSessions.length} canonical sessions.`);
      saveList(STORAGE_KEYS.SESSIONS, finalCleanSessions);

      if (sessionIdRemap.size > 0) {
        let attUpdated = false;
        const updatedAttendance = rawAttendance.map((a) => {
          if (sessionIdRemap.has(a.sessionId)) {
            attUpdated = true;
            return { ...a, sessionId: sessionIdRemap.get(a.sessionId)! };
          }
          return a;
        });
        if (attUpdated) {
          saveList(STORAGE_KEYS.ATTENDANCE, updatedAttendance);
        }

        let logsUpdated = false;
        const updatedCreditLogs = rawCreditLogs.map((l) => {
          if (l.sessionId && sessionIdRemap.has(l.sessionId)) {
            logsUpdated = true;
            return { ...l, sessionId: sessionIdRemap.get(l.sessionId)! };
          }
          return l;
        });
        if (logsUpdated) {
          saveList(STORAGE_KEYS.CREDIT_LOGS, updatedCreditLogs);
        }

        let behaviorUpdated = false;
        const updatedBehaviorLogs = rawBehaviorLogs.map((b) => {
          if (b.sessionId && sessionIdRemap.has(b.sessionId)) {
            behaviorUpdated = true;
            return { ...b, sessionId: sessionIdRemap.get(b.sessionId)! };
          }
          return b;
        });
        if (behaviorUpdated) {
          saveList(STORAGE_KEYS.BEHAVIOR_LOGS, updatedBehaviorLogs);
        }
      }
      return { cleanedCount, preservedCount: finalCleanSessions.length, backedUp };
    }

    return { cleanedCount: 0, preservedCount: finalCleanSessions.length, backedUp: false };
  } catch (err) {
    console.error('[Session Cleanup] Error occurred during safe cleanup:', err);
    return { cleanedCount: 0, preservedCount: 0, backedUp: false };
  }
}

// Run migration safely on module load
ensureDataMigrated();

const pendingAccountSyncUsers = new Set<string>();
let pendingAccountSyncTimer: ReturnType<typeof setTimeout> | null = null;

function flushPendingAccountSyncs(): void {
  if (pendingAccountSyncTimer !== null) {
    clearTimeout(pendingAccountSyncTimer);
    pendingAccountSyncTimer = null;
  }
  if (pendingAccountSyncUsers.size === 0) return;
  const usersToFlush = Array.from(pendingAccountSyncUsers);
  pendingAccountSyncUsers.clear();
  for (const uid of usersToFlush) {
    try {
      autoSyncUserAccount(uid);
    } catch (err) {
      console.warn('Deferred account backup sync warning:', err);
    }
  }
}

let backgroundCloudSyncTimer: ReturnType<typeof setTimeout> | null = null;
let backgroundCloudSyncUserId: string | null = null;

function scheduleBackgroundCloudSync(userId?: string, delayMs = 900): void {
  const uid = userId || getActiveUserId();
  if (typeof localStorage === 'undefined' && !isSqliteBooted()) return;
  const q = getSyncQueueState(uid);
  if (q.authExpired) return;
  const token = getAuthTokenForUser(uid);
  if (!token) return;
  backgroundCloudSyncUserId = uid;
  if (backgroundCloudSyncTimer !== null) {
    clearTimeout(backgroundCloudSyncTimer);
  }
  backgroundCloudSyncTimer = setTimeout(() => {
    backgroundCloudSyncTimer = null;
    const target = backgroundCloudSyncUserId || uid;
    performFullSync(target, false).catch(() => {});
  }, delayMs);

  // Also ensure native Android WorkManager picks up pending outbox work even if user switches apps or swipes away
  if (Capacitor.isNativePlatform()) {
    try {
      AutoSyncScheduler.triggerImmediateSync({
        userId: uid,
        serverUrl: getServerApiBaseUrl(),
      }).catch(() => {});
    } catch {}
  }
}

let suppressMutationDirtyDepth = 0;

function recordMutationAndScheduleSync(userId?: string, reason?: string): void {
  if (suppressMutationDirtyDepth > 0) return;
  const uid = userId || getActiveUserId();
  markLocalMutationDirty(uid, reason);
  scheduleAutoSyncUserAccount(uid);
  scheduleBackgroundCloudSync(uid);
  notifySyncListeners();
}

function scheduleAutoSyncUserAccount(userId?: string): void {
  const targetUserId = userId || getActiveUserId();
  pendingAccountSyncUsers.add(targetUserId);
  if (pendingAccountSyncTimer !== null) {
    clearTimeout(pendingAccountSyncTimer);
  }
  pendingAccountSyncTimer = setTimeout(() => {
    pendingAccountSyncTimer = null;
    const win = typeof window !== 'undefined' ? (window as any) : null;
    if (win && typeof win.requestIdleCallback === 'function') {
      win.requestIdleCallback(
        () => {
          flushPendingAccountSyncs();
        },
        { timeout: 400 }
      );
    } else {
      flushPendingAccountSyncs();
    }
  }, 180);
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flushPendingAccountSyncs();
    }
  });
  window.addEventListener('pagehide', flushPendingAccountSyncs);
}

/**
 * دالة مزامنة بيانات المستخدم مع حسابه تلقائياً
 * تحافظ على حزمة النسخ الاحتياطي وتقوم بعكسها غير متزامن دون تضخيم localStorage أو tm_v2_accounts
 */
export function autoSyncUserAccount(userId?: string): UserAccountDataPackage {
  const targetUserId = userId || getActiveUserId();
  pendingAccountSyncUsers.delete(targetUserId);
  if (pendingAccountSyncUsers.size === 0 && pendingAccountSyncTimer !== null) {
    clearTimeout(pendingAccountSyncTimer);
    pendingAccountSyncTimer = null;
  }

  const cachedSync = lastSyncedAccountSnapshot.get(targetUserId);
  if (cachedSync && cachedSync.rev === syncDirtyCounter) {
    try {
      if (readKv(`tm_v2_last_sync_${targetUserId}`) === cachedSync.pkg.lastSyncTime) {
        return cachedSync.pkg;
      }
    } catch {}
  }

  const allStudents = getListReadOnly<Student>(STORAGE_KEYS.STUDENTS, []);
  const allGroups = getListReadOnly<Group>(STORAGE_KEYS.GROUPS, []);
  const allEnrollments = getListReadOnly<Enrollment>(STORAGE_KEYS.ENROLLMENTS, []);
  const allSessions = getListReadOnly<Session>(STORAGE_KEYS.SESSIONS, []);
  const allAttendance = getListReadOnly<Attendance>(STORAGE_KEYS.ATTENDANCE, []);
  const allPayments = getListReadOnly<Payment>(STORAGE_KEYS.PAYMENTS, []);
  const allCreditLogs = getListReadOnly<SessionCreditLog>(STORAGE_KEYS.CREDIT_LOGS, []);
  const allBehaviorLogs = getListReadOnly<StudentBehaviorLog>(STORAGE_KEYS.BEHAVIOR_LOGS, []);
  const allHomeworkTests = getListReadOnly<HomeworkTest>(STORAGE_KEYS.HOMEWORK_TESTS, []);
  const allHomeworkAssignments = getListReadOnly<HomeworkAssignment>(STORAGE_KEYS.HOMEWORK_ASSIGNMENTS, []);
  const allHomeworkQuestionResults = getListReadOnly<HomeworkQuestionResult>(STORAGE_KEYS.HOMEWORK_QUESTION_RESULTS, []);

  const userStudents = allStudents.filter((s) => (s.userId ? s.userId === targetUserId : targetUserId === 'acc_master_teacher'));
  const userGroups = allGroups.filter((g) => (g.userId ? g.userId === targetUserId : targetUserId === 'acc_master_teacher'));
  const userEnrollments = allEnrollments.filter((e) => (e.userId ? e.userId === targetUserId : targetUserId === 'acc_master_teacher'));
  const userSessions = allSessions.filter((s) => (s.userId ? s.userId === targetUserId : targetUserId === 'acc_master_teacher'));
  const userAttendance = allAttendance.filter((a) => (a.userId ? a.userId === targetUserId : targetUserId === 'acc_master_teacher'));
  const userPayments = allPayments.filter((p) => (p.userId ? p.userId === targetUserId : targetUserId === 'acc_master_teacher'));
  const userCreditLogs = allCreditLogs.filter((l) => (l.userId ? l.userId === targetUserId : targetUserId === 'acc_master_teacher'));
  const userBehaviorLogs = allBehaviorLogs.filter((b) => (b.userId ? b.userId === targetUserId : targetUserId === 'acc_master_teacher'));
  const userHomeworkTests = allHomeworkTests.filter((t) => (t.userId ? t.userId === targetUserId : targetUserId === 'acc_master_teacher'));
  const userHomeworkAssignments = allHomeworkAssignments.filter((a) => (a.userId ? a.userId === targetUserId : targetUserId === 'acc_master_teacher'));

  const userAssignmentIds = new Set(userHomeworkAssignments.map((a) => a.id));
  const userHomeworkQuestionResults = allHomeworkQuestionResults.filter((r) => userAssignmentIds.has(r.assignmentId));

  let userProfile: TeacherProfile = DEFAULT_TEACHER_PROFILE;
  try {
    const rawProfile = readKv(`${STORAGE_KEYS.TEACHER_PROFILE}_${targetUserId}`);
    if (rawProfile) userProfile = JSON.parse(rawProfile);
  } catch {}

  const nowIso = new Date().toISOString();
  const userTombstones = getDeletionTombstones(targetUserId);
  const resetAllBefore = getResetAllBefore(targetUserId);

  const dataPackage: UserAccountDataPackage = {
    lastSyncTime: nowIso,
    version: '2.0',
    userId: targetUserId,
    students: userStudents,
    groups: userGroups,
    enrollments: userEnrollments,
    sessions: userSessions,
    attendance: userAttendance,
    payments: userPayments,
    creditLogs: userCreditLogs,
    behaviorLogs: userBehaviorLogs,
    homeworkTests: userHomeworkTests,
    homeworkAssignments: userHomeworkAssignments,
    homeworkQuestionResults: userHomeworkQuestionResults,
    teacherProfile: userProfile,
    tombstones: userTombstones,
    resetAllBefore,
    stats: {
      totalStudents: userStudents.length,
      totalGroups: userGroups.length,
      totalSessions: userSessions.length,
      totalPayments: userPayments.length,
      totalHomeworkAssignments: userHomeworkAssignments.length,
    },
  };

  // When SQLite is not booted (legacy/pre-boot path), maintain IndexedDB & bounded localStorage backup
  if (!isSqliteBooted()) {
    idbMirrorUserPackage(targetUserId, dataPackage).catch(() => {});
    if (typeof localStorage !== 'undefined') {
      const backupKey = `tm_v2_user_backup_${targetUserId}`;
      const serializedPkg = JSON.stringify(dataPackage);
      try {
        localStorage.setItem(backupKey, serializedPkg);
        localStorage.setItem(`tm_v2_last_sync_${targetUserId}`, nowIso);
      } catch (err) {
        if (isQuotaExceededError(err)) {
          reclaimLocalStorageQuota(backupKey, false);
          try {
            localStorage.setItem(backupKey, serializedPkg);
            localStorage.setItem(`tm_v2_last_sync_${targetUserId}`, nowIso);
          } catch {}
        }
      }
    }
  } else {
    writeKv(`tm_v2_last_sync_${targetUserId}`, nowIso, targetUserId);
  }

  // Keep UserAccount metadata & CURRENT_SESSION strictly lightweight (NEVER embed multi-MB syncedData!)
  try {
    const accounts = getList<UserAccount>(STORAGE_KEYS.ACCOUNTS, []);
    const idx = accounts.findIndex((a) => a.id === targetUserId);
    if (idx >= 0) {
      const { syncedData: _prevSyncedData, ...lightweightAccount } = accounts[idx];
      accounts[idx] = {
        ...lightweightAccount,
        lastSyncAt: nowIso,
      };
      saveList(STORAGE_KEYS.ACCOUNTS, accounts);

      if (getActiveUserId() === targetUserId) {
        writeKv(STORAGE_KEYS.CURRENT_SESSION, JSON.stringify(accounts[idx]), targetUserId);
      }
    }
  } catch (err) {
    console.error('Account sync metadata error:', err);
  }

  lastSyncedAccountSnapshot.set(targetUserId, { rev: syncDirtyCounter, pkg: dataPackage });
  return dataPackage;
}

// ==========================================
// Auto-Sync Scheduling & Realtime Engine
// ==========================================

function sha256HexSync(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const bitLen = bytes.length * 8;
  const padLen = ((bytes.length + 9 + 63) >> 6) << 6;
  const padded = new Uint8Array(padLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padLen - 4, bitLen >>> 0, false);
  view.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000) >>> 0, false);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < padLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }
  return Array.from(H).map((x) => x.toString(16).padStart(8, '0')).join('');
}

function createOfflinePasswordVerifier(password: string): string {
  const arr = new Uint8Array(12);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(arr);
  } else {
    for (let i = 0; i < arr.length; i++) arr[i] = Math.floor(Math.random() * 256);
  }
  const salt = Array.from(arr).map((b) => b.toString(16).padStart(2, '0')).join('');
  return `sha256:${salt}:${sha256HexSync(`${salt}:${password}`)}`;
}

function verifyOfflinePasswordVerifier(user: UserAccount, candidatePassword: string): boolean {
  if (user.offlinePasswordHash && user.offlinePasswordHash.startsWith('sha256:')) {
    const parts = user.offlinePasswordHash.split(':');
    if (parts.length === 3) {
      const [, salt, expected] = parts;
      return sha256HexSync(`${salt}:${candidatePassword}`) === expected;
    }
  }
  if (user.password !== undefined) {
    return user.password === candidatePassword;
  }
  return false;
}

function sanitizeStoredAccount(user: UserAccount): UserAccount {
  const { password: legacyPlain, ...rest } = user;
  if (legacyPlain && !rest.offlinePasswordHash) {
    rest.offlinePasswordHash = createOfflinePasswordVerifier(legacyPlain);
  }
  return rest;
}

export function getAuthTokenForUser(userId: string): string {
  try {
    const rawTok = readKv(`tm_v2_auth_token_${userId}`);
    if (rawTok && rawTok.trim()) return rawTok.trim();
  } catch {}
  try {
    const accounts = db.getAccounts();
    const acc = accounts.find((a) => a.id === userId);
    if (acc && acc.authToken && acc.authToken.trim()) return acc.authToken.trim();
  } catch {}
  try {
    const current = db.getCurrentSession();
    if (current && current.id === userId && current.authToken && current.authToken.trim()) {
      return current.authToken.trim();
    }
  } catch {}
  return '';
}

export function getRefreshTokenForUser(userId: string): string {
  try {
    const rawRt = readKv(`tm_v2_refresh_token_${userId}`);
    if (rawRt && rawRt.trim()) return rawRt.trim();
  } catch {}
  try {
    const accounts = db.getAccounts();
    const acc = accounts.find((a) => a.id === userId);
    if (acc && acc.refreshToken && acc.refreshToken.trim()) return acc.refreshToken.trim();
  } catch {}
  try {
    const current = db.getCurrentSession();
    if (current && current.id === userId && current.refreshToken && current.refreshToken.trim()) {
      return current.refreshToken.trim();
    }
  } catch {}
  return '';
}

export function setRefreshTokenForUser(userId: string, refreshToken?: string): void {
  if (!userId || !refreshToken || !refreshToken.trim()) return;
  try {
    writeKv(`tm_v2_refresh_token_${userId}`, refreshToken.trim(), userId);
  } catch {}
}

export interface AutoSyncSchedulerPlugin {
  scheduleSync(options: { frequency: string; userId: string; serverUrl?: string }): Promise<{ success: boolean; message?: string }>;
  triggerImmediateSync(options: { userId: string; serverUrl?: string }): Promise<{ success: boolean }>;
  getSyncStatus(options: { userId: string }): Promise<{ frequency?: string; lastSyncTime?: string; lastSyncStatus?: string; lastSyncMessage?: string }>;
}

export const AutoSyncScheduler = registerPlugin<AutoSyncSchedulerPlugin>('AutoSyncScheduler');

export function calculateNextSyncTime(frequency: AutoSyncFrequency, fromDate = new Date()): string | null {
  if (frequency === 'off') return null;
  const t = fromDate.getTime();
  let deltaMs = 0;
  switch (frequency) {
    case 'hourly':
      deltaMs = 60 * 60 * 1000; // 1 hour
      break;
    case 'daily':
      deltaMs = 24 * 60 * 60 * 1000; // 24 hours
      break;
    case 'weekly':
      deltaMs = 7 * 24 * 60 * 60 * 1000; // 7 days
      break;
    case 'monthly':
      deltaMs = 30 * 24 * 60 * 60 * 1000; // 30 days
      break;
    default:
      return null;
  }
  return new Date(t + deltaMs).toISOString();
}

export function getAutoSyncConfig(userId?: string): AutoSyncConfig {
  const targetUserId = userId || getActiveUserId();
  const q = getSyncQueueState(targetUserId);
  const sqliteSummary = isSqliteBooted() ? getOutboxSummaryForUser(targetUserId, q) : null;
  const pendingCount = sqliteSummary ? sqliteSummary.pendingCount : (q.localMutationSeq > q.lastSyncedMutationSeq ? 1 : 0);
  const failedCount = sqliteSummary ? sqliteSummary.failedCount : 0;
  const pending = pendingCount + failedCount > 0 || q.localMutationSeq > q.lastSyncedMutationSeq;
  const lastServerSeq = sqliteSummary ? sqliteSummary.lastServerSeq : 0;

  try {
    const raw = readKv(`${STORAGE_KEYS.AUTO_SYNC_CONFIG}_${targetUserId}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.frequency) {
        let effectiveStatus: AutoSyncStatus = parsed.status || 'idle';
        if (q.authExpired && effectiveStatus !== 'syncing') {
          effectiveStatus = 'auth_expired';
        } else if (pending && (effectiveStatus === 'idle' || effectiveStatus === 'success')) {
          effectiveStatus = 'saved_locally';
        }
        return {
          frequency: parsed.frequency,
          lastSyncTime: parsed.lastSyncTime || db.getLastSyncTime(targetUserId),
          nextSyncTime: parsed.nextSyncTime || (parsed.frequency !== 'off' ? calculateNextSyncTime(parsed.frequency) : null),
          status: effectiveStatus,
          statusMessage:
            effectiveStatus === 'saved_locally'
              ? 'محفوظ محلياً بأمان — بانتظار المزامنة السحابية'
              : parsed.statusMessage || 'جاهز للمزامنة المجدولة',
          autoRetryOnReconnect: parsed.autoRetryOnReconnect ?? true,
          hasPendingChanges: pending,
          lastErrorCode: parsed.lastErrorCode,
          pendingCount,
          failedCount,
          lastServerSeq,
        };
      }
    }
  } catch {}

  const defaultStatus: AutoSyncStatus = q.authExpired
    ? 'auth_expired'
    : pending
    ? 'saved_locally'
    : 'idle';

  const defaultConfig: AutoSyncConfig = {
    frequency: 'daily',
    lastSyncTime: db.getLastSyncTime(targetUserId),
    nextSyncTime: calculateNextSyncTime('daily'),
    status: defaultStatus,
    statusMessage: pending
      ? 'محفوظ محلياً بأمان — بانتظار المزامنة السحابية'
      : 'المزامنة اليومية مجدولة ونشطة',
    autoRetryOnReconnect: true,
    hasPendingChanges: pending,
    pendingCount,
    failedCount,
    lastServerSeq,
  };

  try {
    writeKv(`${STORAGE_KEYS.AUTO_SYNC_CONFIG}_${targetUserId}`, JSON.stringify(defaultConfig), targetUserId);
  } catch {}

  return defaultConfig;
}

export function saveAutoSyncConfig(configPatch: Partial<AutoSyncConfig>, userId?: string): AutoSyncConfig {
  const targetUserId = userId || getActiveUserId();
  const current = getAutoSyncConfig(targetUserId);

  let newNextSync = configPatch.nextSyncTime !== undefined ? configPatch.nextSyncTime : current.nextSyncTime;
  if (configPatch.frequency !== undefined && configPatch.frequency !== current.frequency) {
    newNextSync = calculateNextSyncTime(configPatch.frequency);
  }

  const updated: AutoSyncConfig = {
    ...current,
    ...configPatch,
    nextSyncTime: newNextSync,
  };

  try {
    writeKv(`${STORAGE_KEYS.AUTO_SYNC_CONFIG}_${targetUserId}`, JSON.stringify(updated), targetUserId);
  } catch (err) {
    console.error('Error saving auto sync config:', err);
  }

  // Schedule or cancel native Android WorkManager task with real backend API URL
  if (Capacitor.isNativePlatform()) {
    try {
      AutoSyncScheduler.scheduleSync({
        frequency: updated.frequency,
        userId: targetUserId,
        serverUrl: getServerApiBaseUrl(),
      }).catch((nativeErr) => {
        console.warn('Native Android WorkManager scheduler dispatch error:', nativeErr);
      });
    } catch (e) {
      console.warn('Capacitor native scheduling call failed:', e);
    }
  }

  notifySyncListeners();
  return updated;
}

type SyncListener = () => void;
const syncListeners: Set<SyncListener> = new Set();

export function subscribeToSyncUpdates(listener: SyncListener): () => void {
  syncListeners.add(listener);
  return () => {
    syncListeners.delete(listener);
  };
}

export function notifySyncListeners(): void {
  syncListeners.forEach((fn) => {
    try {
      fn();
    } catch (e) {
      console.error('Sync listener error:', e);
    }
  });
}

function isValidIncomingCloudPackage(pkg: unknown): pkg is UserAccountDataPackage {
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) return false;
  const p = pkg as Record<string, unknown>;
  // Reject empty objects ({}) or corrupted payloads missing core array collections
  return (
    Array.isArray(p.students) &&
    Array.isArray(p.groups) &&
    Array.isArray(p.enrollments) &&
    Array.isArray(p.sessions) &&
    Array.isArray(p.attendance) &&
    Array.isArray(p.payments)
  );
}

const inFlightSyncMap = new Map<
  string,
  Promise<{
    success: boolean;
    message: string;
    dataPackage: UserAccountDataPackage;
    isOffline?: boolean;
    isAuthExpired?: boolean;
    error?: string;
  }>
>();

async function trySilentTokenRefresh(userId: string): Promise<{ refreshed: boolean; token?: string; error?: string }> {
  try {
    const refreshToken = getRefreshTokenForUser(userId);
    if (!refreshToken) {
      return { refreshed: false, error: 'Missing refresh token; re-authentication required' };
    }

    const refreshUrl = getFullApiUrl('/api/auth/refresh');
    const refreshRes = await universalApiFetch(refreshUrl, {
      method: 'POST',
      body: { refreshToken },
      timeoutMs: 15000,
    });

    if (
      refreshRes.ok &&
      refreshRes.data?.success &&
      typeof refreshRes.data?.token === 'string' &&
      refreshRes.data.token.trim()
    ) {
      const freshToken = refreshRes.data.token.trim();
      const nextRefreshToken =
        typeof refreshRes.data?.refreshToken === 'string' && refreshRes.data.refreshToken.trim()
          ? refreshRes.data.refreshToken.trim()
          : refreshToken;

      try {
        writeKv(`tm_v2_auth_token_${userId}`, freshToken, userId);
        setRefreshTokenForUser(userId, nextRefreshToken);
      } catch {}

      try {
        const accounts = getList<UserAccount>(STORAGE_KEYS.ACCOUNTS, []);
        const updatedAccounts = accounts.map((a) =>
          a.id === userId
            ? sanitizeStoredAccount({
                ...a,
                authToken: freshToken,
                refreshToken: nextRefreshToken,
                lastLoginAt: new Date().toISOString(),
              })
            : sanitizeStoredAccount(a)
        );
        if (updatedAccounts.length > 0) {
          saveList(STORAGE_KEYS.ACCOUNTS, updatedAccounts);
        }
        const session = db.getCurrentSession();
        if (session && session.id === userId) {
          const cleanSession = sanitizeStoredAccount({
            ...session,
            authToken: freshToken,
            refreshToken: nextRefreshToken,
          });
          const { syncedData: _drop, ...lightSession } = cleanSession;
          writeKv(STORAGE_KEYS.CURRENT_SESSION, JSON.stringify(lightSession), userId);
        }
        await syncNativeCredentialsHelper({
          userId,
          authToken: freshToken,
          refreshToken: nextRefreshToken,
          authExpired: false,
        });
      } catch {}

      return { refreshed: true, token: freshToken };
    }

    return { refreshed: false, error: refreshRes.data?.error || refreshRes.error || `HTTP ${refreshRes.status}` };
  } catch (err: any) {
    return { refreshed: false, error: err?.message || 'Silent token refresh failed' };
  }
}

async function applyIncrementalDeltasLocally(userId: string, deltaRecords: SyncDeltaRecord[]): Promise<void> {
  if (!Array.isArray(deltaRecords) || deltaRecords.length === 0 || !isSqliteBooted()) {
    return;
  }
  const { commands, affectedEntityTypes } = buildDeltaReconcileCommands(userId, deltaRecords);
  if (commands.length === 0) return;

  await commitSqliteBatch(commands);
  const freshSnap = await loadSqliteFullSnapshot();
  suppressMutationDirtyDepth++;
  try {
    hydrateFromSqliteSnapshot(freshSnap);
  } finally {
    suppressMutationDirtyDepth = Math.max(0, suppressMutationDirtyDepth - 1);
  }

  if (affectedEntityTypes.size > 0) {
    try {
      notificationDomainHooks?.onScheduleChanged?.(userId);
    } catch {}
  }
}

/**
 * تنفيذ المزامنة الكاملة (التعديلات التدريجية من SQLite Outbox + سحب الفروقات + التوافق الرجعي)
 */
export async function performFullSync(
  userId?: string,
  isManual = false
): Promise<{
  success: boolean;
  message: string;
  dataPackage: UserAccountDataPackage;
  isOffline?: boolean;
  isAuthExpired?: boolean;
  httpStatus?: number;
  error?: string;
}> {
  const targetUserId = userId || getActiveUserId();

  // Per-user in-flight mutex: coalesce duplicate concurrent sync triggers cleanly
  const existingFlight = inFlightSyncMap.get(targetUserId);
  if (existingFlight) {
    return existingFlight;
  }

  const runSync = async () => {
    await flushPendingSqliteWrites();

    const config = getAutoSyncConfig(targetUserId);
    const startQueue = getSyncQueueState(targetUserId);
    const startSeq = startQueue.localMutationSeq;
    const nowIso = new Date().toISOString();

    saveSyncQueueState({
      ...startQueue,
      inFlightStartedAt: nowIso,
      lastAttemptAt: nowIso,
    });
    logPersistenceDiag('sync_start', `manual=${isManual} seq=${startSeq}`, targetUserId);

    saveAutoSyncConfig(
      {
        status: 'syncing',
        statusMessage: isManual ? 'جاري تنفيذ المزامنة اليدوية الآن...' : 'جاري تنفيذ المزامنة التلقائية المجدولة...',
        lastErrorCode: undefined,
      },
      targetUserId
    );

    const localPackage = autoSyncUserAccount(targetUserId);
    const netStatus = await checkOverallConnectivity(true);

    if (!netStatus.deviceConnected) {
      const latestQ = getSyncQueueState(targetUserId);
      saveSyncQueueState({
        ...latestQ,
        inFlightStartedAt: null,
        lastError: 'Device offline',
      });
      const outboxSummary = isSqliteBooted() ? getOutboxSummaryForUser(targetUserId, latestQ) : null;
      const stillPending = (outboxSummary?.totalUnsyncedCount || 0) > 0 || latestQ.localMutationSeq > latestQ.lastSyncedMutationSeq;
      saveAutoSyncConfig(
        {
          status: 'offline_deferred',
          statusMessage: 'محفوظ محلياً بأمان - لا يوجد اتصال إنترنت في الجهاز (ستتم المزامنة السحابية فور عودة الاتصال)',
          lastSyncTime: localPackage.lastSyncTime,
          autoRetryOnReconnect: true,
          hasPendingChanges: stillPending,
          pendingCount: outboxSummary?.pendingCount ?? (stillPending ? 1 : 0),
          failedCount: outboxSummary?.failedCount ?? 0,
        },
        targetUserId
      );
      return {
        success: true,
        message: 'تم حفظ وتأمين كافة البيانات محلياً. ستتم المزامنة السحابية فور عودة الاتصال بالإنترنت.',
        dataPackage: localPackage,
        isOffline: true,
      };
    }

    try {
      let token = getAuthTokenForUser(targetUserId);
      if (!token) {
        const refreshAttempt = await trySilentTokenRefresh(targetUserId);
        if (refreshAttempt.refreshed && refreshAttempt.token) {
          token = refreshAttempt.token;
        }
      }

      const handle401Expired = async (errorText: string) => {
        const latestQ = getSyncQueueState(targetUserId);
        saveSyncQueueState({
          ...latestQ,
          authExpired: true,
          lastHttpStatus: 401,
          lastError: errorText,
          inFlightStartedAt: null,
        });
        await syncNativeCredentialsHelper({ userId: targetUserId, authExpired: true }).catch(() => {});
        const summary = isSqliteBooted() ? getOutboxSummaryForUser(targetUserId, latestQ) : null;
        logPersistenceDiag('sync_auth_expired', 'HTTP 401 during cloud sync', targetUserId);
        saveAutoSyncConfig(
          {
            status: 'auth_expired',
            statusMessage: 'انتهت جلسة الدخول السحابية (401) — بياناتك محفوظة محلياً وبانتظار تجديد تسجيل الدخول للمزامنة',
            lastSyncTime: localPackage.lastSyncTime,
            autoRetryOnReconnect: false,
            hasPendingChanges: (summary?.totalUnsyncedCount || 0) > 0 || latestQ.localMutationSeq > latestQ.lastSyncedMutationSeq,
            pendingCount: summary?.pendingCount ?? 0,
            failedCount: summary?.failedCount ?? 0,
            lastErrorCode: 'HTTP_401',
          },
          targetUserId
        );
        return {
          success: false,
          isAuthExpired: true,
          httpStatus: 401,
          error: errorText,
          message: 'انتهت جلسة الدخول السحابية (401) — البيانات محفوظة محلياً. يرجى تسجيل الدخول لتجديد المزامنة.',
          dataPackage: localPackage,
        };
      };

      let usedLegacyMerge = false;
      let latestServerSeq = isSqliteBooted() ? getUserServerSeq(targetUserId) : 0;
      let lastResStatus = 200;

      // Primary path when SQLite Outbox is active: incremental transactional batches via /api/sync/ops + /api/sync/delta
      if (isSqliteBooted()) {
        const opsUrl = getFullApiUrl('/api/sync/ops');
        const allPendingOps = getMemoryOutboxOps(targetUserId).slice().sort((a, b) => a.localSeq - b.localSeq);
        const BATCH_SIZE = 50;

        for (let i = 0; i < allPendingOps.length; i += BATCH_SIZE) {
          const batch = allPendingOps.slice(i, i + BATCH_SIZE);
          const batchOpIds = batch.map((o) => o.opId);

          updateMemoryOutboxStatus(targetUserId, batchOpIds, 'syncing');

          const wireOps = batch.map((o) => {
            let parsedPayload: any = {};
            try {
              parsedPayload = JSON.parse(o.payloadJson || '{}');
            } catch {}
            return {
              opId: o.opId,
              entityType: o.entityType,
              entityId: o.entityId,
              opType: o.opType,
              payload: parsedPayload,
              clientTs: o.clientTs,
              localSeq: o.localSeq,
            };
          });

          const dispatchOps = (authTok: string) =>
            universalApiFetch(opsUrl, {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${authTok}`,
                'x-auth-token': authTok,
              },
              body: {
                sinceSeq: latestServerSeq,
                ops: wireOps,
              },
              timeoutMs: 30000,
            });

          let res = await dispatchOps(token);
          if (res.status === 401) {
            const refreshAttempt = await trySilentTokenRefresh(targetUserId);
            if (refreshAttempt.refreshed && refreshAttempt.token) {
              token = refreshAttempt.token;
              res = await dispatchOps(token);
            }
          }

          if (res.status === 401) {
            updateMemoryOutboxStatus(targetUserId, batchOpIds, 'pending', { httpStatus: 401, lastError: 'HTTP 401' });
            await commitSqliteBatch([{ kind: 'updateOutboxStatus', opIds: batchOpIds, status: 'pending', httpStatus: 401, lastError: 'HTTP 401' }]);
            return await handle401Expired(res.data?.error || 'Unauthorized (401)');
          }

          if (res.status === 404 || res.status === 405) {
            // Legacy backend fallback
            updateMemoryOutboxStatus(targetUserId, batchOpIds, 'pending');
            usedLegacyMerge = true;
            break;
          }

          if (!res.ok || !res.data || !res.data.success) {
            const errMsg = res.data?.error || res.error || `HTTP ${res.status}`;
            const nextRetry = new Date(Date.now() + Math.min(300_000, 10_000 * Math.pow(2, (batch[0]?.retryCount || 0)))).toISOString();
            updateMemoryOutboxStatus(targetUserId, batchOpIds, 'failed', {
              lastError: errMsg,
              httpStatus: res.status || 0,
              nextRetryAt: nextRetry,
              incrementRetry: true,
            });
            await commitSqliteBatch([
              {
                kind: 'updateOutboxStatus',
                opIds: batchOpIds,
                status: 'failed',
                lastError: errMsg,
                httpStatus: res.status || 0,
                nextRetryAt: nextRetry,
                incrementRetry: true,
              },
            ]);
            const errObj: any = new Error(errMsg);
            errObj.httpStatus = res.status;
            errObj.errorCode = res.data?.errorCode;
            errObj.isTimeout = Boolean(res.isTimeout);
            throw errObj;
          }

          lastResStatus = res.status || 200;
          const ackedIds: string[] = Array.isArray(res.data.ackedOpIds) ? res.data.ackedOpIds : batchOpIds;
          const rejectedOps: Array<{ opId: string; error?: string }> = Array.isArray(res.data.rejectedOps)
            ? res.data.rejectedOps
            : [];
          const syncedAt = new Date().toISOString();

          if (ackedIds.length > 0) {
            updateMemoryOutboxStatus(targetUserId, ackedIds, 'synced', { syncedAt, httpStatus: lastResStatus });
            await commitSqliteBatch([
              {
                kind: 'updateOutboxStatus',
                opIds: ackedIds,
                status: 'synced',
                syncedAt,
                httpStatus: lastResStatus,
              },
            ]);
          }
          if (rejectedOps.length > 0) {
            const rejIds = rejectedOps.map((r) => r.opId).filter(Boolean);
            const firstErr = rejectedOps[0]?.error || 'Server rejected operation';
            updateMemoryOutboxStatus(targetUserId, rejIds, 'failed', {
              lastError: firstErr,
              httpStatus: lastResStatus,
              incrementRetry: true,
            });
            await commitSqliteBatch([
              {
                kind: 'updateOutboxStatus',
                opIds: rejIds,
                status: 'failed',
                lastError: firstErr,
                httpStatus: lastResStatus,
                incrementRetry: true,
              },
            ]);
          }

          if (typeof res.data.serverSeq === 'number' && res.data.serverSeq > latestServerSeq) {
            latestServerSeq = res.data.serverSeq;
            setUserServerSeq(targetUserId, latestServerSeq);
          }

          if (Array.isArray(res.data.deltaRecords) && res.data.deltaRecords.length > 0) {
            await applyIncrementalDeltasLocally(targetUserId, res.data.deltaRecords);
          }
        }

        // Pull remaining deltas via GET /api/sync/delta if ops succeeded (or queue was empty)
        if (!usedLegacyMerge) {
          let hasMoreDeltas = true;
          let safetyLoop = 0;
          while (hasMoreDeltas && safetyLoop < 20) {
            safetyLoop++;
            const deltaUrl = getFullApiUrl(`/api/sync/delta?sinceSeq=${latestServerSeq}&limit=250`);
            const dispatchDelta = (authTok: string) =>
              universalApiFetch(deltaUrl, {
                method: 'GET',
                headers: {
                  Authorization: `Bearer ${authTok}`,
                  'x-auth-token': authTok,
                },
                timeoutMs: 25000,
              });

            let deltaRes = await dispatchDelta(token);
            if (deltaRes.status === 401) {
              const refreshAttempt = await trySilentTokenRefresh(targetUserId);
              if (refreshAttempt.refreshed && refreshAttempt.token) {
                token = refreshAttempt.token;
                deltaRes = await dispatchDelta(token);
              }
            }
            if (deltaRes.status === 401) {
              return await handle401Expired(deltaRes.data?.error || 'Unauthorized (401)');
            }
            if (deltaRes.status === 404 || deltaRes.status === 405) {
              usedLegacyMerge = true;
              break;
            }
            if (!deltaRes.ok || !deltaRes.data || !deltaRes.data.success) {
              const errObj: any = new Error(deltaRes.data?.error || deltaRes.error || `HTTP ${deltaRes.status}`);
              errObj.httpStatus = deltaRes.status;
              errObj.errorCode = deltaRes.data?.errorCode;
              errObj.isTimeout = Boolean(deltaRes.isTimeout);
              throw errObj;
            }

            lastResStatus = deltaRes.status || 200;
            const recs: SyncDeltaRecord[] = Array.isArray(deltaRes.data.records) ? deltaRes.data.records : [];
            if (recs.length > 0) {
              await applyIncrementalDeltasLocally(targetUserId, recs);
            }
            if (typeof deltaRes.data.serverSeq === 'number' && deltaRes.data.serverSeq > latestServerSeq) {
              latestServerSeq = deltaRes.data.serverSeq;
              setUserServerSeq(targetUserId, latestServerSeq);
            }
            hasMoreDeltas = Boolean(deltaRes.data.hasMore) && recs.length > 0;
          }
        }
      } else {
        usedLegacyMerge = true;
      }

      let legacyResponsePackage: UserAccountDataPackage | null = null;
      if (usedLegacyMerge) {
        const syncApiUrl = getFullApiUrl('/api/sync/merge');
        const dispatchMerge = (authTok: string) =>
          universalApiFetch(syncApiUrl, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${authTok}`,
              'x-auth-token': authTok,
            },
            body: {
              userId: targetUserId,
              token: authTok,
              dataPackage: autoSyncUserAccount(targetUserId),
            },
            timeoutMs: 30000,
          });

        let res = await dispatchMerge(token);
        if (res.status === 401) {
          const refreshAttempt = await trySilentTokenRefresh(targetUserId);
          if (refreshAttempt.refreshed && refreshAttempt.token) {
            token = refreshAttempt.token;
            res = await dispatchMerge(token);
          }
        }
        if (res.status === 401) {
          return await handle401Expired(res.data?.error || 'Unauthorized (401)');
        }
        if (!res.ok || !res.data || !res.data.success) {
          const errorDetail = res.data?.error || res.error || `HTTP ${res.status}`;
          const errObj: any = new Error(errorDetail);
          errObj.httpStatus = res.status;
          errObj.errorCode = res.data?.errorCode;
          errObj.isTimeout = Boolean(res.isTimeout);
          throw errObj;
        }
        lastResStatus = res.status || 200;
        if (res.data.merged) {
          if (!isValidIncomingCloudPackage(res.data.dataPackage)) {
            const errObj: any = new Error('Malformed or partial cloud dataPackage rejected');
            errObj.httpStatus = res.status || 200;
            errObj.errorCode = 'MALFORMED_CLOUD_PACKAGE';
            throw errObj;
          }
          const restoreRes = db.restoreAccountData(targetUserId, res.data.dataPackage);
          if (!restoreRes.success) {
            const errObj: any = new Error(restoreRes.message || 'Local merge apply failed');
            errObj.httpStatus = res.status || 200;
            errObj.errorCode = 'LOCAL_MERGE_APPLY_FAILED';
            throw errObj;
          }
        }
        if (isSqliteBooted()) {
          const remaining = getMemoryOutboxOps(targetUserId).map((o) => o.opId);
          if (remaining.length > 0) {
            const syncedAt = new Date().toISOString();
            updateMemoryOutboxStatus(targetUserId, remaining, 'synced', { syncedAt, httpStatus: lastResStatus });
            await commitSqliteBatch([{ kind: 'updateOutboxStatus', opIds: remaining, status: 'synced', syncedAt, httpStatus: lastResStatus }]);
          }
        }
        legacyResponsePackage = res.data.dataPackage || null;
      }

      const latestQ = getSyncQueueState(targetUserId);
      const outboxSummary = isSqliteBooted() ? getOutboxSummaryForUser(targetUserId, latestQ) : null;
      const hasConcurrentEdits = latestQ.localMutationSeq > startSeq || (outboxSummary?.totalUnsyncedCount || 0) > 0;
      const nextQueue = saveSyncQueueState({
        ...latestQ,
        lastSyncedMutationSeq: Math.max(latestQ.lastSyncedMutationSeq, startSeq),
        dirtySince: hasConcurrentEdits ? (latestQ.dirtySince || new Date().toISOString()) : null,
        consecutiveFailures: 0,
        nextRetryAt: null,
        lastError: null,
        lastHttpStatus: lastResStatus,
        authExpired: false,
        inFlightStartedAt: null,
        lastAttemptAt: new Date().toISOString(),
      });
      await syncNativeCredentialsHelper({ userId: targetUserId, authExpired: false }).catch(() => {});

      const finalPackage = (legacyResponsePackage || autoSyncUserAccount(targetUserId)) as UserAccountDataPackage;
      const nextSync = config.frequency !== 'off' ? calculateNextSyncTime(config.frequency) : null;
      const remainingUnsynced = outboxSummary?.totalUnsyncedCount ?? (hasConcurrentEdits ? 1 : 0);

      logPersistenceDiag('sync_success', `seq=${startSeq} remainingUnsynced=${remainingUnsynced} serverSeq=${latestServerSeq}`, targetUserId);

      saveAutoSyncConfig(
        {
          status: remainingUnsynced > 0 ? 'saved_locally' : 'success',
          statusMessage:
            remainingUnsynced > 0
              ? 'تمت المزامنة الجزئية وتوجد تعديلات جديدة محفوظة محلياً بانتظار الإرسال'
              : 'تمت المزامنة السحابية بنجاح وتحديث كافة البيانات في قاعدة البيانات السحابية الدائمة',
          lastSyncTime: finalPackage.lastSyncTime || new Date().toISOString(),
          nextSyncTime: nextSync,
          autoRetryOnReconnect: remainingUnsynced > 0,
          hasPendingChanges: remainingUnsynced > 0 || nextQueue.localMutationSeq > nextQueue.lastSyncedMutationSeq,
          pendingCount: outboxSummary?.pendingCount ?? 0,
          failedCount: outboxSummary?.failedCount ?? 0,
          lastServerSeq: latestServerSeq,
          lastErrorCode: undefined,
        },
        targetUserId
      );

      try {
        notificationDomainHooks?.onSyncOutcome?.({
          outcome: 'success',
          isManual,
          userId: targetUserId,
        });
      } catch {}

      if (hasConcurrentEdits && (outboxSummary?.failedCount || 0) === 0) {
        scheduleBackgroundCloudSync(targetUserId, 150);
      }

      return {
        success: true,
        httpStatus: lastResStatus,
        message: `تمت المزامنة وحفظ البيانات سحابياً بنجاح (${finalPackage.stats?.totalStudents || 0} طالب، ${finalPackage.stats?.totalGroups || 0} مجموعة، ${finalPackage.stats?.totalSessions || 0} حصة).`,
        dataPackage: finalPackage,
      };
    } catch (netErr: any) {
      const httpStatus = typeof netErr?.httpStatus === 'number' ? netErr.httpStatus : 0;
      const isTimeout = Boolean(netErr?.isTimeout) || netErr?.name === 'AbortError' || /timeout|timed out/i.test(String(netErr?.message || ''));
      const failureReason = isTimeout ? 'Request timed out' : netErr?.message || 'Network fetch error';
      console.warn(`[Sync] Sync failure (HTTP ${httpStatus}): ${failureReason}. Preserving local SQLite data & outbox.`);

      const latestQ = getSyncQueueState(targetUserId);
      const nextFailures = (latestQ.consecutiveFailures || 0) + 1;
      const backoffMs = Math.min(300_000, 10_000 * Math.pow(2, nextFailures - 1));
      const nextRetryAt = new Date(Date.now() + backoffMs).toISOString();

      saveSyncQueueState({
        ...latestQ,
        consecutiveFailures: nextFailures,
        nextRetryAt,
        lastError: httpStatus > 0 ? `HTTP ${httpStatus}: ${failureReason}` : failureReason,
        lastHttpStatus: httpStatus > 0 ? httpStatus : null,
        authExpired: httpStatus === 401 ? true : httpStatus > 0 ? false : latestQ.authExpired,
        inFlightStartedAt: null,
        lastAttemptAt: new Date().toISOString(),
      });
      logPersistenceDiag('sync_fail', `http=${httpStatus} ${failureReason} (attempt #${nextFailures})`, targetUserId);

      const outboxSummary = isSqliteBooted() ? getOutboxSummaryForUser(targetUserId, latestQ) : null;
      const hasPending = (outboxSummary?.totalUnsyncedCount || 0) > 0 || latestQ.localMutationSeq > latestQ.lastSyncedMutationSeq;
      const isHttpServerError = httpStatus >= 400 || httpStatus === 200;
      const isPayloadLimitError =
        httpStatus === 413 ||
        netErr?.errorCode === 'FIRESTORE_DOC_TOO_LARGE' ||
        /maximum allowed size|1,048,576|INVALID_ARGUMENT/i.test(failureReason);

      if (isHttpServerError) {
        const statusMsg = isPayloadLimitError
          ? `تم حفظ البيانات محلياً بأمان — السيرفر السحابي رفض حجم البيانات (HTTP ${httpStatus}: تجاوز حد المستند السحابي)`
          : `تم حفظ البيانات محلياً بأمان — استجاب السيرفر السحابي بخطأ (HTTP ${httpStatus})`;
        const userToastMsg = isPayloadLimitError
          ? `تم حفظ البيانات محلياً بأمان. السيرفر السحابي رفض حفظ البيانات لتجاوزها الحد الأقصى للمستند (HTTP ${httpStatus}).`
          : `تم حفظ البيانات محلياً بأمان. تعذر إتمام المزامنة بسبب خطأ من السيرفر السحابي (HTTP ${httpStatus}).`;

        saveAutoSyncConfig(
          {
            status: 'error',
            statusMessage: statusMsg,
            lastSyncTime: localPackage.lastSyncTime,
            autoRetryOnReconnect: true,
            hasPendingChanges: hasPending,
            pendingCount: outboxSummary?.pendingCount ?? 0,
            failedCount: outboxSummary?.failedCount ?? 0,
            lastErrorCode: netErr?.errorCode || `HTTP_${httpStatus}`,
          },
          targetUserId
        );

        try {
          notificationDomainHooks?.onSyncOutcome?.({
            outcome: 'server_failure',
            errorReason: `HTTP ${httpStatus}: ${failureReason}`,
            isManual,
            userId: targetUserId,
          });
        } catch {}

        return {
          success: false,
          isOffline: false,
          httpStatus,
          message: userToastMsg,
          dataPackage: localPackage,
          error: `HTTP ${httpStatus}: ${failureReason}`,
        };
      }

      const isServerUnreachable = netStatus.deviceConnected;
      saveAutoSyncConfig(
        {
          status: 'offline_deferred',
          statusMessage: isServerUnreachable
            ? isTimeout
              ? 'تم حفظ وتأمين البيانات محلياً - انتهت مهلة الاتصال بالسيرفر السحابي (سيُعاد المحاولة تلقائياً)'
              : 'تم حفظ وتأمين البيانات محلياً - تعذر الوصول للسيرفر السحابي (سيُعاد المحاولة تلقائياً)'
            : 'محفوظ محلياً بأمان - لا يوجد اتصال إنترنت (ستتم المزامنة السحابية فور عودة الاتصال)',
          lastSyncTime: localPackage.lastSyncTime,
          autoRetryOnReconnect: true,
          hasPendingChanges: hasPending,
          pendingCount: outboxSummary?.pendingCount ?? 0,
          failedCount: outboxSummary?.failedCount ?? 0,
          lastErrorCode: isTimeout ? 'REQUEST_TIMEOUT' : failureReason.slice(0, 64),
        },
        targetUserId
      );

      if (isServerUnreachable) {
        try {
          notificationDomainHooks?.onSyncOutcome?.({
            outcome: 'server_failure',
            errorReason: failureReason,
            isManual,
            userId: targetUserId,
          });
        } catch {}
      }

      return {
        success: false,
        httpStatus: 0,
        message: isServerUnreachable
          ? isTimeout
            ? 'تم حفظ وتأمين البيانات محلياً. انتهت مهلة الاتصال بالسيرفر السحابي وسيتم إعادة المحاولة تلقائياً.'
            : 'تم حفظ وتأمين البيانات محلياً. تعذر الاتصال بالسيرفر السحابي وسيتم إعادة المحاولة تلقائياً عند استقرار الاتصال.'
          : 'تم حفظ وتأمين البيانات محلياً، وستتم المزامنة السحابية عند استقرار الشبكة.',
        dataPackage: localPackage,
        isOffline: true,
        error: failureReason,
      };
    }
  };

  const flight = runSync().finally(() => {
    inFlightSyncMap.delete(targetUserId);
  });
  inFlightSyncMap.set(targetUserId, flight);
  return flight;
}

/**
 * Pulls the latest cloud data package from the production server for the specified user
 */
export async function pullCloudDataPackageFromServer(
  userId?: string
): Promise<{ success: boolean; dataPackage?: UserAccountDataPackage | null; error?: string }> {
  const targetUserId = userId || getActiveUserId();

  try {
    console.log(`[Sync] Pulling cloud data package for user ${targetUserId} from Cloud Run backend...`);
    let token = getAuthTokenForUser(targetUserId);
    if (!token) {
      const refreshAttempt = await trySilentTokenRefresh(targetUserId);
      if (refreshAttempt.refreshed && refreshAttempt.token) {
        token = refreshAttempt.token;
      }
    }
    const pullUrl = getFullApiUrl('/api/sync/pull');

    const doPull = (authTok: string) =>
      universalApiFetch(pullUrl, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${authTok}`,
          'x-auth-token': authTok,
        },
        timeoutMs: 25000,
      });

    let res = await doPull(token);
    if (res.status === 401) {
      const refreshAttempt = await trySilentTokenRefresh(targetUserId);
      if (refreshAttempt.refreshed && refreshAttempt.token) {
        token = refreshAttempt.token;
        res = await doPull(token);
      }
    }

    if (res.status === 401) {
      const latestQ = getSyncQueueState(targetUserId);
      saveSyncQueueState({ ...latestQ, authExpired: true, lastHttpStatus: 401, lastError: 'Unauthorized (401)' });
      return { success: false, error: 'Unauthorized (401)' };
    }

    if (res.ok && res.data) {
      const data = res.data;
      if (data.success && data.dataPackage) {
        if (!isValidIncomingCloudPackage(data.dataPackage)) {
          return { success: false, error: 'Malformed or partial cloud dataPackage received from server' };
        }
        db.restoreAccountData(targetUserId, data.dataPackage);
        if (isSqliteBooted() && typeof data.dataPackage.serverSeq === 'number') {
          setUserServerSeq(targetUserId, data.dataPackage.serverSeq);
        }
        return { success: true, dataPackage: data.dataPackage };
      }
      return { success: true, dataPackage: null };
    } else {
      return { success: false, error: res.data?.error || res.error || `HTTP ${res.status}` };
    }
  } catch (err: any) {
    return { success: false, error: err.message || 'Network error during pull' };
  }
}

/**
 * Authenticates / logs in with the production server API
 */
export async function loginWithServerApi(credentials: {
  id: string;
  email?: string;
  name?: string;
  password?: string;
}): Promise<{ success: boolean; token?: string; refreshToken?: string; user?: any; error?: string }> {
  const loginUrl = getFullApiUrl('/api/auth/login');
  try {
    console.log(`[Auth] Logging in via server API at ${loginUrl}...`);

    const res = await universalApiFetch(loginUrl, {
      method: 'POST',
      body: credentials,
      timeoutMs: 15000,
    });

    if (res.ok && res.data) {
      const data = res.data;
      if (data.success) {
        return { success: true, token: data.token, refreshToken: data.refreshToken, user: data.user };
      }
      return { success: false, error: data.error || 'Login failed' };
    } else {
      return { success: false, error: res.error || `HTTP ${res.status}` };
    }
  } catch (err: any) {
    return { success: false, error: err.message || 'Network error during login' };
  }
}

export async function runAutoSyncSchedulerTick(forceIgnoreRetryBackoff = false): Promise<boolean> {
  if (typeof window !== 'undefined' && !isSqliteBooted()) {
    return false;
  }
  if (typeof localStorage === 'undefined' && !isSqliteBooted()) return false;
  const activeUserId = getActiveUserId();
  const q = getSyncQueueState(activeUserId);
  if (q.authExpired) return false;
  if (inFlightSyncMap.has(activeUserId)) return false;

  const hasDirty =
    q.localMutationSeq > q.lastSyncedMutationSeq ||
    (isSqliteBooted() && getMemoryOutboxOps(activeUserId).length > 0);
  const retryReady = forceIgnoreRetryBackoff || !q.nextRetryAt || Date.now() >= new Date(q.nextRetryAt).getTime();

  if (hasDirty && retryReady && getAuthTokenForUser(activeUserId)) {
    await performFullSync(activeUserId, false);
    return true;
  }

  const config = getAutoSyncConfig(activeUserId);
  if (config.frequency !== 'off' && config.nextSyncTime) {
    const nextTime = new Date(config.nextSyncTime).getTime();
    if (Date.now() >= nextTime && config.status !== 'syncing' && retryReady) {
      await performFullSync(activeUserId, false);
      return true;
    }
  }
  return false;
}

export async function recoverUserFromIndexedDBMirror(userId?: string): Promise<boolean> {
  const uid = userId || getActiveUserId();
  if (typeof localStorage === 'undefined' && !isSqliteBooted()) return false;
  try {
    const hasPrimary =
      getStudentsSnapshot(uid).list.length > 0 ||
      getGroupsSnapshot(uid).list.length > 0 ||
      getSessionsSnapshot(uid).list.length > 0 ||
      getAttendanceSnapshot(uid).list.length > 0;
    if (hasPrimary) return false;

    const idbPkg = await idbLoadUserPackage(uid);
    if (!idbPkg || !isValidIncomingCloudPackage(idbPkg)) return false;

    const hasMirrorData =
      idbPkg.students.length > 0 ||
      idbPkg.groups.length > 0 ||
      idbPkg.sessions.length > 0 ||
      idbPkg.attendance.length > 0;
    if (!hasMirrorData) return false;

    const res = db.restoreAccountData(uid, idbPkg);
    if (res.success) {
      logPersistenceDiag('idb_recovery', `Recovered ${idbPkg.sessions.length} sessions & ${idbPkg.attendance.length} attendance from IndexedDB mirror`, uid);
      return true;
    }
  } catch {}
  return false;
}

/**
 * تهيئة محرك الجدولة والمزامنة في الخلفية لنظام Android والمتصفح
 */
let schedulerInitialized = false;
export function initAutoSyncScheduler(): void {
  if (typeof window === 'undefined' || schedulerInitialized) return;
  schedulerInitialized = true;

  console.log('[Scheduler] Initializing auto-sync scheduler & listeners...');

  // 1. إعادة المحاولة فور عودة الاتصال بالإنترنت (عبر Network utility)
  onNetworkReconnected(() => {
    console.log('[Scheduler] onNetworkReconnected event fired! Checking for pending sync...');
    if (!isSqliteBooted()) return;
    const activeUserId = getActiveUserId();
    const config = getAutoSyncConfig(activeUserId);
    const hasDirty = hasPendingCloudSync(activeUserId) || getMemoryOutboxOps(activeUserId).length > 0;
    if (hasDirty || config.autoRetryOnReconnect || config.status === 'offline_deferred') {
      performFullSync(activeUserId, false).catch((err) => console.warn('[Scheduler] Auto sync on reconnect failed:', err));
    }
  });

  // Native Android WorkManager bootstrap with production server URL
  if (Capacitor.isNativePlatform()) {
    try {
      const activeUserId = getActiveUserId();
      const config = getAutoSyncConfig(activeUserId);
      if (config.frequency !== 'off') {
        AutoSyncScheduler.scheduleSync({
          frequency: config.frequency,
          userId: activeUserId,
          serverUrl: getServerApiBaseUrl(),
        }).catch((e) => console.warn('[Scheduler] Bootstrap native sync failed:', e));
      }
    } catch {}
  }

  // Startup check triggers after initLocalDatabase finishes booting SQLite
  if (isSqliteBooted()) {
    setTimeout(() => {
      runAutoSyncSchedulerTick(true).catch(() => {});
    }, 300);
  }

  // 2. فحص المزامنة المجدولة أو المعلقة عند فتح التطبيق أو عودته للواجهة (Android Resume / Tab active)
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        runAutoSyncSchedulerTick(false).catch((err) => console.warn('[Scheduler] Foreground auto sync failed:', err));
      }
    });
  }

  // 3. حلقة فحص مجدولة خفيفة في الخلفية (كل 20 ثانية)
  setInterval(() => {
    runAutoSyncSchedulerTick(false).catch((err) => console.error('[Scheduler] Auto sync scheduler tick error:', err));
  }, 20000);
}

// Auto-boot scheduler on module load
initAutoSyncScheduler();

/**
 * دالة تنسيق وقت المزامنة القادمة بشكل واضح
 */
export function formatNextSyncTimeArabic(isoString?: string | null, frequency?: AutoSyncFrequency): string {
  const isEn = getAppLanguage().startsWith('en');
  if (frequency === 'off' || !isoString) {
    return isEn ? 'Auto sync disabled (Off)' : 'المزامنة التلقائية متوقفة (إيقاف)';
  }
  try {
    const targetDate = new Date(isoString);
    if (isNaN(targetDate.getTime())) return isEn ? 'Auto sync disabled' : 'المزامنة التلقائية متوقفة';

    const now = new Date();
    const diffMs = targetDate.getTime() - now.getTime();
    const locale = isEn ? 'en-US' : 'ar-EG';
    const timeStr = targetDate.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });

    if (diffMs <= 0) {
      return isEn ? `Due now (${timeStr})` : `مستحقة الآن (${timeStr})`;
    }

    const diffMin = Math.round(diffMs / (60 * 1000));
    const diffHours = Math.round(diffMs / (60 * 60 * 1000));
    const diffDays = Math.round(diffMs / (24 * 60 * 60 * 1000));

    const isToday = targetDate.toDateString() === now.toDateString();
    const tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const isTomorrow = targetDate.toDateString() === tomorrow.toDateString();

    if (diffMin < 60) {
      return isEn ? `Today, ${timeStr} (in ${diffMin} min)` : `اليوم، ${timeStr} (خلال ${diffMin} دقيقة)`;
    }

    if (isToday) {
      return isEn ? `Today, ${timeStr} (in ${diffHours} hr)` : `اليوم، ${timeStr} (خلال ${diffHours} ساعة)`;
    }

    if (isTomorrow) {
      return isEn ? `Tomorrow, ${timeStr}` : `غداً، ${timeStr}`;
    }

    return isEn
      ? `${targetDate.toLocaleDateString('en-US', { day: 'numeric', month: 'short' })}, ${timeStr} (in ${diffDays} days)`
      : `${targetDate.toLocaleDateString('ar-EG', { day: 'numeric', month: 'short' })}، ${timeStr} (خلال ${diffDays} يوم)`;
  } catch {
    return isEn ? 'Scheduled' : 'مجدولة';
  }
}

/**
 * دالة تنسيق حالة المزامنة الحالية مع الألوان والوسوم المناسبة
 */
export function formatSyncStatusArabic(
  status: AutoSyncStatus,
  isOnline = true,
  statusReason?: NetworkStatusReason
): { label: string; badgeClass: string; iconType: 'success' | 'syncing' | 'offline' | 'error' | 'idle' } {
  const isEn = getAppLanguage().startsWith('en');
  if (!isOnline || status === 'offline_deferred') {
    if (statusReason === 'api_unreachable') {
      return {
        label: isEn
          ? 'Saved locally · Waiting for cloud server'
          : 'محفوظ محلياً · تعذر الوصول للسيرفر السحابي',
        badgeClass: 'bg-[#0F2A4A]/12 text-[#0F2A4A] border border-[#0F2A4A]/30',
        iconType: 'offline',
      };
    }
    return {
      label: isEn
        ? 'Saved locally · Waiting for internet'
        : 'محفوظ محلياً بأمان · بانتظار الإنترنت',
      badgeClass: 'bg-[#0F2A4A]/12 text-[#0F2A4A] border border-[#0F2A4A]/30',
      iconType: 'offline',
    };
  }

  switch (status) {
    case 'syncing':
      return {
        label: isEn ? 'Syncing data with cloud...' : 'جاري مزامنة البيانات مع السحابة...',
        badgeClass: 'bg-[#17375E]/12 text-[#17375E] border border-[#17375E]/30',
        iconType: 'syncing',
      };
    case 'saved_locally':
      return {
        label: isEn
          ? 'Saved locally · Waiting for cloud sync'
          : 'محفوظ محلياً · بانتظار المزامنة السحابية',
        badgeClass: 'bg-amber-500/12 text-amber-800 border border-amber-500/30',
        iconType: 'offline',
      };
    case 'success':
    case 'idle':
      return {
        label: isEn ? 'Synced & Ready (All data secured on Cloud)' : 'متزامن وجاهز (جميع البيانات مؤمنة بالسحابة)',
        badgeClass: 'bg-[#17375E]/10 text-[#17375E] border border-[#17375E]/25',
        iconType: 'success',
      };
    case 'error':
      return {
        label: isEn ? 'Last sync failed (Data preserved locally)' : 'فشلت المزامنة الأخيرة (البيانات مؤمنة ومحفوظة محلياً)',
        badgeClass: 'bg-[#0F2A4A]/15 text-[#0F2A4A] border border-[#0F2A4A]/35',
        iconType: 'error',
      };
    case 'auth_expired':
      return {
        label: isEn ? 'Re-login needed for cloud sync (Data safe locally)' : 'يرجى تجديد الدخول للمزامنة السحابية (البيانات محفوظة محلياً)',
        badgeClass: 'bg-amber-500/15 text-amber-800 border border-amber-500/35',
        iconType: 'error',
      };
    default:
      return {
        label: isEn ? 'Synced & Ready' : 'متزامن وجاهز',
        badgeClass: 'bg-[#E1EBEC]/25 text-[#0F2A4A] border border-[#E1EBEC]',
        iconType: 'idle',
      };
  }
}

/**
 * دالة تنسيق وقت آخر مزامنة بشكل أنيق وواضح
 */
export function formatSyncTimeArabic(isoString?: string | null): string {
  const isEn = getAppLanguage().startsWith('en');
  if (!isoString) return isEn ? 'Never synced yet' : 'لم تتم المزامنة بعد';
  try {
    const date = new Date(isoString);
    if (isNaN(date.getTime())) return isEn ? 'Never synced yet' : 'لم تتم المزامنة بعد';

    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffSec = Math.floor(diffMs / 1000);
    const diffMin = Math.floor(diffSec / 60);

    if (diffSec < 45) {
      return isEn ? 'Just now' : 'الآن (منذ لحظات)';
    }
    if (diffMin < 60) {
      return isEn ? `${diffMin} min ago` : `منذ ${diffMin} دقيقة`;
    }

    const isToday = date.toDateString() === now.toDateString();
    const locale = isEn ? 'en-US' : 'ar-EG';
    const timeStr = date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });

    if (isToday) {
      return isEn ? `Today, ${timeStr}` : `اليوم، ${timeStr}`;
    }

    return isEn
      ? `${date.toLocaleDateString('en-US', { day: 'numeric', month: 'short' })}, ${timeStr}`
      : `${date.toLocaleDateString('ar-EG', { day: 'numeric', month: 'short' })}، ${timeStr}`;
  } catch {
    return isEn ? 'Just now' : 'منذ قليل';
  }
}

// Pricing calculation helper
export function calculateCustomEnrollmentPrice(
  defaultGroupPrice: number,
  modifierType: PricingModifierType,
  modifierValue: number
): number {
  switch (modifierType) {
    case 'same_as_group':
      return roundMoney(defaultGroupPrice, 2);
    case 'fixed_discount':
      return Math.max(0, roundMoney(defaultGroupPrice - (modifierValue || 0), 2));
    case 'percentage_discount':
      return Math.max(0, roundMoney(defaultGroupPrice * (1 - (modifierValue || 0) / 100), 2));
    case 'fixed_increase':
      return roundMoney(defaultGroupPrice + (modifierValue || 0), 2);
    case 'percentage_increase':
      return roundMoney(defaultGroupPrice * (1 + (modifierValue || 0) / 100), 2);
    case 'custom_price':
      return Math.max(0, roundMoney(modifierValue || 0, 2));
    default:
      return roundMoney(defaultGroupPrice, 2);
  }
}

// ==========================================
// Database Engine API
const ALLOWED_LUXURY_HEX = ['#17375E', '#0F2A4A', '#5F7083'];

function normalizeLuxuryAccentColor(color: string | undefined, idSeed: string, fallback = '#17375E'): string {
  if (!color) return fallback;
  const upper = color.toUpperCase();
  if (ALLOWED_LUXURY_HEX.includes(upper)) return upper;
  let hash = 0;
  const str = idSeed || color;
  for (let i = 0; i < str.length; i++) {
    hash = str.charCodeAt(i) + ((hash << 5) - hash);
  }
  return ALLOWED_LUXURY_HEX[Math.abs(hash) % ALLOWED_LUXURY_HEX.length];
}

function getStudentsSnapshot(userId?: string): StudentsDomainSnapshot {
  const currentUserId = userId || getActiveUserId();
  const rev = getKeyRevision(STORAGE_KEYS.STUDENTS);
  const existing = studentsSnapshotByUser.get(currentUserId);
  if (existing && existing.rev === rev) {
    return existing;
  }
  const all = getListReadOnly<Student>(STORAGE_KEYS.STUDENTS, []);
  const list: Student[] = [];
  const activeList: Student[] = [];
  const archivedList: Student[] = [];
  const byId = new Map<string, Student>();

  for (let i = 0; i < all.length; i++) {
    const s = all[i];
    if (!(s.userId ? s.userId === currentUserId : currentUserId === 'acc_master_teacher')) {
      continue;
    }
    const normalizedColor = normalizeLuxuryAccentColor(s.avatarColor, s.id, '#17375E');
    const normalizedStudent =
      s.avatarColor === normalizedColor ? s : { ...s, avatarColor: normalizedColor };
    list.push(normalizedStudent);
    byId.set(normalizedStudent.id, normalizedStudent);
    if (normalizedStudent.status === 'archived') {
      archivedList.push(normalizedStudent);
    } else {
      activeList.push(normalizedStudent);
    }
  }

  const snap: StudentsDomainSnapshot = { rev, list, activeList, archivedList, byId };
  studentsSnapshotByUser.set(currentUserId, snap);
  return snap;
}

function getGroupsSnapshot(userId?: string): GroupsDomainSnapshot {
  const currentUserId = userId || getActiveUserId();
  const rev = getKeyRevision(STORAGE_KEYS.GROUPS);
  const existing = groupsSnapshotByUser.get(currentUserId);
  if (existing && existing.rev === rev) {
    return existing;
  }
  const all = getListReadOnly<Group>(STORAGE_KEYS.GROUPS, []);
  const list: Group[] = [];
  const byId = new Map<string, Group>();

  for (let i = 0; i < all.length; i++) {
    const g = all[i];
    if (!(g.userId ? g.userId === currentUserId : currentUserId === 'acc_master_teacher')) {
      continue;
    }
    const normalizedAccent = normalizeLuxuryAccentColor(
      g.accentColor,
      g.id,
      g.type === 'private' ? '#0F2A4A' : '#17375E'
    );
    const normalizedGroup =
      g.accentColor === normalizedAccent ? g : { ...g, accentColor: normalizedAccent };
    list.push(normalizedGroup);
    byId.set(normalizedGroup.id, normalizedGroup);
  }

  const snap: GroupsDomainSnapshot = { rev, list, byId };
  groupsSnapshotByUser.set(currentUserId, snap);
  return snap;
}

function getEnrollmentsSnapshot(userId?: string): EnrollmentsDomainSnapshot {
  const currentUserId = userId || getActiveUserId();
  const rev = getKeyRevision(STORAGE_KEYS.ENROLLMENTS);
  const existing = enrollmentsSnapshotByUser.get(currentUserId);
  if (existing && existing.rev === rev) {
    return existing;
  }
  const all = getListReadOnly<Enrollment>(STORAGE_KEYS.ENROLLMENTS, []);
  const list: Enrollment[] = [];
  const byId = new Map<string, Enrollment>();
  const activeByStudentId = new Map<string, Enrollment[]>();
  const activeByGroupId = new Map<string, Enrollment[]>();

  for (let i = 0; i < all.length; i++) {
    const e = all[i];
    if (!(e.userId ? e.userId === currentUserId : currentUserId === 'acc_master_teacher')) {
      continue;
    }
    list.push(e);
    byId.set(e.id, e);
    if (e.status !== 'stopped') {
      const sArr = activeByStudentId.get(e.studentId);
      if (sArr) sArr.push(e);
      else activeByStudentId.set(e.studentId, [e]);

      if (e.groupId) {
        const gArr = activeByGroupId.get(e.groupId);
        if (gArr) gArr.push(e);
        else activeByGroupId.set(e.groupId, [e]);
      }
    }
  }

  const snap: EnrollmentsDomainSnapshot = {
    rev,
    list,
    byId,
    activeByStudentId,
    activeByGroupId,
  };
  enrollmentsSnapshotByUser.set(currentUserId, snap);
  return snap;
}

function getSessionsSnapshot(userId?: string): SessionsDomainSnapshot {
  const currentUserId = userId || getActiveUserId();
  const rev = getKeyRevision(STORAGE_KEYS.SESSIONS);
  const existing = sessionsSnapshotByUser.get(currentUserId);
  if (existing && existing.rev === rev) {
    return existing;
  }
  const all = getListReadOnly<Session>(STORAGE_KEYS.SESSIONS, []);
  const list: Session[] = [];
  const byId = new Map<string, Session>();
  const byGroupId = new Map<string, Session[]>();
  const byStudentId = new Map<string, Session[]>();
  const byEnrollmentId = new Map<string, Session[]>();

  for (let i = 0; i < all.length; i++) {
    const s = all[i];
    if (!(s.userId ? s.userId === currentUserId : currentUserId === 'acc_master_teacher')) {
      continue;
    }
    list.push(s);
    byId.set(s.id, s);
    if (s.groupId) {
      const gArr = byGroupId.get(s.groupId);
      if (gArr) gArr.push(s);
      else byGroupId.set(s.groupId, [s]);
    }
    if (s.studentId) {
      const stArr = byStudentId.get(s.studentId);
      if (stArr) stArr.push(s);
      else byStudentId.set(s.studentId, [s]);
    }
    if (s.enrollmentId) {
      const eArr = byEnrollmentId.get(s.enrollmentId);
      if (eArr) eArr.push(s);
      else byEnrollmentId.set(s.enrollmentId, [s]);
    }
  }

  const snap: SessionsDomainSnapshot = {
    rev,
    list,
    byId,
    byGroupId,
    byStudentId,
    byEnrollmentId,
  };
  sessionsSnapshotByUser.set(currentUserId, snap);
  return snap;
}

function getAttendanceSnapshot(userId?: string): AttendanceDomainSnapshot {
  const currentUserId = userId || getActiveUserId();
  const rev = getKeyRevision(STORAGE_KEYS.ATTENDANCE);
  const existing = attendanceSnapshotByUser.get(currentUserId);
  if (existing && existing.rev === rev) {
    return existing;
  }
  const all = getListReadOnly<Attendance>(STORAGE_KEYS.ATTENDANCE, []);
  const list: Attendance[] = [];
  const bySessionId = new Map<string, Attendance[]>();
  const byStudentId = new Map<string, Attendance[]>();

  for (let i = 0; i < all.length; i++) {
    const a = all[i];
    if (!(a.userId ? a.userId === currentUserId : currentUserId === 'acc_master_teacher')) {
      continue;
    }
    list.push(a);
    const sesArr = bySessionId.get(a.sessionId);
    if (sesArr) sesArr.push(a);
    else bySessionId.set(a.sessionId, [a]);

    const stArr = byStudentId.get(a.studentId);
    if (stArr) stArr.push(a);
    else byStudentId.set(a.studentId, [a]);
  }

  const snap: AttendanceDomainSnapshot = { rev, list, bySessionId, byStudentId };
  attendanceSnapshotByUser.set(currentUserId, snap);
  return snap;
}

function getPaymentsSnapshot(userId?: string): PaymentsDomainSnapshot {
  const currentUserId = userId || getActiveUserId();
  const rev = getKeyRevision(STORAGE_KEYS.PAYMENTS);
  const existing = paymentsSnapshotByUser.get(currentUserId);
  if (existing && existing.rev === rev) {
    return existing;
  }
  const all = getListReadOnly<Payment>(STORAGE_KEYS.PAYMENTS, []);
  const list: Payment[] = [];
  const byStudentId = new Map<string, Payment[]>();
  const byEnrollmentId = new Map<string, Payment[]>();

  for (let i = 0; i < all.length; i++) {
    const p = all[i];
    if (!(p.userId ? p.userId === currentUserId : currentUserId === 'acc_master_teacher')) {
      continue;
    }
    list.push(p);
    const stArr = byStudentId.get(p.studentId);
    if (stArr) stArr.push(p);
    else byStudentId.set(p.studentId, [p]);

    if (p.enrollmentId) {
      const eArr = byEnrollmentId.get(p.enrollmentId);
      if (eArr) eArr.push(p);
      else byEnrollmentId.set(p.enrollmentId, [p]);
    }
  }

  const snap: PaymentsDomainSnapshot = { rev, list, byStudentId, byEnrollmentId };
  paymentsSnapshotByUser.set(currentUserId, snap);
  return snap;
}

function getCreditLogsSnapshot(userId?: string): CreditLogsDomainSnapshot {
  const currentUserId = userId || getActiveUserId();
  const rev = getKeyRevision(STORAGE_KEYS.CREDIT_LOGS);
  const existing = creditLogsSnapshotByUser.get(currentUserId);
  if (existing && existing.rev === rev) {
    return existing;
  }
  const all = getListReadOnly<SessionCreditLog>(STORAGE_KEYS.CREDIT_LOGS, []);
  const list: SessionCreditLog[] = [];
  const byEnrollmentId = new Map<string, SessionCreditLog[]>();

  for (let i = 0; i < all.length; i++) {
    const l = all[i];
    if (!(l.userId ? l.userId === currentUserId : currentUserId === 'acc_master_teacher')) {
      continue;
    }
    list.push(l);
    const eArr = byEnrollmentId.get(l.enrollmentId);
    if (eArr) eArr.push(l);
    else byEnrollmentId.set(l.enrollmentId, [l]);
  }

  byEnrollmentId.forEach((arr) => {
    arr.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  });

  const snap: CreditLogsDomainSnapshot = { rev, list, byEnrollmentId };
  creditLogsSnapshotByUser.set(currentUserId, snap);
  return snap;
}

const EMPTY_ENROLLMENTS: Enrollment[] = [];
const EMPTY_ATTENDANCE: Attendance[] = [];
const EMPTY_PAYMENTS: Payment[] = [];
const EMPTY_CREDIT_LOGS: SessionCreditLog[] = [];

// ==========================================
export const db = {
  getDomainRevision: (): number => dbDomainRevision,

  // 1. Students (الطلاب)
  getStudents: (userId?: string): Student[] => {
    return getStudentsSnapshot(userId).list;
  },

  getStudentById: (id: string): Student | undefined => {
    return getStudentsSnapshot().byId.get(id);
  },

  saveStudent: (student: Student): void => {
    const activeUserId = getActiveUserId();
    const now = new Date().toISOString();
    const studentWithUser: Student = {
      ...student,
      userId: student.userId || activeUserId,
      updatedAt: now,
      createdAt: student.createdAt || now,
    };
    removeDeletionTombstone('student', student.id, activeUserId);
    const list = getList<Student>(STORAGE_KEYS.STUDENTS, []);
    const idx = list.findIndex((s) => s.id === student.id);
    if (idx >= 0) {
      list[idx] = studentWithUser;
    } else {
      list.unshift(studentWithUser);
    }
    saveList(STORAGE_KEYS.STUDENTS, list);
    recordMutationAndScheduleSync(activeUserId);
    try {
      notificationDomainHooks?.onScheduleChanged?.(activeUserId);
    } catch {}
  },

  getActiveStudents: (userId?: string): Student[] => {
    return getStudentsSnapshot(userId).activeList;
  },

  getArchivedStudents: (userId?: string): Student[] => {
    return getStudentsSnapshot(userId).archivedList;
  },

  archiveStudent: (id: string, reason?: string): void => runInSqliteScope(() => {
    const activeUserId = getActiveUserId();
    const now = new Date().toISOString();
    const students = getList<Student>(STORAGE_KEYS.STUDENTS, []);
    const idx = students.findIndex((s) => s.id === id);
    if (idx >= 0) {
      students[idx] = {
        ...students[idx],
        status: 'archived',
        archivedAt: now,
        archivedReason: reason || 'حذف مع الاحتفاظ بالسجلات التاريخية',
        updatedAt: now,
      };
      saveList(STORAGE_KEYS.STUDENTS, students);
    }

    // Mark active enrollments as paused so student does not count in active group rosters, but keep pricing/data intact
    const enrollments = getList<Enrollment>(STORAGE_KEYS.ENROLLMENTS, []);
    let enrChanged = false;
    const updatedEnrs = enrollments.map((e) => {
      if (e.studentId === id && e.status === 'active') {
        enrChanged = true;
        return { ...e, status: 'paused' as const, updatedAt: now };
      }
      return e;
    });
    if (enrChanged) {
      saveList(STORAGE_KEYS.ENROLLMENTS, updatedEnrs);
    }

    recordMutationAndScheduleSync(activeUserId);
    try {
      notificationDomainHooks?.onScheduleChanged?.(activeUserId);
    } catch {}
  }),

  restoreStudent: (id: string): Student | undefined => runInSqliteScope(() => {
    const activeUserId = getActiveUserId();
    const now = new Date().toISOString();
    const students = getList<Student>(STORAGE_KEYS.STUDENTS, []);
    const idx = students.findIndex((s) => s.id === id);
    if (idx < 0) return undefined;

    const restored: Student = {
      ...students[idx],
      status: 'active',
      archivedAt: undefined,
      archivedReason: undefined,
      updatedAt: now,
    };
    students[idx] = restored;
    saveList(STORAGE_KEYS.STUDENTS, students);

    // Reactivate paused enrollments
    const enrollments = getList<Enrollment>(STORAGE_KEYS.ENROLLMENTS, []);
    let enrChanged = false;
    const updatedEnrs = enrollments.map((e) => {
      if (e.studentId === id && e.status === 'paused') {
        enrChanged = true;
        return { ...e, status: 'active' as const, updatedAt: now };
      }
      return e;
    });
    if (enrChanged) {
      saveList(STORAGE_KEYS.ENROLLMENTS, updatedEnrs);
    }

    recordMutationAndScheduleSync(activeUserId);
    try {
      notificationDomainHooks?.onScheduleChanged?.(activeUserId);
    } catch {}
    return restored;
  }),

  deleteStudentPermanently: (id: string): void => {
    const activeUserId = getActiveUserId();
    runInSqliteScope(() => {
      // 1. Add tombstone for student
      addDeletionTombstone('student', id, activeUserId);

      // 2. Cascade tombstones for associated enrollments
      const enrollments = getList<Enrollment>(STORAGE_KEYS.ENROLLMENTS, []);
      const studentEnrollments = enrollments.filter((e) => e.studentId === id);
      studentEnrollments.forEach((e) => addDeletionTombstone('enrollment', e.id, activeUserId));

      // 3. Cascade tombstones for associated payments
      const payments = getList<Payment>(STORAGE_KEYS.PAYMENTS, []);
      const studentPayments = payments.filter((p) => p.studentId === id);
      studentPayments.forEach((p) => addDeletionTombstone('payment', p.id, activeUserId));

      // 4. Cascade tombstones for associated attendance
      const attendance = getList<Attendance>(STORAGE_KEYS.ATTENDANCE, []);
      const studentAtt = attendance.filter((a) => a.studentId === id);
      studentAtt.forEach((a) => addDeletionTombstone('attendance', a.id, activeUserId));

      // 5. Cascade tombstones for behavior logs
      const behaviorLogs = getList<StudentBehaviorLog>(STORAGE_KEYS.BEHAVIOR_LOGS, []);
      const studentBehaviors = behaviorLogs.filter((b) => b.studentId === id);
      studentBehaviors.forEach((b) => addDeletionTombstone('behaviorLog', b.id, activeUserId));

      // 6. Cascade tombstones for private sessions created exclusively for this student
      const sessions = getList<Session>(STORAGE_KEYS.SESSIONS, []);
      const privSessions = sessions.filter((s) => s.studentId === id);
      privSessions.forEach((s) => addDeletionTombstone('session', s.id, activeUserId));
      const privSessionIds = new Set(privSessions.map((s) => s.id));

      // 7. Update local storage
      const list = getList<Student>(STORAGE_KEYS.STUDENTS, []).filter((s) => s.id !== id);
      saveList(STORAGE_KEYS.STUDENTS, list);
      saveList(STORAGE_KEYS.ENROLLMENTS, enrollments.filter((e) => e.studentId !== id));
      saveList(STORAGE_KEYS.PAYMENTS, payments.filter((p) => p.studentId !== id));
      saveList(STORAGE_KEYS.ATTENDANCE, attendance.filter((a) => a.studentId !== id && !privSessionIds.has(a.sessionId)));
      saveList(STORAGE_KEYS.BEHAVIOR_LOGS, behaviorLogs.filter((b) => b.studentId !== id));
      saveList(STORAGE_KEYS.SESSIONS, sessions.filter((s) => s.studentId !== id));

      recordMutationAndScheduleSync(activeUserId);
      try {
        notificationDomainHooks?.onScheduleChanged?.(activeUserId);
      } catch {}
    });
    performFullSync(activeUserId, false).catch(() => {});
  },

  deleteStudent: (id: string, options?: { permanent?: boolean; reason?: string }): void => {
    if (options?.permanent) {
      db.deleteStudentPermanently(id);
    } else {
      db.archiveStudent(id, options?.reason);
    }
  },

  // 2. Groups (المجموعات والدروس الخاصة)
  getGroups: (userId?: string): Group[] => {
    return getGroupsSnapshot(userId).list;
  },

  getGroupById: (id: string): Group | undefined => {
    return getGroupsSnapshot().byId.get(id);
  },

  saveGroup: (group: Group): void => {
    const activeUserId = getActiveUserId();
    const now = new Date().toISOString();
    const groupWithUser: Group = {
      ...group,
      userId: group.userId || activeUserId,
      updatedAt: now,
      createdAt: group.createdAt || now,
    };
    removeDeletionTombstone('group', group.id, activeUserId);
    const list = getList<Group>(STORAGE_KEYS.GROUPS, []);
    const idx = list.findIndex((g) => g.id === group.id);
    if (idx >= 0) {
      list[idx] = groupWithUser;
    } else {
      list.unshift(groupWithUser);
    }
    saveList(STORAGE_KEYS.GROUPS, list);
    recordMutationAndScheduleSync(activeUserId);
    try {
      notificationDomainHooks?.onScheduleChanged?.(activeUserId);
    } catch {}
  },

  deleteGroup: (id: string): void => {
    const activeUserId = getActiveUserId();
    runInSqliteScope(() => {
      // 1. Tombstone group
      addDeletionTombstone('group', id, activeUserId);

      // 2. Cascade tombstone enrollments
      const enrollments = getList<Enrollment>(STORAGE_KEYS.ENROLLMENTS, []);
      const groupEnrollments = enrollments.filter((e) => e.groupId === id);
      groupEnrollments.forEach((e) => addDeletionTombstone('enrollment', e.id, activeUserId));

      // 3. Cascade tombstone sessions & attendance
      const sessions = getList<Session>(STORAGE_KEYS.SESSIONS, []);
      const groupSessions = sessions.filter((s) => s.groupId === id);
      groupSessions.forEach((s) => addDeletionTombstone('session', s.id, activeUserId));

      const sessionIds = new Set(groupSessions.map((s) => s.id));
      const attendance = getList<Attendance>(STORAGE_KEYS.ATTENDANCE, []);
      const groupAtt = attendance.filter((a) => sessionIds.has(a.sessionId));
      groupAtt.forEach((a) => addDeletionTombstone('attendance', a.id, activeUserId));

      // 4. Update local storage
      const list = getList<Group>(STORAGE_KEYS.GROUPS, []).filter((g) => g.id !== id);
      saveList(STORAGE_KEYS.GROUPS, list);
      saveList(STORAGE_KEYS.ENROLLMENTS, enrollments.filter((e) => e.groupId !== id));
      saveList(STORAGE_KEYS.SESSIONS, sessions.filter((s) => s.groupId !== id));
      saveList(STORAGE_KEYS.ATTENDANCE, attendance.filter((a) => !sessionIds.has(a.sessionId)));

      recordMutationAndScheduleSync(activeUserId);
      try {
        notificationDomainHooks?.onScheduleChanged?.(activeUserId);
      } catch {}
    });
    performFullSync(activeUserId, false).catch(() => {});
  },

  // 3. Enrollments (تسجيلات الطلاب في المجموعات والدروس الخاصة)
  getEnrollments: (userId?: string): Enrollment[] => {
    return getEnrollmentsSnapshot(userId).list;
  },

  getEnrollmentById: (id: string): Enrollment | undefined => {
    return getEnrollmentsSnapshot().byId.get(id);
  },

  getStudentEnrollments: (studentId: string): Enrollment[] => {
    return getEnrollmentsSnapshot().activeByStudentId.get(studentId) || EMPTY_ENROLLMENTS;
  },

  getGroupEnrollments: (groupId: string): Enrollment[] => {
    if (!groupId) return EMPTY_ENROLLMENTS;
    return getEnrollmentsSnapshot().activeByGroupId.get(groupId) || EMPTY_ENROLLMENTS;
  },

  getGroupStudents: (groupId: string, onDateStr?: string): Student[] => {
    if (!groupId) return [];
    const group = db.getGroupById(groupId);
    const studentsSnap = getStudentsSnapshot();
    const enrollments = db.getGroupEnrollments(groupId).filter((e) => {
      if (group && group.type !== 'private' && e.serviceType === 'private') {
        return false;
      }
      if (onDateStr) {
        const st = studentsSnap.byId.get(e.studentId);
        return isEnrollmentActiveOnDate(e, onDateStr, st);
      }
      return true;
    });
    const studentIds = new Set(enrollments.map((e) => e.studentId));
    return studentsSnap.activeList.filter((s) => studentIds.has(s.id));
  },

  getStudentGroups: (studentId: string): { group: Group; enrollment: Enrollment }[] => {
    const enrollments = db.getStudentEnrollments(studentId);
    const groupsById = getGroupsSnapshot().byId;
    const result: { group: Group; enrollment: Enrollment }[] = [];

    for (const enr of enrollments) {
      if (!enr.groupId) continue;
      const g = groupsById.get(enr.groupId);
      // ONLY REAL GROUPS: Not private pseudo-groups and not serviceType private
      if (g && g.type !== 'private' && enr.serviceType !== 'private') {
        result.push({ group: g, enrollment: enr });
      }
    }
    return result;
  },

  getStudentPrivateEnrollments: (studentId: string): { group?: Group; enrollment: Enrollment }[] => {
    const enrollments = db.getStudentEnrollments(studentId);
    const groupsById = getGroupsSnapshot().byId;
    const result: { group?: Group; enrollment: Enrollment }[] = [];

    for (const enr of enrollments) {
      const g = enr.groupId ? groupsById.get(enr.groupId) : undefined;
      if (enr.serviceType === 'private' || g?.type === 'private') {
        result.push({ group: g, enrollment: enr });
      }
    }
    return result;
  },

  getStudentServiceType: (studentId: string): 'none' | 'group_only' | 'private_only' | 'both' => {
    const enrollments = db.getStudentEnrollments(studentId);
    if (enrollments.length === 0) return 'none';
    const groups = db.getGroups();
    let hasGroup = false;
    let hasPrivate = false;

    for (const enr of enrollments) {
      const g = enr.groupId ? groups.find((grp) => grp.id === enr.groupId) : undefined;
      const sType = enr.serviceType || g?.type || 'group';
      if (sType === 'private' || g?.type === 'private') {
        hasPrivate = true;
      } else if (g) {
        hasGroup = true;
      }
    }

    if (hasGroup && hasPrivate) return 'both';
    if (hasPrivate) return 'private_only';
    if (hasGroup) return 'group_only';
    return 'none';
  },

  createPrivateLessonService: (
    studentId: string,
    options: {
      subject: string;
      gradeLevel?: string;
      sessionPrice: number;
      hourlyRate?: number;
      billingType?: BillingType;
      billingMode?: BillingMode;
      packageSessionsCount?: number;
      packagePrice?: number;
      scheduleDays?: string[];
      scheduleTime?: string;
      scheduleTimes?: Record<string, string | string[]>;
      roomOrLocation?: string;
      notes?: string;
      startDate?: string;
      endDate?: string;
      vacationPeriods?: VacationPeriod[];
      joinedAt?: string;
    }
  ): { group?: Group; enrollment: Enrollment } => runInSqliteScope(() => {
    const student = db.getStudentById(studentId);
    const resolvedBilling: BillingType = options.billingType || (options.billingMode as any) || 'prepaid';
    const resolvedMode: BillingMode = options.billingMode || (options.billingType as any) || 'prepaid';

    const isPackage = resolvedMode === 'package' || resolvedBilling === 'package';
    const packageSessions = isPackage ? (options.packageSessionsCount && options.packageSessionsCount > 0 ? options.packageSessionsCount : 10) : undefined;
    const packagePrice = isPackage ? (options.packagePrice || options.sessionPrice) : undefined;
    const effectivePrice = isPackage && packageSessions && packagePrice
      ? divideMoney(packagePrice, packageSessions)
      : roundMoney(options.sessionPrice, 2);

    const activeUserId = getActiveUserId();
    const existing = db.getEnrollments();
    const found = existing.find((e) => e.studentId === studentId && e.serviceType === 'private');

    if (found) {
      found.billingType = resolvedBilling;
      found.billingMode = resolvedMode;
      found.customPrice = effectivePrice;
      found.hourlyRate = options.hourlyRate;
      found.packageSessionsCount = packageSessions;
      found.packagePrice = packagePrice;
      found.scheduleDays = options.scheduleDays;
      found.scheduleTime = options.scheduleTime;
      found.scheduleTimes = options.scheduleTimes;
      found.subject = options.subject;
      found.roomOrLocation = options.roomOrLocation;
      if (options.notes !== undefined) found.notes = options.notes;
      if ('startDate' in options) found.startDate = options.startDate;
      if ('endDate' in options) found.endDate = options.endDate;
      if ('vacationPeriods' in options) found.vacationPeriods = options.vacationPeriods;
      found.status = 'active';
      found.updatedAt = new Date().toISOString();
      db.updateEnrollment(found);

      if (student) {
        db.saveStudent({
          ...student,
          privateDays: options.scheduleDays,
          privateTime: options.scheduleTime,
          privateTimes: options.scheduleTimes,
          privateLocation: options.roomOrLocation,
          subject: options.subject || student.subject,
          updatedAt: new Date().toISOString(),
        });
      }

      return { enrollment: found };
    }

    // STRICT ISOLATION: A private lesson is NOT a group. Never create a group, assign a fake group ID, or create a group enrollment.
    const newEnrollment: Enrollment = {
      id: `enr_priv_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`,
      userId: activeUserId,
      studentId,
      groupId: '',
      serviceType: 'private',
      billingType: resolvedBilling,
      billingMode: resolvedMode,
      hourlyRate: options.hourlyRate,
      pricingType: 'same_as_group',
      customPrice: effectivePrice,
      packageSessionsCount: packageSessions,
      packagePrice: packagePrice,
      scheduleDays: options.scheduleDays,
      scheduleTime: options.scheduleTime,
      scheduleTimes: options.scheduleTimes,
      subject: options.subject,
      roomOrLocation: options.roomOrLocation,
      sessionCredit: 0,
      financialCredit: 0,
      discount: 0,
      status: 'active',
      joinedAt: options.joinedAt || new Date().toISOString(),
      startDate: options.startDate,
      endDate: options.endDate,
      vacationPeriods: options.vacationPeriods,
      notes: options.notes,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    removeDeletionTombstone('enrollment', newEnrollment.id, activeUserId);
    const allEnrollments = getList<Enrollment>(STORAGE_KEYS.ENROLLMENTS, []);
    allEnrollments.unshift(newEnrollment);
    saveList(STORAGE_KEYS.ENROLLMENTS, allEnrollments);
    recordMutationAndScheduleSync(activeUserId, 'private_enrollment');

    if (student) {
      db.saveStudent({
        ...student,
        privateDays: options.scheduleDays,
        privateTime: options.scheduleTime,
        privateTimes: options.scheduleTimes,
        privateLocation: options.roomOrLocation,
        subject: options.subject || student.subject,
        updatedAt: new Date().toISOString(),
      });
    }

    try {
      notificationDomainHooks?.onScheduleChanged?.(activeUserId);
    } catch {}

    return { enrollment: newEnrollment };
  }),

  enrollStudent: (
    studentId: string,
    groupId: string,
    options?: Partial<Omit<Enrollment, 'id' | 'studentId' | 'groupId'>> | number,
    legacyBillingType?: any
  ): Enrollment => {
    let resolvedOptions: Partial<Omit<Enrollment, 'id' | 'studentId' | 'groupId'>> = {};
    if (typeof options === 'number') {
      resolvedOptions = {
        customPrice: options,
        billingType: typeof legacyBillingType === 'string' ? (legacyBillingType as BillingType) : undefined,
      };
    } else if (options && typeof options === 'object') {
      resolvedOptions = options;
    }

    const activeUserId = getActiveUserId();
    const existing = db.getEnrollments();
    const found = existing.find((e) => e.studentId === studentId && e.groupId === groupId);

    const group = db.getGroupById(groupId);
    const defaultPrice = group ? group.defaultPrice : 0;
    const defaultBilling = group ? group.billingType : 'monthly';
    const defaultType = group ? group.type : 'group';
    const baseSessions = group?.baseSessionsPerMonth || 8;

    let calculatedPrice = resolvedOptions?.customPrice !== undefined ? resolvedOptions.customPrice : defaultPrice;
    if (resolvedOptions?.pricingType) {
      calculatedPrice = calculateCustomEnrollmentPrice(
        defaultPrice,
        resolvedOptions.pricingType,
        resolvedOptions.pricingValue || 0
      );
    }

    if (found) {
      // Re-activate if was paused/stopped, and update pricing & operational period options without overwriting unspecified fields
      found.status = 'active';
      if (resolvedOptions?.customPrice !== undefined) found.customPrice = resolvedOptions.customPrice;
      if (resolvedOptions?.billingType !== undefined) found.billingType = resolvedOptions.billingType;
      if (resolvedOptions?.billingMode !== undefined) found.billingMode = resolvedOptions.billingMode;
      if (resolvedOptions?.pricingType !== undefined) found.pricingType = resolvedOptions.pricingType;
      if (resolvedOptions?.pricingValue !== undefined) found.pricingValue = resolvedOptions.pricingValue;
      if (resolvedOptions?.baseSessionsPerMonth !== undefined) found.baseSessionsPerMonth = resolvedOptions.baseSessionsPerMonth;
      if (resolvedOptions?.extraSessionPrice !== undefined) found.extraSessionPrice = resolvedOptions.extraSessionPrice;
      if (resolvedOptions?.scheduleDays !== undefined) found.scheduleDays = resolvedOptions.scheduleDays;
      if (resolvedOptions?.scheduleTime !== undefined) found.scheduleTime = resolvedOptions.scheduleTime;
      if (resolvedOptions?.scheduleTimes !== undefined) found.scheduleTimes = resolvedOptions.scheduleTimes;
      if ('startDate' in resolvedOptions) found.startDate = resolvedOptions.startDate;
      if ('endDate' in resolvedOptions) found.endDate = resolvedOptions.endDate;
      if ('vacationPeriods' in resolvedOptions) found.vacationPeriods = resolvedOptions.vacationPeriods;
      db.updateEnrollment(found);
      return found;
    }

    const now = new Date().toISOString();
    const newEnrollment: Enrollment = {
      id: `enr_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`,
      userId: activeUserId,
      studentId,
      groupId,
      serviceType: resolvedOptions?.serviceType || defaultType,
      billingType: resolvedOptions?.billingType || defaultBilling,
      billingMode: resolvedOptions?.billingMode || (resolvedOptions?.billingType as any) || group?.billingMode,
      pricingType: resolvedOptions?.pricingType || 'same_as_group',
      pricingValue: resolvedOptions?.pricingValue || 0,
      customPrice: calculatedPrice,
      hourlyRate: resolvedOptions?.hourlyRate,
      baseSessionsPerMonth: resolvedOptions?.baseSessionsPerMonth || baseSessions,
      extraSessionPrice: resolvedOptions?.extraSessionPrice,
      packageSessionsCount: resolvedOptions?.packageSessionsCount || 8,
      packagePrice: resolvedOptions?.packagePrice || calculatedPrice,
      scheduleDays: resolvedOptions?.scheduleDays,
      scheduleTime: resolvedOptions?.scheduleTime,
      scheduleTimes: resolvedOptions?.scheduleTimes,
      sessionCredit: resolvedOptions?.sessionCredit || 0,
      financialCredit: resolvedOptions?.financialCredit || 0,
      discount: resolvedOptions?.discount || 0,
      status: resolvedOptions?.status || 'active',
      joinedAt: resolvedOptions?.joinedAt || toLocalISODate(),
      startDate: resolvedOptions?.startDate,
      endDate: resolvedOptions?.endDate,
      vacationPeriods: resolvedOptions?.vacationPeriods,
      notes: resolvedOptions?.notes || '',
      updatedAt: now,
      createdAt: now,
    };

    removeDeletionTombstone('enrollment', newEnrollment.id, activeUserId);
    const allEnrollments = getList<Enrollment>(STORAGE_KEYS.ENROLLMENTS, []);
    allEnrollments.unshift(newEnrollment);
    saveList(STORAGE_KEYS.ENROLLMENTS, allEnrollments);
    recordMutationAndScheduleSync(activeUserId);
    try {
      notificationDomainHooks?.onScheduleChanged?.(activeUserId);
    } catch {}
    return newEnrollment;
  },

  removeEnrollment: (enrollmentId: string): void => {
    const activeUserId = getActiveUserId();
    addDeletionTombstone('enrollment', enrollmentId, activeUserId);
    const list = getList<Enrollment>(STORAGE_KEYS.ENROLLMENTS, []).filter((e) => e.id !== enrollmentId);
    saveList(STORAGE_KEYS.ENROLLMENTS, list);
    recordMutationAndScheduleSync(activeUserId);
    try {
      notificationDomainHooks?.onScheduleChanged?.(activeUserId);
    } catch {}
  },

  updateEnrollment: (enrollment: Enrollment): void => {
    const activeUserId = getActiveUserId();
    const now = new Date().toISOString();
    removeDeletionTombstone('enrollment', enrollment.id, activeUserId);
    const list = getList<Enrollment>(STORAGE_KEYS.ENROLLMENTS, []);
    const idx = list.findIndex((e) => e.id === enrollment.id);
    if (idx >= 0) {
      list[idx] = {
        ...enrollment,
        userId: enrollment.userId || list[idx].userId || activeUserId,
        updatedAt: now,
      };
    } else {
      list.unshift({
        ...enrollment,
        userId: enrollment.userId || activeUserId,
        updatedAt: now,
        createdAt: enrollment.createdAt || now,
      });
    }
    saveList(STORAGE_KEYS.ENROLLMENTS, list);
    recordMutationAndScheduleSync(activeUserId);
    try {
      notificationDomainHooks?.onScheduleChanged?.(activeUserId);
    } catch {}
  },

  /**
   * تعديل نظام وأسعار محاسبة اشتراك طالب (بدون المساس بالسجلات والحصص السابقة)
   */
  updateEnrollmentBilling: (
    enrollmentId: string,
    updates: {
      billingType?: BillingType;
      billingMode?: BillingMode;
      customPrice?: number;
      hourlyRate?: number;
      baseSessionsPerMonth?: number;
      extraSessionPrice?: number;
      packageSessionsCount?: number;
      packagePrice?: number;
      startDate?: string;
      endDate?: string;
      vacationPeriods?: VacationPeriod[];
    }
  ): Enrollment | undefined => {
    const enr = db.getEnrollmentById(enrollmentId);
    if (!enr) return undefined;

    const updated: Enrollment = {
      ...enr,
      billingType: updates.billingType ?? enr.billingType,
      billingMode: updates.billingMode ?? (updates.billingType as any) ?? enr.billingMode,
      customPrice: updates.customPrice !== undefined ? updates.customPrice : enr.customPrice,
      hourlyRate: 'hourlyRate' in updates ? updates.hourlyRate : enr.hourlyRate,
      baseSessionsPerMonth: 'baseSessionsPerMonth' in updates ? updates.baseSessionsPerMonth : enr.baseSessionsPerMonth,
      extraSessionPrice: 'extraSessionPrice' in updates ? updates.extraSessionPrice : enr.extraSessionPrice,
      packageSessionsCount: 'packageSessionsCount' in updates ? updates.packageSessionsCount : enr.packageSessionsCount,
      packagePrice: 'packagePrice' in updates ? updates.packagePrice : enr.packagePrice,
      startDate: 'startDate' in updates ? (updates.startDate?.trim() || undefined) : enr.startDate,
      endDate: 'endDate' in updates ? (updates.endDate?.trim() || undefined) : enr.endDate,
      vacationPeriods: 'vacationPeriods' in updates ? updates.vacationPeriods : enr.vacationPeriods,
    };

    db.updateEnrollment(updated);
    return updated;
  },

  // 4. Sessions (الحصص)
  getSessions: (userId?: string): Session[] => {
    return getSessionsSnapshot(userId).list;
  },

  getSessionById: (id: string): Session | undefined => {
    return getSessionsSnapshot().byId.get(id);
  },

  saveSession: (session: Session): void => {
    const activeUserId = getActiveUserId();
    const now = new Date().toISOString();
    const sessionWithUser: Session = {
      ...session,
      userId: session.userId || activeUserId,
      updatedAt: now,
      createdAt: session.createdAt || now,
    };
    removeDeletionTombstone('session', session.id, activeUserId);
    const list = getList<Session>(STORAGE_KEYS.SESSIONS, []);
    const idx = list.findIndex((s) => s.id === session.id);
    if (idx >= 0) {
      list[idx] = sessionWithUser;
    } else {
      list.unshift(sessionWithUser);
    }
    saveList(STORAGE_KEYS.SESSIONS, list);
    recordMutationAndScheduleSync(activeUserId);
    try {
      notificationDomainHooks?.onScheduleChanged?.(activeUserId);
    } catch {}
  },

  /**
   * تسجيل حصة أو عدة حصص Private مباشرة لطالب محدد، مع إنشاء جلسات الحضور واستهلاك الرصيد أو تسجيلها كمستحق
   */
  recordPrivateSessionsForStudent: (params: {
    studentId: string;
    enrollmentId: string;
    groupId: string;
    date: string;
    startTime: string;
    sessionCount?: number;
    sessionUnits?: number;
    pricePerStudent?: number;
    hours?: number;
    hourlyRate?: number;
    title?: string;
    notes?: string;
    attendanceStatus?: AttendanceStatus | 'cancelled';
    isCharged?: boolean;
    absenceReason?: string;
    sessionStatus?: 'completed' | 'cancelled' | 'scheduled';
    behaviorRating?: BehaviorRating;
    homeworkRating?: HomeworkRating;
  }): Session[] => runInSqliteScope(() => {
    const activeUserId = getActiveUserId();
    const count = Math.max(0.25, Number(params.sessionUnits ?? params.sessionCount) || 1);
    const student = db.getStudentById(params.studentId);
    const enrollment = db.getEnrollmentById(params.enrollmentId);
    const group = db.getGroupById(params.groupId);

    const billingMode: BillingMode =
      enrollment?.billingMode ||
      (enrollment?.billingType === 'hourly'
        ? 'hourly'
        : enrollment?.billingType === 'monthly'
        ? 'monthly'
        : enrollment?.billingType === 'package'
        ? 'package'
        : enrollment?.billingType === 'prepaid'
        ? 'prepaid'
        : 'postpaid') ||
      group?.billingMode ||
      (group?.billingType === 'hourly'
        ? 'hourly'
        : group?.billingType === 'monthly'
        ? 'monthly'
        : group?.billingType === 'package'
        ? 'package'
        : group?.billingType === 'prepaid'
        ? 'prepaid'
        : 'postpaid') ||
      'postpaid';

    const isHourly =
      billingMode === 'hourly' ||
      enrollment?.billingMode === 'hourly' ||
      enrollment?.billingType === 'hourly' ||
      group?.billingMode === 'hourly' ||
      group?.billingType === 'hourly' ||
      (params.hours !== undefined && params.hours > 0);

    const hours = params.hours && params.hours > 0 ? params.hours : 1;
    const hourlyRate = params.hourlyRate || enrollment?.hourlyRate || enrollment?.customPrice || group?.hourlyRate || group?.defaultPrice || 100;

    const isPackage =
      !isHourly && (
        enrollment?.billingMode === 'package' ||
        enrollment?.billingType === 'package' ||
        group?.billingMode === 'package' ||
        group?.billingType === 'package'
      );

    const packageSessionsCount = isPackage
      ? (enrollment?.packageSessionsCount || group?.packageSessionsCount || 10)
      : undefined;

    const packageTotalPrice = isPackage
      ? (enrollment?.packagePrice ||
         (group?.billingMode === 'package' || group?.billingType === 'package' ? group.defaultPrice : undefined) ||
         enrollment?.customPrice ||
         1000)
      : undefined;

    // Effective Session Price
    let effectiveSessionPrice = roundMoney(enrollment?.customPrice || group?.defaultPrice || 100, 2);
    if (isHourly) {
      effectiveSessionPrice = multiplyMoney(hours, hourlyRate);
    } else if (isPackage && packageSessionsCount && packageTotalPrice) {
      effectiveSessionPrice = divideMoney(packageTotalPrice, packageSessionsCount);
    }

    const totalSessionValue = multiplyMoney(count, effectiveSessionPrice);
    const packageId = isPackage ? (enrollment?.groupId || group?.id || `pkg_${enrollment?.id}`) : undefined;

    const dateObj = parseLocalDateStr(params.date);
    const month = !isNaN(dateObj.getTime()) ? dateObj.getMonth() + 1 : new Date().getMonth() + 1;
    const year = !isNaN(dateObj.getTime()) ? dateObj.getFullYear() : new Date().getFullYear();
    const dayName = !isNaN(dateObj.getTime()) ? getArabicDayName(params.date) : 'السبت';

    const isCancelled = params.attendanceStatus === 'cancelled' || params.sessionStatus === 'cancelled';
    const isAbsentFree = params.attendanceStatus === 'absent_free' || params.attendanceStatus === 'excused' || params.isCharged === false;
    const isAbsentCharged = params.attendanceStatus === 'absent_charged';

    const finalSessionStatus: 'completed' | 'cancelled' | 'scheduled' = isCancelled
      ? 'cancelled'
      : (params.sessionStatus || 'completed');

    const finalAttendanceStatus: AttendanceStatus = isCancelled
      ? 'excused'
      : isAbsentFree
      ? 'absent_free'
      : isAbsentCharged
      ? 'absent_charged'
      : (params.attendanceStatus as AttendanceStatus) || 'present';

    const finalIsCharged = isCancelled || isAbsentFree ? false : (params.isCharged !== undefined ? params.isCharged : true);

    const createdSessions: Session[] = [];
    const baseTitle = params.title || (isCancelled ? `حصة خاصة ملغاة: ${student?.name || 'طالب'}` : `حصة خاصة: ${student?.name || 'طالب'}`);

    const sessionId = `ses_priv_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
    
    const newSession: Session = {
      id: sessionId,
      userId: activeUserId,
      groupId: params.groupId,
      enrollmentId: params.enrollmentId,
      studentId: params.studentId,
      packageId,
      title: baseTitle,
      date: params.date,
      dayName,
      month,
      year,
      startTime: params.startTime,
      status: finalSessionStatus,
      pricePerStudent: totalSessionValue,
      sessionUnits: isHourly ? undefined : count,
      sessionCount: isHourly ? 1 : count,
      hours: isHourly ? hours : undefined,
      hourlyRate: isHourly ? hourlyRate : undefined,
      isHourly,
      billingMode,
      effectiveSessionPrice: isHourly ? effectiveSessionPrice : (count > 0 ? divideMoney(totalSessionValue, count) : effectiveSessionPrice),
      totalSessionValue,
      packageTotalPrice,
      packageSessionsCount,
      notes: params.notes || '',
      createdAt: new Date().toISOString(),
    };

    db.saveSession(newSession);
    createdSessions.push(newSession);

    // Create attendance record
    const attendanceRec: Attendance = {
      id: `att_priv_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`,
      userId: activeUserId,
      sessionId: newSession.id,
      studentId: params.studentId,
      enrollmentId: params.enrollmentId,
      status: finalAttendanceStatus,
      isCharged: finalIsCharged,
      sessionUnits: isHourly ? undefined : count,
      hours: isHourly ? hours : undefined,
      hourlyRate: isHourly ? hourlyRate : undefined,
      absenceReason: params.absenceReason || (isCancelled ? 'حصة ملغاة' : undefined),
      behaviorRating: params.behaviorRating,
      homeworkRating: params.homeworkRating,
      recordedAt: new Date().toISOString(),
      notes: params.notes || (params.absenceReason ? `سبب الغياب: ${params.absenceReason}` : undefined),
    };

    db.saveAttendanceBatch(newSession.id, [attendanceRec]);

    return createdSessions;
  }),

  /**
   * تسجيل حصة أو أكثر لعدة طلاب دفعة واحدة، مع احتساب النظام المالي والتسعير الخاص بكل طالب
   */
  recordBulkSessionsForStudents: (params: BulkCreateSessionsParams): BulkCreateSessionsResult => runInSqliteScope(() => {
    const activeUserId = getActiveUserId();
    const count = Math.max(1, Math.floor(params.sessionCount || 1));
    const idempotencyKey = params.idempotencyKey?.trim();

    if (idempotencyKey && executedBulkBatches.has(idempotencyKey)) {
      return executedBulkBatches.get(idempotencyKey)!;
    }

    const createdSessions: Session[] = [];
    const results: BulkStudentResultItem[] = [];
    let totalCreated = 0;

    const parsedDate = parseLocalDateStr(params.date);
    const month = !isNaN(parsedDate.getTime()) ? parsedDate.getMonth() + 1 : new Date().getMonth() + 1;
    const year = !isNaN(parsedDate.getTime()) ? parsedDate.getFullYear() : new Date().getFullYear();
    const dayName = !isNaN(parsedDate.getTime()) ? getArabicDayName(params.date) : 'السبت';

    for (const target of params.students) {
      const student = db.getStudentById(target.studentId);
      const enrollment = db.getEnrollmentById(target.enrollmentId);
      const group = db.getGroupById(target.groupId);

      if (!student) {
        results.push({
          studentId: target.studentId,
          studentName: 'غير معروف',
          enrollmentId: target.enrollmentId,
          groupId: target.groupId,
          groupName: group?.name || 'غير محدد',
          sessionsCreated: 0,
          billingMode: 'postpaid',
          chargedAmountPerSession: 0,
          totalAmount: 0,
          success: false,
          error: 'Student not found in database',
        });
        continue;
      }

      if (!enrollment || !group) {
        results.push({
          studentId: target.studentId,
          studentName: student.name,
          enrollmentId: target.enrollmentId,
          groupId: target.groupId,
          groupName: group?.name || 'غير محدد',
          sessionsCreated: 0,
          billingMode: 'postpaid',
          chargedAmountPerSession: 0,
          totalAmount: 0,
          success: false,
          error: 'Enrollment or Group not found',
        });
        continue;
      }

      const billingMode: BillingMode =
        enrollment.billingMode ||
        (enrollment.billingType === 'hourly' ? 'hourly' : enrollment.billingType === 'monthly' ? 'monthly' : enrollment.billingType === 'package' ? 'package' : enrollment.billingType === 'prepaid' ? 'prepaid' : 'postpaid') ||
        group.billingMode ||
        (group.billingType === 'hourly' ? 'hourly' : group.billingType === 'monthly' ? 'monthly' : group.billingType === 'package' ? 'package' : group.billingType === 'prepaid' ? 'prepaid' : 'postpaid') ||
        'postpaid';

      const isHourly =
        billingMode === 'hourly' ||
        enrollment.billingType === 'hourly' ||
        group.billingType === 'hourly' ||
        (target.hours !== undefined && target.hours > 0);

      const hours = target.hours && target.hours > 0 ? target.hours : 1;
      const hourlyRate =
        target.hourlyRate ||
        enrollment.hourlyRate ||
        enrollment.customPrice ||
        group.hourlyRate ||
        group.defaultPrice ||
        100;

      const isPackage =
        !isHourly &&
        (billingMode === 'package' ||
          enrollment.billingType === 'package' ||
          group.billingType === 'package');

      const packageSessionsCount = isPackage
        ? (enrollment.packageSessionsCount || group.packageSessionsCount || 10)
        : undefined;

      const packageTotalPrice = isPackage
        ? (enrollment.packagePrice ||
            (group.billingMode === 'package' || group.billingType === 'package' ? group.defaultPrice : undefined) ||
            enrollment.customPrice ||
            1000)
        : undefined;

      // Effective Session Price
      let effectiveSessionPrice = roundMoney(enrollment.customPrice || group.defaultPrice || 100, 2);
      if (isHourly) {
        effectiveSessionPrice = multiplyMoney(hours, hourlyRate);
      } else if (isPackage && packageSessionsCount && packageTotalPrice) {
        effectiveSessionPrice = divideMoney(packageTotalPrice, packageSessionsCount);
      }

      const totalStudentValue = multiplyMoney(count, effectiveSessionPrice);
      const packageId = isPackage ? (enrollment.groupId || group.id || `pkg_${enrollment.id}`) : undefined;
      const baseTitle = params.title?.trim() || `حصة دراسية: ${student.name}`;

      let studentSessionsCreated = 0;

      for (let i = 1; i <= count; i++) {
        const sessionSuffix = count > 1 ? ` (حصة ${i} من ${count})` : '';
        const sessionId = `ses_bulk_${Date.now()}_${student.id}_${i}_${Math.random().toString(36).substr(2, 6)}`;

        const newSession: Session = {
          id: sessionId,
          userId: activeUserId,
          groupId: target.groupId,
          enrollmentId: target.enrollmentId,
          studentId: target.studentId,
          packageId,
          title: `${baseTitle}${sessionSuffix}`,
          date: params.date,
          dayName,
          month,
          year,
          startTime: params.startTime || '16:00',
          endTime: params.endTime,
          status: params.status || 'completed',
          pricePerStudent: effectiveSessionPrice,
          hours: isHourly ? hours : undefined,
          hourlyRate: isHourly ? hourlyRate : undefined,
          sessionCount: 1,
          effectiveSessionPrice,
          totalSessionValue: effectiveSessionPrice,
          packageTotalPrice,
          packageSessionsCount,
          notes: params.notes || '',
          createdAt: new Date().toISOString(),
          billingModeSnapshot: billingMode,
          billingTypeSnapshot: enrollment.billingType,
          hourlyRateSnapshot: isHourly ? hourlyRate : undefined,
          sessionPriceSnapshot: enrollment.customPrice || group.defaultPrice,
          effectivePriceSnapshot: effectiveSessionPrice,
          packagePriceSnapshot: packageTotalPrice,
          packageSessionsCountSnapshot: packageSessionsCount,
          hoursSnapshot: isHourly ? hours : undefined,
        };

        db.saveSession(newSession);
        createdSessions.push(newSession);

        const attendanceRec: Attendance = {
          id: `att_bulk_${Date.now()}_${student.id}_${i}_${Math.random().toString(36).substr(2, 6)}`,
          userId: activeUserId,
          sessionId: newSession.id,
          studentId: target.studentId,
          enrollmentId: target.enrollmentId,
          status: params.attendanceStatus || 'present',
          isCharged: params.isCharged !== undefined ? params.isCharged : true,
          hours: isHourly ? hours : undefined,
          hourlyRate: isHourly ? hourlyRate : undefined,
          recordedAt: new Date().toISOString(),
          notes: params.notes || '',
          billingModeSnapshot: billingMode,
          billingTypeSnapshot: enrollment.billingType,
          hourlyRateSnapshot: isHourly ? hourlyRate : undefined,
          sessionPriceSnapshot: enrollment.customPrice || group.defaultPrice,
          effectivePriceSnapshot: effectiveSessionPrice,
          packagePriceSnapshot: packageTotalPrice,
          packageSessionsCountSnapshot: packageSessionsCount,
          hoursSnapshot: isHourly ? hours : undefined,
        };

        db.saveAttendanceBatch(newSession.id, [attendanceRec]);
        studentSessionsCreated++;
        totalCreated++;
      }

      results.push({
        studentId: student.id,
        studentName: student.name,
        enrollmentId: target.enrollmentId,
        groupId: target.groupId,
        groupName: group.name,
        sessionsCreated: studentSessionsCreated,
        billingMode,
        chargedAmountPerSession: effectiveSessionPrice,
        totalAmount: totalStudentValue,
        success: true,
      });
    }

    const finalResult: BulkCreateSessionsResult = {
      success: results.some((r) => r.success),
      totalCreated,
      totalRequested: params.students.length * count,
      sessionsPerStudent: count,
      studentCount: params.students.length,
      createdSessions,
      results,
    };

    if (idempotencyKey) {
      executedBulkBatches.set(idempotencyKey, finalResult);
      if (executedBulkBatches.size > 200) {
        const firstKey = executedBulkBatches.keys().next().value;
        if (firstKey) executedBulkBatches.delete(firstKey);
      }
    }

    return finalResult;
  }),

  deleteSession: (id: string): void => {
    const activeUserId = getActiveUserId();
    runInSqliteScope(() => {
      // 1. Tombstone session
      addDeletionTombstone('session', id, activeUserId);

      // 2. Cascade tombstones for attendance and refund credit if prepaid
      const attendance = getList<Attendance>(STORAGE_KEYS.ATTENDANCE, []);
      const sessionAtt = attendance.filter((a) => a.sessionId === id);
      sessionAtt.forEach((a) => addDeletionTombstone('attendance', a.id, activeUserId));

      sessionAtt.forEach((att) => {
        const isCharged = att.isCharged !== undefined ? att.isCharged : (att.status === 'present' || att.status === 'late' || att.status === 'absent_charged' || att.status === 'absent');
        if (isCharged) {
          const enrollments = db.getEnrollments();
          const enr = enrollments.find((e) => e.id === att.enrollmentId || (e.studentId === att.studentId));
          if (enr && (enr.billingMode === 'prepaid' || enr.billingType === 'prepaid' || enr.billingType === 'per_session')) {
            const balanceBefore = enr.sessionCredit || 0;
            enr.sessionCredit = balanceBefore + 1;
            db.updateEnrollment(enr);
            db.addCreditLog({
              enrollmentId: enr.id,
              studentId: enr.studentId,
              groupId: enr.groupId,
              type: 'refund',
              sessionsDelta: 1,
              balanceBefore,
              balanceAfter: enr.sessionCredit,
              reason: 'استرجاع رصيد حصة: تم حذف الحصة',
              date: toLocalISODate(),
              sessionId: id,
            });
          }
        }
      });

      const list = getList<Session>(STORAGE_KEYS.SESSIONS, []).filter((s) => s.id !== id);
      saveList(STORAGE_KEYS.SESSIONS, list);

      const remainingAtt = attendance.filter((a) => a.sessionId !== id);
      saveList(STORAGE_KEYS.ATTENDANCE, remainingAtt);
      recordMutationAndScheduleSync(activeUserId);
      try {
        notificationDomainHooks?.onScheduleChanged?.(activeUserId);
      } catch {}
    });
    performFullSync(activeUserId, false).catch(() => {});
  },

  // 5. Attendance (الحضور والغياب)
  getAttendance: (userId?: string): Attendance[] => {
    return getAttendanceSnapshot(userId).list;
  },

  getSessionAttendance: (sessionId: string): Attendance[] => {
    return getAttendanceSnapshot().bySessionId.get(sessionId) || EMPTY_ATTENDANCE;
  },

  getStudentAttendance: (studentId: string): Attendance[] => {
    return getAttendanceSnapshot().byStudentId.get(studentId) || EMPTY_ATTENDANCE;
  },

  // 5.1 Session Credit Logs (سجل حركات رصيد الحصص الدفع المسبق)
  getCreditLogs: (userId?: string): SessionCreditLog[] => {
    return getCreditLogsSnapshot(userId).list;
  },

  getEnrollmentCreditLogs: (enrollmentId: string): SessionCreditLog[] => {
    return getCreditLogsSnapshot().byEnrollmentId.get(enrollmentId) || EMPTY_CREDIT_LOGS;
  },

  addCreditLog: (logData: Omit<SessionCreditLog, 'id' | 'createdAt'>): SessionCreditLog => {
    const activeUserId = getActiveUserId();
    const logs = getList<SessionCreditLog>(STORAGE_KEYS.CREDIT_LOGS, []);
    const newLog: SessionCreditLog = {
      ...logData,
      userId: logData.userId || activeUserId,
      id: `crd_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`,
      createdAt: new Date().toISOString(),
    };
    logs.unshift(newLog);
    saveList(STORAGE_KEYS.CREDIT_LOGS, logs);
    return newLog;
  },

  /**
   * حفظ دفعة الحضور مع تحديث رصيد الحصص الدفع المسبق وسجل الحركات
   */
  saveAttendanceBatch: (sessionId: string, records: Attendance[]): void => runInSqliteScope(() => {
    const activeUserId = getActiveUserId();
    const session = db.getSessionById(sessionId);
    const existingAll = getList<Attendance>(STORAGE_KEYS.ATTENDANCE, []);
    const otherSessionsAtt = existingAll.filter((a) => a.sessionId !== sessionId);
    const oldSessionAttendance = existingAll.filter((a) => a.sessionId === sessionId);

    // Process credit changes for each student
    const enrollments = db.getEnrollments();
    records.forEach((rec) => {
      rec.userId = rec.userId || activeUserId;
      // Find matching enrollment
      const enr = enrollments.find(
        (e) => e.id === rec.enrollmentId || (e.studentId === rec.studentId && e.groupId === session?.groupId)
      );

      if (enr) {
        const isPrepaid = enr.billingMode === 'prepaid' || enr.billingType === 'prepaid' || (enr.billingType === 'per_session' && enr.billingMode !== 'postpaid');

        if (isPrepaid) {
          const oldRec = oldSessionAttendance.find((o) => o.studentId === rec.studentId);
          const oldIsCharged = oldRec
            ? (oldRec.isCharged !== undefined ? oldRec.isCharged : (oldRec.status === 'present' || oldRec.status === 'late' || oldRec.status === 'absent_charged' || oldRec.status === 'absent'))
            : false;
          
          const newIsCharged = rec.isCharged !== undefined
            ? rec.isCharged
            : (rec.status === 'present' || rec.status === 'late' || rec.status === 'absent_charged' || rec.status === 'absent');

          // Case 1: Newly charged attendance (Was unrecorded or uncharged, now charged)
          if (!oldIsCharged && newIsCharged) {
            const currentCredit = enr.sessionCredit || 0;
            if (currentCredit > 0) {
              const balanceBefore = currentCredit;
              enr.sessionCredit = balanceBefore - 1;
              db.updateEnrollment(enr);

              const reason = rec.status === 'absent_charged'
                ? `غياب محسوب: ${session?.title || 'حصة'} (${session?.date || ''})`
                : `حضور حصة: ${session?.title || 'حصة'} (${session?.date || ''})`;

              db.addCreditLog({
                enrollmentId: enr.id,
                studentId: enr.studentId,
                groupId: enr.groupId,
                type: 'consumption',
                sessionsDelta: -1,
                balanceBefore,
                balanceAfter: enr.sessionCredit,
                reason,
                date: session?.date || toLocalISODate(),
                sessionId,
              });
            } else {
              // Credit is 0: Do NOT make Session Credit negative (stays 0), record attendance as unpaid due session
              enr.sessionCredit = 0;
              db.updateEnrollment(enr);

              const sessionPrice = enr.customPrice || 100;
              const reason = rec.status === 'absent_charged'
                ? `غياب محسوب بينما الرصيد 0 - تسجيل كحصة مستحقة غير مدفوعة (مستحق: ${sessionPrice} ج.م)`
                : `حضور حصة بينما الرصيد 0 - تسجيل كحصة مستحقة غير مدفوعة (مستحق: ${sessionPrice} ج.م)`;

              db.addCreditLog({
                enrollmentId: enr.id,
                studentId: enr.studentId,
                groupId: enr.groupId,
                type: 'consumption',
                sessionsDelta: 0,
                balanceBefore: 0,
                balanceAfter: 0,
                reason,
                date: session?.date || toLocalISODate(),
                sessionId,
              });
            }
          }
          // Case 2: Changed from charged to uncharged (e.g. excused or cancelled)
          else if (oldIsCharged && !newIsCharged) {
            const balanceBefore = enr.sessionCredit || 0;
            enr.sessionCredit = balanceBefore + 1;
            db.updateEnrollment(enr);

            db.addCreditLog({
              enrollmentId: enr.id,
              studentId: enr.studentId,
              groupId: enr.groupId,
              type: 'refund',
              sessionsDelta: 1,
              balanceBefore,
              balanceAfter: enr.sessionCredit,
              reason: `استرجاع رصيد حصة: تغيير الحالة إلى غير محسوبة (${session?.date || ''})`,
              date: session?.date || toLocalISODate(),
              sessionId,
            });
          }
        }
      }
    });

    const now = new Date().toISOString();
    const recordsWithUserId = records.map((r) => {
      removeDeletionTombstone('attendance', r.id, activeUserId);
      return {
        ...r,
        userId: r.userId || activeUserId,
        updatedAt: now,
        recordedAt: r.recordedAt || now,
      };
    });

    // Merge new records into oldSessionAttendance by studentId, or clear if empty records array passed
    let mergedSessionAttendance: Attendance[] = [];
    if (records.length > 0) {
      const sessionAttendanceMap = new Map<string, Attendance>();
      oldSessionAttendance.forEach((a) => sessionAttendanceMap.set(a.studentId, a));
      recordsWithUserId.forEach((a) => sessionAttendanceMap.set(a.studentId, a));
      mergedSessionAttendance = Array.from(sessionAttendanceMap.values());
    } else {
      // Empty array explicitly clears attendance for this session
      mergedSessionAttendance = [];
    }

    const combined = [...mergedSessionAttendance, ...otherSessionsAtt];
    saveList(STORAGE_KEYS.ATTENDANCE, combined);

    // If session is scheduled and has attendance recorded, mark it completed
    if (session && session.status !== 'completed' && session.status !== 'cancelled') {
      if (mergedSessionAttendance.length > 0) {
        db.saveSession({ ...session, status: 'completed' });
      }
    }

    recordMutationAndScheduleSync(activeUserId);
    try {
      notificationDomainHooks?.onAttendanceBatchSaved?.({
        sessionId,
        session: db.getSessionById(sessionId) || session,
        newRecords: mergedSessionAttendance,
        oldRecords: oldSessionAttendance,
        userId: activeUserId,
      });
    } catch {}
  }),

  // 6. Payments Engine (نظام المدفوعات والتحصيلات المتطور)
  getPayments: (userId?: string): Payment[] => {
    return getPaymentsSnapshot(userId).list;
  },

  getStudentPayments: (studentId: string): Payment[] => {
    return getPaymentsSnapshot().byStudentId.get(studentId) || EMPTY_PAYMENTS;
  },

  getEnrollmentPayments: (enrollmentId: string): Payment[] => {
    const enr = db.getEnrollmentById(enrollmentId);
    const paymentsSnap = getPaymentsSnapshot();
    const studentPayments = enr
      ? paymentsSnap.byStudentId.get(enr.studentId) || EMPTY_PAYMENTS
      : paymentsSnap.byEnrollmentId.get(enrollmentId) || EMPTY_PAYMENTS;
    return studentPayments.filter((p) => {
      if (p.enrollmentId === enrollmentId) return true;
      if (!p.enrollmentId && enr && p.studentId === enr.studentId && p.groupId === enr.groupId) return true;
      return false;
    });
  },

  /**
   * تسجيل دفعة مالية مع تنفيذ قواعد المحاسبة، رصيد الحصص، ورصيد العمليات
   */
  recordPayment: (paymentData: Omit<Payment, 'id' | 'createdAt'>): Payment => runInSqliteScope(() => {
    const activeUserId = getActiveUserId();
    const payments = getList<Payment>(STORAGE_KEYS.PAYMENTS, []);
    const enrollments = db.getEnrollments();

    // Locate target enrollment
    let targetEnrollment = enrollments.find(
      (e) => e.id === paymentData.enrollmentId || (e.studentId === paymentData.studentId && e.groupId === paymentData.groupId)
    );

    const group = targetEnrollment ? db.getGroupById(targetEnrollment.groupId) : undefined;
    const sessionRate = getEffectiveSessionPrice(targetEnrollment, group);

    let sessionsPurchased = paymentData.sessionsPurchased || 0;
    let sessionsCovered = paymentData.sessionsCovered || 0;
    let financialCreditAdded = 0;
    let autoSessionsConverted = 0;
    let financialCreditConverted = 0;

    const paymentAmount = roundMoney(Number(paymentData.amount) || 0, 2);
    const paymentId = `pmt_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;

    if (targetEnrollment) {
      const isPrepaid =
        targetEnrollment.billingMode === 'prepaid' ||
        targetEnrollment.billingType === 'prepaid' ||
        (targetEnrollment.billingType === 'per_session' && targetEnrollment.billingMode !== 'postpaid');

      const isPostpaid =
        targetEnrollment.billingMode === 'postpaid' ||
        targetEnrollment.billingType === 'postpaid';

      const isPackage =
        targetEnrollment.billingMode === 'package' ||
        targetEnrollment.billingType === 'package';

      const prevSummary = db.calculateEnrollmentFinancials(targetEnrollment.id);
      const prevUnpaid = prevSummary ? prevSummary.unpaidSessionsCount : 0;
      const balanceBefore = targetEnrollment.sessionCredit || 0;

      let newSessions = 0;
      if (isPrepaid || isPackage) {
        if (sessionRate > 0) {
          const covered = calculateCoveredSessions(paymentAmount, sessionRate);
          const remainder = calculateMoneyRemainder(paymentAmount, sessionRate);
          newSessions = covered;
          sessionsPurchased = covered;
          sessionsCovered = covered;
          financialCreditAdded = remainder;
          targetEnrollment.financialCredit = roundMoney((targetEnrollment.financialCredit || 0) + remainder, 2);
        }
      } else if (isPostpaid) {
        // Postpaid: Settle unpaid sessions first, then convert excess to Session Credit
        const totalUnpaidValue = multiplyMoney(prevUnpaid, sessionRate);
        const covered = calculateCoveredSessions(paymentAmount, sessionRate);
        const remainder = calculateMoneyRemainder(paymentAmount, sessionRate);
        sessionsPurchased = covered;
        sessionsCovered = covered;
        financialCreditAdded = remainder;
        targetEnrollment.financialCredit = roundMoney((targetEnrollment.financialCredit || 0) + remainder, 2);

        if (paymentAmount > totalUnpaidValue && totalUnpaidValue > 0) {
          // Settles all unpaid sessions + converts excess to session credit
          const excessValue = subtractMoney(paymentAmount, totalUnpaidValue);
          const excessSessions = calculateCoveredSessions(excessValue, sessionRate);
          targetEnrollment.sessionCredit = balanceBefore + excessSessions;

          db.addCreditLog({
            enrollmentId: targetEnrollment.id,
            studentId: targetEnrollment.studentId,
            groupId: targetEnrollment.groupId,
            type: 'purchase',
            sessionsDelta: excessSessions,
            balanceBefore,
            balanceAfter: targetEnrollment.sessionCredit,
            reason: `سداد ${prevUnpaid} حصص مستحقة سابقة + تحويل الفائض (${excessSessions} حصص) إلى رصيد حصص متاح (سداد ${paymentAmount} ج.م)`,
            date: paymentData.date,
            paymentId,
          });
        } else if (paymentAmount > 0 && prevUnpaid === 0) {
          // No unpaid sessions -> Entire amount converted to Session Credit!
          const excessSessions = covered;
          targetEnrollment.sessionCredit = balanceBefore + excessSessions;

          db.addCreditLog({
            enrollmentId: targetEnrollment.id,
            studentId: targetEnrollment.studentId,
            groupId: targetEnrollment.groupId,
            type: 'purchase',
            sessionsDelta: excessSessions,
            balanceBefore,
            balanceAfter: targetEnrollment.sessionCredit,
            reason: `سداد آجل مسبق: إضافة ${excessSessions} حصص للرصيد المتاح (سداد ${paymentAmount} ج.م)`,
            date: paymentData.date,
            paymentId,
          });
        } else {
          // Partially or fully settles unpaid sessions without excess
          const settledCount = Math.min(prevUnpaid, covered);
          db.addCreditLog({
            enrollmentId: targetEnrollment.id,
            studentId: targetEnrollment.studentId,
            groupId: targetEnrollment.groupId,
            type: 'purchase',
            sessionsDelta: 0,
            balanceBefore,
            balanceAfter: balanceBefore,
            reason: `تسوية سداد ${settledCount} حصص مستحقة من إجمالي ${prevUnpaid} حصص (سداد ${paymentAmount} ج.م)`,
            date: paymentData.date,
            paymentId,
          });
        }
      } else {
        if (paymentData.paymentType === 'single_session') {
          sessionsPurchased = 1;
          sessionsCovered = 1;
          newSessions = 1;
        } else if (paymentData.paymentType === 'session_count') {
          sessionsPurchased = sessionsPurchased || 1;
          sessionsCovered = sessionsPurchased;
          newSessions = sessionsPurchased;
        } else if (paymentData.paymentType === 'custom_amount') {
          if (sessionRate > 0) {
            const covered = calculateCoveredSessions(paymentAmount, sessionRate);
            const remainder = calculateMoneyRemainder(paymentAmount, sessionRate);
            sessionsCovered = covered;
            sessionsPurchased = covered;
            financialCreditAdded = remainder;
            newSessions = covered;
            targetEnrollment.financialCredit = roundMoney((targetEnrollment.financialCredit || 0) + remainder, 2);
          }
        }
      }

      if ((isPrepaid || isPackage) && newSessions > 0) {
        let coveredUnpaid = 0;
        let addedToCredit = newSessions;
        if (prevUnpaid > 0) {
          coveredUnpaid = Math.min(prevUnpaid, newSessions);
          addedToCredit = newSessions - coveredUnpaid;
        }

        targetEnrollment.sessionCredit = balanceBefore + addedToCredit;

        let reason = '';
        if (coveredUnpaid > 0 && addedToCredit > 0) {
          reason = `سداد ${coveredUnpaid} حصص مستحقة سابقة + إضافة ${addedToCredit} حصص للرصيد المتاح (سداد مبلغ ${paymentAmount} ج.م)`;
        } else if (coveredUnpaid > 0) {
          reason = `سداد ${coveredUnpaid} حصص مستحقة سابقة (سداد مبلغ ${paymentAmount} ج.م)`;
        } else {
          reason = `شراء ${newSessions} حصص (سداد مبلغ ${paymentAmount} ج.م)`;
        }

        db.addCreditLog({
          enrollmentId: targetEnrollment.id,
          studentId: targetEnrollment.studentId,
          groupId: targetEnrollment.groupId,
          type: 'purchase',
          sessionsDelta: newSessions,
          balanceBefore,
          balanceAfter: targetEnrollment.sessionCredit,
          reason,
          date: paymentData.date,
          paymentId,
        });
      }

      // Check for Automatic Financial Credit Conversion to Session Credit
      if (sessionRate > 0 && (targetEnrollment.financialCredit || 0) >= sessionRate) {
        const canConvertSessions = calculateCoveredSessions(targetEnrollment.financialCredit || 0, sessionRate);
        if (canConvertSessions > 0) {
          const creditBalBefore = targetEnrollment.sessionCredit || 0;
          autoSessionsConverted = canConvertSessions;
          financialCreditConverted = multiplyMoney(canConvertSessions, sessionRate);
          targetEnrollment.sessionCredit = creditBalBefore + canConvertSessions;
          targetEnrollment.financialCredit = subtractMoney(targetEnrollment.financialCredit || 0, financialCreditConverted);

          db.addCreditLog({
            enrollmentId: targetEnrollment.id,
            studentId: targetEnrollment.studentId,
            groupId: targetEnrollment.groupId,
            type: 'adjustment',
            sessionsDelta: canConvertSessions,
            balanceBefore: creditBalBefore,
            balanceAfter: targetEnrollment.sessionCredit,
            reason: `تحويل رصيد مالي متراكم (${financialCreditConverted} ج.م) إلى +${canConvertSessions} حصة`,
            date: paymentData.date,
            paymentId,
          });
        }
      }

      // Update enrollment in storage
      db.updateEnrollment(targetEnrollment);
    }

    const now = new Date().toISOString();
    const newPayment: Payment = {
      ...paymentData,
      userId: paymentData.userId || activeUserId,
      id: paymentId,
      amount: paymentAmount,
      sessionsPurchased,
      sessionsCovered,
      financialCreditAdded,
      financialCreditConverted,
      autoSessionsConverted,
      createdAt: (paymentData as any).createdAt || now,
      updatedAt: now,
    };

    removeDeletionTombstone('payment', paymentId, activeUserId);
    payments.unshift(newPayment);
    saveList(STORAGE_KEYS.PAYMENTS, payments);
    recordMutationAndScheduleSync(activeUserId);
    try {
      notificationDomainHooks?.onPaymentRecorded?.({
        payment: newPayment,
        userId: activeUserId,
      });
    } catch {}
    return newPayment;
  }),

  savePayment: (payment: Payment): void => {
    const activeUserId = getActiveUserId();
    const now = new Date().toISOString();
    const paymentWithUser = {
      ...payment,
      userId: payment.userId || activeUserId,
      updatedAt: now,
      createdAt: payment.createdAt || now,
    };
    removeDeletionTombstone('payment', payment.id, activeUserId);
    const list = getList<Payment>(STORAGE_KEYS.PAYMENTS, []);
    const idx = list.findIndex((p) => p.id === payment.id);
    if (idx >= 0) {
      list[idx] = paymentWithUser;
    } else {
      list.unshift(paymentWithUser);
    }
    saveList(STORAGE_KEYS.PAYMENTS, list);
    recordMutationAndScheduleSync(activeUserId);
    try {
      notificationDomainHooks?.onFinancialsMutated?.(activeUserId);
    } catch {}
  },

  deletePayment: (id: string): void => {
    const activeUserId = getActiveUserId();
    addDeletionTombstone('payment', id, activeUserId);
    const list = getList<Payment>(STORAGE_KEYS.PAYMENTS, []).filter((p) => p.id !== id);
    saveList(STORAGE_KEYS.PAYMENTS, list);
    recordMutationAndScheduleSync(activeUserId);
    try {
      notificationDomainHooks?.onFinancialsMutated?.(activeUserId);
    } catch {}
    performFullSync(activeUserId, false).catch(() => {});
  },

  // 7. Teacher Profile (ملف المدرس)
  getTeacherProfile: (userId?: string): TeacherProfile => {
    const currentUserId = userId || getActiveUserId();
    try {
      const rawUser = readKv(`${STORAGE_KEYS.TEACHER_PROFILE}_${currentUserId}`);
      if (rawUser) return JSON.parse(rawUser);
    } catch {}

    const accounts = getList<UserAccount>(STORAGE_KEYS.ACCOUNTS, []);
    const account = accounts.find((a) => a.id === currentUserId);
    if (account) {
      return {
        name: account.name || 'أستاذ المادة',
        subject: account.subject || 'المادة الدراسية',
        phone: account.phone || '',
        centerOrSchool: account.centerOrSchool || 'سنتر تعليمي',
        academicYear: '2025 - 2026',
        currency: 'ج.م',
      };
    }

    try {
      const rawDefault = readKv(STORAGE_KEYS.TEACHER_PROFILE);
      if (rawDefault) return JSON.parse(rawDefault);
    } catch {}

    return DEFAULT_TEACHER_PROFILE;
  },

  saveTeacherProfile: (profile: TeacherProfile, userId?: string): void => {
    const currentUserId = userId || getActiveUserId();
    try {
      const json = JSON.stringify(profile);
      runInSqliteScope(() => {
        writeKv(`${STORAGE_KEYS.TEACHER_PROFILE}_${currentUserId}`, json, currentUserId);
        if (currentUserId === 'acc_master_teacher') {
          writeKv(STORAGE_KEYS.TEACHER_PROFILE, json, currentUserId);
        }
        if (isSqliteBooted() && suppressMutationDirtyDepth === 0) {
          const op = buildOutboxOp({
            userId: currentUserId,
            entityType: 'teacherProfile',
            entityId: 'profile',
            opType: 'upsert',
            payload: profile,
          });
          upsertMemoryOutboxOps(currentUserId, [op]);
          stagedOutboxOps.push(op);
        }
      });
      syncDirtyCounter++;
      recordMutationAndScheduleSync(currentUserId, 'teacher_profile');
    } catch {}
  },

  // ==========================================
  // Smart Notification & Alert Settings & States
  // ==========================================

  getNotificationSettings: (userId?: string): NotificationSettings => {
    const currentUserId = userId || getActiveUserId();
    try {
      const scoped = readKv(`${STORAGE_KEYS.NOTIFICATION_SETTINGS}_${currentUserId}`);
      if (scoped) return { ...DEFAULT_NOTIFICATION_SETTINGS, ...JSON.parse(scoped) };
      const rawDefault = readKv(STORAGE_KEYS.NOTIFICATION_SETTINGS);
      if (rawDefault) return { ...DEFAULT_NOTIFICATION_SETTINGS, ...JSON.parse(rawDefault) };
    } catch {}
    return DEFAULT_NOTIFICATION_SETTINGS;
  },

  saveNotificationSettings: (settings: NotificationSettings, userId?: string): void => {
    const currentUserId = userId || getActiveUserId();
    try {
      const serialized = JSON.stringify(settings);
      writeKv(`${STORAGE_KEYS.NOTIFICATION_SETTINGS}_${currentUserId}`, serialized, currentUserId);
      if (currentUserId === 'acc_master_teacher') {
        writeKv(STORAGE_KEYS.NOTIFICATION_SETTINGS, serialized, currentUserId);
      }
      notificationDomainHooks?.onNotificationSettingsChanged?.(currentUserId);
    } catch {}
  },

  getNotificationStates: (userId?: string): Record<string, NotificationStateItem> => {
    const currentUserId = userId || getActiveUserId();
    try {
      const raw = readKv(`${STORAGE_KEYS.NOTIFICATION_STATES}_${currentUserId}`) ||
                  readKv(STORAGE_KEYS.NOTIFICATION_STATES);
      if (raw) return JSON.parse(raw);
    } catch {}
    return {};
  },

  saveNotificationState: (item: NotificationStateItem, userId?: string): void => {
    const currentUserId = userId || getActiveUserId();
    try {
      const states = db.getNotificationStates(currentUserId);
      states[item.id] = { ...states[item.id], ...item };
      const serialized = JSON.stringify(states);
      writeKv(`${STORAGE_KEYS.NOTIFICATION_STATES}_${currentUserId}`, serialized, currentUserId);
      if (currentUserId === 'acc_master_teacher') {
        writeKv(STORAGE_KEYS.NOTIFICATION_STATES, serialized, currentUserId);
      }
      pruneNotificationStateMaps(150);
    } catch {}
  },

  markNotificationAsRead: (id: string, userId?: string): void => {
    const currentUserId = userId || getActiveUserId();
    const states = db.getNotificationStates(currentUserId);
    const existing = states[id] || { id, isRead: false };
    existing.isRead = !existing.isRead;
    existing.readAt = existing.isRead ? new Date().toISOString() : undefined;
    states[id] = existing;
    try {
      const serialized = JSON.stringify(states);
      writeKv(`${STORAGE_KEYS.NOTIFICATION_STATES}_${currentUserId}`, serialized, currentUserId);
      if (currentUserId === 'acc_master_teacher') {
        writeKv(STORAGE_KEYS.NOTIFICATION_STATES, serialized, currentUserId);
      }
      pruneNotificationStateMaps(150);
      notificationDomainHooks?.onNotificationStateMutated?.(currentUserId);
    } catch {}
  },

  markAllNotificationsAsRead: (ids: string[], userId?: string): void => {
    const currentUserId = userId || getActiveUserId();
    const states = db.getNotificationStates(currentUserId);
    const now = new Date().toISOString();
    ids.forEach((id) => {
      states[id] = {
        ...(states[id] || { id }),
        isRead: true,
        readAt: now,
      };
    });
    try {
      const serialized = JSON.stringify(states);
      writeKv(`${STORAGE_KEYS.NOTIFICATION_STATES}_${currentUserId}`, serialized, currentUserId);
      if (currentUserId === 'acc_master_teacher') {
        writeKv(STORAGE_KEYS.NOTIFICATION_STATES, serialized, currentUserId);
      }
      pruneNotificationStateMaps(150);
      notificationDomainHooks?.onNotificationStateMutated?.(currentUserId);
    } catch {}
  },

  dismissNotification: (id: string, userId?: string): void => {
    const currentUserId = userId || getActiveUserId();
    const states = db.getNotificationStates(currentUserId);
    states[id] = {
      ...(states[id] || { id, isRead: true }),
      isDismissed: true,
      dismissedAt: new Date().toISOString(),
    };
    try {
      const serialized = JSON.stringify(states);
      writeKv(`${STORAGE_KEYS.NOTIFICATION_STATES}_${currentUserId}`, serialized, currentUserId);
      if (currentUserId === 'acc_master_teacher') {
        writeKv(STORAGE_KEYS.NOTIFICATION_STATES, serialized, currentUserId);
      }
      pruneNotificationStateMaps(150);
      notificationDomainHooks?.onNotificationStateMutated?.(currentUserId);
    } catch {}
  },

  // ==========================================
  // 7.1 Homework & Quizzes System
  // ==========================================

  getHomeworkTests: (userId?: string): HomeworkTest[] => {
    const currentUserId = userId || getActiveUserId();
    const all = getList<HomeworkTest>(STORAGE_KEYS.HOMEWORK_TESTS, []);
    return all.filter((t) => (t.userId ? t.userId === currentUserId : currentUserId === 'acc_master_teacher'));
  },

  getHomeworkTestById: (id: string): HomeworkTest | undefined => {
    return db.getHomeworkTests().find((t) => t.id === id);
  },

  saveHomeworkTest: (test: HomeworkTest): HomeworkTest => {
    const activeUserId = getActiveUserId();
    const now = new Date().toISOString();
    const testWithUser: HomeworkTest = {
      ...test,
      userId: test.userId || activeUserId,
      updatedAt: now,
      createdAt: test.createdAt || now,
    };
    removeDeletionTombstone('homeworkTest', test.id, activeUserId);
    const list = getList<HomeworkTest>(STORAGE_KEYS.HOMEWORK_TESTS, []);
    const idx = list.findIndex((t) => t.id === test.id);
    if (idx >= 0) {
      list[idx] = testWithUser;
    } else {
      list.unshift(testWithUser);
    }
    saveList(STORAGE_KEYS.HOMEWORK_TESTS, list);
    recordMutationAndScheduleSync(activeUserId);
    return testWithUser;
  },

  deleteHomeworkTest: (id: string): void => {
    const activeUserId = getActiveUserId();
    addDeletionTombstone('homeworkTest', id, activeUserId);
    const list = getList<HomeworkTest>(STORAGE_KEYS.HOMEWORK_TESTS, []).filter((t) => t.id !== id);
    saveList(STORAGE_KEYS.HOMEWORK_TESTS, list);
    recordMutationAndScheduleSync(activeUserId);
    performFullSync(activeUserId, false).catch(() => {});
  },

  getHomeworkAssignments: (userId?: string): HomeworkAssignment[] => {
    const currentUserId = userId || getActiveUserId();
    const all = getList<HomeworkAssignment>(STORAGE_KEYS.HOMEWORK_ASSIGNMENTS, []);
    return all.filter((a) => (a.userId ? a.userId === currentUserId : currentUserId === 'acc_master_teacher'));
  },

  getHomeworkAssignmentById: (id: string): HomeworkAssignment | undefined => {
    return db.getHomeworkAssignments().find((a) => a.id === id);
  },

  getStudentHomeworkAssignments: (studentId: string): HomeworkAssignment[] => {
    return db.getHomeworkAssignments().filter((a) => a.studentId === studentId);
  },

  getGroupHomeworkAssignments: (groupId: string): HomeworkAssignment[] => {
    return db.getHomeworkAssignments().filter((a) => a.groupId === groupId);
  },

  saveHomeworkAssignment: (assignment: HomeworkAssignment): HomeworkAssignment => {
    const activeUserId = getActiveUserId();
    const now = new Date().toISOString();
    const assignmentWithUser: HomeworkAssignment = {
      ...assignment,
      userId: assignment.userId || activeUserId,
      updatedAt: now,
      createdAt: assignment.createdAt || now,
    };
    removeDeletionTombstone('homeworkAssignment', assignment.id, activeUserId);
    const list = getList<HomeworkAssignment>(STORAGE_KEYS.HOMEWORK_ASSIGNMENTS, []);
    const idx = list.findIndex((a) => a.id === assignment.id);
    if (idx >= 0) {
      list[idx] = assignmentWithUser;
    } else {
      list.unshift(assignmentWithUser);
    }
    saveList(STORAGE_KEYS.HOMEWORK_ASSIGNMENTS, list);
    recordMutationAndScheduleSync(activeUserId);
    return assignmentWithUser;
  },

  saveHomeworkAssignmentsBatch: (assignments: HomeworkAssignment[]): HomeworkAssignment[] => {
    const activeUserId = getActiveUserId();
    const now = new Date().toISOString();
    const list = getList<HomeworkAssignment>(STORAGE_KEYS.HOMEWORK_ASSIGNMENTS, []);
    const map = new Map<string, HomeworkAssignment>();

    for (const item of list) {
      map.set(item.id, item);
    }

    const savedItems: HomeworkAssignment[] = [];
    for (const a of assignments) {
      const itemWithUser: HomeworkAssignment = {
        ...a,
        userId: a.userId || activeUserId,
        updatedAt: now,
        createdAt: a.createdAt || now,
      };
      removeDeletionTombstone('homeworkAssignment', a.id, activeUserId);
      map.set(a.id, itemWithUser);
      savedItems.push(itemWithUser);
    }

    saveList(STORAGE_KEYS.HOMEWORK_ASSIGNMENTS, Array.from(map.values()));
    recordMutationAndScheduleSync(activeUserId);
    return savedItems;
  },

  deleteHomeworkAssignment: (id: string): void => {
    const activeUserId = getActiveUserId();
    addDeletionTombstone('homeworkAssignment', id, activeUserId);
    const list = getList<HomeworkAssignment>(STORAGE_KEYS.HOMEWORK_ASSIGNMENTS, []).filter((a) => a.id !== id);
    saveList(STORAGE_KEYS.HOMEWORK_ASSIGNMENTS, list);
    recordMutationAndScheduleSync(activeUserId);
    performFullSync(activeUserId, false).catch(() => {});
  },

  getHomeworkQuestionResults: (assignmentId?: string): HomeworkQuestionResult[] => {
    const all = getList<HomeworkQuestionResult>(STORAGE_KEYS.HOMEWORK_QUESTION_RESULTS, []);
    if (!assignmentId) return all;
    return all.filter((r) => r.assignmentId === assignmentId);
  },

  saveHomeworkQuestionResultsBatch: (results: HomeworkQuestionResult[]): void => {
    const all = getList<HomeworkQuestionResult>(STORAGE_KEYS.HOMEWORK_QUESTION_RESULTS, []);
    const map = new Map<string, HomeworkQuestionResult>();
    for (const r of all) {
      map.set(`${r.assignmentId}_${r.questionId}`, r);
    }
    for (const r of results) {
      map.set(`${r.assignmentId}_${r.questionId}`, r);
    }
    saveList(STORAGE_KEYS.HOMEWORK_QUESTION_RESULTS, Array.from(map.values()));
  },

  /**
   * Bulk assign a test to multiple students (e.g. all group members or selected students)
   */
  createAssignmentsForStudents: (params: {
    testId: string;
    studentIds: string[];
    groupId?: string;
    title?: string;
    description?: string;
    dueAt?: string;
  }): HomeworkAssignment[] => {
    const activeUserId = getActiveUserId();
    const test = db.getHomeworkTestById(params.testId);
    if (!test) {
      throw new Error(`Master test ${params.testId} not found`);
    }

    const students = db.getStudents();
    const group = params.groupId ? db.getGroupById(params.groupId) : undefined;
    const now = new Date().toISOString();
    const createdAssignments: HomeworkAssignment[] = [];

    for (const sId of params.studentIds) {
      const student = students.find((s) => s.id === sId);
      if (!student) continue;

      const assignmentId = `hwa_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
      const launchUrl = buildHomeworkLaunchUrl({
        test,
        student,
        assignmentId,
      });

      const newAssignment: HomeworkAssignment = {
        id: assignmentId,
        userId: activeUserId,
        testId: test.id,
        studentId: student.id,
        studentName: student.name,
        groupId: group?.id || params.groupId,
        groupName: group?.name,
        title: params.title || test.title,
        description: params.description || test.description,
        assignedAt: now,
        dueAt: params.dueAt,
        status: 'PENDING',
        launchUrl,
        createdAt: now,
        updatedAt: now,
      };

      createdAssignments.push(newAssignment);
    }

    return db.saveHomeworkAssignmentsBatch(createdAssignments);
  },

  assignHomeworkBatch: (params: {
    testId: string;
    studentIds: string[];
    groupId?: string;
    dueDate?: string;
    dueAt?: string;
    customTitle?: string;
    title?: string;
    customInstructions?: string;
    description?: string;
  }): HomeworkAssignment[] => {
    return db.createAssignmentsForStudents({
      testId: params.testId,
      studentIds: params.studentIds,
      groupId: params.groupId,
      dueAt: params.dueDate || params.dueAt,
      title: params.customTitle || params.title,
      description: params.customInstructions || params.description,
    });
  },

  // ==========================================
  // 7.2 Student Behavior & Quick Logs System
  // ==========================================

  getBehaviorLogs: (userId?: string): StudentBehaviorLog[] => {
    const currentUserId = userId || getActiveUserId();
    const all = getList<StudentBehaviorLog>(STORAGE_KEYS.BEHAVIOR_LOGS, []);
    return all.filter((b) => (b.userId ? b.userId === currentUserId : currentUserId === 'acc_master_teacher'));
  },

  getStudentBehaviorLogs: (studentId: string): StudentBehaviorLog[] => {
    return db.getBehaviorLogs()
      .filter((b) => b.studentId === studentId)
      .sort((a, b) => new Date(b.timestamp || b.createdAt).getTime() - new Date(a.timestamp || a.createdAt).getTime());
  },

  getGroupBehaviorLogs: (groupId: string): StudentBehaviorLog[] => {
    return db.getBehaviorLogs()
      .filter((b) => b.groupId === groupId)
      .sort((a, b) => new Date(b.timestamp || b.createdAt).getTime() - new Date(a.timestamp || a.createdAt).getTime());
  },

  saveBehaviorLog: (log: StudentBehaviorLog): StudentBehaviorLog => {
    const activeUserId = getActiveUserId();
    const now = new Date().toISOString();
    const logWithUser: StudentBehaviorLog = {
      ...log,
      userId: log.userId || activeUserId,
      timestamp: log.timestamp || now,
      updatedAt: now,
      createdAt: log.createdAt || now,
    };
    removeDeletionTombstone('behaviorLog', log.id, activeUserId);
    const list = getList<StudentBehaviorLog>(STORAGE_KEYS.BEHAVIOR_LOGS, []);
    const idx = list.findIndex((b) => b.id === log.id);
    if (idx >= 0) {
      list[idx] = logWithUser;
    } else {
      list.unshift(logWithUser);
    }
    saveList(STORAGE_KEYS.BEHAVIOR_LOGS, list);
    recordMutationAndScheduleSync(activeUserId);
    return logWithUser;
  },

  deleteBehaviorLog: (id: string): void => {
    const activeUserId = getActiveUserId();
    addDeletionTombstone('behaviorLog', id, activeUserId);
    const list = getList<StudentBehaviorLog>(STORAGE_KEYS.BEHAVIOR_LOGS, []).filter((b) => b.id !== id);
    saveList(STORAGE_KEYS.BEHAVIOR_LOGS, list);
    recordMutationAndScheduleSync(activeUserId);
    performFullSync(activeUserId, false).catch(() => {});
  },


  // ==========================================
  // 8. Advanced Financial Engine & Ledger Calculations
  // ==========================================

  /**
   * حساب السجل المالي والمحاسبي الكامل لاشتراك محدد لطالب في مجموعة أو درس خاص
   */
  calculateEnrollmentFinancials: (enrollmentId: string): EnrollmentFinancialSummary | undefined => {
    const activeUserId = getActiveUserId();
    const cacheKey = `${activeUserId}:${dbDomainRevision}:${getCurrentYearMonthCacheToken()}:${enrollmentId}`;
    if (enrollmentFinancialsCache.has(cacheKey)) {
      return enrollmentFinancialsCache.get(cacheKey);
    }

    const enrollment = db.getEnrollmentById(enrollmentId);
    if (!enrollment) {
      enrollmentFinancialsCache.set(cacheKey, undefined);
      return undefined;
    }

    const isPrivateService = enrollment.serviceType === 'private';
    const group = enrollment.groupId ? db.getGroupById(enrollment.groupId) : undefined;
    const groupName = isPrivateService
      ? (enrollment.subject ? (enrollment.subject.startsWith('درس خاص') ? enrollment.subject : `درس خاص - ${enrollment.subject}`) : 'درس خاص')
      : (group ? group.name : 'مجموعة محذوفة');
    const groupType = isPrivateService ? 'private' : (group ? group.type : enrollment.serviceType);
    const accentColor = group ? group.accentColor : (isPrivateService ? '#0F2A4A' : '#17375E');

    const sessionsSnap = getSessionsSnapshot(activeUserId);
    const allGroupSessions = sessionsSnap.list.filter((s) => {
      if (s.enrollmentId && s.enrollmentId === enrollment.id) return true;
      if (enrollment.groupId && s.groupId === enrollment.groupId) return true;
      if (isPrivateService && s.studentId === enrollment.studentId) return true;
      return false;
    });
    const sessions = allGroupSessions.filter((s) => s.status !== 'cancelled');
    const allGroupSessionIds = new Set(allGroupSessions.map((s) => s.id));
    const attendanceRecords = db.getStudentAttendance(enrollment.studentId);
    const payments = db.getEnrollmentPayments(enrollment.id);

    // Identify consumed sessions (present, late, absent_charged)
    const sessionIds = new Set(sessions.map((s) => s.id));
    const consumedAttendance = attendanceRecords.filter((a) => {
      if (!sessionIds.has(a.sessionId)) return false;
      if (a.isCharged !== undefined) return a.isCharged;
      return a.status === 'present' || a.status === 'late' || a.status === 'absent_charged' || a.status === 'absent';
    });

    const attendedCount = consumedAttendance.length;
    const consumedUnits = consumedAttendance.reduce((sum, a) => {
      const sess = sessionsSnap.byId.get(a.sessionId);
      const units =
        a.sessionUnits !== undefined && a.sessionUnits !== null
          ? Number(a.sessionUnits)
          : sess?.sessionUnits !== undefined && sess?.sessionUnits !== null
          ? Number(sess.sessionUnits)
          : sess?.sessionCount !== undefined && sess?.sessionCount !== null
          ? Number(sess.sessionCount)
          : 1;
      return sum + (isNaN(units) || units <= 0 ? 1 : units);
    }, 0);
    const attendedUnits = roundMoney(consumedUnits, 2);

    const baseSessionsLimit = enrollment.baseSessionsPerMonth || 8;
    const extraSessionRate =
      enrollment.extraSessionPrice ||
      (enrollment.customPrice > 0 ? divideMoney(enrollment.customPrice, baseSessionsLimit) : 100);

    const monthlyLedger: MonthlyBillingLedgerItem[] = [];
    let totalDue = 0;
    let extraSessionsTotal = 0;
    let totalAccumulatedHours = 0;

    const isHourly =
      enrollment.billingType === 'hourly' ||
      enrollment.billingMode === 'hourly' ||
      group?.billingType === 'hourly' ||
      group?.billingMode === 'hourly';

    const isPackage = !isHourly && (enrollment.billingMode === 'package' || enrollment.billingType === 'package' || group?.billingType === 'package' || group?.billingMode === 'package');

    const isPrepaid =
      !isHourly &&
      !isPackage && (
        enrollment.billingMode === 'prepaid' ||
        enrollment.billingType === 'prepaid' ||
        (enrollment.billingType === 'per_session' && enrollment.billingMode !== 'postpaid')
      );

    const isPostpaid =
      !isHourly &&
      !isPackage && (
        enrollment.billingMode === 'postpaid' ||
        enrollment.billingType === 'postpaid'
      );

    if (enrollment.billingType === 'monthly') {
      // Collect months where student has operational activity (start/join date, attended/active sessions, or payments)
      const monthsSet = new Set<string>();
      const studentObj = getStudentsSnapshot(activeUserId).byId.get(enrollment.studentId);
      const { startDate: effStart, endDate: effEnd, vacationPeriods: effVacations } =
        getEffectiveEnrollmentPeriod(enrollment, studentObj);
      const hasConfiguredPeriod =
        Boolean(effStart) || Boolean(effEnd) || effVacations.length > 0;

      const now = new Date();
      const todayLocalStr = toLocalISODate(now);
      const curYear = now.getFullYear();
      const curMonth = now.getMonth() + 1;
      const curMonthFirstDay = `${curYear}-${String(curMonth).padStart(2, '0')}-01`;
      const curMonthLastDay = `${curYear}-${String(curMonth).padStart(2, '0')}-${String(
        new Date(curYear, curMonth, 0).getDate()
      ).padStart(2, '0')}`;

      // Operational start month or legacy join month
      if (effStart) {
        if (effStart <= todayLocalStr && (!effEnd || effStart <= effEnd)) {
          const d = parseLocalDateStr(effStart);
          if (!isNaN(d.getTime())) {
            monthsSet.add(`${d.getFullYear()}-${d.getMonth() + 1}`);
          }
        }
      } else if (enrollment.joinedAt) {
        const d = parseLocalDateStr(enrollment.joinedAt);
        if (!isNaN(d.getTime())) {
          const joinedDateStr = toLocalISODate(d);
          if (!effEnd || joinedDateStr <= effEnd) {
            monthsSet.add(`${d.getFullYear()}-${d.getMonth() + 1}`);
          }
        }
      }

      // Current month (only if enrollment has started by end of current month and hasn't ended before start of current month)
      if ((!effStart || effStart <= curMonthLastDay) && (!effEnd || effEnd >= curMonthFirstDay)) {
        monthsSet.add(`${curYear}-${curMonth}`);
      }

      // Months from sessions (always include months with actual student attendance; only include unrecorded/group-wide sessions when enrollment was active on s.date)
      const consumedSessionIdsForStudent = new Set(consumedAttendance.map((a) => a.sessionId));
      sessions.forEach((s) => {
        if (s.month && s.year) {
          if (
            consumedSessionIdsForStudent.has(s.id) ||
            !hasConfiguredPeriod ||
            (s.date && isEnrollmentActiveOnDate(enrollment, s.date, studentObj))
          ) {
            monthsSet.add(`${s.year}-${s.month}`);
          }
        }
      });

      // Months from payments (always preserved 100%)
      payments.forEach((p) => {
        if (p.targetYear && p.targetMonth) {
          monthsSet.add(`${p.targetYear}-${p.targetMonth}`);
        } else if (p.year && p.month) {
          monthsSet.add(`${p.year}-${p.month}`);
        }
      });

      // Sort months chronologically
      const sortedMonths = Array.from(monthsSet).sort((a, b) => {
        const [y1, m1] = a.split('-').map(Number);
        const [y2, m2] = b.split('-').map(Number);
        return y1 !== y2 ? y1 - y2 : m1 - m2;
      });

      for (const mKey of sortedMonths) {
        const [year, month] = mKey.split('-').map(Number);

        // Count attended sessions in this month
        const monthSessions = sessions.filter((s) => s.month === month && s.year === year);
        const monthSessionIds = new Set(monthSessions.map((s) => s.id));
        const attendedThisMonth = consumedAttendance.filter((a) => monthSessionIds.has(a.sessionId)).length;

        const extraInMonth = Math.max(0, attendedThisMonth - baseSessionsLimit);
        const extraCharge = multiplyMoney(extraInMonth, extraSessionRate);
        const basePrice = roundMoney(enrollment.customPrice, 2);
        const totalRequired = addMoney(basePrice, extraCharge);

        extraSessionsTotal += extraInMonth;

        // Sum payments for this month
        const paidThisMonth = payments
          .filter((p) => {
            if (p.paymentType === 'specific_month') {
              return p.targetMonth === month && p.targetYear === year;
            }
            return false;
          })
          .reduce((sum, p) => sum + (Number(p.amount) || 0), 0);

        const paidThisMonthRounded = roundMoney(paidThisMonth, 2);
        const remainingThisMonth = Math.max(0, subtractMoney(totalRequired, paidThisMonthRounded));
        let status: MonthBillStatus = 'unpaid';
        if (paidThisMonthRounded >= totalRequired && totalRequired > 0) {
          status = 'fully_paid';
        } else if (paidThisMonthRounded > 0) {
          status = 'partially_paid';
        }

        monthlyLedger.push({
          month,
          year,
          monthName: getArabicMonthName(month),
          basePrice,
          baseSessions: baseSessionsLimit,
          attendedSessions: attendedThisMonth,
          extraSessions: extraInMonth,
          extraCharge,
          totalRequired,
          totalPaid: paidThisMonthRounded,
          remaining: remainingThisMonth,
          status,
        });

        totalDue = addMoney(totalDue, totalRequired);
      }
    } else if (isHourly) {
      // Hourly billing calculation: sum the exact duration of each charged lesson
      let hourlyGrossCharged = 0;
      consumedAttendance.forEach((a) => {
        const sess = sessions.find((s) => s.id === a.sessionId);
        const hours = a.hours !== undefined && a.hours !== null ? Number(a.hours) : (sess?.hours !== undefined && sess?.hours !== null ? Number(sess.hours) : 1);
        const rate = a.hourlyRate || sess?.hourlyRate || enrollment.hourlyRate || enrollment.customPrice || group?.hourlyRate || group?.defaultPrice || 100;
        totalAccumulatedHours = roundMoney(totalAccumulatedHours + hours, 2);
        hourlyGrossCharged = addMoney(hourlyGrossCharged, multiplyMoney(hours, rate));
      });
      totalDue = hourlyGrossCharged;
    } else if (isPackage) {
      // Package billing
      const packageSessions = enrollment.packageSessionsCount || group?.packageSessionsCount || 8;
      const packagePrice = enrollment.packagePrice || group?.defaultPrice || enrollment.customPrice;
      const unitRate = packageSessions > 0 ? divideMoney(packagePrice, packageSessions) : 100;
      totalDue = multiplyMoney(attendedUnits, unitRate);
    } else if (isPrepaid) {
      // PREPAID Rules:
      // - Normal attendance is automatically marked Paid (Due = 0).
      // - No session-credit system, no remaining prepaid credits.
      // - Session still counts as a normal completed session.
      // - Teacher can manually override an individual session to Unpaid/Due.
      // - Overridden sessions contribute to outstanding balance and unpaidSessionsCount.
      const sessionRate = getEffectiveSessionPrice(enrollment, group);
      const prepaidUnpaidAttendance = consumedAttendance.filter(
        (a) => a.paymentStatus === 'unpaid' || a.paymentOverride === 'unpaid' || a.isPaid === false
      );
      const prepaidPaidAttendance = consumedAttendance.filter(
        (a) => !(a.paymentStatus === 'unpaid' || a.paymentOverride === 'unpaid' || a.isPaid === false)
      );

      const prepaidPaidValue = prepaidPaidAttendance.reduce((sum, a) => {
        const sess = sessions.find((s) => s.id === a.sessionId);
        const units = a.sessionUnits !== undefined && a.sessionUnits !== null ? Number(a.sessionUnits) : (sess?.sessionUnits !== undefined && sess?.sessionUnits !== null ? Number(sess.sessionUnits) : 1);
        return addMoney(sum, a.sessionPriceSnapshot || multiplyMoney(units, sessionRate));
      }, 0);
      const prepaidUnpaidValue = prepaidUnpaidAttendance.reduce((sum, a) => {
        const sess = sessions.find((s) => s.id === a.sessionId);
        const units = a.sessionUnits !== undefined && a.sessionUnits !== null ? Number(a.sessionUnits) : (sess?.sessionUnits !== undefined && sess?.sessionUnits !== null ? Number(sess.sessionUnits) : 1);
        return addMoney(sum, a.sessionPriceSnapshot || multiplyMoney(units, sessionRate));
      }, 0);
      totalDue = addMoney(prepaidPaidValue, prepaidUnpaidValue);
    } else {
      // Per session billing (Prepaid / Postpaid)
      const sessionRate = getEffectiveSessionPrice(enrollment, group);
      totalDue = multiplyMoney(attendedUnits, sessionRate);
    }

    const freeAttendance = attendanceRecords.filter((a) => {
      if (!allGroupSessionIds.has(a.sessionId)) return false;
      if (a.isCharged !== undefined) return !a.isCharged;
      return a.status === 'absent_free' || a.status === 'excused';
    });
    const freeSessionsCount = freeAttendance.length;

    const sessionRate = getEffectiveSessionPrice(enrollment, group);
    const explicitPaymentsTotal = roundMoney(payments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0), 2);
    let totalPaid = explicitPaymentsTotal;

    let purchasedSessionsCount = 0;
    let usedSessionsCount = 0;
    let effectiveSessionCredit = 0;
    let sessionCreditValue = 0;
    let unpaidSessionsCount = 0;
    let settledSessionsCount = 0;
    let unpaidHours = 0;
    let remaining = 0;

    if (isHourly) {
      // Hourly mode stats: calculated purely on hours/duration, not session counts
      const effectiveHourlyRate = enrollment.hourlyRate || enrollment.customPrice || group?.hourlyRate || group?.defaultPrice || 100;
      usedSessionsCount = attendedCount;
      const prepaidHourlyPaidAttendance = consumedAttendance.filter(
        (a) => !(a.paymentStatus === 'unpaid' || a.paymentOverride === 'unpaid' || a.isPaid === false)
      );
      const isPrepaidHourly = enrollment.billingMode === 'prepaid' || enrollment.billingType === 'prepaid' || (enrollment.billingType === 'per_session' && enrollment.billingMode !== 'postpaid');

      if (isPrepaidHourly) {
        let paidHourlyVal = 0;
        prepaidHourlyPaidAttendance.forEach((a) => {
          const sess = sessions.find((s) => s.id === a.sessionId);
          const hours = a.hours !== undefined && a.hours !== null ? Number(a.hours) : (sess?.hours !== undefined && sess?.hours !== null ? Number(sess.hours) : 1);
          const rate = a.hourlyRate || sess?.hourlyRate || effectiveHourlyRate;
          paidHourlyVal = addMoney(paidHourlyVal, multiplyMoney(hours, rate));
        });
        totalPaid = addMoney(paidHourlyVal, explicitPaymentsTotal);
        remaining = Math.max(0, subtractMoney(totalDue, totalPaid));
        unpaidHours = effectiveHourlyRate > 0 && remaining > 0 ? Number((remaining / effectiveHourlyRate).toFixed(2)) : 0;
        settledSessionsCount = prepaidHourlyPaidAttendance.length;
        unpaidSessionsCount = Math.max(0, attendedCount - settledSessionsCount);
      } else {
        if (totalPaid >= totalDue) {
          remaining = 0;
          unpaidHours = 0;
          unpaidSessionsCount = 0;
          settledSessionsCount = attendedCount;
        } else {
          remaining = subtractMoney(totalDue, totalPaid);
          unpaidHours = effectiveHourlyRate > 0 ? Number((remaining / effectiveHourlyRate).toFixed(2)) : 0;
          settledSessionsCount = 0;
          unpaidSessionsCount = 0;
        }
      }
    } else if (isPrepaid) {
      // PREPAID Rules:
      // - Normal attendance is automatically marked Paid (Due = 0).
      // - No session-credit system, no remaining prepaid credits.
      // - Session still counts as a normal completed session.
      // - Teacher can manually override an individual session to Unpaid/Due.
      // - Overridden sessions contribute to outstanding balance and unpaidSessionsCount.
      const prepaidUnpaidAttendance = consumedAttendance.filter(
        (a) => a.paymentStatus === 'unpaid' || a.paymentOverride === 'unpaid' || a.isPaid === false
      );
      const prepaidPaidAttendance = consumedAttendance.filter(
        (a) => !(a.paymentStatus === 'unpaid' || a.paymentOverride === 'unpaid' || a.isPaid === false)
      );

      const prepaidPaidCount = prepaidPaidAttendance.length;
      const prepaidUnpaidCount = prepaidUnpaidAttendance.length;
      const prepaidPaidValue = prepaidPaidAttendance.reduce((sum, a) => {
        const sess = sessions.find((s) => s.id === a.sessionId);
        const units = a.sessionUnits !== undefined && a.sessionUnits !== null ? Number(a.sessionUnits) : (sess?.sessionUnits !== undefined && sess?.sessionUnits !== null ? Number(sess.sessionUnits) : 1);
        return addMoney(sum, a.sessionPriceSnapshot || multiplyMoney(units, sessionRate));
      }, 0);

      totalPaid = addMoney(prepaidPaidValue, explicitPaymentsTotal);
      remaining = Math.max(0, subtractMoney(totalDue, totalPaid));

      usedSessionsCount = attendedUnits;
      settledSessionsCount = prepaidPaidCount;
      effectiveSessionCredit = 0;
      sessionCreditValue = 0;

      const paymentsCoveredSessions = sessionRate > 0 ? calculateCoveredSessions(explicitPaymentsTotal, sessionRate) : 0;
      purchasedSessionsCount = prepaidPaidCount + paymentsCoveredSessions;
      unpaidSessionsCount = Math.max(0, prepaidUnpaidCount - paymentsCoveredSessions);
    } else if (isPostpaid) {
      // POSTPAID Rules:
      remaining = Math.max(0, subtractMoney(totalDue, totalPaid));
      if (totalPaid >= totalDue) {
        settledSessionsCount = attendedUnits;
        unpaidSessionsCount = 0;
        remaining = 0;
        const excess = subtractMoney(totalPaid, totalDue);
        effectiveSessionCredit = sessionRate > 0 ? calculateCoveredSessions(excess, sessionRate) : 0;
        sessionCreditValue = multiplyMoney(effectiveSessionCredit, sessionRate);
        purchasedSessionsCount = attendedUnits + effectiveSessionCredit;
        usedSessionsCount = attendedUnits;
      } else {
        settledSessionsCount = sessionRate > 0 ? calculateCoveredSessions(totalPaid, sessionRate) : 0;
        unpaidSessionsCount = Math.max(0, subtractMoney(attendedUnits, settledSessionsCount));
        effectiveSessionCredit = 0;
        sessionCreditValue = 0;
        purchasedSessionsCount = settledSessionsCount;
        usedSessionsCount = attendedUnits;
      }
    } else if (enrollment.billingType === 'monthly') {
      // Monthly Billing
      remaining = Math.max(0, subtractMoney(totalDue, totalPaid));
      purchasedSessionsCount = payments.length;
      usedSessionsCount = attendedUnits;
      effectiveSessionCredit = 0;
      sessionCreditValue = 0;
      unpaidSessionsCount = 0;
    } else {
      // Package or other
      const packageSessions = enrollment.packageSessionsCount || group?.packageSessionsCount || 10;
      const packagePrice = enrollment.packagePrice || group?.defaultPrice || enrollment.customPrice;
      const unitRate = packageSessions > 0 ? divideMoney(packagePrice, packageSessions) : sessionRate;

      const explicitPurchased = payments.reduce((sum, p) => {
        if (p.sessionsPurchased && p.sessionsPurchased > 0) return sum + p.sessionsPurchased;
        if (p.paymentType === 'single_session') return sum + 1;
        if (p.paymentType === 'session_count') return sum + (p.sessionsPurchased || 1);
        if (unitRate > 0 && p.amount) return sum + calculateCoveredSessions(Number(p.amount), unitRate);
        return sum;
      }, 0) + payments.reduce((sum, p) => sum + (p.autoSessionsConverted || 0), 0);

      purchasedSessionsCount = explicitPurchased > 0 ? explicitPurchased : (unitRate > 0 ? calculateCoveredSessions(totalPaid, unitRate) : 0);
      usedSessionsCount = Math.min(attendedUnits, purchasedSessionsCount);
      effectiveSessionCredit = Math.max(0, subtractMoney(purchasedSessionsCount, attendedUnits));
      sessionCreditValue = multiplyMoney(effectiveSessionCredit, unitRate);
      unpaidSessionsCount = Math.max(0, subtractMoney(attendedUnits, purchasedSessionsCount));
      remaining = Math.max(0, subtractMoney(totalDue, totalPaid));
    }

    // Exact Paid & Unpaid Lesson Quantities (Converting Payments into Equivalent Paid Lessons)
    let paidLessonsCount = 0;
    let unpaidLessonsCount = 0;

    if (!isHourly) {
      const effectiveUnitRate = isPackage
        ? (enrollment.packageSessionsCount && enrollment.packageSessionsCount > 0
            ? divideMoney(enrollment.packagePrice || group?.defaultPrice || enrollment.customPrice, enrollment.packageSessionsCount)
            : sessionRate)
        : sessionRate;

      if (effectiveUnitRate > 0) {
        paidLessonsCount = Math.min(attendedUnits, roundMoney(totalPaid / effectiveUnitRate, 2));
        unpaidLessonsCount = Math.max(0, roundMoney(subtractMoney(attendedUnits, paidLessonsCount), 2));
      } else {
        paidLessonsCount = attendedUnits;
        unpaidLessonsCount = 0;
      }
    }

    const creditLogs = db.getEnrollmentCreditLogs(enrollment.id);

    const summary: EnrollmentFinancialSummary = {
      enrollmentId: enrollment.id,
      groupId: enrollment.groupId,
      groupName,
      groupType,
      accentColor,
      billingType: enrollment.billingType,
      billingMode: enrollment.billingMode,
      customPrice: enrollment.customPrice,
      effectiveSessionPrice: sessionRate,
      packagePrice: enrollment.packagePrice,
      packageSessionsCount: enrollment.packageSessionsCount,
      baseSessionsPerMonth: baseSessionsLimit,
      totalDue,
      totalPaid,
      remaining,
      sessionCredit: effectiveSessionCredit,
      sessionCreditValue,
      financialCredit: enrollment.financialCredit || 0,
      attendedSessionsCount: attendedUnits,
      actualOccurrencesCount: attendedCount,
      totalConsumedUnits: attendedUnits,
      totalHours: isHourly ? totalAccumulatedHours : undefined,
      unpaidHours: isHourly ? unpaidHours : undefined,
      extraSessionsCount: extraSessionsTotal,
      purchasedSessionsCount,
      usedSessionsCount,
      settledSessionsCount,
      freeSessionsCount,
      unpaidSessionsCount,
      paidLessonsCount,
      unpaidLessonsCount,
      creditLogs,
      monthlyLedger,
      payments,
      startDate: enrollment.startDate,
      endDate: enrollment.endDate,
      vacationPeriods: enrollment.vacationPeriods,
    };
    enrollmentFinancialsCache.set(cacheKey, summary);
    return summary;
  },

  /**
   * حساب التقرير المالي الشامل للطالب عبر كل المجموعات والدروس الخاصة
   */
  calculateStudentGrandFinancials: (studentId: string): StudentGrandFinancialSummary => {
    const activeUserId = getActiveUserId();
    const cacheKey = `${activeUserId}:${dbDomainRevision}:${getCurrentYearMonthCacheToken()}:${studentId}`;
    const cached = studentGrandFinancialsCache.get(cacheKey);
    if (cached) {
      return cached;
    }

    const student = db.getStudentById(studentId);
    const studentName = student ? student.name : 'طالب غير محدد';
    const enrollments = db.getStudentEnrollments(studentId);
    const allPayments = db.getStudentPayments(studentId);

    const enrollmentsSummary: EnrollmentFinancialSummary[] = [];
    let grandTotalDue = 0;
    let grandTotalPaid = 0;
    let grandRemaining = 0;
    let totalSessionCredit = 0;
    let totalUnpaidSessions = 0;
    let totalFinancialCredit = 0;

    for (const enr of enrollments) {
      const summary = db.calculateEnrollmentFinancials(enr.id);
      if (summary) {
        enrollmentsSummary.push(summary);
        grandTotalDue = addMoney(grandTotalDue, summary.totalDue);
        grandTotalPaid = addMoney(grandTotalPaid, summary.totalPaid);
        grandRemaining = addMoney(grandRemaining, summary.remaining);
        totalSessionCredit += summary.sessionCredit;
        totalUnpaidSessions += summary.unpaidSessionsCount;
        totalFinancialCredit = addMoney(totalFinancialCredit, summary.financialCredit);
      }
    }

    const groupSummaries = enrollmentsSummary.filter((e) => e.groupType !== 'private');
    const privateSummaries = enrollmentsSummary.filter((e) => e.groupType === 'private');

    const buildCategoryBreakdown = (summaries: EnrollmentFinancialSummary[]): CategoryFinancialBreakdown => {
      const totalDue = roundMoney(summaries.reduce((sum, s) => sum + s.totalDue, 0), 2);
      const totalPaid = roundMoney(summaries.reduce((sum, s) => sum + s.totalPaid, 0), 2);
      const remaining = roundMoney(summaries.reduce((sum, s) => sum + s.remaining, 0), 2);
      const totalSessionCredit = summaries.reduce((sum, s) => sum + s.sessionCredit, 0);
      const totalUnpaidSessions = summaries.reduce((sum, s) => sum + s.unpaidSessionsCount, 0);
      const totalFinancialCredit = roundMoney(summaries.reduce((sum, s) => sum + s.financialCredit, 0), 2);

      const lessonSummaries = summaries.filter((s) => s.billingType !== 'hourly' && s.billingMode !== 'hourly');
      const hourlySummaries = summaries.filter((s) => s.billingType === 'hourly' || s.billingMode === 'hourly');

      const totalCompletedLessons = roundMoney(
        lessonSummaries.reduce((sum, s) => sum + (s.totalConsumedUnits || s.attendedSessionsCount || 0), 0),
        2
      );
      const totalPaidLessons = roundMoney(
        lessonSummaries.reduce((sum, s) => sum + (s.paidLessonsCount ?? s.settledSessionsCount ?? 0), 0),
        2
      );
      const totalUnpaidLessons = roundMoney(
        lessonSummaries.reduce((sum, s) => sum + (s.unpaidLessonsCount ?? s.unpaidSessionsCount ?? 0), 0),
        2
      );
      const totalAppointments = summaries.reduce((sum, s) => sum + (s.actualOccurrencesCount || 0), 0);
      const totalHours = roundMoney(hourlySummaries.reduce((sum, s) => sum + (s.totalHours || 0), 0), 2);
      const totalUnpaidHours = roundMoney(hourlySummaries.reduce((sum, s) => sum + (s.unpaidHours || 0), 0), 2);

      return {
        totalDue,
        totalPaid,
        remaining,
        totalSessionCredit,
        totalUnpaidSessions,
        totalCompletedLessons,
        totalPaidLessons,
        totalUnpaidLessons,
        totalAppointments,
        totalHours,
        totalUnpaidHours,
        totalFinancialCredit,
        enrollments: summaries,
      };
    };

    const groupsFinancials = buildCategoryBreakdown(groupSummaries);
    const privateFinancials = buildCategoryBreakdown(privateSummaries);

    const grandCompletedLessons = roundMoney(
      (groupsFinancials.totalCompletedLessons || 0) + (privateFinancials.totalCompletedLessons || 0),
      2
    );
    const grandPaidLessons = roundMoney(
      (groupsFinancials.totalPaidLessons || 0) + (privateFinancials.totalPaidLessons || 0),
      2
    );
    const grandUnpaidLessons = roundMoney(
      (groupsFinancials.totalUnpaidLessons || 0) + (privateFinancials.totalUnpaidLessons || 0),
      2
    );
    const grandAppointmentsCount =
      (groupsFinancials.totalAppointments || 0) + (privateFinancials.totalAppointments || 0);
    const grandTotalHours = roundMoney(
      (groupsFinancials.totalHours || 0) + (privateFinancials.totalHours || 0),
      2
    );
    const grandUnpaidHours = roundMoney(
      (groupsFinancials.totalUnpaidHours || 0) + (privateFinancials.totalUnpaidHours || 0),
      2
    );

    const grandSummary: StudentGrandFinancialSummary = {
      studentId,
      studentName,
      enrollmentsSummary,
      grandTotalDue,
      grandTotalPaid,
      grandRemaining,
      totalSessionCredit,
      totalUnpaidSessions,
      grandCompletedLessons,
      grandPaidLessons,
      grandUnpaidLessons,
      grandAppointmentsCount,
      grandTotalHours,
      grandUnpaidHours,
      totalFinancialCredit,
      allPayments,
      groupsFinancials,
      privateFinancials,
      hasGroupService: groupSummaries.length > 0,
      hasPrivateService: privateSummaries.length > 0,
    };
    studentGrandFinancialsCache.set(cacheKey, grandSummary);
    return grandSummary;
  },

  /**
   * حساب التقرير المالي للمجموعة مع تفاصيل كل طالب
   */
  calculateGroupFinancials: (groupId: string): GroupFinancialSummary | undefined => {
    const activeUserId = getActiveUserId();
    const cacheKey = `${activeUserId}:${dbDomainRevision}:${getCurrentYearMonthCacheToken()}:${groupId}`;
    if (groupFinancialsCache.has(cacheKey)) {
      return groupFinancialsCache.get(cacheKey);
    }

    const group = db.getGroupById(groupId);
    if (!group) {
      groupFinancialsCache.set(cacheKey, undefined);
      return undefined;
    }

    const enrollments = db.getGroupEnrollments(groupId);
    const studentsById = getStudentsSnapshot(activeUserId).byId;
    const sessions = getSessionsSnapshot(activeUserId).byGroupId.get(groupId) || [];
    const completedSessions = sessions.filter((s) => s.status === 'completed');

    let totalDue = 0;
    let totalPaid = 0;
    let totalPrepaidCredits = 0;
    let totalAttendedSessions = 0;

    const studentsSummary: GroupFinancialSummary['studentsSummary'] = [];

    for (const enr of enrollments) {
      const st = studentsById.get(enr.studentId);
      if (!st) continue;

      const enrSummary = db.calculateEnrollmentFinancials(enr.id);
      if (enrSummary) {
        totalDue = addMoney(totalDue, enrSummary.totalDue);
        totalPaid = addMoney(totalPaid, enrSummary.totalPaid);
        totalPrepaidCredits += enrSummary.sessionCredit;
        totalAttendedSessions += enrSummary.attendedSessionsCount;

        studentsSummary.push({
          student: st,
          enrollment: enr,
          totalDue: enrSummary.totalDue,
          totalPaid: enrSummary.totalPaid,
          remaining: enrSummary.remaining,
          sessionCredit: enrSummary.sessionCredit,
          financialCredit: enrSummary.financialCredit,
          attendedCount: enrSummary.attendedSessionsCount,
        });
      }
    }

    const isHourlyGroup = group.billingType === 'hourly' || group.billingMode === 'hourly';
    const isPrivateGroup = group.type === 'private';
    const attBySession = getAttendanceSnapshot(activeUserId).bySessionId;
    const completedLessonsOrSessionsCount =
      isPrivateGroup && !isHourlyGroup
        ? roundMoney(
            completedSessions.reduce((sum, s) => {
              const att = attBySession.get(s.id)?.[0];
              return sum + getSessionLessonQuantity(s, att);
            }, 0),
            2
          )
        : completedSessions.length;

    const remainingAmount = Math.max(0, subtractMoney(totalDue, totalPaid));

    const summary: GroupFinancialSummary = {
      groupId: group.id,
      groupName: group.name,
      groupType: group.type,
      accentColor: group.accentColor,
      billingType: group.billingType,
      defaultPrice: group.defaultPrice,
      totalStudents: enrollments.length,
      totalDue,
      totalPaid,
      remaining: remainingAmount,
      totalCompletedSessions: completedLessonsOrSessionsCount,
      totalCompletedAppointments: completedSessions.length,
      completedSessionsCount: completedLessonsOrSessionsCount,
      totalExpectedRevenue: totalDue,
      totalRevenue: totalPaid,
      totalRemainingDues: remainingAmount,
      totalAttendedSessions: roundMoney(totalAttendedSessions, 2),
      totalPrepaidCredits,
      studentsSummary,
    };
    groupFinancialsCache.set(cacheKey, summary);
    return summary;
  },

  /**
   * ملخص الدروس الخاصة لليوم لطالب محدد (Feature 1)
   * Today's Private Lessons Summary for a student
   */
  getStudentTodayPrivateSummary: (studentId: string, targetDate?: string): TodayStudentPrivateSummary => {
    const student = db.getStudentById(studentId);
    const date = targetDate || getLocalDateString();
    const studentName = student?.name || '';

    const allEnrollments = db.getStudentPrivateEnrollments(studentId);
    const privateGroupIds = new Set(allEnrollments.map((e) => e.enrollment.groupId));

    const allSessions = db.getSessions();
    const todaySessions = allSessions.filter((s) => {
      if (s.date !== date) return false;
      if (s.studentId === studentId) return true;
      if (s.groupId && privateGroupIds.has(s.groupId)) return true;
      return false;
    });

    const allAttendance = db.getAttendance();
    const todayAttendance = allAttendance.filter((a) => {
      if (a.studentId !== studentId) return false;
      const s = allSessions.find((sess) => sess.id === a.sessionId);
      return s && s.date === date;
    });

    const allGroups = db.getGroups();
    const allEnrs = db.getEnrollments();
    const allStudents = db.getStudents();
    const studentsById = new Map<string, Student>();
    allStudents.forEach((st) => studentsById.set(st.id, st));
    const scheduledItems = getScheduledClassesForDate(date, allGroups, allStudents, allEnrs);
    const studentScheduledPrivate = scheduledItems.filter(
      (it) => it.isPrivate && (it.studentId === studentId || it.studentName === studentName)
    );

    const sessionItems: TodayPrivateSessionItem[] = [];

    // 1. First add recorded / active session records for today
    todaySessions.forEach((s) => {
      const att = todayAttendance.find((a) => a.sessionId === s.id);
      if (
        !isExplicitPrivateSessionOperationalOnDate(
          s,
          date,
          allEnrs,
          studentsById,
          Boolean(att) || s.status === 'completed'
        )
      ) {
        return;
      }
      const enr = allEnrollments.find(
        (e) => e.enrollment.id === s.enrollmentId || e.enrollment.groupId === s.groupId
      )?.enrollment;
      const grp = allGroups.find((g) => g.id === s.groupId);

      const isHourly =
        enr?.billingMode === 'hourly' ||
        enr?.billingType === 'hourly' ||
        grp?.billingMode === 'hourly' ||
        grp?.billingType === 'hourly';
      const isPackage =
        !isHourly &&
        (enr?.billingMode === 'package' ||
          enr?.billingType === 'package' ||
          grp?.billingMode === 'package' ||
          grp?.billingType === 'package');
      const isMonthly =
        !isHourly &&
        !isPackage &&
        (enr?.billingMode === 'monthly' ||
          enr?.billingType === 'monthly' ||
          grp?.billingMode === 'monthly' ||
          grp?.billingType === 'monthly');

      const status: AttendanceStatus | 'unrecorded' = att
        ? att.status
        : s.status === 'completed'
        ? 'present'
        : 'unrecorded';
      const isPresent = status === 'present' || status === 'late';
      const isChargedAbsent =
        status === 'absent_charged' || (status === 'absent' && att?.isCharged !== false);

      const sessionUnits = !isHourly
        ? att?.sessionUnits !== undefined && att?.sessionUnits !== null && Number(att.sessionUnits) > 0
          ? Number(att.sessionUnits)
          : s.sessionUnits !== undefined && s.sessionUnits !== null && Number(s.sessionUnits) > 0
          ? Number(s.sessionUnits)
          : isPresent || isChargedAbsent
          ? 1
          : undefined
        : undefined;

      const hours = isHourly
        ? att?.hours !== undefined && att?.hours !== null && Number(att.hours) > 0
          ? Number(att.hours)
          : s.hours !== undefined && s.hours !== null && Number(s.hours) > 0
          ? Number(s.hours)
          : isPresent || isChargedAbsent
          ? 1
          : undefined
        : undefined;

      // Incomplete check (Feature 3)
      const isIncomplete =
        Boolean(s.isIncomplete || att?.isIncomplete) ||
        (isPresent &&
          (isHourly
            ? hours === undefined || hours === null || hours <= 0
            : !isMonthly
            ? sessionUnits === undefined || sessionUnits === null || sessionUnits <= 0
            : false));

      // Financial value calculation (monetary precision)
      let price = 0;
      if ((isPresent || isChargedAbsent) && !isIncomplete) {
        if (isHourly) {
          const rate =
            enr?.hourlyRate ||
            grp?.hourlyRate ||
            enr?.customPrice ||
            grp?.defaultPrice ||
            100;
          price = roundMoney(multiplyMoney(hours || 0, rate), 2);
        } else if (isPackage) {
          const pkgSessions = enr?.packageSessionsCount || grp?.packageSessionsCount || 8;
          const pkgPrice =
            enr?.packagePrice ||
            grp?.defaultPrice ||
            pkgSessions * (enr?.customPrice || 100);
          const unitRate =
            pkgSessions > 0
              ? divideMoney(pkgPrice, pkgSessions)
              : enr?.customPrice || 100;
          price = roundMoney(multiplyMoney(sessionUnits || 0, unitRate), 2);
        } else if (isMonthly) {
          price = 0; // Monthly subscription is flat, not per session
        } else {
          // Postpaid / Prepaid / Per-session
          const rate = enr?.customPrice || grp?.defaultPrice || 100;
          price = roundMoney(multiplyMoney(sessionUnits || 0, rate), 2);
        }
      }

      sessionItems.push({
        sessionId: s.id,
        occurrenceId: s.id,
        studentId,
        studentName,
        enrollmentId: s.enrollmentId || enr?.id,
        groupId: s.groupId,
        subject: grp?.subject || s.title || 'Private Lesson',
        time: formatTimeDisplay(s.startTime, getAppLanguage().startsWith('ar')),
        status,
        sessionUnits,
        hours,
        price,
        billingMode:
          enr?.billingMode ||
          (isHourly ? 'hourly' : isPackage ? 'package' : isMonthly ? 'monthly' : 'postpaid'),
        isIncomplete,
        notes: att?.notes || s.notes,
      });
    });

    // 2. Add scheduled appointments not yet converted to a session
    studentScheduledPrivate.forEach((sch) => {
      const alreadyHas = sessionItems.some(
        (it) => it.time === sch.time || (it.sessionId && sch.id.includes(it.sessionId))
      );
      if (!alreadyHas) {
        const enr = allEnrollments.find((e) => e.enrollment.groupId === sch.groupId)?.enrollment;
        const grp = allGroups.find((g) => g.id === sch.groupId);
        const isHourly =
          enr?.billingMode === 'hourly' ||
          enr?.billingType === 'hourly' ||
          grp?.billingMode === 'hourly';

        sessionItems.push({
          occurrenceId: sch.id,
          studentId,
          studentName,
          enrollmentId: enr?.id || sch.enrollmentId,
          groupId: sch.groupId,
          subject: sch.subject || 'Private Lesson',
          time: sch.time,
          status: 'unrecorded',
          price: 0,
          billingMode: enr?.billingMode || (isHourly ? 'hourly' : 'postpaid'),
          isIncomplete: false,
        });
      }
    });

    // Sort items chronologically
    sessionItems.sort((a, b) => {
      const minA = parseTimeToMinutes(a.time);
      const minB = parseTimeToMinutes(b.time);
      return minA - minB;
    });

    const recordedItems = sessionItems.filter((it) => it.status !== 'unrecorded');
    const unrecordedItems = sessionItems.filter((it) => it.status === 'unrecorded');
    const incompleteItems = sessionItems.filter((it) => it.isIncomplete);

    const totalSessionUnits = roundMoney(
      recordedItems.reduce(
        (sum, it) =>
          sum + (!it.isIncomplete && it.sessionUnits && it.sessionUnits > 0 ? it.sessionUnits : 0),
        0
      ),
      2
    );
    const totalHours = roundMoney(
      recordedItems.reduce(
        (sum, it) => sum + (!it.isIncomplete && it.hours && it.hours > 0 ? it.hours : 0),
        0
      ),
      2
    );
    const totalAmount = roundMoney(
      recordedItems.reduce(
        (sum, it) => sum + (!it.isIncomplete && it.price && it.price > 0 ? it.price : 0),
        0
      ),
      2
    );

    const isEn = !getAppLanguage().startsWith('ar');
    let totalUnitsOrHoursText = '';
    if (totalHours > 0 && totalSessionUnits === 0) {
      totalUnitsOrHoursText = formatSessionQuantityDisplay({ hours: totalHours, isHourly: true }, !isEn);
    } else if (totalSessionUnits > 0) {
      totalUnitsOrHoursText = formatSessionQuantityDisplay({ sessionUnits: totalSessionUnits, isHourly: false }, !isEn);
    } else {
      totalUnitsOrHoursText = isEn ? '0 Sessions' : '0 حصة';
    }

    return {
      studentId,
      studentName,
      date,
      visitsCount: sessionItems.length,
      recordedVisitsCount: recordedItems.length,
      unrecordedVisitsCount: unrecordedItems.length,
      totalSessionUnits,
      totalHours,
      totalAmount,
      hasIncomplete: incompleteItems.length > 0,
      incompleteCount: incompleteItems.length,
      totalUnitsOrHoursText,
      sessions: sessionItems,
    };
  },

  /**
   * جلب ملخص الدروس الخاصة لليوم لجميع الطلاب الذين لديهم دروس خاصة اليوم
   */
  getAllTodayPrivateSummaries: (targetDate?: string): TodayStudentPrivateSummary[] => {
    const date = targetDate || getLocalDateString();
    const students = db.getStudents().filter((s) => s.status !== 'archived');
    const list: TodayStudentPrivateSummary[] = [];

    students.forEach((st) => {
      const summary = db.getStudentTodayPrivateSummary(st.id, date);
      if (summary.visitsCount > 0) {
        list.push(summary);
      }
    });

    return list;
  },

  /**
   * حساب السجل المالي التاريخي الكامل (شهري + سنوي + إجمالي)
   * مع احتساب حصص الدفع المسبق المؤكدة كإيراد محصل فعلياً
   */
  calculateFinancialHistory: (userId?: string): LifetimeFinancialSummary => {
    const resolvedUserId = userId || getActiveUserId();
    const cacheKey = `${resolvedUserId}:${dbDomainRevision}:${getCurrentYearMonthCacheToken()}`;
    const cached = financialHistoryCache.get(cacheKey);
    if (cached) {
      return cached;
    }

    const groupsSnap = getGroupsSnapshot(resolvedUserId);
    const groups = groupsSnap.list;
    const enrollmentsSnap = getEnrollmentsSnapshot(resolvedUserId);
    const enrollments = enrollmentsSnap.list;
    const sessions = getSessionsSnapshot(resolvedUserId).list;
    const attendanceSnap = getAttendanceSnapshot(resolvedUserId);
    const payments = getPaymentsSnapshot(resolvedUserId).list;

    // Collect all months with activity (from sessions, payments, and current month)
    const monthKeysSet = new Set<string>();
    const now = new Date();
    monthKeysSet.add(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`);

    sessions.forEach((s) => {
      const y = s.year || (s.date ? Number(s.date.split('-')[0]) : now.getFullYear());
      const m = s.month || (s.date ? Number(s.date.split('-')[1]) : now.getMonth() + 1);
      if (y && m) {
        monthKeysSet.add(`${y}-${String(m).padStart(2, '0')}`);
      }
    });

    payments.forEach((p) => {
      const y = p.targetYear || p.year || (p.date ? Number(p.date.split('-')[0]) : now.getFullYear());
      const m = p.targetMonth || p.month || (p.date ? Number(p.date.split('-')[1]) : now.getMonth() + 1);
      if (y && m) {
        monthKeysSet.add(`${y}-${String(m).padStart(2, '0')}`);
      }
    });

    const sortedMonthKeys = Array.from(monthKeysSet).sort((a, b) => a.localeCompare(b));
    const monthRecords: MonthFinancialRecord[] = [];

    for (const mKey of sortedMonthKeys) {
      const [year, month] = mKey.split('-').map(Number);
      const monthName = `${getArabicMonthName(month)} ${year}`;

      const monthSessions = sessions.filter((s) => {
        const sYear = s.year || (s.date ? Number(s.date.split('-')[0]) : 0);
        const sMonth = s.month || (s.date ? Number(s.date.split('-')[1]) : 0);
        return sYear === year && sMonth === month;
      });

      const monthPayments = payments.filter((p) => {
        const pYear = p.targetYear || p.year || (p.date ? Number(p.date.split('-')[0]) : 0);
        const pMonth = p.targetMonth || p.month || (p.date ? Number(p.date.split('-')[1]) : 0);
        return pYear === year && pMonth === month;
      });

      const initBreakdown = (): PeriodFinancialBreakdown => ({
        totalSessions: 0,
        completedSessions: 0,
        presentCount: 0,
        lateCount: 0,
        absentChargedCount: 0,
        freeCount: 0,
        totalSessionValue: 0,
        totalCollected: 0,
        totalDue: 0,
        totalRemaining: 0,
      });

      const groupBreakdown = initBreakdown();
      const privateBreakdown = initBreakdown();
      const methodStats: Record<string, { label: string; amount: number; count: number; color?: string }> = {
        cash: { label: 'كاش (نقداً)', amount: 0, count: 0, color: '#17375E' },
        vodafone_cash: { label: 'فودافون كاش', amount: 0, count: 0, color: '#0F2A4A' },
        instapay: { label: 'إنستاباي (InstaPay)', amount: 0, count: 0, color: '#5F7083' },
        bank_transfer: { label: 'تحويل بنكي', amount: 0, count: 0, color: '#17375E' },
        prepaid_auto: { label: 'دفع مسبق للحصص', amount: 0, count: 0, color: '#0F2A4A' },
        other: { label: 'أخرى', amount: 0, count: 0, color: '#5F7083' },
      };

      let totalCompleted = 0;
      let presentCount = 0;
      let lateCount = 0;
      let absentChargedCount = 0;
      let freeCount = 0;
      let cancelledCount = 0;
      let totalSessionVal = 0;
      let totalCollected = 0;
      let totalDue = 0;
      let totalRemaining = 0;

      monthSessions.forEach((s) => {
        const isCompleted = s.status === 'completed';
        const isCancelled = s.status === 'cancelled';
        if (isCancelled) cancelledCount++;

        const grp = s.groupId ? groupsSnap.byId.get(s.groupId) : undefined;
        const isPrivate = !!s.studentId || grp?.type === 'private' || s.groupId.startsWith('private_');
        const targetB = isPrivate ? privateBreakdown : groupBreakdown;

        const sAttendance = attendanceSnap.bySessionId.get(s.id) || EMPTY_ATTENDANCE;
        const sEnr =
          (s.enrollmentId ? enrollmentsSnap.byId.get(s.enrollmentId) : undefined) ||
          (sAttendance[0]?.enrollmentId ? enrollmentsSnap.byId.get(sAttendance[0].enrollmentId) : undefined) ||
          (s.studentId
            ? enrollments.find((e) => e.studentId === s.studentId && e.groupId === s.groupId)
            : undefined);
        const isSessionHourly =
          s.isHourly === true ||
          s.billingMode === 'hourly' ||
          sEnr?.billingType === 'hourly' ||
          sEnr?.billingMode === 'hourly' ||
          grp?.billingType === 'hourly' ||
          grp?.billingMode === 'hourly' ||
          (s.hours !== undefined && Number(s.hours) > 0 && !s.sessionUnits && !sAttendance[0]?.sessionUnits);

        // Session-based Private uses sessionUnits; Hourly and Group stay 1 per session
        const sessionLessonQty = isPrivate && !isSessionHourly ? getSessionLessonQuantity(s, sAttendance[0]) : 1;

        targetB.totalSessions = roundMoney(targetB.totalSessions + sessionLessonQty, 2);
        if (isCompleted) {
          totalCompleted = roundMoney(totalCompleted + sessionLessonQty, 2);
          targetB.completedSessions = roundMoney(targetB.completedSessions + sessionLessonQty, 2);
        }

        sAttendance.forEach((a) => {
          const attLessonQty = isPrivate && !isSessionHourly ? getSessionLessonQuantity(s, a) : 1;
          if (a.status === 'present') {
            presentCount = roundMoney(presentCount + attLessonQty, 2);
            targetB.presentCount = roundMoney(targetB.presentCount + attLessonQty, 2);
          } else if (a.status === 'late') {
            lateCount = roundMoney(lateCount + attLessonQty, 2);
            targetB.lateCount = roundMoney(targetB.lateCount + attLessonQty, 2);
          } else if (a.status === 'absent_charged' || (a.status === 'absent' && a.isCharged !== false)) {
            absentChargedCount = roundMoney(absentChargedCount + attLessonQty, 2);
            targetB.absentChargedCount = roundMoney(targetB.absentChargedCount + attLessonQty, 2);
          } else if (a.status === 'absent_free' || a.status === 'excused') {
            freeCount = roundMoney(freeCount + attLessonQty, 2);
            targetB.freeCount = roundMoney(targetB.freeCount + attLessonQty, 2);
          }

          const isCharged =
            isCompleted &&
            (a.status === 'present' || a.status === 'late' || a.status === 'absent_charged' || (a.status === 'absent' && a.isCharged !== false));

          if (isCharged) {
            const enr = enrollments.find(
              (e) => e.id === a.enrollmentId || (e.studentId === a.studentId && e.groupId === s.groupId)
            );
            const isHourly =
              enr?.billingType === 'hourly' ||
              enr?.billingMode === 'hourly' ||
              grp?.billingType === 'hourly' ||
              grp?.billingMode === 'hourly';
            const isPackage = !isHourly && (enr?.billingMode === 'package' || enr?.billingType === 'package' || grp?.billingType === 'package');
            const isPrepaid =
              !isHourly &&
              !isPackage &&
              (enr?.billingMode === 'prepaid' ||
                enr?.billingType === 'prepaid' ||
                (enr?.billingType === 'per_session' && enr?.billingMode !== 'postpaid') ||
                grp?.billingType === 'prepaid' ||
                (!enr?.billingMode && !enr?.billingType));

            let sessionVal = 0;
            if (isHourly) {
              const hours = a.hours !== undefined && a.hours !== null ? Number(a.hours) : (s.hours !== undefined && s.hours !== null ? Number(s.hours) : 1);
              const rate = a.hourlyRate || s.hourlyRate || enr?.hourlyRate || grp?.hourlyRate || enr?.customPrice || grp?.defaultPrice || 100;
              sessionVal = roundMoney(multiplyMoney(hours, rate), 2);
            } else if (isPackage) {
              const qty = getSessionLessonQuantity(s, a);
              const pkgSessions = enr?.packageSessionsCount || grp?.packageSessionsCount || 8;
              const pkgPrice = enr?.packagePrice || grp?.defaultPrice || enr?.customPrice || 800;
              const uRate = pkgSessions > 0 ? divideMoney(pkgPrice, pkgSessions) : 100;
              sessionVal = roundMoney(multiplyMoney(qty, uRate), 2);
            } else {
              const qty = getSessionLessonQuantity(s, a);
              const sRate = a.sessionPriceSnapshot || (enr ? getEffectiveSessionPrice(enr, grp) : (grp?.defaultPrice || 100));
              sessionVal = roundMoney(multiplyMoney(qty, sRate), 2);
            }

            totalSessionVal = addMoney(totalSessionVal, sessionVal);
            targetB.totalSessionValue = addMoney(targetB.totalSessionValue, sessionVal);

            const isUnpaid = a.paymentStatus === 'unpaid' || a.paymentOverride === 'unpaid' || a.isPaid === false;
            if (isPrepaid && !isUnpaid) {
              totalCollected = addMoney(totalCollected, sessionVal);
              targetB.totalCollected = addMoney(targetB.totalCollected, sessionVal);
              totalDue = addMoney(totalDue, sessionVal);
              targetB.totalDue = addMoney(targetB.totalDue, sessionVal);

              methodStats.prepaid_auto.amount = addMoney(methodStats.prepaid_auto.amount, sessionVal);
              methodStats.prepaid_auto.count++;
            } else {
              totalDue = addMoney(totalDue, sessionVal);
              targetB.totalDue = addMoney(targetB.totalDue, sessionVal);
              totalRemaining = addMoney(totalRemaining, sessionVal);
              targetB.totalRemaining = addMoney(targetB.totalRemaining, sessionVal);
            }
          }
        });
      });

      monthPayments.forEach((p) => {
        const amt = Number(p.amount) || 0;
        if (amt <= 0) return;

        const grp = p.groupId ? groups.find((g) => g.id === p.groupId) : (p.enrollmentId ? groups.find((g) => g.id === enrollments.find((e) => e.id === p.enrollmentId)?.groupId) : undefined);
        const isPrivate = grp?.type === 'private' || (p.groupId && p.groupId.startsWith('private_'));
        const targetB = isPrivate ? privateBreakdown : groupBreakdown;

        totalCollected = addMoney(totalCollected, amt);
        targetB.totalCollected = addMoney(targetB.totalCollected, amt);

        if (p.paymentType === 'specific_month') {
          totalDue = addMoney(totalDue, amt);
          targetB.totalDue = addMoney(targetB.totalDue, amt);
        }

        const m = p.paymentMethod || 'cash';
        if (methodStats[m]) {
          methodStats[m].amount = addMoney(methodStats[m].amount, amt);
          methodStats[m].count++;
        } else {
          methodStats.other.amount = addMoney(methodStats.other.amount, amt);
          methodStats.other.count++;
        }
      });

      totalRemaining = Math.max(0, subtractMoney(totalDue, totalCollected));
      groupBreakdown.totalRemaining = Math.max(0, subtractMoney(groupBreakdown.totalDue, groupBreakdown.totalCollected));
      privateBreakdown.totalRemaining = Math.max(0, subtractMoney(privateBreakdown.totalDue, privateBreakdown.totalCollected));

      monthRecords.push({
        year,
        month,
        monthYear: mKey,
        monthName,
        totalCompletedSessions: totalCompleted,
        presentSessionsCount: presentCount,
        lateSessionsCount: lateCount,
        absentChargedCount: absentChargedCount,
        freeSessionsCount: freeCount,
        cancelledSessionsCount: cancelledCount,
        totalSessionValue: totalSessionVal,
        totalCollected,
        totalDue,
        totalRemaining,
        group: groupBreakdown,
        private: privateBreakdown,
        methodStats,
      });
    }

    const yearMap: Record<number, MonthFinancialRecord[]> = {};
    monthRecords.forEach((m) => {
      if (!yearMap[m.year]) yearMap[m.year] = [];
      yearMap[m.year].push(m);
    });

    const yearRecords: YearFinancialRecord[] = Object.entries(yearMap)
      .sort((a, b) => Number(b[0]) - Number(a[0]))
      .map(([yearStr, mList]) => {
        const yr = Number(yearStr);
        const initB = (): PeriodFinancialBreakdown => ({
          totalSessions: 0,
          completedSessions: 0,
          presentCount: 0,
          lateCount: 0,
          absentChargedCount: 0,
          freeCount: 0,
          totalSessionValue: 0,
          totalCollected: 0,
          totalDue: 0,
          totalRemaining: 0,
        });

        const grpB = initB();
        const privB = initB();

        let totalComp = 0;
        let pCount = 0;
        let lCount = 0;
        let aCount = 0;
        let fCount = 0;
        let tVal = 0;
        let tColl = 0;
        let tDue = 0;
        let tRem = 0;

        mList.forEach((m) => {
          totalComp = roundMoney(totalComp + m.totalCompletedSessions, 2);
          pCount = roundMoney(pCount + m.presentSessionsCount, 2);
          lCount = roundMoney(lCount + m.lateSessionsCount, 2);
          aCount = roundMoney(aCount + m.absentChargedCount, 2);
          fCount = roundMoney(fCount + m.freeSessionsCount, 2);
          tVal = addMoney(tVal, m.totalSessionValue);
          tColl = addMoney(tColl, m.totalCollected);
          tDue = addMoney(tDue, m.totalDue);
          tRem = addMoney(tRem, m.totalRemaining);

          grpB.totalSessions = roundMoney(grpB.totalSessions + m.group.totalSessions, 2);
          grpB.completedSessions = roundMoney(grpB.completedSessions + m.group.completedSessions, 2);
          grpB.presentCount = roundMoney(grpB.presentCount + m.group.presentCount, 2);
          grpB.lateCount = roundMoney(grpB.lateCount + m.group.lateCount, 2);
          grpB.absentChargedCount = roundMoney(grpB.absentChargedCount + m.group.absentChargedCount, 2);
          grpB.freeCount = roundMoney(grpB.freeCount + m.group.freeCount, 2);
          grpB.totalSessionValue = addMoney(grpB.totalSessionValue, m.group.totalSessionValue);
          grpB.totalCollected = addMoney(grpB.totalCollected, m.group.totalCollected);
          grpB.totalDue = addMoney(grpB.totalDue, m.group.totalDue);
          grpB.totalRemaining = addMoney(grpB.totalRemaining, m.group.totalRemaining);

          privB.totalSessions = roundMoney(privB.totalSessions + m.private.totalSessions, 2);
          privB.completedSessions = roundMoney(privB.completedSessions + m.private.completedSessions, 2);
          privB.presentCount = roundMoney(privB.presentCount + m.private.presentCount, 2);
          privB.lateCount = roundMoney(privB.lateCount + m.private.lateCount, 2);
          privB.absentChargedCount = roundMoney(privB.absentChargedCount + m.private.absentChargedCount, 2);
          privB.freeCount = roundMoney(privB.freeCount + m.private.freeCount, 2);
          privB.totalSessionValue = addMoney(privB.totalSessionValue, m.private.totalSessionValue);
          privB.totalCollected = addMoney(privB.totalCollected, m.private.totalCollected);
          privB.totalDue = addMoney(privB.totalDue, m.private.totalDue);
          privB.totalRemaining = addMoney(privB.totalRemaining, m.private.totalRemaining);
        });

        return {
          year: yr,
          yearName: `${yr}`,
          totalCompletedSessions: totalComp,
          presentSessionsCount: pCount,
          lateSessionsCount: lCount,
          absentChargedCount: aCount,
          freeSessionsCount: fCount,
          totalSessionValue: tVal,
          totalCollected: tColl,
          totalDue: tDue,
          totalRemaining: tRem,
          group: grpB,
          private: privB,
          months: mList.sort((a, b) => b.month - a.month),
        };
      });

    const lifeGrp: PeriodFinancialBreakdown = {
      totalSessions: 0,
      completedSessions: 0,
      presentCount: 0,
      lateCount: 0,
      absentChargedCount: 0,
      freeCount: 0,
      totalSessionValue: 0,
      totalCollected: 0,
      totalDue: 0,
      totalRemaining: 0,
    };
    const lifePriv: PeriodFinancialBreakdown = {
      totalSessions: 0,
      completedSessions: 0,
      presentCount: 0,
      lateCount: 0,
      absentChargedCount: 0,
      freeCount: 0,
      totalSessionValue: 0,
      totalCollected: 0,
      totalDue: 0,
      totalRemaining: 0,
    };

    let lifetimeCompleted = 0;
    let lifetimePresent = 0;
    let lifetimeLate = 0;
    let lifetimeAbsent = 0;
    let lifetimeFree = 0;
    let lifetimeValue = 0;
    let lifetimeCollected = 0;
    let lifetimeDue = 0;
    let lifetimeRemaining = 0;

    monthRecords.forEach((m) => {
      lifetimeCompleted = roundMoney(lifetimeCompleted + m.totalCompletedSessions, 2);
      lifetimePresent = roundMoney(lifetimePresent + m.presentSessionsCount, 2);
      lifetimeLate = roundMoney(lifetimeLate + m.lateSessionsCount, 2);
      lifetimeAbsent = roundMoney(lifetimeAbsent + m.absentChargedCount, 2);
      lifetimeFree = roundMoney(lifetimeFree + m.freeSessionsCount, 2);
      lifetimeValue = addMoney(lifetimeValue, m.totalSessionValue);
      lifetimeCollected = addMoney(lifetimeCollected, m.totalCollected);
      lifetimeDue = addMoney(lifetimeDue, m.totalDue);
      lifetimeRemaining = addMoney(lifetimeRemaining, m.totalRemaining);

      lifeGrp.totalSessions = roundMoney(lifeGrp.totalSessions + m.group.totalSessions, 2);
      lifeGrp.completedSessions = roundMoney(lifeGrp.completedSessions + m.group.completedSessions, 2);
      lifeGrp.presentCount = roundMoney(lifeGrp.presentCount + m.group.presentCount, 2);
      lifeGrp.lateCount = roundMoney(lifeGrp.lateCount + m.group.lateCount, 2);
      lifeGrp.absentChargedCount = roundMoney(lifeGrp.absentChargedCount + m.group.absentChargedCount, 2);
      lifeGrp.freeCount = roundMoney(lifeGrp.freeCount + m.group.freeCount, 2);
      lifeGrp.totalSessionValue = addMoney(lifeGrp.totalSessionValue, m.group.totalSessionValue);
      lifeGrp.totalCollected = addMoney(lifeGrp.totalCollected, m.group.totalCollected);
      lifeGrp.totalDue = addMoney(lifeGrp.totalDue, m.group.totalDue);
      lifeGrp.totalRemaining = addMoney(lifeGrp.totalRemaining, m.group.totalRemaining);

      lifePriv.totalSessions = roundMoney(lifePriv.totalSessions + m.private.totalSessions, 2);
      lifePriv.completedSessions = roundMoney(lifePriv.completedSessions + m.private.completedSessions, 2);
      lifePriv.presentCount = roundMoney(lifePriv.presentCount + m.private.presentCount, 2);
      lifePriv.lateCount = roundMoney(lifePriv.lateCount + m.private.lateCount, 2);
      lifePriv.absentChargedCount = roundMoney(lifePriv.absentChargedCount + m.private.absentChargedCount, 2);
      lifePriv.freeCount = roundMoney(lifePriv.freeCount + m.private.freeCount, 2);
      lifePriv.totalSessionValue = addMoney(lifePriv.totalSessionValue, m.private.totalSessionValue);
      lifePriv.totalCollected = addMoney(lifePriv.totalCollected, m.private.totalCollected);
      lifePriv.totalDue = addMoney(lifePriv.totalDue, m.private.totalDue);
      lifePriv.totalRemaining = addMoney(lifePriv.totalRemaining, m.private.totalRemaining);
    });

    const lifetimeSummary: LifetimeFinancialSummary = {
      totalCompletedSessions: lifetimeCompleted,
      presentSessionsCount: lifetimePresent,
      lateSessionsCount: lifetimeLate,
      absentChargedCount: lifetimeAbsent,
      freeSessionsCount: lifetimeFree,
      totalSessionValue: lifetimeValue,
      totalCollected: lifetimeCollected,
      totalDue: lifetimeDue,
      totalRemaining: lifetimeRemaining,
      group: lifeGrp,
      private: lifePriv,
      years: yearRecords,
      months: [...monthRecords].reverse(),
    };
    financialHistoryCache.set(cacheKey, lifetimeSummary);
    return lifetimeSummary;
  },

  /**
   * حساب التقرير العام الشامل للمدرس
   */
  calculateTeacherFinancialOverview: (period?: ReportPeriodFilter): TeacherOverallFinancialSummary => {
    const history = db.calculateFinancialHistory();
    const students = db.getStudents();
    const payments = db.getPayments();
    const sessions = db.getSessions().filter((s) => s.status === 'completed');

    let totalExtraSessions = 0;
    students.forEach((st) => {
      const fin = db.calculateStudentGrandFinancials(st.id);
      fin.enrollmentsSummary.forEach((e) => {
        totalExtraSessions += e.extraSessionsCount;
      });
    });

    const monthlyRevenues = history.months.map((m) => ({
      monthYear: m.monthYear,
      month: m.month,
      year: m.year,
      monthName: m.monthName,
      revenue: m.totalCollected,
      dues: m.totalDue,
      remaining: m.totalRemaining,
      sessionsCount: m.totalCompletedSessions,
      groupRevenue: m.group.totalCollected,
      privateRevenue: m.private.totalCollected,
    }));

    return {
      totalRevenue: history.totalCollected,
      totalDues: history.totalDue,
      totalDue: history.totalDue,
      totalRemaining: history.totalRemaining,
      totalActiveStudents: students.filter((s) => s.status === 'active').length,
      totalSessionsConducted: history.totalCompletedSessions,
      totalAppointmentsConducted: sessions.length,
      totalExtraSessions,
      monthlyRevenues,
      paymentsList: payments,
      financialHistory: history,
    };
  },

  // Legacy compatibility calculation
  calculateStudentFinancials: (studentId: string): FinancialCredit => {
    const summary = db.calculateStudentGrandFinancials(studentId);
    return {
      studentId,
      totalDue: summary.grandTotalDue,
      totalPaid: summary.grandTotalPaid,
      balance: summary.grandTotalPaid - summary.grandTotalDue,
    };
  },

  calculateGroupStats: (groupId: string) => {
    const summary = db.calculateGroupFinancials(groupId);
    const sessions = db.getSessions().filter((s) => s.groupId === groupId);
    const completedSessions = sessions.filter((s) => s.status === 'completed');

    const allAttendance = db.getAttendance();
    const sessionIds = new Set(completedSessions.map((s) => s.id));
    const groupAttendance = allAttendance.filter((a) => sessionIds.has(a.sessionId));

    const totalPossibleRecords = groupAttendance.length;
    const presentCount = groupAttendance.filter((a) => a.status === 'present' || a.status === 'late').length;
    const attendanceRate = totalPossibleRecords > 0 ? Math.round((presentCount / totalPossibleRecords) * 100) : 100;

    return {
      studentCount: summary?.totalStudents || 0,
      totalSessions: sessions.length,
      completedSessions: summary?.totalCompletedSessions ?? completedSessions.length,
      attendanceRate,
      totalRevenue: summary?.totalPaid || 0,
      totalDue: summary?.totalDue || 0,
      remaining: summary?.remaining || 0,
    };
  },

  // 9. Full Database Backup & Reset & Secure Sync
  exportDatabaseJSON: (): string => {
    const activeUserId = getActiveUserId();
    const payload: UserAccountDataPackage = {
      version: '2.0',
      lastSyncTime: new Date().toISOString(),
      userId: activeUserId,
      students: db.getStudents(activeUserId),
      groups: db.getGroups(activeUserId),
      enrollments: db.getEnrollments(activeUserId),
      sessions: db.getSessions(activeUserId),
      attendance: db.getAttendance(activeUserId),
      payments: db.getPayments(activeUserId),
      creditLogs: db.getCreditLogs(activeUserId),
      behaviorLogs: db.getBehaviorLogs(activeUserId),
      homeworkTests: db.getHomeworkTests(activeUserId),
      homeworkAssignments: db.getHomeworkAssignments(activeUserId),
      homeworkQuestionResults: db.getHomeworkQuestionResults(),
      teacherProfile: db.getTeacherProfile(activeUserId),
      stats: {
        totalStudents: db.getStudents(activeUserId).length,
        totalGroups: db.getGroups(activeUserId).length,
        totalSessions: db.getSessions(activeUserId).length,
        totalPayments: db.getPayments(activeUserId).length,
        totalHomeworkAssignments: db.getHomeworkAssignments(activeUserId).length,
      },
    };
    return JSON.stringify(payload, null, 2);
  },

  exportAllData: (): string => {
    return db.exportDatabaseJSON();
  },

  exportAccountBackup: (userId?: string): string => {
    const targetUserId = userId || getActiveUserId();
    const pkg = autoSyncUserAccount(targetUserId);
    return JSON.stringify(pkg, null, 2);
  },

  syncAccountData: (userId?: string): UserAccountDataPackage => {
    return autoSyncUserAccount(userId);
  },

  getLastSyncTime: (userId?: string): string | null => {
    const targetUserId = userId || getActiveUserId();
    try {
      const rawSync = readKv(`tm_v2_last_sync_${targetUserId}`);
      if (rawSync) return rawSync;
      const accounts = getList<UserAccount>(STORAGE_KEYS.ACCOUNTS, []);
      const acc = accounts.find((a) => a.id === targetUserId);
      if (acc?.lastSyncAt) return acc.lastSyncAt;
      if (acc?.syncedData?.lastSyncTime) return acc.syncedData.lastSyncTime;
    } catch {}
    return null;
  },

  restoreAccountData: (
    userId?: string,
    explicitData?: UserAccountDataPackage
  ): {
    success: boolean;
    message: string;
    count?: { students: number; groups: number; sessions: number; payments: number };
  } => {
    const targetUserId = userId || getActiveUserId();
    let dataToRestore: UserAccountDataPackage | null = explicitData || null;

    if (!dataToRestore) {
      // 1. Primary lookup from dedicated user backup key or SQLite snapshot fallback
      let backupPkg: UserAccountDataPackage | null = null;
      try {
        const raw = readKv(`tm_v2_user_backup_${targetUserId}`);
        if (raw) backupPkg = JSON.parse(raw);
      } catch {}

      const accounts = getList<UserAccount>(STORAGE_KEYS.ACCOUNTS, []);
      const acc = accounts.find((a) => a.id === targetUserId);
      const legacyEmbeddedPkg = acc?.syncedData || null;

      if (backupPkg && legacyEmbeddedPkg) {
        const backupTs = new Date(backupPkg.lastSyncTime || 0).getTime();
        const legacyTs = new Date(legacyEmbeddedPkg.lastSyncTime || 0).getTime();
        dataToRestore = legacyTs > backupTs ? legacyEmbeddedPkg : backupPkg;
      } else {
        dataToRestore = backupPkg || legacyEmbeddedPkg;
      }
    }

    if (!dataToRestore) {
      return {
        success: false,
        message: 'لم يتم العثور على نسخة احتياطية أو بيانات متزامنة محفوظة لهذا الحساب.',
      };
    }

    try {
      return runInSqliteScope(() => {
        // 1. Resolve effective resetAllBefore (considering local store, durable pending resets, and cloud package)
      const localReset = getResetAllBefore(targetUserId);
      const pendingReset = getPendingReset(targetUserId);
      const incomingReset = dataToRestore.resetAllBefore;

      const resetCandidates = [localReset, pendingReset?.resetAllBefore, incomingReset]
        .filter(Boolean)
        .map((ts) => ({ ts: ts!, time: new Date(ts!).getTime() }))
        .filter((item) => !isNaN(item.time));

      let effectiveResetAllBefore: string | undefined = undefined;
      if (resetCandidates.length > 0) {
        resetCandidates.sort((a, b) => b.time - a.time);
        effectiveResetAllBefore = resetCandidates[0].ts;
      }

      if (effectiveResetAllBefore) {
        setResetAllBefore(effectiveResetAllBefore, targetUserId);
      }
      const resetTime = effectiveResetAllBefore ? new Date(effectiveResetAllBefore).getTime() : 0;

      // 2. Merge and persist tombstones
      const localTombstones = getDeletionTombstones(targetUserId);
      const incomingTombstones = dataToRestore.tombstones || [];
      const tombstoneMap = new Map<string, string>();
      for (const t of [...localTombstones, ...incomingTombstones]) {
        if (t && t.id && t.entityType) {
          const key = `${t.entityType}:${t.id}`;
          const existing = tombstoneMap.get(key);
          if (!existing || new Date(t.deletedAt).getTime() > new Date(existing).getTime()) {
            tombstoneMap.set(key, t.deletedAt);
          }
        }
      }
      const mergedTombstones: DeletionTombstone[] = Array.from(tombstoneMap.entries()).map(([key, deletedAt]) => {
        const [entityType, id] = key.split(':');
        return {
          id,
          entityType: entityType as DeletionTombstone['entityType'],
          userId: targetUserId,
          deletedAt,
        };
      });
      saveDeletionTombstones(mergedTombstones, targetUserId);

      // Helper to test if an entity is alive (not wiped by resetAllBefore or tombstones)
      const parseSafeTs = (val: unknown): number => {
        if (!val) return 0;
        const t = new Date(val as string).getTime();
        return Number.isFinite(t) ? t : 0;
      };

      const isEntityAlive = (entityType: string, item: any): boolean => {
        if (!item || !item.id) return false;
        const itemTime = parseSafeTs(item.updatedAt || item.recordedAt || item.createdAt);
        if (resetTime > 0 && itemTime > 0 && itemTime <= resetTime) {
          return false;
        }
        const delTimeStr = tombstoneMap.get(`${entityType}:${item.id}`);
        const delTime = parseSafeTs(delTimeStr);
        if (delTime > 0 && itemTime > 0 && itemTime <= delTime) {
          return false;
        }
        return true;
      };

      // 3. Merge entity collections cleanly (strictly NaN-safe & conflict-safe)
      const mergeEntityList = <T extends { id: string; userId?: string; updatedAt?: string; createdAt?: string; recordedAt?: string }>(
        entityType: string,
        key: string,
        incomingList: T[] = []
      ): T[] => {
        const otherUsersItems = getList<T>(key, []).filter(
          (item) => (item.userId ? item.userId !== targetUserId : targetUserId !== 'acc_master_teacher')
        );

        const currentLocalItems = getList<T>(key, []).filter(
          (item) => (item.userId ? item.userId === targetUserId : targetUserId === 'acc_master_teacher')
        );

        const itemMap = new Map<string, T>();

        // Process incoming
        for (const item of (Array.isArray(incomingList) ? incomingList : [])) {
          if (isEntityAlive(entityType, item)) {
            itemMap.set(item.id, { ...item, userId: targetUserId });
          }
        }

        // Process local items (allowing newer or tied local modifications to override safely if alive)
        for (const item of currentLocalItems) {
          if (isEntityAlive(entityType, item)) {
            const existing = itemMap.get(item.id);
            if (existing) {
              const itemTime = parseSafeTs(item.updatedAt || item.recordedAt || item.createdAt);
              const existingTime = parseSafeTs(existing.updatedAt || existing.recordedAt || existing.createdAt);
              if (itemTime > existingTime || (itemTime === existingTime && entityType === 'attendance')) {
                itemMap.set(item.id, { ...existing, ...item, userId: targetUserId });
              } else if (entityType === 'session') {
                // Safeguard: Never downgrade a locally completed session back to scheduled
                const localSess = item as any;
                const cloudSess = existing as any;
                if (localSess.status === 'completed' && cloudSess.status !== 'completed') {
                  itemMap.set(item.id, { ...cloudSess, ...localSess, status: 'completed', userId: targetUserId });
                }
              }
            } else {
              itemMap.set(item.id, { ...item, userId: targetUserId });
            }
          }
        }

        const finalUserItems = Array.from(itemMap.values());
        saveList(key, [...finalUserItems, ...otherUsersItems]);
        return finalUserItems;
      };

      suppressMutationDirtyDepth++;
      try {
        const restoredStudents = mergeEntityList('student', STORAGE_KEYS.STUDENTS, dataToRestore.students);
        const restoredGroups = mergeEntityList('group', STORAGE_KEYS.GROUPS, dataToRestore.groups);
        const restoredEnrollments = mergeEntityList('enrollment', STORAGE_KEYS.ENROLLMENTS, dataToRestore.enrollments);
        const restoredSessions = mergeEntityList('session', STORAGE_KEYS.SESSIONS, dataToRestore.sessions);
        const restoredAttendance = mergeEntityList('attendance', STORAGE_KEYS.ATTENDANCE, dataToRestore.attendance);
        const restoredPayments = mergeEntityList('payment', STORAGE_KEYS.PAYMENTS, dataToRestore.payments);
        const restoredCreditLogs = mergeEntityList('creditLog', STORAGE_KEYS.CREDIT_LOGS, dataToRestore.creditLogs);
        mergeEntityList('behaviorLog', STORAGE_KEYS.BEHAVIOR_LOGS, dataToRestore.behaviorLogs);
        mergeEntityList('homeworkTest', STORAGE_KEYS.HOMEWORK_TESTS, dataToRestore.homeworkTests);
        mergeEntityList('homeworkAssignment', STORAGE_KEYS.HOMEWORK_ASSIGNMENTS, dataToRestore.homeworkAssignments);

        if (dataToRestore.homeworkQuestionResults && dataToRestore.homeworkQuestionResults.length > 0) {
          db.saveHomeworkQuestionResultsBatch(dataToRestore.homeworkQuestionResults);
        }

        // Restore profile
        if (dataToRestore.teacherProfile) {
          db.saveTeacherProfile(dataToRestore.teacherProfile, targetUserId);
        }

        console.log(`[Storage] restoreAccountData completed for ${targetUserId}:`, {
          effectiveResetAllBefore,
          studentsCount: restoredStudents.length,
          groupsCount: restoredGroups.length,
          sessionsCount: restoredSessions.length,
          paymentsCount: restoredPayments.length,
        });

        lastSyncedAccountSnapshot.delete(targetUserId);
        syncDirtyCounter++;
        autoSyncUserAccount(targetUserId);
        try {
          notificationDomainHooks?.onScheduleChanged?.(targetUserId);
        } catch {}

        return {
          success: true,
          message: 'تمت استعادة ومزامنة بيانات الحساب بنجاح وتحديث شاشات التطبيق.',
          count: {
            students: restoredStudents.length,
            groups: restoredGroups.length,
            sessions: restoredSessions.length,
            payments: restoredPayments.length,
          },
        };
      } finally {
        suppressMutationDirtyDepth = Math.max(0, suppressMutationDirtyDepth - 1);
      }
      });
    } catch (err) {
      console.error('Restore error:', err);
      return {
        success: false,
        message: 'حدث خطأ أثناء استعادة البيانات.',
      };
    }
  },

  importAccountBackup: (
    jsonString: string,
    userId?: string
  ): { success: boolean; message: string; count?: { students: number; groups: number; sessions: number; payments: number } } => {
    try {
      const data = JSON.parse(jsonString) as UserAccountDataPackage;
      return db.restoreAccountData(userId, data);
    } catch (err) {
      return {
        success: false,
        message: 'صيغة الملف غير صالحة أو غير متوافقة مع ملفات النسخ الاحتياطي.',
      };
    }
  },

  importDatabaseJSON: (jsonString: string): boolean => {
    try {
      return runInSqliteScope(() => {
        const activeUserId = getActiveUserId();
        const data = JSON.parse(jsonString);
        if (Array.isArray(data.students)) {
          const existing = getList<Student>(STORAGE_KEYS.STUDENTS, []).filter((s) => s.userId !== activeUserId);
          const imported = data.students.map((s: Student) => ({ ...s, userId: activeUserId }));
          saveList(STORAGE_KEYS.STUDENTS, [...imported, ...existing]);
        }
        if (Array.isArray(data.groups)) {
          const existing = getList<Group>(STORAGE_KEYS.GROUPS, []).filter((g) => g.userId !== activeUserId);
          const imported = data.groups.map((g: Group) => ({ ...g, userId: activeUserId }));
          saveList(STORAGE_KEYS.GROUPS, [...imported, ...existing]);
        }
        if (Array.isArray(data.enrollments)) {
          const existing = getList<Enrollment>(STORAGE_KEYS.ENROLLMENTS, []).filter((e) => e.userId !== activeUserId);
          const imported = data.enrollments.map((e: Enrollment) => ({ ...e, userId: activeUserId }));
          saveList(STORAGE_KEYS.ENROLLMENTS, [...imported, ...existing]);
        }
        if (Array.isArray(data.sessions)) {
          const existing = getList<Session>(STORAGE_KEYS.SESSIONS, []).filter((s) => s.userId !== activeUserId);
          const imported = data.sessions.map((s: Session) => ({ ...s, userId: activeUserId }));
          saveList(STORAGE_KEYS.SESSIONS, [...imported, ...existing]);
        }
        if (Array.isArray(data.attendance)) {
          const existing = getList<Attendance>(STORAGE_KEYS.ATTENDANCE, []).filter((a) => a.userId !== activeUserId);
          const imported = data.attendance.map((a: Attendance) => ({ ...a, userId: activeUserId }));
          saveList(STORAGE_KEYS.ATTENDANCE, [...imported, ...existing]);
        }
        if (Array.isArray(data.payments)) {
          const existing = getList<Payment>(STORAGE_KEYS.PAYMENTS, []).filter((p) => p.userId !== activeUserId);
          const imported = data.payments.map((p: Payment) => ({ ...p, userId: activeUserId }));
          saveList(STORAGE_KEYS.PAYMENTS, [...imported, ...existing]);
        }
        if (Array.isArray(data.creditLogs)) {
          const existing = getList<SessionCreditLog>(STORAGE_KEYS.CREDIT_LOGS, []).filter((l) => l.userId !== activeUserId);
          const imported = data.creditLogs.map((l: SessionCreditLog) => ({ ...l, userId: activeUserId }));
          saveList(STORAGE_KEYS.CREDIT_LOGS, [...imported, ...existing]);
        }
        if (Array.isArray(data.behaviorLogs)) {
          const existing = getList<StudentBehaviorLog>(STORAGE_KEYS.BEHAVIOR_LOGS, []).filter((b) => b.userId !== activeUserId);
          const imported = data.behaviorLogs.map((b: StudentBehaviorLog) => ({ ...b, userId: activeUserId }));
          saveList(STORAGE_KEYS.BEHAVIOR_LOGS, [...imported, ...existing]);
        }
        if (Array.isArray(data.homeworkTests)) {
          const existing = getList<HomeworkTest>(STORAGE_KEYS.HOMEWORK_TESTS, []).filter((t) => t.userId !== activeUserId);
          const imported = data.homeworkTests.map((t: HomeworkTest) => ({ ...t, userId: activeUserId }));
          saveList(STORAGE_KEYS.HOMEWORK_TESTS, [...imported, ...existing]);
        }
        if (Array.isArray(data.homeworkAssignments)) {
          const existing = getList<HomeworkAssignment>(STORAGE_KEYS.HOMEWORK_ASSIGNMENTS, []).filter((a) => a.userId !== activeUserId);
          const imported = data.homeworkAssignments.map((a: HomeworkAssignment) => ({ ...a, userId: activeUserId }));
          saveList(STORAGE_KEYS.HOMEWORK_ASSIGNMENTS, [...imported, ...existing]);
        }
        if (Array.isArray(data.homeworkQuestionResults)) {
          db.saveHomeworkQuestionResultsBatch(data.homeworkQuestionResults);
        }
        if (data.teacherProfile) db.saveTeacherProfile(data.teacherProfile);
        recordMutationAndScheduleSync(activeUserId, 'json_import');
        try {
          notificationDomainHooks?.onScheduleChanged?.(activeUserId);
        } catch {}
        return true;
      });
    } catch (err) {
      console.error('Import error:', err);
      return false;
    }
  },

  importData: (jsonString: string): boolean => {
    return db.importDatabaseJSON(jsonString);
  },

  // 10. User Accounts & Authentication System (Server-Authoritative with Cloud Run & Firestore)
  getAccounts: (): UserAccount[] => {
    const accounts = getList<UserAccount>(STORAGE_KEYS.ACCOUNTS, []);
    let hadLegacyPlaintext = false;
    const sanitized = accounts.map((a) => {
      if (a && a.password !== undefined) {
        hadLegacyPlaintext = true;
      }
      return sanitizeStoredAccount(a);
    });
    if (hadLegacyPlaintext) {
      try {
        saveList(STORAGE_KEYS.ACCOUNTS, sanitized);
      } catch {}
    }
    return sanitized;
  },

  saveAccounts: (accounts: UserAccount[]): void => {
    saveList(
      STORAGE_KEYS.ACCOUNTS,
      accounts.map((a) => sanitizeStoredAccount(a))
    );
  },

  getCurrentSession: (): UserAccount | null => {
    try {
      const raw = readKv(STORAGE_KEYS.CURRENT_SESSION);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as UserAccount;
      const hadLegacyPlaintext = parsed && parsed.password !== undefined;
      const user = sanitizeStoredAccount(parsed);
      if (user && !user.authToken) {
        const storedToken = readKv(`tm_v2_auth_token_${user.id}`);
        if (storedToken && storedToken.trim()) {
          user.authToken = storedToken.trim();
        }
      }
      if (user && !user.refreshToken) {
        const storedRefresh = readKv(`tm_v2_refresh_token_${user.id}`);
        if (storedRefresh && storedRefresh.trim()) {
          user.refreshToken = storedRefresh.trim();
        }
      }
      if (hadLegacyPlaintext) {
        try {
          const { syncedData: _drop, ...light } = user;
          writeKv(STORAGE_KEYS.CURRENT_SESSION, JSON.stringify(light), user.id);
        } catch {}
      }
      return user;
    } catch {
      return null;
    }
  },

  setCurrentSession: (user: UserAccount | null): void => {
    const prevUserId = getActiveUserId();
    if (!user) {
      activeUserIdMemo = 'acc_master_teacher';
      dbDomainRevision++;
      clearDerivedFinancialCaches();
      removeKv(STORAGE_KEYS.CURRENT_SESSION);
      clearNativeCredentialsHelper().catch(() => {});
      try {
        notificationDomainHooks?.onUserSessionChanged?.({
          prevUserId,
          nextUserId: activeUserIdMemo,
          isLogout: true,
        });
      } catch {}
    } else {
      const cleanUser = sanitizeStoredAccount(user);
      activeUserIdMemo = cleanUser.id || 'acc_master_teacher';
      dbDomainRevision++;
      clearDerivedFinancialCaches();
      if (!cleanUser.authToken) {
        const storedToken = readKv(`tm_v2_auth_token_${cleanUser.id}`);
        if (storedToken && storedToken.trim()) {
          cleanUser.authToken = storedToken.trim();
        }
      }
      if (cleanUser.authToken && cleanUser.authToken.trim()) {
        try {
          writeKv(`tm_v2_auth_token_${cleanUser.id}`, cleanUser.authToken.trim(), cleanUser.id);
        } catch {}
      }
      if (cleanUser.refreshToken && cleanUser.refreshToken.trim()) {
        setRefreshTokenForUser(cleanUser.id, cleanUser.refreshToken);
      }
      const { syncedData: _omitSyncedData, ...lightweightUser } = cleanUser;
      writeKv(STORAGE_KEYS.CURRENT_SESSION, JSON.stringify(lightweightUser), cleanUser.id);
      syncNativeCredentialsHelper({
        userId: cleanUser.id,
        authToken: cleanUser.authToken,
        refreshToken: cleanUser.refreshToken,
        authExpired: false,
      }).catch(() => {});
      if (prevUserId !== activeUserIdMemo) {
        try {
          notificationDomainHooks?.onUserSessionChanged?.({
            prevUserId,
            nextUserId: activeUserIdMemo,
            isLogout: false,
          });
        } catch {}
      }
    }
  },

  warmCaches: (userId?: string): void => {
    const targetUserId = userId || getActiveUserId();
    const students = getStudentsSnapshot(targetUserId).list;
    getGroupsSnapshot(targetUserId);
    getEnrollmentsSnapshot(targetUserId);
    getSessionsSnapshot(targetUserId);
    getAttendanceSnapshot(targetUserId);
    getPaymentsSnapshot(targetUserId);
    getCreditLogsSnapshot(targetUserId);
    for (let i = 0; i < students.length; i++) {
      db.calculateStudentGrandFinancials(students[i].id);
    }
  },

  registerAccount: async (accountData: {
    name: string;
    email: string;
    phone?: string;
    subject?: string;
    centerOrSchool?: string;
    password: string;
    recoveryPin?: string;
    securityQuestion?: string;
    securityAnswer?: string;
  }): Promise<{ success: boolean; user?: UserAccount; error?: string }> => {
    const regUrl = getFullApiUrl('/api/auth/register');
    console.log('[Auth API] Registering account at:', regUrl);

    try {
      const res = await universalApiFetch(regUrl, {
        method: 'POST',
        body: accountData,
        timeoutMs: 15000,
      });

      if (res.ok && res.data && res.data.success && res.data.user) {
        const serverUser = res.data.user;
        const token = (res.data.token && typeof res.data.token === 'string') ? res.data.token.trim() : '';
        const refreshToken =
          res.data.refreshToken && typeof res.data.refreshToken === 'string' ? res.data.refreshToken.trim() : '';

        const newAccount: UserAccount = {
          id: serverUser.id,
          name: serverUser.name || accountData.name.trim(),
          email: serverUser.email || accountData.email.trim().toLowerCase(),
          phone: serverUser.phone || accountData.phone?.trim(),
          subject: serverUser.subject || accountData.subject?.trim(),
          centerOrSchool: serverUser.centerOrSchool || accountData.centerOrSchool?.trim(),
          offlinePasswordHash: createOfflinePasswordVerifier(accountData.password),
          authToken: token,
          refreshToken,
          recoveryPin: serverUser.recoveryPin || accountData.recoveryPin?.trim() || '123456',
          securityQuestion: accountData.securityQuestion?.trim() || 'ما هي مادتك الدراسية؟',
          securityAnswer: accountData.securityAnswer?.trim() || accountData.subject?.trim() || '',
          createdAt: serverUser.createdAt || new Date().toISOString(),
          lastLoginAt: new Date().toISOString(),
        };

        // Cache locally
        if (token) {
          writeKv(`tm_v2_auth_token_${serverUser.id}`, token, serverUser.id);
        }
        if (refreshToken) {
          setRefreshTokenForUser(serverUser.id, refreshToken);
        }
        const existing = getList<UserAccount>(STORAGE_KEYS.ACCOUNTS, []).filter((a) => a.id !== newAccount.id);
        db.saveAccounts([newAccount, ...existing]);

        suppressMutationDirtyDepth++;
        try {
          db.saveTeacherProfile(
            {
              name: newAccount.name,
              subject: newAccount.subject || 'عام',
              phone: newAccount.phone || '',
              centerOrSchool: newAccount.centerOrSchool || '',
              currency: 'ج.م',
            },
            newAccount.id
          );
        } finally {
          suppressMutationDirtyDepth = Math.max(0, suppressMutationDirtyDepth - 1);
        }

        db.setCurrentSession(newAccount);
        saveSyncQueueState({
          userId: newAccount.id,
          localMutationSeq: 0,
          lastSyncedMutationSeq: 0,
          dirtySince: null,
          consecutiveFailures: 0,
          nextRetryAt: null,
          lastError: null,
          lastHttpStatus: 200,
          authExpired: false,
          inFlightStartedAt: null,
          lastAttemptAt: null,
          updatedAt: new Date().toISOString(),
        });
        autoSyncUserAccount(newAccount.id);
        await flushPendingSqliteWrites();
        return { success: true, user: newAccount };
      } else {
        return {
          success: false,
          error: res.data?.error || res.error || 'فشل إنشاء الحساب بالسيرفر السحابي.',
        };
      }
    } catch (err: any) {
      console.warn('[Auth API] Registration network error:', err);
      return { success: false, error: err.message || 'حدث خطأ في الاتصال بالإنترنت أثناء إنشاء الحساب.' };
    }
  },

  getLastAuthDiagnostics: (): AuthDiagnostics | null => {
    return lastAuthDiagnosticsRecord;
  },

  login: async (
    identifier: string,
    password: string
  ): Promise<{
    success: boolean;
    user?: UserAccount;
    error?: string;
    isOffline?: boolean;
    diagnostics?: AuthDiagnostics;
  }> => {
    const clean = (identifier || '').trim();
    const loginUrl = getFullApiUrl('/api/auth/login');

    console.log('=== [AUTH & RESTORE DIAGNOSTICS] ===');
    console.log('[Auth] 1. Login Request URL:', loginUrl);
    console.log('[Auth] 2. Login Identifier:', clean);

    const diag: AuthDiagnostics = {
      loginRequestUrl: loginUrl,
      httpStatus: 0,
      loginSuccess: false,
      tokenSaved: false,
      syncPullStatus: 'not_attempted',
      studentsReceived: 0,
      groupsReceived: 0,
      sessionsReceived: 0,
      paymentsReceived: 0,
      restoreSuccess: false,
      restoreMessage: '',
      timestamp: new Date().toISOString(),
    };
    lastAuthDiagnosticsRecord = diag;

    if (!clean) {
      diag.restoreMessage = 'يرجى إدخال البريد الإلكتروني أو رقم الهاتف أو اسم المستخدم.';
      return { success: false, error: diag.restoreMessage, diagnostics: diag };
    }

    try {
      // 1. Authenticate with Cloud Run Production API -> Firestore
      const res = await universalApiFetch(loginUrl, {
        method: 'POST',
        body: { identifier: clean, email: clean, phone: clean, password },
        timeoutMs: 15000,
      });

      diag.httpStatus = res.status;
      console.log('[Auth] 3. HTTP Status:', res.status, 'Success:', Boolean(res.data?.success));

      if (res.ok && res.data && res.data.success && res.data.user) {
        const serverUser = res.data.user;
        const token = (res.data.token && typeof res.data.token === 'string') ? res.data.token.trim() : '';
        const refreshToken =
          res.data.refreshToken && typeof res.data.refreshToken === 'string' ? res.data.refreshToken.trim() : '';

        diag.loginSuccess = true;
        diag.authenticatedUserId = serverUser.id;

        console.log('[Auth] 4. Authentication Result: SUCCESS');
        console.log('[Auth] 5. Returned User ID:', serverUser.id);

        const userAccount: UserAccount = {
          id: serverUser.id,
          name: serverUser.name || 'معلم',
          email: serverUser.email,
          phone: serverUser.phone || '',
          subject: serverUser.subject || 'عام',
          centerOrSchool: serverUser.centerOrSchool || '',
          offlinePasswordHash: createOfflinePasswordVerifier(password),
          authToken: token,
          refreshToken,
          recoveryPin: serverUser.recoveryPin || '123456',
          createdAt: serverUser.createdAt || new Date().toISOString(),
          lastLoginAt: new Date().toISOString(),
        };

        // Cache tokens locally
        if (token) {
          try {
            writeKv(`tm_v2_auth_token_${serverUser.id}`, token, serverUser.id);
            diag.tokenSaved = true;
          } catch {
            diag.tokenSaved = false;
          }
        }
        if (refreshToken) {
          setRefreshTokenForUser(serverUser.id, refreshToken);
        }

        // Update local accounts array (offline cache)
        const existingAccounts = getList<UserAccount>(STORAGE_KEYS.ACCOUNTS, []).filter(
          (a) => a.id !== serverUser.id
        );
        db.saveAccounts([userAccount, ...existingAccounts]);

        // Save profile (hydration from server — do not count as dirty local mutation)
        suppressMutationDirtyDepth++;
        try {
          db.saveTeacherProfile(
            {
              name: userAccount.name,
              subject: userAccount.subject || 'عام',
              phone: userAccount.phone || '',
              centerOrSchool: userAccount.centerOrSchool || '',
              currency: 'ج.م',
            },
            userAccount.id
          );
        } finally {
          suppressMutationDirtyDepth = Math.max(0, suppressMutationDirtyDepth - 1);
        }

        // Set session
        db.setCurrentSession(userAccount);

        // Process any pending reset for this user BEFORE performing cloud pull
        const pendingReset = getPendingReset(serverUser.id);
        const localReset = getResetAllBefore(serverUser.id);
        const effectiveResetBarrier = pendingReset?.resetAllBefore || localReset;

        if (effectiveResetBarrier && token) {
          console.log(`[Auth -> Login] Found reset barrier ${effectiveResetBarrier} for user ${serverUser.id}. Ensuring server acknowledges reset before pulling...`);
          try {
            const resetAck = await syncResetToCloud(serverUser.id, effectiveResetBarrier, token);
            console.log('[Auth -> Login] syncResetToCloud result before pull:', resetAck.success, resetAck.acknowledged);
          } catch (resetErr) {
            console.warn('[Auth -> Login] Failed to synchronize reset to cloud before pull, will still enforce local reset barrier on incoming pull data:', resetErr);
          }
        }

        // 2. Immediately call authenticated /api/sync/pull to restore all Firestore cloud data
        if (token) {
          const pullUrl = getFullApiUrl('/api/sync/pull');
          console.log('[Auth -> Restore] 6. Pull Request URL:', pullUrl);

          try {
            const pullRes = await universalApiFetch(pullUrl, {
              method: 'GET',
              headers: {
                Authorization: `Bearer ${token}`,
                'x-auth-token': token,
              },
              timeoutMs: 20000,
            });

            diag.syncPullStatus = pullRes.status;
            console.log('[Auth -> Restore] 8. Pull Request Status:', pullRes.status, 'Ok:', pullRes.ok);

            if (pullRes.ok && pullRes.data && pullRes.data.success && pullRes.data.dataPackage && isValidIncomingCloudPackage(pullRes.data.dataPackage)) {
              const cloudPkg: UserAccountDataPackage = pullRes.data.dataPackage;
              diag.studentsReceived = cloudPkg.students?.length || 0;
              diag.groupsReceived = cloudPkg.groups?.length || 0;
              diag.sessionsReceived = cloudPkg.sessions?.length || 0;
              diag.paymentsReceived = cloudPkg.payments?.length || 0;

              const restoreRes = db.restoreAccountData(serverUser.id, cloudPkg);
              if (isSqliteBooted() && typeof (cloudPkg as any).serverSeq === 'number') {
                setUserServerSeq(serverUser.id, (cloudPkg as any).serverSeq);
              }
              diag.restoreSuccess = restoreRes.success;
              diag.restoreMessage = restoreRes.message;
              console.log('[Auth -> Restore] 10. Restore Counts locally:', restoreRes.count, 'Success:', restoreRes.success);
            } else {
              diag.restoreSuccess = true;
              diag.restoreMessage = 'لا توجد بيانات سابقة مسجلة لهذا الحساب بالسيرفر السحابي.';
              console.log('[Auth -> Restore] 9. No existing cloud data package found in Firestore for this user.');
            }
          } catch (pullErr: any) {
            diag.syncPullStatus = `error: ${pullErr.message}`;
            diag.restoreMessage = `فشل سحب البيانات: ${pullErr.message}`;
            console.warn('[Auth -> Restore] Error pulling cloud data after login:', pullErr);
          }
        }

        // Clear authExpired state on successful re-login & push any pending local mutations immediately!
        const prevQueue = getSyncQueueState(serverUser.id);
        saveSyncQueueState({
          ...prevQueue,
          authExpired: false,
          consecutiveFailures: 0,
          nextRetryAt: null,
          lastError: null,
          lastHttpStatus: 200,
        });
        await syncNativeCredentialsHelper({
          userId: serverUser.id,
          authToken: token,
          refreshToken,
          authExpired: false,
        }).catch(() => {});

        autoSyncUserAccount(serverUser.id);
        await flushPendingSqliteWrites();
        const hasUnsyncedOutbox = isSqliteBooted() && getMemoryOutboxOps(serverUser.id).length > 0;
        if ((prevQueue.localMutationSeq > prevQueue.lastSyncedMutationSeq || hasUnsyncedOutbox) && token) {
          performFullSync(serverUser.id, false).catch(() => {});
        } else {
          saveAutoSyncConfig({ status: 'idle', lastErrorCode: undefined }, serverUser.id);
        }

        lastAuthDiagnosticsRecord = diag;
        return { success: true, user: userAccount, diagnostics: diag };
      }

      // If server explicitly returned 401 or failed credentials
      if (res.status === 401 || (res.data && res.data.success === false)) {
        diag.restoreMessage = res.data?.error || 'بيانات الدخول غير صحيحة.';
        lastAuthDiagnosticsRecord = diag;
        console.warn('[Auth] 4. Authentication Result: FAILED -', res.data?.error);
        return {
          success: false,
          error: res.data?.error || 'بيانات الدخول غير صحيحة، يرجى التأكد من البريد أو الهاتف وكلمة المرور.',
          diagnostics: diag,
        };
      }

      console.warn('[Auth] Server returned non-ok status:', res.status, res.error);
    } catch (netErr: any) {
      diag.httpStatus = `error: ${netErr.message}`;
      console.warn('[Auth] Network error during server login:', netErr);
    }

    // Offline Fallback: ONLY if the account was previously logged in on this device
    const cachedAccounts = getList<UserAccount>(STORAGE_KEYS.ACCOUNTS, []);
    const cached = cachedAccounts.find(
      (a) =>
        a.email.toLowerCase() === clean.toLowerCase() ||
        (a.phone && a.phone.trim() === clean) ||
        a.name.toLowerCase() === clean.toLowerCase()
    );

    if (cached && verifyOfflinePasswordVerifier(cached, password)) {
      console.log('[Auth] Logging in via local offline cache...');
      const upgradedCached = sanitizeStoredAccount({
        ...cached,
        offlinePasswordHash: cached.offlinePasswordHash || createOfflinePasswordVerifier(password),
        lastLoginAt: new Date().toISOString(),
      });
      db.saveAccounts(cachedAccounts.map((a) => (a.id === cached.id ? upgradedCached : a)));
      db.setCurrentSession(upgradedCached);
      autoSyncUserAccount(upgradedCached.id);
      diag.loginSuccess = true;
      diag.authenticatedUserId = upgradedCached.id;
      diag.restoreMessage = 'تم الدخول عبر النسخة المحلية المؤقتة (Offline)';
      lastAuthDiagnosticsRecord = diag;
      return { success: true, user: upgradedCached, isOffline: true, diagnostics: diag };
    }

    diag.restoreMessage = 'تعذر الاتصال بالسيرفر السحابي للتحقق من الحساب.';
    lastAuthDiagnosticsRecord = diag;
    return {
      success: false,
      error:
        'تعذر الاتصال بالسيرفر السحابي للتحقق من الحساب واستعادة البيانات. يرجى التأكد من اتصال الإنترنت والمحاولة مجدداً.',
      diagnostics: diag,
    };
  },

  logout: (): void => {
    db.setCurrentSession(null);
  },

  resetPassword: async (
    identifier: string,
    newPassword: string,
    recoveryPinOrAnswer?: string
  ): Promise<{ success: boolean; error?: string }> => {
    const clean = (identifier || '').trim();
    const resetUrl = getFullApiUrl('/api/auth/reset-password');

    try {
      const res = await universalApiFetch(resetUrl, {
        method: 'POST',
        body: {
          identifier: clean,
          newPassword,
          recoveryPin: recoveryPinOrAnswer?.trim(),
        },
        timeoutMs: 15000,
      });

      if (res.ok && res.data && res.data.success) {
        // Update local cached account verifier if present (never store plaintext password)
        const accounts = getList<UserAccount>(STORAGE_KEYS.ACCOUNTS, []);
        const newVerifier = createOfflinePasswordVerifier(newPassword);
        const updated = accounts.map((a) => {
          if (a.email.toLowerCase() === clean.toLowerCase() || (a.phone && a.phone.trim() === clean)) {
            return sanitizeStoredAccount({ ...a, offlinePasswordHash: newVerifier });
          }
          return sanitizeStoredAccount(a);
        });
        db.saveAccounts(updated);
        return { success: true };
      } else {
        return { success: false, error: res.data?.error || res.error || 'فشل استعادة كلمة المرور.' };
      }
    } catch (err: any) {
      return { success: false, error: err.message || 'حدث خطأ في الاتصال أثناء استعادة كلمة المرور.' };
    }
  },

  changePassword: (
    userId: string,
    oldPass: string,
    newPass: string
  ): { success: boolean; message: string } => {
    const accounts = getList<UserAccount>(STORAGE_KEYS.ACCOUNTS, []);
    const user = accounts.find((a) => a.id === userId);
    if (!user) {
      return { success: false, message: 'User not found' };
    }
    if ((user.offlinePasswordHash || user.password) && !verifyOfflinePasswordVerifier(user, oldPass)) {
      return { success: false, message: 'Current password incorrect' };
    }
    user.offlinePasswordHash = createOfflinePasswordVerifier(newPass);
    delete user.password;
    db.saveAccounts(accounts);
    return { success: true, message: 'Password changed successfully' };
  },

  clearUserData: async (
    userId?: string
  ): Promise<{ success: boolean; message: string; dataPackage?: UserAccountDataPackage; error?: string }> => {
    const targetUserId = userId || getActiveUserId();
    const now = new Date().toISOString();

    console.log(`[Storage] clearUserData triggered for ${targetUserId} with reset timestamp ${now}`);

    const localPkg = await runInSqliteScopeAsync(() => {
      // 1. Set the resetAllBefore timestamp for the user (MUST be preserved across all local and cloud ops)
      setResetAllBefore(now, targetUserId);

      // 2. Persist durable PendingResetRecord BEFORE starting any network operation
      const pendingRecord: PendingResetRecord = {
        userId: targetUserId,
        resetAllBefore: now,
        timestamp: now,
        attempts: 0,
      };
      setPendingReset(pendingRecord);

      // 3. Clear ONLY the domain user-data collections for this user immediately
      const filterUser = <T extends { userId?: string }>(key: string) => {
        const list = getList<T>(key, []);
        const remaining = list.filter((item) => (item.userId ? item.userId !== targetUserId : targetUserId !== 'acc_master_teacher'));
        saveList(key, remaining);
      };

      suppressMutationDirtyDepth++;
      try {
        filterUser(STORAGE_KEYS.STUDENTS);
        filterUser(STORAGE_KEYS.GROUPS);
        filterUser(STORAGE_KEYS.ENROLLMENTS);
        filterUser(STORAGE_KEYS.SESSIONS);
        filterUser(STORAGE_KEYS.ATTENDANCE);
        filterUser(STORAGE_KEYS.PAYMENTS);
        filterUser(STORAGE_KEYS.CREDIT_LOGS);
        filterUser(STORAGE_KEYS.BEHAVIOR_LOGS);
        filterUser(STORAGE_KEYS.HOMEWORK_TESTS);
        filterUser(STORAGE_KEYS.HOMEWORK_ASSIGNMENTS);
        saveList(STORAGE_KEYS.HOMEWORK_QUESTION_RESULTS, []);

        // 4. Clear local tombstones & pending outbox ops for this user
        saveDeletionTombstones([], targetUserId);
      } finally {
        suppressMutationDirtyDepth = Math.max(0, suppressMutationDirtyDepth - 1);
      }

      if (isSqliteBooted()) {
        clearMemoryOutboxForUser(targetUserId);
        stagedSqliteCommands.push({ kind: 'clearUserOutbox', userId: targetUserId });
        setUserServerSeq(targetUserId, 0);
      }

      // 5. Clear backup, sync queue dirty state, and IndexedDB mirror
      lastSyncedAccountSnapshot.delete(targetUserId);
      syncDirtyCounter++;
      removeKv(`tm_v2_user_backup_${targetUserId}`);
      removeKv(`tm_v2_last_sync_${targetUserId}`);

      const qCur = getSyncQueueState(targetUserId);
      saveSyncQueueState({
        ...qCur,
        localMutationSeq: 0,
        lastSyncedMutationSeq: 0,
        dirtySince: null,
        consecutiveFailures: 0,
        nextRetryAt: null,
        lastError: null,
        inFlightStartedAt: null,
      });
      idbDeleteUserPackage(targetUserId).catch(() => {});

      try {
        notificationDomainHooks?.onDataCleared?.(targetUserId);
      } catch {}

      const accounts = getList<UserAccount>(STORAGE_KEYS.ACCOUNTS, []);
      const updatedAccounts = accounts.map((acc) => {
        if (acc.id === targetUserId) {
          return {
            ...acc,
            resetAllBefore: now,
            pendingReset: pendingRecord,
            syncedData: undefined,
          };
        }
        return acc;
      });
      db.saveAccounts(updatedAccounts);

      // 6. Build data package containing resetAllBefore marker and empty arrays
      return autoSyncUserAccount(targetUserId);
    });

    // 7. Transmit the reset marker directly to cloud backend with explicit server acknowledgment
    try {
      console.log(`[Storage] clearUserData pushing reset to cloud backend for ${targetUserId}...`);
      const resetResult = await syncResetToCloud(targetUserId, now);
      console.log(`[Storage] clearUserData cloud reset result for ${targetUserId}:`, resetResult.success, resetResult.acknowledged);

      if (resetResult.success && resetResult.acknowledged) {
        return {
          success: true,
          message: 'تم مسح كافة البيانات وتأكيد التصفير مع السيرفر السحابي بنجاح.',
          dataPackage: localPkg,
        };
      } else {
        return {
          success: true,
          message: 'تم مسح كافة البيانات محلياً بأمان. ستتم مزامنة التصفير سحابياً عند استقرار الاتصال.',
          dataPackage: localPkg,
          error: resetResult.error,
        };
      }
    } catch (err: any) {
      console.warn('[Storage] Clear user data cloud sync warning (local wipe preserved):', err);
      return {
        success: true,
        message: 'تم مسح كافة البيانات محلياً بأمان. ستتم مزامنة التصفير سحابياً عند استقرار الاتصال.',
        dataPackage: localPkg,
        error: err.message,
      };
    }
  },

  clearAllData: async (): Promise<{ success: boolean; message: string; dataPackage?: UserAccountDataPackage; error?: string }> => {
    const activeUserId = getActiveUserId();
    return db.clearUserData(activeUserId);
  },

  // Pending Reset Management
  getPendingReset: (userId?: string): PendingResetRecord | null => {
    return getPendingReset(userId);
  },

  getAllPendingResets: (): PendingResetRecord[] => {
    return getAllPendingResets();
  },

  setPendingReset: (record: PendingResetRecord): void => {
    setPendingReset(record);
  },

  clearPendingReset: (userId: string): void => {
    clearPendingReset(userId);
  },

  syncResetToCloud: async (
    userId: string,
    resetAllBefore: string,
    explicitToken?: string
  ): Promise<{ success: boolean; acknowledged: boolean; verifiedActiveStudents?: number; error?: string }> => {
    return syncResetToCloud(userId, resetAllBefore, explicitToken);
  },

  processPendingResets: async (targetUserId?: string): Promise<void> => {
    return processPendingResets(targetUserId);
  },

  // Auto-Sync Scheduling & SQLite Durability Helpers
  initLocalDatabase,

  flushPendingWrites: async (): Promise<void> => {
    await flushPendingSqliteWrites();
  },

  getOutboxSummary: (userId?: string): SyncOutboxSummary => {
    const targetUserId = userId || getActiveUserId();
    return getOutboxSummaryForUser(targetUserId, getSyncQueueState(targetUserId));
  },

  getOutboxOps: (userId?: string): SyncOutboxOp[] => {
    const targetUserId = userId || getActiveUserId();
    return getMemoryOutboxOps(targetUserId);
  },

  getSqliteStats: async (): Promise<Record<string, number>> => {
    return getSqliteIntegrityStats();
  },

  runBatchAsync: async <T>(fn: () => T): Promise<T> => {
    return runInSqliteScopeAsync(fn);
  },

  // Durable Async Mutation APIs (resolve only AFTER SQLite WAL/IndexedDB COMMIT finishes)
  saveStudentAsync: async (student: Student): Promise<void> => {
    await runInSqliteScopeAsync(() => db.saveStudent(student));
  },

  archiveStudentAsync: async (id: string, reason?: string): Promise<void> => {
    await runInSqliteScopeAsync(() => db.archiveStudent(id, reason));
  },

  restoreStudentAsync: async (id: string): Promise<Student | undefined> => {
    return runInSqliteScopeAsync(() => db.restoreStudent(id));
  },

  deleteStudentAsync: async (id: string, options?: { permanent?: boolean; reason?: string }): Promise<void> => {
    await runInSqliteScopeAsync(() => db.deleteStudent(id, options));
  },

  deleteStudentPermanentlyAsync: async (id: string): Promise<void> => {
    await runInSqliteScopeAsync(() => db.deleteStudentPermanently(id));
  },

  saveBehaviorLogAsync: async (log: StudentBehaviorLog): Promise<StudentBehaviorLog> => {
    return runInSqliteScopeAsync(() => db.saveBehaviorLog(log));
  },

  saveNotificationSettingsAsync: async (settings: NotificationSettings, userId?: string): Promise<void> => {
    await runInSqliteScopeAsync(() => db.saveNotificationSettings(settings, userId));
  },

  saveGroupAsync: async (group: Group): Promise<void> => {
    await runInSqliteScopeAsync(() => db.saveGroup(group));
  },

  deleteGroupAsync: async (id: string): Promise<void> => {
    await runInSqliteScopeAsync(() => db.deleteGroup(id));
  },

  createPrivateLessonServiceAsync: async (
    studentId: string,
    options: {
      subject: string;
      gradeLevel?: string;
      sessionPrice: number;
      hourlyRate?: number;
      billingType?: BillingType;
      billingMode?: BillingMode;
      packageSessionsCount?: number;
      packagePrice?: number;
      scheduleDays?: string[];
      scheduleTime?: string;
      scheduleTimes?: Record<string, string | string[]>;
      roomOrLocation?: string;
      notes?: string;
      startDate?: string;
      endDate?: string;
      vacationPeriods?: VacationPeriod[];
      joinedAt?: string;
    }
  ): Promise<{ group?: Group; enrollment: Enrollment }> => {
    return runInSqliteScopeAsync(() => db.createPrivateLessonService(studentId, options));
  },

  enrollStudentAsync: async (
    studentId: string,
    groupId: string,
    options?: Partial<Omit<Enrollment, 'id' | 'studentId' | 'groupId'>> | number,
    legacyBillingType?: any
  ): Promise<Enrollment> => {
    return runInSqliteScopeAsync(() => db.enrollStudent(studentId, groupId, options, legacyBillingType));
  },

  removeEnrollmentAsync: async (enrollmentId: string): Promise<void> => {
    await runInSqliteScopeAsync(() => db.removeEnrollment(enrollmentId));
  },

  updateEnrollmentAsync: async (enrollment: Enrollment): Promise<void> => {
    await runInSqliteScopeAsync(() => db.updateEnrollment(enrollment));
  },

  updateEnrollmentBillingAsync: async (
    enrollmentId: string,
    updates: {
      billingType?: BillingType;
      billingMode?: BillingMode;
      customPrice?: number;
      hourlyRate?: number;
      baseSessionsPerMonth?: number;
      extraSessionPrice?: number;
      packageSessionsCount?: number;
      packagePrice?: number;
      startDate?: string;
      endDate?: string;
      vacationPeriods?: VacationPeriod[];
    }
  ): Promise<Enrollment | undefined> => {
    return runInSqliteScopeAsync(() => db.updateEnrollmentBilling(enrollmentId, updates));
  },

  saveSessionAsync: async (session: Session): Promise<void> => {
    await runInSqliteScopeAsync(() => db.saveSession(session));
  },

  deleteSessionAsync: async (id: string): Promise<void> => {
    await runInSqliteScopeAsync(() => db.deleteSession(id));
  },

  saveAttendanceBatchAsync: async (sessionId: string, records: Attendance[]): Promise<void> => {
    await runInSqliteScopeAsync(() => db.saveAttendanceBatch(sessionId, records));
  },

  commitAttendanceAndSessionAsync: async (
    session: Session,
    records: Attendance[]
  ): Promise<void> => {
    await runInSqliteScopeAsync(() => {
      db.saveSession(session);
      db.saveAttendanceBatch(session.id, records);
    });
  },

  recordPrivateSessionsForStudentAsync: async (
    params: {
      studentId: string;
      enrollmentId: string;
      groupId: string;
      date: string;
      startTime: string;
      sessionCount?: number;
      sessionUnits?: number;
      pricePerStudent?: number;
      hours?: number;
      hourlyRate?: number;
      title?: string;
      notes?: string;
      attendanceStatus?: AttendanceStatus | 'cancelled';
      isCharged?: boolean;
      absenceReason?: string;
      sessionStatus?: 'completed' | 'cancelled' | 'scheduled';
      behaviorRating?: BehaviorRating;
      homeworkRating?: HomeworkRating;
    }
  ): Promise<Session[]> => {
    return runInSqliteScopeAsync(() => db.recordPrivateSessionsForStudent(params));
  },

  recordBulkSessionsForStudentsAsync: async (
    params: BulkCreateSessionsParams
  ): Promise<BulkCreateSessionsResult> => {
    return runInSqliteScopeAsync(() => db.recordBulkSessionsForStudents(params));
  },

  recordPaymentAsync: async (paymentData: Omit<Payment, 'id' | 'createdAt'>): Promise<Payment> => {
    return runInSqliteScopeAsync(() => db.recordPayment(paymentData));
  },

  savePaymentAsync: async (payment: Payment): Promise<void> => {
    await runInSqliteScopeAsync(() => db.savePayment(payment));
  },

  deletePaymentAsync: async (id: string): Promise<void> => {
    await runInSqliteScopeAsync(() => db.deletePayment(id));
  },

  saveTeacherProfileAsync: async (profile: TeacherProfile, userId?: string): Promise<void> => {
    await runInSqliteScopeAsync(() => db.saveTeacherProfile(profile, userId));
  },

  restoreAccountDataAsync: async (
    userId?: string,
    explicitData?: UserAccountDataPackage
  ): Promise<{
    success: boolean;
    message: string;
    count?: { students: number; groups: number; sessions: number; payments: number };
  }> => {
    return runInSqliteScopeAsync(() => db.restoreAccountData(userId, explicitData));
  },

  importDatabaseJSONAsync: async (jsonString: string): Promise<boolean> => {
    return runInSqliteScopeAsync(() => db.importDatabaseJSON(jsonString));
  },

  importAccountBackupAsync: async (
    jsonString: string,
    userId?: string
  ): Promise<{
    success: boolean;
    message: string;
    count?: { students: number; groups: number; sessions: number; payments: number };
  }> => {
    return runInSqliteScopeAsync(() => db.importAccountBackup(jsonString, userId));
  },

  getAutoSyncConfig: (userId?: string): AutoSyncConfig => {
    return getAutoSyncConfig(userId);
  },

  saveAutoSyncConfig: (config: Partial<AutoSyncConfig>, userId?: string): AutoSyncConfig => {
    return saveAutoSyncConfig(config, userId);
  },

  setSyncFrequency: (frequency: AutoSyncFrequency, userId?: string): AutoSyncConfig => {
    return saveAutoSyncConfig({ frequency }, userId);
  },

  performFullSync: async (
    userId?: string,
    isManual = true
  ): Promise<{ success: boolean; message: string; dataPackage: UserAccountDataPackage; isOffline?: boolean; isAuthExpired?: boolean; error?: string }> => {
    return performFullSync(userId, isManual);
  },

  calculateNextSyncTime: (frequency: AutoSyncFrequency, fromDate?: Date): string | null => {
    return calculateNextSyncTime(frequency, fromDate);
  },

  formatNextSyncTimeArabic: (isoString?: string | null, frequency?: AutoSyncFrequency): string => {
    return formatNextSyncTimeArabic(isoString, frequency);
  },

  formatSyncStatusArabic: (
    status: AutoSyncStatus,
    isOnline?: boolean,
    statusReason?: NetworkStatusReason
  ) => {
    return formatSyncStatusArabic(status, isOnline, statusReason);
  },

  subscribeToSyncUpdates: (listener: () => void): (() => void) => {
    return subscribeToSyncUpdates(listener);
  },
};
