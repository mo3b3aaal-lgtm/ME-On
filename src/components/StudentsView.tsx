import React, { useState, useMemo, useEffect, useRef, useDeferredValue } from 'react';
import { StatusBadge } from './ui/StatusBadge';
import { ScreenHeader } from './ui/ScreenHeader';
import { Student, Group, Attendance, Session, Enrollment, ActiveTab, Payment } from '../types';
import { db } from '../utils/storage';
import { Avatar } from './ui/Avatar';
import { StudentAvatar } from './StudentAvatar';
import { getStudentFrameCardTheme, FrameCornerWatermark } from '../utils/frameTheme';
import { getStudentProgression } from '../utils/studentProgression';
import { getLocalizedStageName } from '../utils/stages';
import { useTranslation } from '../utils/i18n';
import { AppIcon } from './ui/AppIcon';
import { SegmentedControl } from './ui/SegmentedControl';
import { GroupsView } from './GroupsView';
import { StudentsTrio, EmptyBox } from './illustrations';
import { Toast } from './ui/Toast';
import { useDelayedLoading } from './ui/Skeleton';
import { StudentCardsSkeleton } from './skeletons/ClassySkeletons';
import {
  evaluateStudentPaymentAlerts,
  type StudentPaymentAlertInfo,
} from '../utils/studentPaymentAlerts';

interface StudentsViewProps {
  students: Student[];
  groups: Group[];
  enrollments?: Enrollment[];
  allAttendance?: Attendance[];
  sessions?: Session[];
  payments?: Payment[];
  isLoading?: boolean;
  activeSegment?: 'students' | 'groups';
  onSegmentChange?: (segment: 'students' | 'groups') => void;
  onOpenAddStudent: () => void;
  onOpenStudentProfile: (student: Student) => void;
  onOpenEditStudent?: (student: Student) => void;
  onOpenAddPayment?: (student?: Student, enrollmentId?: string) => void;
  onOpenAddSession?: (defaultGroupId?: string, defaultDate?: string) => void;
  onOpenAttendanceModal?: (session: Session) => void;
  onOpenBulkAddSession?: (selectedStudents: Student[]) => void;
  onOpenAddGroup?: () => void;
  onEditGroup?: (group: Group) => void;
  onOpenGroupProfile?: (group: Group) => void;
  onDataChanged?: () => void;
  onNavigateToTab?: (tab: ActiveTab) => void;
  onOpenTimetableModal?: () => void;
  onOpenNotificationsModal?: () => void;
  unreadNotificationsCount?: number;
}

const STAGGER_DELAY_CLASSES = [
  'stagger-0',
  'stagger-1',
  'stagger-2',
  'stagger-3',
  'stagger-4',
  'stagger-5',
  'stagger-6',
  'stagger-7',
] as const;

export const StudentsView: React.FC<StudentsViewProps> = ({
  students,
  groups,
  enrollments,
  allAttendance,
  sessions,
  payments,
  isLoading = false,
  activeSegment = 'students',
  onSegmentChange,
  onOpenAddStudent,
  onOpenStudentProfile,
  onOpenEditStudent,
  onOpenAddPayment,
  onOpenAddSession,
  onOpenAttendanceModal,
  onOpenBulkAddSession,
  onOpenAddGroup,
  onEditGroup,
  onOpenGroupProfile,
  onDataChanged,
  onNavigateToTab,
  onOpenTimetableModal,
  onOpenNotificationsModal,
  unreadNotificationsCount,
}) => {
  const { t, language, isRTL } = useTranslation();
  const isEn = language.startsWith('en');
  const showStudentsSkeleton = useDelayedLoading(Boolean(isLoading) && students.length === 0, 90);

  const rootScrollRef = useRef<HTMLDivElement | null>(null);
  const segmentScrollRef = useRef<{ students: number; groups: number }>({
    students: 0,
    groups: 0,
  });

  // Segmented control state between 'students' and 'groups'
  const [selectedSegment, setSelectedSegment] = useState<'students' | 'groups'>(activeSegment);
  const [segmentMotionClass, setSegmentMotionClass] = useState<
    '' | 'motion-groups-enter' | 'motion-students-enter'
  >('');
  const prevSegmentRef = useRef<'students' | 'groups'>(activeSegment);

  useEffect(() => {
    if (activeSegment !== prevSegmentRef.current) {
      if (rootScrollRef.current) {
        segmentScrollRef.current[prevSegmentRef.current] = rootScrollRef.current.scrollTop;
      }
      const isPanelVisible = !rootScrollRef.current?.closest('.tab-panel-inactive');
      prevSegmentRef.current = activeSegment;
      setSelectedSegment(activeSegment);
      setSegmentMotionClass(
        isPanelVisible
          ? activeSegment === 'groups'
            ? 'motion-groups-enter'
            : 'motion-students-enter'
          : ''
      );
    }
  }, [activeSegment]);

  useEffect(() => {
    if (rootScrollRef.current) {
      const targetTop = segmentScrollRef.current[selectedSegment] ?? 0;
      if (Math.abs(rootScrollRef.current.scrollTop - targetTop) > 0.5) {
        rootScrollRef.current.scrollTop = targetTop;
      }
    }
  }, [selectedSegment]);

  const handleSegmentChange = (seg: 'students' | 'groups') => {
    if (seg === selectedSegment) return;
    if (rootScrollRef.current) {
      segmentScrollRef.current[selectedSegment] = rootScrollRef.current.scrollTop;
    }
    prevSegmentRef.current = seg;
    setSelectedSegment(seg);
    setSegmentMotionClass(seg === 'groups' ? 'motion-groups-enter' : 'motion-students-enter');
    onSegmentChange?.(seg);
  };

  // Sub-tabs: 'active' | 'archived'
  const [activeTabType, setActiveTabType] = useState<'active' | 'archived'>('active');

  // Multi-select mode for bulk session scheduling
  const [isSelectionMode, setIsSelectionMode] = useState(false);
  const [selectedStudentIds, setSelectedStudentIds] = useState<Set<string>>(new Set());

  // Search & Filter State
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [selectedGradeFilter, setSelectedGradeFilter] = useState<string>('all');
  const [selectedGroupFilter, setSelectedGroupFilter] = useState<string>('all');
  const [quickFilter, setQuickFilter] = useState<
    'all' | 'debtors' | 'low_balance' | 'private_only'
  >('all');

  // Quick feedback toast
  const [feedbackToast, setFeedbackToast] = useState<string | null>(null);
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current !== null) {
        clearTimeout(feedbackTimerRef.current);
        feedbackTimerRef.current = null;
      }
    };
  }, []);

  const showToast = (msg: string) => {
    if (feedbackTimerRef.current !== null) {
      clearTimeout(feedbackTimerRef.current);
    }
    setFeedbackToast(msg);
    feedbackTimerRef.current = setTimeout(() => {
      feedbackTimerRef.current = null;
      setFeedbackToast(null);
    }, 3000);
  };

  // Distinct Grade levels from existing students
  const gradeLevels = useMemo(() => {
    return Array.from(new Set(students.map((s) => s.gradeLevel).filter(Boolean)));
  }, [students]);

  const resolvedEnrollments = useMemo(
    () => enrollments ?? db.getEnrollments(),
    [enrollments]
  );
  const resolvedSessions = useMemo(
    () => sessions ?? db.getSessions(),
    [sessions]
  );
  const resolvedAttendance = useMemo(
    () => allAttendance ?? db.getAttendance(),
    [allAttendance]
  );
  const resolvedPayments = useMemo(
    () => payments ?? db.getPayments(),
    [payments]
  );

  // Pre-index student groups, enrollments, and payment/session alerts in a single memoized pass
  const studentDataMap = useMemo(() => {
    const groupsMap = new Map<string, Group>(groups.map((g) => [g.id, g]));
    const activeEnrsByStudent = new Map<string, Enrollment[]>();
    for (const enr of resolvedEnrollments) {
      if (enr.status === 'stopped') continue;
      const list = activeEnrsByStudent.get(enr.studentId);
      if (list) list.push(enr);
      else activeEnrsByStudent.set(enr.studentId, [enr]);
    }

    const lowSessionThreshold =
      db.getNotificationSettings()?.earlyWarningLessonThreshold || 2;

    const paymentAlertsMap = evaluateStudentPaymentAlerts({
      students,
      groups,
      enrollments: resolvedEnrollments,
      sessions: resolvedSessions,
      allAttendance: resolvedAttendance,
      payments: resolvedPayments,
      lowSessionThreshold,
    });

    const map = new Map<
      string,
      {
        studentGroups: { group: Group; enrollment: Enrollment }[];
        privateEnrollments: { group?: Group; enrollment: Enrollment }[];
        enrollmentGroupIds: Set<string>;
        isPrivateOnly: boolean;
        isGroupAndPrivate: boolean;
        balance: number;
        paymentAlert: StudentPaymentAlertInfo;
      }
    >();

    students.forEach((student) => {
      const sEnrs = activeEnrsByStudent.get(student.id) || [];
      const sGroups: { group: Group; enrollment: Enrollment }[] = [];
      const sPriv: { group?: Group; enrollment: Enrollment }[] = [];
      const grpIds = new Set<string>();

      sEnrs.forEach((enr) => {
        if (enr.serviceType === 'private') {
          const g = enr.groupId ? groupsMap.get(enr.groupId) : undefined;
          sPriv.push({ group: g, enrollment: enr });
        } else {
          const g = enr.groupId ? groupsMap.get(enr.groupId) : undefined;
          if (g && g.type !== 'private') {
            grpIds.add(g.id);
            sGroups.push({ group: g, enrollment: enr });
          }
        }
      });

      const hasDirectPrivate =
        (student.privateDays && student.privateDays.length > 0) ||
        student.serviceType === 'private';
      const hasPrivate = sPriv.length > 0 || hasDirectPrivate;
      const hasGroup = sGroups.length > 0;

      const paymentAlert = paymentAlertsMap.get(student.id) || {
        studentId: student.id,
        alertKind: 'none',
        hasOutstandingPayment: false,
        hasLowSessionBalance: false,
        outstandingAmount: 0,
        lowSessionRemaining: null,
        netBalance: 0,
      };

      const effectiveBalance = paymentAlert.hasOutstandingPayment
        ? -paymentAlert.outstandingAmount
        : paymentAlert.netBalance;

      map.set(student.id, {
        studentGroups: sGroups,
        privateEnrollments: sPriv,
        enrollmentGroupIds: grpIds,
        isPrivateOnly: !hasGroup && hasPrivate,
        isGroupAndPrivate: hasGroup && hasPrivate,
        balance: effectiveBalance,
        paymentAlert,
      });
    });

    return map;
  }, [
    students,
    groups,
    resolvedEnrollments,
    resolvedSessions,
    resolvedPayments,
    resolvedAttendance,
  ]);

  // Counts for active vs archived
  const activeStudentsCount = useMemo(
    () => students.filter((s) => s.status !== 'archived').length,
    [students]
  );
  const archivedStudentsCount = useMemo(
    () => students.filter((s) => s.status === 'archived').length,
    [students]
  );

  // Active students with outstanding payments
  const activeDebtorsCount = useMemo(() => {
    return students
      .filter((s) => s.status !== 'archived')
      .filter((s) => Boolean(studentDataMap.get(s.id)?.paymentAlert.hasOutstandingPayment))
      .length;
  }, [students, studentDataMap]);

  // Active students with low session balances
  const activeLowBalanceCount = useMemo(() => {
    return students
      .filter((s) => s.status !== 'archived')
      .filter((s) => Boolean(studentDataMap.get(s.id)?.paymentAlert.hasLowSessionBalance))
      .length;
  }, [students, studentDataMap]);

  // Active private-only students
  const privateOnlyCount = useMemo(() => {
    return students
      .filter((s) => s.status !== 'archived')
      .filter((s) => {
        const info = studentDataMap.get(s.id);
        return !!info?.isPrivateOnly;
      }).length;
  }, [students, studentDataMap]);

  // Filtered students list
  const filteredStudents = useMemo(() => {
    const q = deferredSearchQuery.toLowerCase().trim();
    return students.filter((student) => {
      // 1. Status Filter (Active vs Archived)
      const isArchived = student.status === 'archived';
      if (activeTabType === 'active' && isArchived) return false;
      if (activeTabType === 'archived' && !isArchived) return false;

      // 2. Search Query
      if (q) {
        const matchesSearch =
          student.name.toLowerCase().includes(q) ||
          (student.phone && student.phone.includes(q)) ||
          (student.parentPhone && student.parentPhone.includes(q)) ||
          (student.parentName && student.parentName.toLowerCase().includes(q)) ||
          (student.school && student.school.toLowerCase().includes(q)) ||
          (student.notes && student.notes.toLowerCase().includes(q));

        if (!matchesSearch) return false;
      }

      // 3. Grade Level Filter
      if (selectedGradeFilter !== 'all' && student.gradeLevel !== selectedGradeFilter) {
        return false;
      }

      const info = studentDataMap.get(student.id);

      // 4. Group Filter
      if (selectedGroupFilter !== 'all') {
        if (!info?.enrollmentGroupIds.has(selectedGroupFilter)) return false;
      }

      // 5. Quick Filters
      if (quickFilter === 'debtors') {
        if (!info?.paymentAlert.hasOutstandingPayment) return false;
      } else if (quickFilter === 'low_balance') {
        if (!info?.paymentAlert.hasLowSessionBalance) return false;
      } else if (quickFilter === 'private_only') {
        if (!info?.isPrivateOnly) return false;
      }

      return true;
    });
  }, [
    students,
    studentDataMap,
    activeTabType,
    deferredSearchQuery,
    selectedGradeFilter,
    selectedGroupFilter,
    quickFilter,
  ]);

  // Handle restoring an archived student
  const handleRestore = async (student: Student, e: React.MouseEvent) => {
    e.stopPropagation();
    await db.restoreStudentAsync(student.id);
    showToast(
      isEn
        ? `Student "${student.name}" restored successfully`
        : `تمت استعادة الطالب "${student.name}" بنجاح وإعادته للقائمة النشطة`
    );
    if (onDataChanged) {
      onDataChanged();
    }
  };

  // Toggle single student selection
  const toggleSelectStudent = (id: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    setSelectedStudentIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  // Select all visible filtered students
  const handleSelectAllFiltered = () => {
    const allFilteredIds = filteredStudents.map((s) => s.id);
    setSelectedStudentIds(new Set(allFilteredIds));
  };

  // Clear selection
  const handleDeselectAll = () => {
    setSelectedStudentIds(new Set());
  };

  // Exit selection mode
  const handleExitSelectionMode = () => {
    setIsSelectionMode(false);
    setSelectedStudentIds(new Set());
  };

  // Trigger bulk add session
  const handleBulkAddSession = () => {
    if (selectedStudentIds.size === 0 || !onOpenBulkAddSession) return;
    const selectedList = students.filter((s) => selectedStudentIds.has(s.id));
    onOpenBulkAddSession(selectedList);
  };

  const selectedCount = selectedStudentIds.size;
  const isAllFilteredSelected =
    filteredStudents.length > 0 &&
    filteredStudents.every((s) => selectedStudentIds.has(s.id));

  const hasActiveFilters =
    searchQuery !== '' ||
    selectedGradeFilter !== 'all' ||
    selectedGroupFilter !== 'all' ||
    quickFilter !== 'all';

  const handleResetFilters = () => {
    setSearchQuery('');
    setSelectedGradeFilter('all');
    setSelectedGroupFilter('all');
    setQuickFilter('all');
  };

  return (
    <div
      ref={rootScrollRef}
      className="flex-1 overflow-y-auto overflow-x-hidden max-w-full w-full min-w-0 android-scrollbar px-5 py-4 space-y-4 text-ink pb-32 bg-page relative"
      dir={isRTL ? 'rtl' : 'ltr'}
    >
      {/* Screen Header */}
      <ScreenHeader
        title={
          selectedSegment === 'groups'
            ? (t('navGroups') || (isEn ? 'Groups' : 'المجموعات'))
            : (t('studentsTitle') || (isEn ? 'Students' : 'الطلاب'))
        }
        unreadCount={unreadNotificationsCount}
        onOpenTimetable={onOpenTimetableModal}
        onOpenNotifications={onOpenNotificationsModal}
        onOpenSettings={onNavigateToTab ? () => onNavigateToTab('settings') : undefined}
      />

      {/* 1. Header SegmentedControl (Students | Groups) + Add Action at the end of header */}
      <div className="flex items-center justify-between gap-3">
        <div data-tutorial-id="students-segment-control" className="flex-1 min-w-0">
          <SegmentedControl<'students' | 'groups'>
            value={selectedSegment}
            onChange={handleSegmentChange}
            options={[
              {
                value: 'students',
                icon: <AppIcon name="students" weight="duotone" size={16} />,
                label: isEn ? 'Students' : 'الطلاب',
              },
              {
                value: 'groups',
                icon: <AppIcon name="group" weight="duotone" size={16} />,
                label: isEn ? 'Groups' : 'المجموعات',
              },
            ]}
          />
        </div>

        {selectedSegment === 'students' ? (
          <button
            type="button"
            data-tutorial-id="students-add-btn"
            onClick={onOpenAddStudent}
            className="btn-orange shrink-0 !h-10 !min-h-10 !px-3.5 !text-xs !font-bold flex items-center gap-1.5 shadow-orange"
          >
            <AppIcon name="plus" weight="fill" size={14} />
            <span>{isEn ? '+ Add student' : '+ إضافة طالب'}</span>
          </button>
        ) : (
          <button
            type="button"
            data-tutorial-id="groups-add-btn"
            onClick={onOpenAddGroup}
            className="btn-orange shrink-0 !h-10 !min-h-10 !px-3.5 !text-xs !font-bold flex items-center gap-1.5 shadow-orange"
          >
            <AppIcon name="plus" weight="fill" size={14} />
            <span>{isEn ? '+ Add group' : '+ إضافة مجموعة'}</span>
          </button>
        )}
      </div>

      {/* When Groups segment is selected, render GroupsView content */}
      {selectedSegment === 'groups' ? (
        <div key="groups-segment" className={`pt-1 ${segmentMotionClass}`}>
          <GroupsView
            groups={groups}
            allStudents={students}
            enrollments={resolvedEnrollments}
            sessions={resolvedSessions}
            allAttendance={resolvedAttendance}
            payments={resolvedPayments}
            isLoading={isLoading}
            onOpenAddGroup={onOpenAddGroup || (() => {})}
            onOpenGroupProfile={onOpenGroupProfile || (() => {})}
            onEditGroup={onEditGroup}
            onOpenAddSession={onOpenAddSession}
            onOpenAddStudent={onOpenAddStudent}
            onOpenAddPayment={onOpenAddPayment}
            onOpenAttendanceModal={onOpenAttendanceModal}
            onOpenStudentProfile={onOpenStudentProfile}
            onOpenBulkAddSession={onOpenBulkAddSession}
            onDataChanged={onDataChanged}
            onNavigateToTab={onNavigateToTab}
            onOpenNotificationsModal={onOpenNotificationsModal}
          />
        </div>
      ) : (
        <div key="students-segment" className={`space-y-4 ${segmentMotionClass}`}>
          {/* Quick Feedback Toast */}
          <Toast
            isOpen={Boolean(feedbackToast)}
            message={feedbackToast || ''}
            type="success"
            onClose={() => setFeedbackToast(null)}
          />

          {/* Sub-Segment: Active vs Archived Students */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex-1 min-w-0">
              <SegmentedControl<'active' | 'archived'>
                value={activeTabType}
                onChange={(val) => {
                  setActiveTabType(val);
                  handleExitSelectionMode();
                }}
                options={[
                  {
                    value: 'active',
                    icon: <AppIcon name="students" weight="duotone" size={14} />,
                    label: (
                      <span className="inline-flex items-center gap-1.5">
                        <span>{isEn ? 'Active' : 'النشطون'}</span>
                        <span className="text-[11px] font-bold px-1.5 py-0.2 rounded-full bg-navy/10 text-navy">
                          {activeStudentsCount}
                        </span>
                      </span>
                    ),
                  },
                  {
                    value: 'archived',
                    icon: <AppIcon name="archive" weight="duotone" size={14} />,
                    label: (
                      <span className="inline-flex items-center gap-1.5">
                        <span>{isEn ? 'Archived' : 'الأرشيف'}</span>
                        {archivedStudentsCount > 0 && (
                          <span className="text-[11px] font-bold px-1.5 py-0.2 rounded-full bg-navy/10 text-navy">
                            {archivedStudentsCount}
                          </span>
                        )}
                      </span>
                    ),
                  },
                ]}
              />
            </div>

            {activeTabType === 'active' && activeStudentsCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  if (isSelectionMode) {
                    handleExitSelectionMode();
                  } else {
                    setIsSelectionMode(true);
                  }
                }}
                className={`px-3 py-2 rounded-full font-bold text-xs flex items-center gap-1.5 transition-all cursor-pointer border ${
                  isSelectionMode
                    ? 'bg-navy text-page border-navy shadow-navy'
                    : 'bg-page text-navy border-line shadow-white hover:bg-mist'
                }`}
                title={
                  isSelectionMode
                    ? (isEn ? 'Cancel selection' : 'إلغاء التحديد')
                    : (isEn ? 'Select students' : 'تحديد طلاب')
                }
              >
                <AppIcon
                  name="checkSquare"
                  weight={isSelectionMode ? 'fill' : 'regular'}
                  size={14}
                  className={isSelectionMode ? 'text-page' : 'text-navy'}
                />
                <span className="hidden sm:inline">
                  {isSelectionMode ? t('exitSelectionMode') : t('selectStudents')}
                </span>
              </button>
            )}
          </div>

          {/* Selection Mode Toolbar Banner */}
          {isSelectionMode && activeTabType === 'active' && (
            <div className="p-3 bg-mint-soft border border-mint rounded-2xl flex items-center justify-between gap-2 shadow-white">
              <div className="flex items-center gap-2">
                <span className="w-6 h-6 rounded-lg bg-navy text-page flex items-center justify-center font-bold text-xs shadow-xs">
                  {selectedCount}
                </span>
                <span className="font-bold text-navy text-xs sm:text-sm">
                  {t('selectedCount', { count: selectedCount.toString() })}
                </span>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={isAllFilteredSelected ? handleDeselectAll : handleSelectAllFiltered}
                  className="px-3 py-1.5 rounded-full bg-page border border-line text-navy font-bold text-xs hover:bg-mist transition-colors cursor-pointer shadow-white"
                >
                  {isAllFilteredSelected ? t('deselectAll') : t('selectAll')}
                </button>
                <button
                  type="button"
                  onClick={handleExitSelectionMode}
                  className="p-1.5 rounded-full text-slate hover:text-navy hover:bg-page transition-colors cursor-pointer"
                  title={t('exitSelectionMode')}
                >
                  <AppIcon name="close" weight="regular" size={14} />
                </button>
              </div>
            </div>
          )}

          {/* 2. Search Pill (height 52px, white, 1px line, shadow-white, AppIcon search start side) */}
          <div
            data-tutorial-id="students-search-bar"
            className="relative h-[52px] bg-page border border-line rounded-full shadow-white flex items-center px-4 gap-3"
          >
            <AppIcon
              name="search"
              weight="duotone"
              size={20}
              className="text-slate shrink-0"
            />
            <input
              type="text"
              placeholder={
                activeTabType === 'active'
                  ? (isEn
                      ? 'Search by name, student phone, parent phone, or school...'
                      : 'البحث بالاسم، رقم هاتف الطالب، رقم ولي الأمر، أو المدرسة...')
                  : (isEn
                      ? 'Search archived students by name or phone...'
                      : 'البحث في الطلاب المؤرشفين بالاسم أو رقم الهاتف...')
              }
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="flex-1 bg-transparent border-none outline-none text-navy placeholder:text-fog text-sm font-medium"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="text-slate hover:text-navy p-1 rounded-full hover:bg-mist transition-colors shrink-0"
              >
                <AppIcon name="close" weight="regular" size={14} />
              </button>
            )}
          </div>

          {/* Horizontally scrollable row of chips (.chip/.chip-active) wired to existing filters */}
          <div className="flex items-center gap-2 overflow-x-auto pb-1 pt-0.5 no-scrollbar snap-x">
            {/* Quick Filter: All */}
            <button
              type="button"
              onClick={() => setQuickFilter('all')}
              className={`chip snap-start ${quickFilter === 'all' && selectedGradeFilter === 'all' && selectedGroupFilter === 'all' ? 'chip-active' : ''}`}
            >
              <span>{t('all')}</span>
            </button>

            {/* Quick Filter: Have Dues */}
            <button
              type="button"
              onClick={() => setQuickFilter(quickFilter === 'debtors' ? 'all' : 'debtors')}
              className={`chip snap-start whitespace-nowrap shrink-0 ${quickFilter === 'debtors' ? 'chip-active' : ''}`}
            >
              <AppIcon name="wallet" weight="duotone" size={14} />
              <span>{isEn ? 'Have Dues' : 'عليهم مستحقات'}</span>
              {activeDebtorsCount > 0 && (
                <span className="text-[10px] px-1.5 py-0.2 rounded-full font-bold bg-current/15 tabular-nums">
                  {activeDebtorsCount}
                </span>
              )}
            </button>

            {/* Quick Filter: Low Session Balance */}
            <button
              type="button"
              data-testid="students-filter-low-balance"
              onClick={() =>
                setQuickFilter(quickFilter === 'low_balance' ? 'all' : 'low_balance')
              }
              className={`chip snap-start whitespace-nowrap shrink-0 ${quickFilter === 'low_balance' ? 'chip-active' : ''}`}
            >
              <AppIcon name="clock" weight="duotone" size={14} />
              <span>{isEn ? 'Low Balance' : 'رصيد منخفض'}</span>
              {activeLowBalanceCount > 0 && (
                <span className="text-[10px] px-1.5 py-0.2 rounded-full font-bold bg-current/15 tabular-nums">
                  {activeLowBalanceCount}
                </span>
              )}
            </button>

            {/* Quick Filter: Private Only */}
            <button
              type="button"
              onClick={() => setQuickFilter(quickFilter === 'private_only' ? 'all' : 'private_only')}
              className={`chip snap-start ${quickFilter === 'private_only' ? 'chip-active' : ''}`}
            >
              <AppIcon name="zap" weight="duotone" size={14} />
              <span>{isEn ? 'Private Only' : 'دروس خاصة فقط'}</span>
              {privateOnlyCount > 0 && (
                <span className="text-[10px] px-1.5 py-0.2 rounded-full font-bold bg-current/15">
                  {privateOnlyCount}
                </span>
              )}
            </button>

            {/* Grade level chips */}
            {gradeLevels.map((lvl) => (
              <button
                key={lvl}
                type="button"
                onClick={() => setSelectedGradeFilter(selectedGradeFilter === lvl ? 'all' : lvl)}
                className={`chip snap-start ${selectedGradeFilter === lvl ? 'chip-active' : ''}`}
              >
                <AppIcon name="school" weight="duotone" size={14} />
                <span>{getLocalizedStageName(lvl)}</span>
              </button>
            ))}

            {/* Group filter chips */}
            {groups.map((g) => (
              <button
                key={g.id}
                type="button"
                onClick={() => setSelectedGroupFilter(selectedGroupFilter === g.id ? 'all' : g.id)}
                className={`chip snap-start ${selectedGroupFilter === g.id ? 'chip-active' : ''}`}
              >
                <AppIcon name="group" weight="duotone" size={14} />
                <span>{g.name}</span>
              </button>
            ))}

            {hasActiveFilters && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="chip snap-start !text-slate hover:!text-navy !bg-mist"
                title={t('resetFilters')}
              >
                <AppIcon name="close" weight="regular" size={12} />
                <span>{t('resetFilters')}</span>
              </button>
            )}
          </div>

          {/* 3. Student Cards List, Loading Skeleton, or Empty State */}
          <div data-tutorial-id="students-list-section">
          {showStudentsSkeleton ? (
            <StudentCardsSkeleton count={4} />
          ) : students.length === 0 ? (
            /* Empty State 1: No students at all */
            <div className="bg-mint-soft border border-mint rounded-[var(--radius-card)] p-8 sm:p-12 text-center flex flex-col items-center justify-center space-y-4 shadow-white">
              <div className="w-40 h-32 flex items-center justify-center">
                <StudentsTrio className="w-full h-full" />
              </div>
              <div className="max-w-md space-y-1">
                <h3 className="t-card text-navy font-bold text-base sm:text-lg">
                  {t('noStudentsFound')}
                </h3>
                <p className="t-meta text-slate text-xs sm:text-sm">
                  {isEn
                    ? 'Start by adding your first student to track attendance, packages, and collections with ease.'
                    : 'ابدأ بإضافة أول طالب إلى صفوفك التعليمية لمتابعة حضوره، باقاته، وتحصيل مستحقاته بكل سهولة.'}
                </p>
              </div>
              <button
                type="button"
                onClick={onOpenAddStudent}
                className="btn-orange mt-2 flex items-center gap-2"
              >
                <AppIcon name="plus" weight="fill" size={16} />
                <span>{t('addStudent')}</span>
              </button>
            </div>
          ) : filteredStudents.length === 0 ? (
            /* Empty State 2: No search/filter matches */
            <div className="bg-mint-soft border border-mint rounded-[var(--radius-card)] p-8 sm:p-12 text-center flex flex-col items-center justify-center space-y-4 shadow-white">
              <div className="w-36 h-28 flex items-center justify-center">
                <EmptyBox className="w-full h-full" />
              </div>
              <div className="space-y-1">
                <h3 className="t-card text-navy font-bold text-base">
                  {activeTabType === 'archived'
                    ? (isEn ? 'No matching archived students' : 'لا يوجد طلاب مطابقين في الأرشيف')
                    : (isEn ? 'No results match your search' : 'لا توجد نتائج مطابقة لبحثك')}
                </h3>
                <p className="t-meta text-slate text-xs">
                  {isEn
                    ? 'Try changing search terms or resetting filters'
                    : 'جرّب تغيير كلمات البحث أو إعادة ضبط خيارات التصفية'}
                </p>
              </div>
              {hasActiveFilters ? (
                <button
                  type="button"
                  onClick={handleResetFilters}
                  className="btn-orange mt-2 flex items-center gap-2"
                >
                  <AppIcon name="close" weight="regular" size={14} />
                  <span>{t('resetFilters')}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onOpenAddStudent}
                  className="btn-orange mt-2 flex items-center gap-2"
                >
                  <AppIcon name="plus" weight="fill" size={16} />
                  <span>{t('addStudent')}</span>
                </button>
              )}
            </div>
          ) : (
            <div
              key={`${activeTabType}-${quickFilter}-${selectedGradeFilter}-${selectedGroupFilter}`}
              className="space-y-3"
            >
              {filteredStudents.map((student, index) => {
                const data = studentDataMap.get(student.id);
                const studentGroups = data?.studentGroups || [];
                const privateEnrollments = data?.privateEnrollments || [];
                const balance = data?.balance ?? 0;
                const isSelected = selectedStudentIds.has(student.id);
                const isStudentArchived = student.status === 'archived';

                // Frame theme & live progression derived from student's level and behavior
                const progression = getStudentProgression(student);
                const frameTheme = getStudentFrameCardTheme(student);
                const hasAchievementFrame = Boolean(frameTheme);

                // Featured / first card gets solid mint #B9DAD6, others get mint-soft
                // Higher levels derive subtle metal/gem card accents
                const isFeatured = index === 0 || isSelected;
                const bgClass = hasAchievementFrame && frameTheme
                  ? `${frameTheme.cardBgClass} ${frameTheme.cardBorderClass}`
                  : isFeatured
                  ? 'bg-mint border-mint shadow-mint'
                  : 'bg-mint-soft border-line shadow-white';

                // Stagger delay for top 8 items: 120Hz-ready fade-up staggered 18ms, disabled for lists over 50
                const isStaggerEnabled = filteredStudents.length <= 50;
                const staggerClass = isStaggerEnabled
                  ? `animate-tile-stagger ${index < STAGGER_DELAY_CLASSES.length ? STAGGER_DELAY_CLASSES[index] : ''}`
                  : '';

                // Meta line: group/private, billing type
                const serviceLabel = data?.isPrivateOnly
                  ? (isEn ? 'Private' : 'درس خاص')
                  : data?.isGroupAndPrivate
                  ? (isEn ? 'Group & Private' : 'مجموعة وخاص')
                  : studentGroups.length > 0
                  ? (isEn ? 'Group' : 'مجموعة')
                  : (isEn ? 'Student' : 'طالب');

                const primaryGroup = studentGroups[0]?.group || privateEnrollments[0]?.group;
                const resolvedBillingType =
                  primaryGroup?.billingType ||
                  privateEnrollments[0]?.enrollment?.billingType ||
                  privateEnrollments[0]?.enrollment?.billingMode;
                const billingLabel = resolvedBillingType
                  ? resolvedBillingType === 'monthly'
                    ? (isEn ? 'Monthly' : 'شهري')
                    : resolvedBillingType === 'package'
                    ? (isEn ? 'Package' : 'باقة')
                    : resolvedBillingType === 'hourly'
                    ? (isEn ? 'Hourly' : 'بالساعة')
                    : (isEn ? 'Per session' : 'بالحصة')
                  : null;

                const levelMetaLabel = isEn
                  ? progression.frameDef.shortLabelEn
                  : progression.frameDef.shortLabelAr;
                const standingLabel = isEn
                  ? progression.behaviorStandingEn
                  : progression.behaviorStandingAr;

                const metaText = [
                  levelMetaLabel,
                  standingLabel,
                  serviceLabel,
                  billingLabel,
                  student.gradeLevel ? getLocalizedStageName(student.gradeLevel) : null,
                ]
                  .filter(Boolean)
                  .join(' · ');

                const paymentAlert = data?.paymentAlert;
                const hasOutstandingPayment = Boolean(
                  !isStudentArchived && paymentAlert?.hasOutstandingPayment
                );
                const hasLowSessionBalance = Boolean(
                  !isStudentArchived && paymentAlert?.hasLowSessionBalance
                );
                const outstandingAmount =
                  paymentAlert?.outstandingAmount ?? (balance < 0 ? Math.abs(balance) : 0);
                const lowSessionRemaining = paymentAlert?.lowSessionRemaining ?? null;

                const lowBalanceText =
                  hasLowSessionBalance && lowSessionRemaining !== null
                    ? lowSessionRemaining === 0
                      ? isEn
                        ? '0 sessions left'
                      : 'نفد رصيد الحصص'
                      : lowSessionRemaining === 1
                      ? isEn
                        ? '1 session left'
                        : 'متبقي حصة واحدة'
                      : isEn
                      ? `${lowSessionRemaining} sessions left`
                      : `متبقي ${lowSessionRemaining} حصص`
                    : null;

                const lowBalanceShortBadge =
                  hasLowSessionBalance && lowSessionRemaining !== null
                    ? lowSessionRemaining === 0
                      ? isEn
                        ? '0 left'
                        : 'نفد الرصيد'
                      : isEn
                      ? `${lowSessionRemaining} left`
                      : `متبقي ${lowSessionRemaining}`
                    : '';

                const outstandingText = hasOutstandingPayment
                  ? isEn
                    ? `Due ${outstandingAmount} ${t('currency')}`
                    : `مستحق ${outstandingAmount} ${t('currency')}`
                  : null;

                const indicatorSummaryLabel = [outstandingText, lowBalanceText]
                  .filter(Boolean)
                  .join(' · ');

                // Financial, low-balance, or archived StatusBadge
                const badgeStatus = isStudentArchived
                  ? 'archived'
                  : hasOutstandingPayment
                  ? 'has_due'
                  : hasLowSessionBalance
                  ? 'low_credit'
                  : balance > 0
                  ? 'has_credit'
                  : 'settled';

                const badgeLabel = isStudentArchived
                  ? (isEn ? 'Archived' : 'مؤرشف')
                  : hasOutstandingPayment
                  ? `${outstandingAmount} ${t('currency')}`
                  : hasLowSessionBalance
                  ? lowBalanceShortBadge
                  : balance > 0
                  ? `+${balance} ${t('currency')}`
                  : t('settled');

                return (
                  <div
                    key={student.id}
                    onClick={() => {
                      if (isSelectionMode && !isStudentArchived) {
                        toggleSelectStudent(student.id);
                      } else {
                        onOpenStudentProfile(student);
                      }
                    }}
                    className={`relative overflow-hidden rounded-[var(--radius-card)] p-4 border text-navy transition-transform duration-120 ease-out cursor-pointer select-none active:scale-[0.985] will-change-transform ${
                      index >= 12 ? 'cv-list-item ' : ''
                    }${staggerClass} ${bgClass} ${
                      isStudentArchived ? 'opacity-70' : ''
                    } ${isSelected ? 'ring-2 ring-navy' : ''}`}
                  >
                    {/* Subtle frame corner watermark */}
                    {frameTheme && (
                      <FrameCornerWatermark patternType={frameTheme.patternType} />
                    )}

                    <div className="relative z-10 flex items-center justify-between gap-3">
                      {/* Start: Selection Checkbox (if in mode) + 48px Avatar + Name + Alert Indicator + Meta line */}
                      <div className="flex items-center gap-3 min-w-0">
                        {isSelectionMode && !isStudentArchived && (
                          <button
                            type="button"
                            onClick={(e) => toggleSelectStudent(student.id, e)}
                            className={`w-6 h-6 rounded-lg flex items-center justify-center border transition-all shrink-0 ${
                              isSelected
                                ? 'bg-navy border-navy text-page'
                                : 'bg-page border-line text-transparent hover:border-navy'
                            }`}
                          >
                            <AppIcon name="check" weight="bold" size={14} className="text-page" />
                          </button>
                        )}

                        {/* Avatar with custom Level 1..Max frame */}
                        <div className="shrink-0 gaming-frame-interactive transition-transform hover:scale-105">
                          <StudentAvatar
                            student={student}
                            size="md"
                            showFrame={true}
                            className="shrink-0"
                          />
                        </div>

                        {/* Name .t-card + inline payment/session alert icon + unboxed metadata */}
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <h3 className="t-card text-navy truncate font-semibold">
                              {student.name}
                            </h3>
                            {(hasOutstandingPayment || hasLowSessionBalance) && (
                              <span
                                role="img"
                                data-testid={`student-payment-indicator-${student.id}`}
                                data-alert-kind={paymentAlert?.alertKind}
                                aria-label={indicatorSummaryLabel}
                                title={indicatorSummaryLabel}
                                className="inline-flex items-center gap-1 shrink-0"
                              >
                                {hasOutstandingPayment && (
                                  <AppIcon
                                    name="warningCircle"
                                    weight="fill"
                                    size={15}
                                    className="text-coral"
                                  />
                                )}
                                {hasLowSessionBalance && (
                                  <AppIcon
                                    name="clock"
                                    weight="fill"
                                    size={15}
                                    className="text-orange-deep"
                                  />
                                )}
                              </span>
                            )}
                          </div>

                          {(hasOutstandingPayment || hasLowSessionBalance) && (
                            <p
                              data-testid={`student-payment-callout-${student.id}`}
                              className="text-xs font-semibold tabular-nums truncate flex items-center gap-1.5"
                            >
                              {outstandingText && (
                                <span className="text-coral">{outstandingText}</span>
                              )}
                              {outstandingText && lowBalanceText && (
                                <span aria-hidden="true" className="text-slate font-normal">
                                  ·
                                </span>
                              )}
                              {lowBalanceText && (
                                <span className="text-orange-deep">{lowBalanceText}</span>
                              )}
                            </p>
                          )}

                          <p className="text-[13px] text-slate truncate font-normal tabular-nums">
                            {metaText}
                          </p>
                        </div>
                      </div>

                      {/* End: Trailing StatusBadge + chevron (mirrored in RTL) or restore button */}
                      <div className="flex items-center gap-2 shrink-0 tabular-nums">
                        {isStudentArchived ? (
                          <button
                            type="button"
                            onClick={(e) => handleRestore(student, e)}
                            className="px-3 py-1 rounded-full bg-page border border-line text-navy text-xs font-semibold flex items-center gap-1 shadow-white hover:bg-mist transition-colors whitespace-nowrap shrink-0"
                            title={isEn ? 'Restore student' : 'استعادة الطالب'}
                          >
                            <AppIcon name="restore" weight="regular" size={14} />
                            <span>{t('restore')}</span>
                          </button>
                        ) : (
                          <StatusBadge status={badgeStatus} label={badgeLabel} />
                        )}

                        <AppIcon
                          name="chevronEnd"
                          weight="regular"
                          size={16}
                          className="text-slate"
                        />
                      </div>
                    </div>

                    {/* Secondary Row: unboxed group names & quick contact / payment actions */}
                    {(studentGroups.length > 0 || student.phone || student.parentPhone) && (
                      <div className="relative z-10 mt-3 pt-2.5 border-t border-navy/10 flex items-center justify-between gap-2 flex-wrap text-xs">
                        {/* Group names — clean unboxed typography */}
                        <div className="flex items-center gap-1.5 flex-wrap min-w-0 text-[11px] font-medium text-navy">
                          {studentGroups.map(({ group }, gIdx) => (
                            <React.Fragment key={group.id}>
                              {gIdx > 0 && (
                                <span aria-hidden="true" className="text-slate">
                                  ·
                                </span>
                              )}
                              <span className="truncate max-w-[140px]">{group.name}</span>
                            </React.Fragment>
                          ))}
                        </div>

                        {/* Quick phone & whatsapp actions */}
                        <div className="flex items-center gap-1.5 ms-auto shrink-0">
                          {(student.phone || student.parentPhone) && (
                            <a
                              href={`tel:${student.phone || student.parentPhone}`}
                              onClick={(e) => e.stopPropagation()}
                              className="w-7 h-7 rounded-full bg-page border border-line flex items-center justify-center text-slate hover:text-navy shadow-white transition-colors"
                              title={isEn ? 'Call' : 'اتصال'}
                            >
                              <AppIcon name="phone" weight="regular" size={13} />
                            </a>
                          )}
                          {(student.phone || student.parentPhone) && (
                            <a
                              href={`https://wa.me/${(student.phone || student.parentPhone)?.replace(/[^0-9]/g, '')}`}
                              target="_blank"
                              rel="noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="w-7 h-7 rounded-full bg-page border border-line flex items-center justify-center text-teal hover:text-navy shadow-white transition-colors"
                              title={isEn ? 'WhatsApp' : 'واتساب'}
                            >
                              <AppIcon name="whatsapp" weight="fill" size={14} />
                            </a>
                          )}
                          {!isStudentArchived && onOpenAddPayment && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenAddPayment(student);
                              }}
                              className="px-2.5 py-1 rounded-full bg-page border border-line text-navy text-[11px] font-semibold flex items-center gap-1 shadow-white hover:bg-mist transition-colors"
                            >
                              <AppIcon name="wallet" weight="duotone" size={12} />
                              <span>{isEn ? 'Payment' : 'دفعة'}</span>
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          </div>

          {/* Floating Bottom Action Bar when students are selected in bulk mode */}
          {isSelectionMode && selectedCount > 0 && activeTabType === 'active' && (
            <div className="fixed bottom-20 inset-x-0 z-40 max-w-lg mx-auto px-4 pb-2 animate-in slide-in-from-bottom-3 duration-200">
              <div className="bg-navy text-page p-3.5 rounded-2xl shadow-navy flex items-center justify-between border border-line/20">
                <div className="flex items-center gap-2.5">
                  <span className="w-8 h-8 rounded-xl bg-orange text-page flex items-center justify-center font-bold text-xs shadow-orange">
                    {selectedCount}
                  </span>
                  <span className="font-bold text-xs sm:text-sm text-page">
                    {t('selectedCountShort', { count: selectedCount.toString() })}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={handleBulkAddSession}
                  className="btn-orange !h-10 !min-h-10 !px-4 !text-xs font-bold flex items-center gap-1.5 shadow-orange"
                >
                  <AppIcon name="calendarCheck" weight="fill" size={16} />
                  <span>{t('addBulkSession')} ({selectedCount})</span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default StudentsView;
