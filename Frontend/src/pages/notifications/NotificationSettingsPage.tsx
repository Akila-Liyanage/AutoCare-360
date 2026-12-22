import React, { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Bell, Mail, CheckCircle2, AlertTriangle, RefreshCw, ShieldCheck } from 'lucide-react';
import Navbar from '../../components/layout/Navbar';
import Footer from '../../components/layout/Footer';
import {
  getNotificationSettings,
  updateNotificationSettings,
  type OwnerNotificationSettings,
} from '../../services/notificationService';
import '../../styles/notifications.css';

const DEFAULT_SETTINGS: OwnerNotificationSettings = {
  inAppNotifications: true,
  serviceReminders: true,
  documentExpiryAlerts: true,
  emailNotifications: true,
  serviceEmails: true,
  documentExpiryEmails: true,
  quotationEmails: true,
  transferEmails: true,
};

interface SettingToggleConfig {
  key: keyof OwnerNotificationSettings;
  title: string;
  description: string;
}

const IN_APP_SETTING_TOGGLES: SettingToggleConfig[] = [
  {
    key: 'inAppNotifications',
    title: 'In-app notifications',
    description:
      'Master switch for optional in-app reminders and vehicle activity alerts inside AutoCare 360.',
  },
  {
    key: 'serviceReminders',
    title: 'Service, quotation & invoice notifications',
    description:
      'Receive in-app notifications when a verified garage logs a service record, sends a quotation, or issues an invoice.',
  },
  {
    key: 'documentExpiryAlerts',
    title: 'Document & regulatory expiry alerts',
    description:
      'Receive automated in-app alerts when your Insurance, Revenue License, or Emission Test is nearing expiry.',
  },
];

const EMAIL_SETTING_TOGGLES: SettingToggleConfig[] = [
  {
    key: 'emailNotifications',
    title: 'Email notifications',
    description:
      'Master switch for optional AutoCare 360 email notifications sent to your registered email address.',
  },
  {
    key: 'serviceEmails',
    title: 'Service & invoice emails',
    description:
      'Receive email summaries when verified service records or invoices are issued for your vehicles.',
  },
  {
    key: 'quotationEmails',
    title: 'Quotation emails',
    description:
      'Receive email alerts for new service quotations and quotation approval updates.',
  },
  {
    key: 'transferEmails',
    title: 'Ownership transfer emails',
    description:
      'Receive email notifications for incoming ownership transfer requests and transfer status updates.',
  },
  {
    key: 'documentExpiryEmails',
    title: 'Document expiry reminder emails',
    description:
      'Receive deduplicated email reminders when Insurance, Revenue License, or Emission Test dates approach expiry.',
  },
];

export const NotificationSettingsPage: React.FC = () => {
  const [settings, setSettings] = useState<OwnerNotificationSettings>(DEFAULT_SETTINGS);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const loadSettings = useCallback(async () => {
    try {
      setIsLoading(true);
      setErrorMessage(null);
      const fetched = await getNotificationSettings();
      setSettings(fetched);
    } catch (err: unknown) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Failed to load notification settings. Please try again.';
      setErrorMessage(msg);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    let isMounted = true;

    const init = async () => {
      try {
        setIsLoading(true);
        setErrorMessage(null);
        const fetched = await getNotificationSettings();
        if (isMounted) {
          setSettings(fetched);
          setIsLoading(false);
        }
      } catch (err: unknown) {
        if (isMounted) {
          const msg =
            err instanceof Error
              ? err.message
              : 'Failed to load notification settings. Please try again.';
          setErrorMessage(msg);
          setIsLoading(false);
        }
      }
    };

    init();
    return () => {
      isMounted = false;
    };
  }, []);

  const handleToggle = (key: keyof OwnerNotificationSettings) => {
    setSuccessMessage(null);
    setErrorMessage(null);
    setSettings((prev) => ({
      ...prev,
      [key]: !prev[key],
    }));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSaving || isLoading) return;

    try {
      setIsSaving(true);
      setErrorMessage(null);
      setSuccessMessage(null);

      const saved = await updateNotificationSettings({
        inAppNotifications: settings.inAppNotifications,
        serviceReminders: settings.serviceReminders,
        documentExpiryAlerts: settings.documentExpiryAlerts,
        emailNotifications: settings.emailNotifications,
        serviceEmails: settings.serviceEmails,
        documentExpiryEmails: settings.documentExpiryEmails,
        quotationEmails: settings.quotationEmails,
        transferEmails: settings.transferEmails,
      });

      setSettings(saved);
      setSuccessMessage('Notification settings saved successfully.');
    } catch (err: unknown) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Failed to save notification settings. Please try again.';
      setErrorMessage(msg);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="autocare-notifications-page">
      <Navbar />

      <main className="autocare-notifications-main">
        <div className="autocare-notifications-container">
          {/* Back Navigation */}
          <div style={{ marginBottom: '14px' }}>
            <Link
              to="/notifications"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '8px',
                color: '#0056A2',
                fontSize: '13.5px',
                fontWeight: 700,
                textDecoration: 'none',
                padding: '6px 12px',
                borderRadius: '8px',
              }}
            >
              <ArrowLeft size={16} />
              <span>Back to Notifications</span>
            </Link>
          </div>

          {/* Header Row */}
          <div className="autocare-notif-header-row">
            <div className="autocare-notif-title-group">
              <h1 className="autocare-notif-title">Notification Settings</h1>
              <p className="autocare-notif-subtitle">
                Choose which in-app and email notifications AutoCare 360 sends for your account.
              </p>
            </div>
          </div>

          {/* Error Banner */}
          {errorMessage && (
            <div
              role="alert"
              style={{
                background: '#fef2f2',
                border: '1px solid #fecaca',
                borderRadius: '12px',
                padding: '14px 18px',
                marginBottom: '20px',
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
                <span>{errorMessage}</span>
              </div>
              {isLoading === false && (
                <button
                  type="button"
                  onClick={loadSettings}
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
                  Reload
                </button>
              )}
            </div>
          )}

          {/* Success Banner */}
          {successMessage && (
            <div
              role="status"
              style={{
                background: '#f0fdf4',
                border: '1px solid #bbf7d0',
                borderRadius: '12px',
                padding: '14px 18px',
                marginBottom: '20px',
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
                color: '#166534',
                fontSize: '14px',
                fontWeight: 600,
              }}
            >
              <CheckCircle2 size={18} color="#16a34a" />
              <span>{successMessage}</span>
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
              <span>Loading notification settings...</span>
            </div>
          ) : (
            <form onSubmit={handleSave}>
              <section className="autocare-notif-card" aria-label="In-App Notification Preferences">
                <div className="autocare-notif-card-header">
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <Bell size={18} color="#0056A2" />
                    <h2 className="autocare-notif-card-title">In-App Notification Categories</h2>
                  </div>
                </div>

                <div className="autocare-notif-list">
                  {IN_APP_SETTING_TOGGLES.map((item) => {
                    const isSubCategory = item.key !== 'inAppNotifications';
                    const isSubDisabled = isSubCategory && !settings.inAppNotifications;

                    return (
                      <label
                        key={item.key}
                        className="autocare-notif-row"
                        style={{
                          cursor: isSubDisabled ? 'not-allowed' : 'pointer',
                          opacity: isSubDisabled ? 0.6 : 1,
                        }}
                      >
                        <div className="autocare-notif-row-left">
                          <div className="autocare-notif-content">
                            <h3 className="autocare-notif-item-title">{item.title}</h3>
                            <p className="autocare-notif-item-sub">{item.description}</p>
                          </div>
                        </div>

                        <div className="autocare-notif-row-right">
                          <input
                            type="checkbox"
                            checked={settings[item.key]}
                            disabled={isSaving || isSubDisabled}
                            onChange={() => handleToggle(item.key)}
                            aria-label={item.title}
                            style={{
                              width: '18px',
                              height: '18px',
                              accentColor: '#0056A2',
                              cursor: isSaving || isSubDisabled ? 'not-allowed' : 'pointer',
                            }}
                          />
                        </div>
                      </label>
                    );
                  })}
                </div>
              </section>

              <section
                className="autocare-notif-card"
                aria-label="Email Notification Preferences"
                style={{ marginTop: '20px' }}
              >
                <div className="autocare-notif-card-header">
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <Mail size={18} color="#0056A2" />
                    <h2 className="autocare-notif-card-title">Email Notification Categories</h2>
                  </div>
                </div>

                <div className="autocare-notif-list">
                  {EMAIL_SETTING_TOGGLES.map((item) => {
                    const isSubCategory = item.key !== 'emailNotifications';
                    const isSubDisabled = isSubCategory && !settings.emailNotifications;

                    return (
                      <label
                        key={item.key}
                        className="autocare-notif-row"
                        style={{
                          cursor: isSubDisabled ? 'not-allowed' : 'pointer',
                          opacity: isSubDisabled ? 0.6 : 1,
                        }}
                      >
                        <div className="autocare-notif-row-left">
                          <div className="autocare-notif-content">
                            <h3 className="autocare-notif-item-title">{item.title}</h3>
                            <p className="autocare-notif-item-sub">{item.description}</p>
                          </div>
                        </div>

                        <div className="autocare-notif-row-right">
                          <input
                            type="checkbox"
                            checked={settings[item.key]}
                            disabled={isSaving || isSubDisabled}
                            onChange={() => handleToggle(item.key)}
                            aria-label={item.title}
                            style={{
                              width: '18px',
                              height: '18px',
                              accentColor: '#0056A2',
                              cursor: isSaving || isSubDisabled ? 'not-allowed' : 'pointer',
                            }}
                          />
                        </div>
                      </label>
                    );
                  })}
                </div>

                <div
                  style={{
                    marginTop: '16px',
                    padding: '12px 16px',
                    background: '#f8fafc',
                    borderRadius: '10px',
                    border: '1px solid #e2e8f0',
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: '10px',
                    fontSize: '12.5px',
                    color: '#475569',
                  }}
                >
                  <ShieldCheck size={16} color="#0056A2" style={{ flexShrink: 0, marginTop: '1px' }} />
                  <span>
                    Critical account status, verification, and security notifications and emails remain enabled and cannot be muted.
                  </span>
                </div>

                <div
                  style={{
                    marginTop: '20px',
                    display: 'flex',
                    justifyContent: 'flex-end',
                    gap: '12px',
                  }}
                >
                  <Link
                    to="/notifications"
                    className="autocare-btn-notif-settings"
                    style={{ textDecoration: 'none' }}
                  >
                    Cancel
                  </Link>
                  <button
                    type="submit"
                    className="autocare-btn-schedule-notif"
                    disabled={isSaving || isLoading}
                    style={{
                      opacity: isSaving || isLoading ? 0.65 : 1,
                      cursor: isSaving || isLoading ? 'not-allowed' : 'pointer',
                    }}
                  >
                    {isSaving ? 'Saving...' : 'Save settings'}
                  </button>
                </div>
              </section>
            </form>
          )}
        </div>
      </main>

      <Footer />
    </div>
  );
};

export default NotificationSettingsPage;
