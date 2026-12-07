import React, { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowLeft,
  Bell,
  CheckCheck,
  CheckCircle2,
  Circle,
  AlertTriangle,
  ShieldCheck,
  Info,
  RefreshCw,
  X,
  Loader2,
  AlertCircle,
} from 'lucide-react';
import Navbar from '../../components/layout/Navbar';
import Footer from '../../components/layout/Footer';
import {
  getNotificationsWithMeta,
  markNotificationRead,
  markNotificationUnread,
  markAllNotificationsRead,
  dismissNotification,
  notifyUnreadCountUpdated,
  type BackendNotification,
} from '../../services/notificationService';
import '../../styles/admin.css';

type AdminNotificationFilter = 'all' | 'unread';

const formatNotificationTime = (createdAt?: string): string => {
  if (!createdAt) return 'Recently';
  try {
    const date = new Date(createdAt);
    if (Number.isNaN(date.getTime())) return 'Recently';
    const diffMs = Date.now() - date.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMins / 60);
    const diffDays = Math.floor(diffHours / 24);

    if (diffMins < 1) return 'Just now';
    if (diffMins < 60) return `${diffMins} min${diffMins === 1 ? '' : 's'} ago`;
    if (diffHours < 24) return `${diffHours} hour${diffHours === 1 ? '' : 's'} ago`;
    if (diffDays === 1) return 'Yesterday';
    if (diffDays < 7) return `${diffDays} days ago`;
    return date.toLocaleDateString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return 'Recently';
  }
};

const getPriorityBadgeStyle = (
  priority: BackendNotification['priority']
): React.CSSProperties => {
  if (priority === 'high') {
    return {
      background: '#fff1f2',
      border: '1px solid #fecdd3',
      color: '#be123c',
    };
  }
  if (priority === 'low') {
    return {
      background: '#f1f5f9',
      border: '1px solid #cbd5e1',
      color: '#475569',
    };
  }
  return {
    background: '#fffbeb',
    border: '1px solid #fde68a',
    color: '#92400e',
  };
};

const getNotificationIcon = (notification: BackendNotification) => {
  const typeLower = (notification.type || '').toLowerCase();
  if (notification.priority === 'high' || typeLower.includes('alert') || typeLower.includes('warning')) {
    return <AlertTriangle size={18} color="#be123c" />;
  }
  if (typeLower.includes('verification') || typeLower.includes('system') || typeLower.includes('admin')) {
    return <ShieldCheck size={18} color="#0056A2" />;
  }
  if (typeLower.includes('notice')) {
    return <Info size={18} color="#0369a1" />;
  }
  return <Bell size={18} color="#0056A2" />;
};

const formatTypeLabel = (type?: string): string => {
  if (!type) return 'System Notice';
  return type
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (char) => char.toUpperCase());
};

const extractErrorMessage = (err: unknown, fallback: string): string => {
  if (err && typeof err === 'object') {
    const maybeAxios = err as { response?: { data?: { message?: string } }; message?: string };
    if (maybeAxios.response?.data?.message) {
      return maybeAxios.response.data.message;
    }
    if (maybeAxios.message) {
      return maybeAxios.message;
    }
  }
  return fallback;
};

export const AdminNotificationsPage: React.FC = () => {
  const [notifications, setNotifications] = useState<BackendNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState<number>(0);
  const [activeTab, setActiveTab] = useState<AdminNotificationFilter>('all');
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [isMarkingAll, setIsMarkingAll] = useState<boolean>(false);
  const [busyIds, setBusyIds] = useState<Record<string, boolean>>({});
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const loadNotifications = useCallback(async () => {
    try {
      setIsRefreshing(true);
      setErrorMessage(null);

      const result = await getNotificationsWithMeta();
      setNotifications(result.notifications);
      setUnreadCount(result.unreadCount);
      notifyUnreadCountUpdated(result.unreadCount);
    } catch (err: unknown) {
      setErrorMessage(
        extractErrorMessage(err, 'Unable to load admin notifications. Please try again.')
      );
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    let isMounted = true;

    getNotificationsWithMeta()
      .then((result) => {
        if (!isMounted) return;
        setNotifications(result.notifications);
        setUnreadCount(result.unreadCount);
        setErrorMessage(null);
        notifyUnreadCountUpdated(result.unreadCount);
      })
      .catch((err: unknown) => {
        if (!isMounted) return;
        setErrorMessage(
          extractErrorMessage(err, 'Unable to load admin notifications. Please try again.')
        );
      })
      .finally(() => {
        if (isMounted) {
          setIsLoading(false);
        }
      });

    return () => {
      isMounted = false;
    };
  }, []);

  const handleMarkAllRead = async () => {
    if (unreadCount === 0 || isMarkingAll) return;

    setIsMarkingAll(true);
    setErrorMessage(null);
    setStatusMessage(null);

    try {
      const response = await markAllNotificationsRead();
      const nextUnreadCount =
        typeof response.data?.unreadCount === 'number' ? response.data.unreadCount : 0;

      setNotifications((prev) =>
        prev.map((item) =>
          item.status === 'unread'
            ? { ...item, status: 'read', readAt: new Date().toISOString() }
            : item
        )
      );
      setUnreadCount(nextUnreadCount);
      notifyUnreadCountUpdated(nextUnreadCount);
      setStatusMessage(response.message || 'All notifications marked as read.');
    } catch (err: unknown) {
      setErrorMessage(
        extractErrorMessage(err, 'Failed to mark all notifications as read.')
      );
    } finally {
      setIsMarkingAll(false);
    }
  };

  const handleToggleRead = async (item: BackendNotification) => {
    if (busyIds[item._id]) return;

    setBusyIds((prev) => ({ ...prev, [item._id]: true }));
    setErrorMessage(null);
    setStatusMessage(null);

    try {
      const updated =
        item.status === 'unread'
          ? await markNotificationRead(item._id)
          : await markNotificationUnread(item._id);

      setNotifications((prev) =>
        prev.map((n) => (n._id === item._id ? updated : n))
      );

      const delta = item.status === 'unread' ? -1 : 1;
      setUnreadCount((prev) => {
        const next = Math.max(0, prev + delta);
        notifyUnreadCountUpdated(next);
        return next;
      });
    } catch (err: unknown) {
      setErrorMessage(
        extractErrorMessage(err, 'Failed to update notification status.')
      );
    } finally {
      setBusyIds((prev) => {
        const next = { ...prev };
        delete next[item._id];
        return next;
      });
    }
  };

  const handleDismiss = async (item: BackendNotification) => {
    if (busyIds[item._id]) return;

    setBusyIds((prev) => ({ ...prev, [item._id]: true }));
    setErrorMessage(null);
    setStatusMessage(null);

    try {
      await dismissNotification(item._id);
      setNotifications((prev) => prev.filter((n) => n._id !== item._id));

      if (item.status === 'unread') {
        setUnreadCount((prev) => {
          const next = Math.max(0, prev - 1);
          notifyUnreadCountUpdated(next);
          return next;
        });
      }
    } catch (err: unknown) {
      setErrorMessage(
        extractErrorMessage(err, 'Failed to dismiss notification.')
      );
    } finally {
      setBusyIds((prev) => {
        const next = { ...prev };
        delete next[item._id];
        return next;
      });
    }
  };

  const visibleNotifications =
    activeTab === 'unread'
      ? notifications.filter((item) => item.status === 'unread')
      : notifications;

  return (
    <div className="autocare-admin-page">
      <Navbar />

      <main className="autocare-admin-main">
        <div className="autocare-admin-container">
          {/* Header & Meta */}
          <header className="autocare-admin-header">
            <div className="autocare-admin-top-meta">
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                <Link to="/admin/dashboard" className="autocare-admin-back-btn">
                  <ArrowLeft size={15} />
                  <span>Back to Dashboard</span>
                </Link>
                <span className="autocare-admin-badge">
                  <ShieldCheck size={14} />
                  <span>System Administration</span>
                </span>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={() => loadNotifications()}
                  disabled={isLoading || isRefreshing}
                  className="autocare-admin-btn autocare-admin-btn-secondary"
                  aria-label="Refresh notifications"
                >
                  <RefreshCw size={14} className={isRefreshing ? 'spin' : ''} />
                  <span>{isRefreshing ? 'Refreshing...' : 'Refresh'}</span>
                </button>

                <button
                  type="button"
                  onClick={handleMarkAllRead}
                  disabled={isLoading || isMarkingAll || unreadCount === 0}
                  className="autocare-admin-btn autocare-admin-btn-primary"
                >
                  {isMarkingAll ? (
                    <Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} />
                  ) : (
                    <CheckCheck size={15} />
                  )}
                  <span>{isMarkingAll ? 'Marking...' : 'Mark All Read'}</span>
                </button>
              </div>
            </div>

            <div>
              <h1 className="autocare-admin-title">Admin Notifications</h1>
              <p className="autocare-admin-subtitle">
                Review administrative alerts and platform notices assigned to your administrator account.
              </p>
            </div>
          </header>

          {/* Controls Bar: All / Unread Tabs */}
          <section className="autocare-admin-controls" aria-label="Notification filters">
            <div className="autocare-admin-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'all'}
                className={`autocare-admin-tab ${activeTab === 'all' ? 'is-active' : ''}`}
                onClick={() => setActiveTab('all')}
              >
                <span>All Notifications</span>
                <span className="autocare-admin-tab-count">{notifications.length}</span>
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'unread'}
                className={`autocare-admin-tab ${activeTab === 'unread' ? 'is-active' : ''}`}
                onClick={() => setActiveTab('unread')}
              >
                <span>Unread</span>
                <span className="autocare-admin-tab-count">{unreadCount}</span>
              </button>
            </div>

            <div style={{ fontSize: '13px', color: '#64748b', fontWeight: 600 }}>
              {unreadCount > 0
                ? `${unreadCount} unread notification${unreadCount === 1 ? '' : 's'}`
                : 'All notifications read'}
            </div>
          </section>

          {/* Feedback Banners */}
          {errorMessage && (
            <div
              role="alert"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '12px',
                padding: '14px 18px',
                marginBottom: '20px',
                borderRadius: '12px',
                background: '#fff1f2',
                border: '1px solid #fecdd3',
                color: '#9f1239',
                fontSize: '14px',
                fontWeight: 500,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <AlertCircle size={18} />
                <span>{errorMessage}</span>
              </div>
              <button
                type="button"
                onClick={() => loadNotifications()}
                className="autocare-admin-btn autocare-admin-btn-secondary"
              >
                Retry
              </button>
            </div>
          )}

          {statusMessage && !errorMessage && (
            <div
              role="status"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '12px',
                padding: '12px 18px',
                marginBottom: '20px',
                borderRadius: '12px',
                background: '#ecfdf5',
                border: '1px solid #a7f3d0',
                color: '#065f46',
                fontSize: '13.5px',
                fontWeight: 600,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <CheckCircle2 size={16} />
                <span>{statusMessage}</span>
              </div>
              <button
                type="button"
                onClick={() => setStatusMessage(null)}
                aria-label="Dismiss status message"
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: '#065f46',
                  cursor: 'pointer',
                  padding: '2px',
                  display: 'flex',
                }}
              >
                <X size={15} />
              </button>
            </div>
          )}

          {/* Notifications List Container */}
          <section className="autocare-admin-table-card" aria-label="Admin notifications list">
            {isLoading ? (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: '64px 24px',
                  gap: '12px',
                  color: '#64748b',
                }}
              >
                <Loader2
                  size={32}
                  color="#0056A2"
                  style={{ animation: 'spin 1s linear infinite' }}
                />
                <span style={{ fontSize: '14px', fontWeight: 600 }}>
                  Loading admin notifications...
                </span>
              </div>
            ) : visibleNotifications.length === 0 ? (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: '64px 24px',
                  textAlign: 'center',
                  gap: '10px',
                }}
              >
                <div
                  style={{
                    width: '52px',
                    height: '52px',
                    borderRadius: '50%',
                    background: '#eff6ff',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: '#0056A2',
                    marginBottom: '4px',
                  }}
                >
                  <Bell size={24} />
                </div>
                <h2 style={{ margin: 0, fontSize: '17px', fontWeight: 700, color: '#0f172a' }}>
                  {activeTab === 'unread'
                    ? 'No unread notifications'
                    : 'No notifications yet'}
                </h2>
                <p style={{ margin: 0, fontSize: '14px', color: '#64748b', maxWidth: '420px' }}>
                  {activeTab === 'unread'
                    ? 'All administrative alerts assigned to your account have been read.'
                    : 'Administrative alerts and system notices sent to your account will appear here.'}
                </p>
                {activeTab === 'unread' && notifications.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setActiveTab('all')}
                    className="autocare-admin-btn autocare-admin-btn-secondary"
                    style={{ marginTop: '8px' }}
                  >
                    View all notifications
                  </button>
                )}
              </div>
            ) : (
              <div>
                {visibleNotifications.map((item, idx) => {
                  const isUnread = item.status === 'unread';
                  const isBusy = Boolean(busyIds[item._id]);

                  return (
                    <article
                      key={item._id}
                      style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        justifyContent: 'space-between',
                        gap: '16px',
                        padding: '18px 22px',
                        backgroundColor: isUnread ? '#f8fbff' : '#ffffff',
                        borderLeft: isUnread ? '4px solid #0056A2' : '4px solid transparent',
                        borderBottom:
                          idx < visibleNotifications.length - 1 ? '1px solid #e2e8f0' : 'none',
                        transition: 'background-color 0.15s ease',
                        flexWrap: 'wrap',
                      }}
                    >
                      <div style={{ display: 'flex', gap: '14px', flex: '1 1 320px', minWidth: 0 }}>
                        <div
                          style={{
                            width: '38px',
                            height: '38px',
                            borderRadius: '10px',
                            background: isUnread ? '#dbeafe' : '#f1f5f9',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            flexShrink: 0,
                            marginTop: '2px',
                          }}
                        >
                          {getNotificationIcon(item)}
                        </div>

                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: '8px',
                              flexWrap: 'wrap',
                              marginBottom: '6px',
                            }}
                          >
                            <h3
                              style={{
                                margin: 0,
                                fontSize: '15px',
                                fontWeight: isUnread ? 700 : 600,
                                color: '#0f172a',
                              }}
                            >
                              {item.title}
                            </h3>

                            {isUnread && (
                              <span
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  padding: '2px 8px',
                                  borderRadius: '9999px',
                                  fontSize: '11px',
                                  fontWeight: 700,
                                  background: '#dbeafe',
                                  color: '#1d4ed8',
                                }}
                              >
                                Unread
                              </span>
                            )}

                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                padding: '2px 8px',
                                borderRadius: '9999px',
                                fontSize: '11px',
                                fontWeight: 700,
                                textTransform: 'capitalize',
                                ...getPriorityBadgeStyle(item.priority),
                              }}
                            >
                              {item.priority}
                            </span>
                          </div>

                          <p
                            style={{
                              margin: '0 0 8px 0',
                              fontSize: '13.5px',
                              color: '#334155',
                              lineHeight: 1.55,
                            }}
                          >
                            {item.message}
                          </p>

                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: '12px',
                              flexWrap: 'wrap',
                              fontSize: '12px',
                              color: '#64748b',
                            }}
                          >
                            <span>{formatTypeLabel(item.type)}</span>
                            <span>&bull;</span>
                            <span>{formatNotificationTime(item.createdAt)}</span>
                          </div>
                        </div>
                      </div>

                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '8px',
                          flexShrink: 0,
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => handleToggleRead(item)}
                          disabled={isBusy}
                          className="autocare-admin-btn autocare-admin-btn-secondary"
                          title={isUnread ? 'Mark as read' : 'Mark as unread'}
                        >
                          {isUnread ? <CheckCircle2 size={14} /> : <Circle size={14} />}
                          <span>{isUnread ? 'Mark Read' : 'Mark Unread'}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => handleDismiss(item)}
                          disabled={isBusy}
                          className="autocare-admin-btn autocare-admin-btn-secondary"
                          aria-label={`Dismiss notification: ${item.title}`}
                          title="Dismiss notification"
                        >
                          <X size={14} />
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </main>

      <Footer />
    </div>
  );
};

export default AdminNotificationsPage;
