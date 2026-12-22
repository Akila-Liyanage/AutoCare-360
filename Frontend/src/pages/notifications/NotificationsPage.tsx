import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { Clock, X, RefreshCw, AlertTriangle, ArrowLeft } from 'lucide-react';
import Navbar from '../../components/layout/Navbar';
import Footer from '../../components/layout/Footer';
import {
  type NotificationItem,
  type NotificationCategory,
  type NotificationBadgeType
} from './notificationsData';
import {
  getNotificationsWithMeta,
  getNotificationDrafts,
  deleteNotificationDraft,
  markNotificationRead,
  markAllNotificationsRead,
  markNotificationUnread,
  dismissNotification,
  notifyUnreadCountUpdated,
  type BackendNotification,
  type NotificationDraft,
  type NotificationFilters,
} from '../../services/notificationService';
import '../../styles/notifications.css';

type FilterChip = 'all' | 'unread' | 'reminders' | 'system' | 'drafts';

interface InboxFilterState {
  status: '' | 'unread' | 'read';
  type: string;
  priority: '' | 'low' | 'medium' | 'high';
}

const EMPTY_INBOX_FILTERS: InboxFilterState = {
  status: '',
  type: '',
  priority: '',
};

const NOTIFICATION_TYPE_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: '', label: 'All types' },
  { value: 'service', label: 'Service activity' },
  { value: 'quotation', label: 'Quotations' },
  { value: 'invoice', label: 'Invoices' },
  { value: 'transfer', label: 'Ownership transfers' },
  { value: 'account_status', label: 'Account status' },
  { value: 'Service reminder', label: 'Service reminder' },
  { value: 'insurance_expiry', label: 'Insurance expiry' },
  { value: 'revenue_license_expiry', label: 'Revenue license expiry' },
  { value: 'emission_test_expiry', label: 'Emission test expiry' },
  { value: 'System notice', label: 'System notice' },
  { value: 'Other message', label: 'Other message' },
];

const toBackendFilterParams = (filters: InboxFilterState): NotificationFilters => {
  const params: NotificationFilters = {};
  if (filters.status) params.status = filters.status;
  if (filters.type) params.type = filters.type;
  if (filters.priority) params.priority = filters.priority;
  return params;
};

/**
 * Maps a backend notification document into the frontend UI NotificationItem
 */
const mapBackendNotification = (doc: BackendNotification): NotificationItem => {
  let category: NotificationCategory = 'general';
  const typeLower = (doc.type || '').toLowerCase();
  if (
    typeLower.includes('service') ||
    typeLower.includes('reminder') ||
    typeLower.includes('quotation') ||
    typeLower.includes('invoice')
  ) {
    category = 'reminder';
  } else if (
    doc.source === 'system' ||
    typeLower.includes('system') ||
    typeLower.includes('notice') ||
    typeLower.includes('transfer') ||
    typeLower.includes('account_status') ||
    typeLower.includes('verification')
  ) {
    category = 'system';
  }

  let badgeType: NotificationBadgeType = 'reminder';
  let badgeText = 'Reminder';

  if (doc.priority === 'high') {
    badgeType = 'high-priority';
    badgeText = 'High priority';
  } else if (doc.source === 'service') {
    badgeType = 'verified';
    badgeText = 'Verified';
  } else if (doc.source === 'system') {
    badgeType = 'success';
    badgeText = 'Success';
  } else if (typeLower.includes('action') || typeLower.includes('urgent')) {
    badgeType = 'action-required';
    badgeText = 'Action required';
  }

  // Section: Today vs Earlier
  let section: 'today' | 'earlier' = 'earlier';
  if (doc.createdAt) {
    try {
      const d = new Date(doc.createdAt);
      const now = new Date();
      if (
        d.getDate() === now.getDate() &&
        d.getMonth() === now.getMonth() &&
        d.getFullYear() === now.getFullYear()
      ) {
        section = 'today';
      }
    } catch {
      section = 'earlier';
    }
  }

  // Format timestamp
  let formattedTime = 'Recently';
  if (doc.createdAt) {
    try {
      const d = new Date(doc.createdAt);
      if (!isNaN(d.getTime())) {
        const now = new Date();
        const isSameDay =
          d.getDate() === now.getDate() &&
          d.getMonth() === now.getMonth() &&
          d.getFullYear() === now.getFullYear();

        if (isSameDay) {
          formattedTime = d.toLocaleTimeString('en-US', {
            hour: 'numeric',
            minute: '2-digit',
            hour12: true,
          });
        } else {
          const yesterday = new Date();
          yesterday.setDate(now.getDate() - 1);
          const isYesterday =
            d.getDate() === yesterday.getDate() &&
            d.getMonth() === yesterday.getMonth() &&
            d.getFullYear() === yesterday.getFullYear();

          if (isYesterday) {
            formattedTime = 'Yesterday';
          } else {
            formattedTime = d.toLocaleDateString('en-US', {
              day: '2-digit',
              month: 'short',
            });
          }
        }
      }
    } catch {
      formattedTime = 'Recently';
    }
  }

  return {
    id: doc._id,
    title: doc.title,
    subtitle: doc.message,
    badgeText,
    badgeType,
    timestamp: formattedTime,
    section,
    isUnread: doc.status === 'unread',
    category,
  };
};

export const NotificationsPage: React.FC = () => {
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [drafts, setDrafts] = useState<NotificationDraft[]>([]);
  const [globalUnreadCount, setGlobalUnreadCount] = useState<number>(0);
  const [activeChip, setActiveChip] = useState<FilterChip>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Real backend filter panel state (Inbox only; Drafts tab stays separate)
  const [filtersOpen, setFiltersOpen] = useState<boolean>(false);
  const [appliedFilters, setAppliedFilters] = useState<InboxFilterState>(EMPTY_INBOX_FILTERS);
  const [pendingFilters, setPendingFilters] = useState<InboxFilterState>(EMPTY_INBOX_FILTERS);

  // Async API loading & error states
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isMarkingAllRead, setIsMarkingAllRead] = useState<boolean>(false);
  const [apiError, setApiError] = useState<string | null>(null);

  const activeFilterCount = useMemo(() => {
    let c = 0;
    if (appliedFilters.status) c += 1;
    if (appliedFilters.type) c += 1;
    if (appliedFilters.priority) c += 1;
    return c;
  }, [appliedFilters]);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage((prev) => (prev === msg ? null : prev));
    }, 4500);
  };

  /**
   * Fetch live notifications from real backend API with optional structural filters
   */
  const loadNotifications = useCallback(
    async (overrideFilters?: InboxFilterState) => {
      const targetFilters = overrideFilters ?? appliedFilters;
      try {
        setIsLoading(true);
        setApiError(null);
        const [inboxResult, backendDrafts] = await Promise.all([
          getNotificationsWithMeta(toBackendFilterParams(targetFilters)),
          getNotificationDrafts().catch(() => [] as NotificationDraft[]),
        ]);
        const mapped = inboxResult.notifications.map(mapBackendNotification);
        setNotifications(mapped);
        setDrafts(backendDrafts);
        setGlobalUnreadCount(inboxResult.unreadCount);
        // Always sync Navbar with GLOBAL backend unread count (never filtered subset count)
        notifyUnreadCountUpdated(inboxResult.unreadCount);
      } catch (err: unknown) {
        const msg =
          err instanceof Error
            ? err.message
            : 'Failed to retrieve notifications. Please check your connection.';
        setApiError(msg);
      } finally {
        setIsLoading(false);
      }
    },
    [appliedFilters]
  );

  useEffect(() => {
    let isMounted = true;

    const initData = async () => {
      try {
        setIsLoading(true);
        setApiError(null);
        const [inboxResult, backendDrafts] = await Promise.all([
          getNotificationsWithMeta(),
          getNotificationDrafts().catch(() => [] as NotificationDraft[]),
        ]);
        if (isMounted) {
          const mapped = inboxResult.notifications.map(mapBackendNotification);
          setNotifications(mapped);
          setDrafts(backendDrafts);
          setGlobalUnreadCount(inboxResult.unreadCount);
          notifyUnreadCountUpdated(inboxResult.unreadCount);
          setIsLoading(false);
        }
      } catch (err: unknown) {
        if (isMounted) {
          const msg =
            err instanceof Error
              ? err.message
              : 'Failed to retrieve notifications. Please check your connection.';
          setApiError(msg);
          setIsLoading(false);
        }
      }
    };

    initData();

    return () => {
      isMounted = false;
    };
  }, []);

  const handleApplyFilters = async (e: React.FormEvent) => {
    e.preventDefault();
    const nextFilters: InboxFilterState = { ...pendingFilters };
    setAppliedFilters(nextFilters);
    if (activeChip === 'drafts') {
      setActiveChip('all');
    }
    setFiltersOpen(false);
    await loadNotifications(nextFilters);
  };

  const handleClearFilters = async () => {
    setPendingFilters(EMPTY_INBOX_FILTERS);
    setAppliedFilters(EMPTY_INBOX_FILTERS);
    setFiltersOpen(false);
    await loadNotifications(EMPTY_INBOX_FILTERS);
  };

  // Dynamic counts
  const allCount = notifications.length;
  const unreadCount = useMemo(
    () => notifications.filter((n) => n.isUnread).length,
    [notifications]
  );
  const remindersCount = useMemo(
    () => notifications.filter((n) => n.category === 'reminder').length,
    [notifications]
  );
  const systemCount = useMemo(
    () => notifications.filter((n) => n.category === 'system').length,
    [notifications]
  );

  // Toggle read/unread state
  const handleToggleRead = async (id: string) => {
    const item = notifications.find((n) => n.id === id);
    if (!item) return;

    const willBeRead = item.isUnread;
    try {
      if (willBeRead) {
        await markNotificationRead(id);
        showToast(`Marked "${item.title}" as read.`);
      } else {
        await markNotificationUnread(id);
        showToast(`Marked "${item.title}" as unread.`);
      }
      const nextList = notifications.map((n) =>
        n.id === id ? { ...n, isUnread: !willBeRead } : n
      );
      setNotifications(nextList);
      const nextGlobalUnread = Math.max(0, globalUnreadCount + (willBeRead ? -1 : 1));
      setGlobalUnreadCount(nextGlobalUnread);
      notifyUnreadCountUpdated(nextGlobalUnread);
    } catch (err: unknown) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Failed to update notification state.';
      showToast(msg);
    }
  };

  // Mark all unread notifications as read via backend API
  const handleMarkAllRead = async () => {
    if (globalUnreadCount === 0 || isMarkingAllRead) return;

    try {
      setIsMarkingAllRead(true);
      const res = await markAllNotificationsRead();
      setNotifications((prev) => prev.map((n) => ({ ...n, isUnread: false })));
      setGlobalUnreadCount(0);
      notifyUnreadCountUpdated(0);
      showToast(res.message || 'All notifications marked as read.');
    } catch (err: unknown) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Failed to mark all notifications as read.';
      showToast(msg);
    } finally {
      setIsMarkingAllRead(false);
    }
  };

  // Dismiss notification
  const handleDismiss = async (id: string, title: string) => {
    const dismissedItem = notifications.find((item) => item.id === id);
    try {
      await dismissNotification(id);
      const nextList = notifications.filter((item) => item.id !== id);
      setNotifications(nextList);
      if (dismissedItem?.isUnread) {
        const nextGlobalUnread = Math.max(0, globalUnreadCount - 1);
        setGlobalUnreadCount(nextGlobalUnread);
        notifyUnreadCountUpdated(nextGlobalUnread);
      }
      showToast(`Dismissed notification "${title}".`);
    } catch (err: unknown) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Failed to dismiss notification.';
      showToast(msg);
    }
  };

  // Delete saved draft
  const handleDeleteDraft = async (draftId: string, title: string) => {
    try {
      await deleteNotificationDraft(draftId);
      setDrafts((prev) => prev.filter((d) => d._id !== draftId));
      showToast(`Deleted draft "${title || 'Untitled draft'}".`);
    } catch (err: unknown) {
      const msg =
        err instanceof Error ? err.message : 'Failed to delete notification draft.';
      showToast(msg);
    }
  };

  const filteredDrafts = useMemo(() => {
    if (!searchQuery.trim()) return drafts;
    const q = searchQuery.toLowerCase().trim();
    return drafts.filter(
      (d) =>
        (d.title || '').toLowerCase().includes(q) ||
        (d.message || '').toLowerCase().includes(q) ||
        (d.type || '').toLowerCase().includes(q)
    );
  }, [drafts, searchQuery]);

  // Filtered notifications by search query and active chip
  const filteredNotifications = useMemo(() => {
    return notifications.filter((item) => {
      // Chip filter
      if (activeChip === 'unread' && !item.isUnread) return false;
      if (activeChip === 'reminders' && item.category !== 'reminder') return false;
      if (activeChip === 'system' && item.category !== 'system') return false;

      // Search filter
      if (searchQuery.trim()) {
        const query = searchQuery.toLowerCase().trim();
        const matchesTitle = item.title.toLowerCase().includes(query);
        const matchesSub = item.subtitle.toLowerCase().includes(query);
        const matchesBadge = item.badgeText.toLowerCase().includes(query);
        return matchesTitle || matchesSub || matchesBadge;
      }

      return true;
    });
  }, [notifications, activeChip, searchQuery]);

  // Group into Today and Earlier
  const todayList = useMemo(
    () => filteredNotifications.filter((n) => n.section === 'today'),
    [filteredNotifications]
  );

  const earlierList = useMemo(
    () => filteredNotifications.filter((n) => n.section === 'earlier'),
    [filteredNotifications]
  );

  const todayNewCount = useMemo(
    () => todayList.filter((n) => n.isUnread).length,
    [todayList]
  );

  return (
    <div className="autocare-notifications-page">
      <Navbar />

      <main className="autocare-notifications-main">
        <div className="autocare-notifications-container">
          {/* Back Navigation */}
          <div style={{ marginBottom: '14px' }}>
            <Link
              to="/"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '8px',
                background: 'transparent',
                border: 'none',
                color: '#0056A2',
                fontSize: '13.5px',
                fontWeight: 700,
                cursor: 'pointer',
                textDecoration: 'none',
                padding: '6px 12px',
                borderRadius: '8px',
                transition: 'all 0.2s ease',
              }}
            >
              <ArrowLeft size={16} />
              <span>Back to Home</span>
            </Link>
          </div>

          {/* Header Row */}
          <div className="autocare-notif-header-row">
            <div className="autocare-notif-title-group">
              <h1 className="autocare-notif-title">Notifications</h1>
              <p className="autocare-notif-subtitle">
                Stay ahead of maintenance, verification and access activity.
              </p>
            </div>

            <div className="autocare-notif-actions">
              <button
                type="button"
                className="autocare-btn-notif-settings"
                onClick={handleMarkAllRead}
                disabled={isLoading || isMarkingAllRead || globalUnreadCount === 0}
                style={{
                  opacity: isLoading || isMarkingAllRead || globalUnreadCount === 0 ? 0.55 : 1,
                  cursor: isLoading || isMarkingAllRead || globalUnreadCount === 0 ? 'not-allowed' : 'pointer',
                }}
              >
                {isMarkingAllRead ? 'Marking read...' : 'Mark All Read'}
              </button>
              <Link
                to="/notifications/settings"
                className="autocare-btn-notif-settings"
                style={{ textDecoration: 'none' }}
              >
                Notification settings
              </Link>
              <Link
                to="/notifications/create"
                className="autocare-btn-schedule-notif"
                style={{ textDecoration: 'none' }}
              >
                Schedule notification
              </Link>
            </div>
          </div>

          {/* Search Field & Filters Button */}
          <div className="autocare-notif-search-section">
            <label htmlFor="notif-search-input" className="autocare-notif-search-label">
              SEARCH
            </label>
            <div className="autocare-notif-search-bar-row">
              <input
                id="notif-search-input"
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search notifications"
                className="autocare-notif-search-input"
                aria-label="Search notifications"
              />
              <button
                type="button"
                className={`autocare-notif-filters-btn ${filtersOpen || activeFilterCount > 0 ? 'is-active' : ''}`}
                aria-expanded={filtersOpen}
                aria-controls="owner-notif-filter-panel"
                onClick={() => {
                  setPendingFilters(appliedFilters);
                  setFiltersOpen((prev) => !prev);
                }}
              >
                {activeFilterCount > 0 ? `Filters (${activeFilterCount})` : 'Filters'}
              </button>
            </div>

            {filtersOpen && (
              <form
                id="owner-notif-filter-panel"
                onSubmit={handleApplyFilters}
                style={{
                  marginTop: '12px',
                  padding: '16px',
                  background: '#ffffff',
                  border: '1px solid #cbd5e1',
                  borderRadius: '12px',
                  boxShadow: '0 4px 12px rgba(15, 23, 42, 0.06)',
                }}
              >
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                    gap: '12px',
                    marginBottom: '14px',
                  }}
                >
                  <div>
                    <label
                      htmlFor="notif-filter-status"
                      style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#475569', marginBottom: '6px' }}
                    >
                      Read Status
                    </label>
                    <select
                      id="notif-filter-status"
                      value={pendingFilters.status}
                      onChange={(e) =>
                        setPendingFilters((prev) => ({
                          ...prev,
                          status: e.target.value as InboxFilterState['status'],
                        }))
                      }
                      style={{
                        width: '100%',
                        padding: '8px 10px',
                        borderRadius: '8px',
                        border: '1px solid #cbd5e1',
                        fontSize: '13.5px',
                        color: '#0f172a',
                        background: '#ffffff',
                      }}
                    >
                      <option value="">All</option>
                      <option value="unread">Unread</option>
                      <option value="read">Read</option>
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="notif-filter-type"
                      style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#475569', marginBottom: '6px' }}
                    >
                      Notification Type
                    </label>
                    <select
                      id="notif-filter-type"
                      value={pendingFilters.type}
                      onChange={(e) =>
                        setPendingFilters((prev) => ({ ...prev, type: e.target.value }))
                      }
                      style={{
                        width: '100%',
                        padding: '8px 10px',
                        borderRadius: '8px',
                        border: '1px solid #cbd5e1',
                        fontSize: '13.5px',
                        color: '#0f172a',
                        background: '#ffffff',
                      }}
                    >
                      {NOTIFICATION_TYPE_OPTIONS.map((opt) => (
                        <option key={opt.value || 'all'} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="notif-filter-priority"
                      style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#475569', marginBottom: '6px' }}
                    >
                      Priority
                    </label>
                    <select
                      id="notif-filter-priority"
                      value={pendingFilters.priority}
                      onChange={(e) =>
                        setPendingFilters((prev) => ({
                          ...prev,
                          priority: e.target.value as InboxFilterState['priority'],
                        }))
                      }
                      style={{
                        width: '100%',
                        padding: '8px 10px',
                        borderRadius: '8px',
                        border: '1px solid #cbd5e1',
                        fontSize: '13.5px',
                        color: '#0f172a',
                        background: '#ffffff',
                      }}
                    >
                      <option value="">All priorities</option>
                      <option value="high">High</option>
                      <option value="medium">Medium</option>
                      <option value="low">Low</option>
                    </select>
                  </div>
                </div>

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="autocare-btn-notif-settings"
                    onClick={handleClearFilters}
                  >
                    Clear / Reset
                  </button>
                  <button
                    type="button"
                    className="autocare-btn-notif-settings"
                    onClick={() => setFiltersOpen(false)}
                  >
                    Close
                  </button>
                  <button
                    type="submit"
                    className="autocare-btn-schedule-notif"
                    disabled={isLoading}
                  >
                    Apply
                  </button>
                </div>
              </form>
            )}

            {activeFilterCount > 0 && activeChip !== 'drafts' && (
              <div
                style={{
                  marginTop: '10px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '10px',
                  fontSize: '12.5px',
                  color: '#334155',
                }}
              >
                <span>
                  Showing <strong>{filteredNotifications.length}</strong> filtered inbox{' '}
                  {filteredNotifications.length === 1 ? 'notification' : 'notifications'} (Global unread: {globalUnreadCount})
                </span>
                <button
                  type="button"
                  onClick={handleClearFilters}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: '#0056A2',
                    fontWeight: 700,
                    cursor: 'pointer',
                    fontSize: '12.5px',
                    padding: 0,
                  }}
                >
                  Clear filters
                </button>
              </div>
            )}
          </div>

          {/* Filter Chips / Tabs Row */}
          <div className="autocare-notif-chips-row" role="tablist" aria-label="Notification Categories">
            <button
              type="button"
              role="tab"
              aria-selected={activeChip === 'all'}
              className={`autocare-notif-chip ${activeChip === 'all' ? 'is-active' : ''}`}
              onClick={() => setActiveChip('all')}
            >
              All {allCount}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeChip === 'unread'}
              className={`autocare-notif-chip ${activeChip === 'unread' ? 'is-active' : ''}`}
              onClick={() => setActiveChip('unread')}
            >
              Unread {unreadCount}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeChip === 'reminders'}
              className={`autocare-notif-chip ${activeChip === 'reminders' ? 'is-active' : ''}`}
              onClick={() => setActiveChip('reminders')}
            >
              Reminders {remindersCount}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeChip === 'system'}
              className={`autocare-notif-chip ${activeChip === 'system' ? 'is-active' : ''}`}
              onClick={() => setActiveChip('system')}
            >
              System {systemCount}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeChip === 'drafts'}
              className={`autocare-notif-chip ${activeChip === 'drafts' ? 'is-active' : ''}`}
              onClick={() => setActiveChip('drafts')}
            >
              Drafts {drafts.length}
            </button>
          </div>

          {/* API Error State */}
          {apiError && (
            <div
              style={{
                background: '#fef2f2',
                border: '1px solid #fecaca',
                borderRadius: '12px',
                padding: '16px 20px',
                marginBottom: '24px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '12px',
                color: '#991b1b',
                fontSize: '14px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <AlertTriangle size={18} color="#dc2626" />
                <span>{apiError}</span>
              </div>
              <button
                type="button"
                onClick={() => loadNotifications()}
                style={{
                  background: '#dc2626',
                  color: '#ffffff',
                  border: 'none',
                  borderRadius: '6px',
                  padding: '6px 14px',
                  fontWeight: 600,
                  fontSize: '13px',
                  cursor: 'pointer',
                }}
              >
                Retry
              </button>
            </div>
          )}

          {/* Loading State */}
          {isLoading ? (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '12px',
                padding: '64px 20px',
                color: '#0056A2',
                fontWeight: 600,
                fontSize: '14px',
              }}
            >
              <RefreshCw size={20} className="autocare-spin" />
              <span>Loading notifications...</span>
            </div>
          ) : activeChip === 'drafts' ? (
            filteredDrafts.length === 0 ? (
              <div className="autocare-notif-empty">
                <p style={{ fontWeight: 700, margin: '0 0 6px 0', color: '#0f172a', fontSize: '16px' }}>
                  No saved drafts
                </p>
                <p style={{ margin: '0 0 14px 0', fontSize: '13.5px' }}>
                  {searchQuery
                    ? 'No drafts matched your search query.'
                    : 'Drafts you save while creating a notification will appear here.'}
                </p>
                <Link
                  to="/notifications/create"
                  className="autocare-btn-schedule-notif"
                  style={{ textDecoration: 'none', display: 'inline-block' }}
                >
                  Create notification
                </Link>
              </div>
            ) : (
              <section className="autocare-notif-card" aria-label="Saved Drafts">
                <div className="autocare-notif-card-header">
                  <h2 className="autocare-notif-card-title">Saved Drafts</h2>
                  <p className="autocare-notif-card-count">
                    {filteredDrafts.length} {filteredDrafts.length === 1 ? 'draft' : 'drafts'} (not sent)
                  </p>
                </div>

                <div className="autocare-notif-list">
                  {filteredDrafts.map((draft) => {
                    const updatedDate = new Date(draft.updatedAt || draft.createdAt).toLocaleDateString('en-GB', {
                      day: '2-digit',
                      month: 'short',
                      year: 'numeric',
                    });
                    return (
                      <div key={draft._id} className="autocare-notif-row">
                        <div className="autocare-notif-row-left">
                          <span className="autocare-notif-dot-spacer" aria-hidden="true" />
                          <div className="autocare-notif-content">
                            <h3 className="autocare-notif-item-title">
                              {draft.title || 'Untitled draft'}
                            </h3>
                            <p className="autocare-notif-item-sub">
                              {draft.message || 'No message body yet.'}
                            </p>
                          </div>
                        </div>

                        <div className="autocare-notif-row-right">
                          <span className="autocare-notif-badge is-reminder">Draft</span>
                          <span className="autocare-notif-timestamp">{updatedDate}</span>
                          <Link
                            to={`/notifications/create?draftId=${draft._id}`}
                            className="autocare-btn-notif-settings"
                            style={{ textDecoration: 'none', padding: '4px 10px', fontSize: '12px' }}
                          >
                            Edit
                          </Link>
                          <button
                            type="button"
                            onClick={() => handleDeleteDraft(draft._id, draft.title)}
                            title="Delete draft"
                            aria-label="Delete draft"
                            style={{
                              background: 'transparent',
                              border: 'none',
                              color: '#94a3b8',
                              cursor: 'pointer',
                              padding: '4px',
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              borderRadius: '4px',
                            }}
                          >
                            <X size={15} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )
          ) : filteredNotifications.length === 0 ? (
            /* Empty State */
            <div className="autocare-notif-empty">
              <p style={{ fontWeight: 700, margin: '0 0 6px 0', color: '#0f172a', fontSize: '16px' }}>
                No notifications found
              </p>
              <p style={{ margin: 0, fontSize: '13.5px' }}>
                {searchQuery || activeChip !== 'all'
                  ? 'Try adjusting your search query or selecting another filter category.'
                  : 'All caught up! You have no active notifications.'}
              </p>
            </div>
          ) : (
            <>
              {/* TODAY SECTION */}
              {todayList.length > 0 && (
                <section className="autocare-notif-card" aria-label="Today Notifications">
                  <div className="autocare-notif-card-header">
                    <h2 className="autocare-notif-card-title">Today</h2>
                    <p className="autocare-notif-card-count">
                      {todayNewCount} new {todayNewCount === 1 ? 'notification' : 'notifications'}
                    </p>
                  </div>

                  <div className="autocare-notif-list">
                    {todayList.map((item) => (
                      <div
                        key={item.id}
                        className={`autocare-notif-row ${item.isUnread ? 'is-unread' : ''}`}
                        onClick={() => handleToggleRead(item.id)}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            handleToggleRead(item.id);
                          }
                        }}
                        title={item.isUnread ? 'Click to mark as read' : 'Click to mark as unread'}
                        aria-pressed={item.isUnread}
                      >
                        <div className="autocare-notif-row-left">
                          {item.isUnread ? (
                            <span className="autocare-notif-dot" aria-label="Unread notification" />
                          ) : (
                            <span className="autocare-notif-dot-spacer" aria-hidden="true" />
                          )}
                          <div className="autocare-notif-content">
                            <h3 className="autocare-notif-item-title">{item.title}</h3>
                            <p className="autocare-notif-item-sub">{item.subtitle}</p>
                          </div>
                        </div>

                        <div className="autocare-notif-row-right">
                          <span className={`autocare-notif-badge is-${item.badgeType}`}>
                            {item.badgeText}
                          </span>
                          <span className="autocare-notif-timestamp">{item.timestamp}</span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDismiss(item.id, item.title);
                            }}
                            title="Dismiss notification"
                            aria-label="Dismiss notification"
                            style={{
                              background: 'transparent',
                              border: 'none',
                              color: '#94a3b8',
                              cursor: 'pointer',
                              padding: '4px',
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              borderRadius: '4px',
                            }}
                          >
                            <X size={15} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* EARLIER SECTION */}
              {earlierList.length > 0 && (
                <section className="autocare-notif-card" aria-label="Earlier Notifications">
                  <div className="autocare-notif-card-header">
                    <h2 className="autocare-notif-card-title">Earlier</h2>
                  </div>

                  <div className="autocare-notif-list">
                    {earlierList.map((item) => (
                      <div
                        key={item.id}
                        className={`autocare-notif-row ${item.isUnread ? 'is-unread' : ''}`}
                        onClick={() => handleToggleRead(item.id)}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            handleToggleRead(item.id);
                          }
                        }}
                        title={item.isUnread ? 'Click to mark as read' : 'Click to mark as unread'}
                        aria-pressed={item.isUnread}
                      >
                        <div className="autocare-notif-row-left">
                          {item.isUnread ? (
                            <span className="autocare-notif-dot" aria-label="Unread notification" />
                          ) : (
                            <span className="autocare-notif-dot-spacer" aria-hidden="true" />
                          )}
                          <div className="autocare-notif-content">
                            <h3 className="autocare-notif-item-title">{item.title}</h3>
                            <p className="autocare-notif-item-sub">{item.subtitle}</p>
                          </div>
                        </div>

                        <div className="autocare-notif-row-right">
                          <span className={`autocare-notif-badge is-${item.badgeType}`}>
                            {item.badgeText}
                          </span>
                          <span className="autocare-notif-timestamp">{item.timestamp}</span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDismiss(item.id, item.title);
                            }}
                            title="Dismiss notification"
                            aria-label="Dismiss notification"
                            style={{
                              background: 'transparent',
                              border: 'none',
                              color: '#94a3b8',
                              cursor: 'pointer',
                              padding: '4px',
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              borderRadius: '4px',
                            }}
                          >
                            <X size={15} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </>
          )}
        </div>
      </main>

      {/* Floating Toast Notification */}
      {toastMessage && (
        <div className="autocare-notif-toast" role="status">
          <Clock size={18} className="autocare-notif-toast-icon" />
          <span>{toastMessage}</span>
          <button
            type="button"
            className="autocare-notif-toast-close"
            onClick={() => setToastMessage(null)}
            aria-label="Dismiss toast"
          >
            <X size={16} />
          </button>
        </div>
      )}

      <Footer />
    </div>
  );
};

export default NotificationsPage;
