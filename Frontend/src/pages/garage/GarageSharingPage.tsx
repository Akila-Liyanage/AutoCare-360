import React, { useCallback, useEffect, useState } from 'react';
import {
  ShieldCheck,
  Clock,
  CheckCircle2,
  XCircle,
  Car,
  RefreshCw,
  AlertCircle,
  Loader2,
  Eye,
  Info,
  Share2,
} from 'lucide-react';
import GarageLayout from '../../components/layout/GarageLayout';
import api from '../../services/api';
import '../../styles/garage-dashboard.css';

interface GarageShareVehicle {
  _id: string;
  registrationNumber: string;
  manufacturer: string;
  model: string;
  manufacturingYear?: number | null;
}

interface GarageShareLinkItem {
  _id: string;
  vehicle: GarageShareVehicle | null;
  permissionLevel: 'full' | 'limited' | 'selected';
  allowedSections: string[];
  status: 'active' | 'revoked' | 'expired';
  expiresAt: string | null;
  viewCount: number;
  maxViews: number | null;
  lastAccessedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

interface GarageShareLinksApiResponse {
  success: boolean;
  count: number;
  data?: {
    shareLinks?: GarageShareLinkItem[];
  };
}

interface RevokeGarageShareLinkResponse {
  success: boolean;
  message?: string;
  data?: {
    shareLink?: GarageShareLinkItem;
  };
}

type ShareFilterStatus = 'all' | 'active' | 'revoked' | 'expired';

const formatDate = (value?: string | null): string => {
  if (!value) return '—';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return '—';
  return parsed.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
};

const formatPermissionLabel = (level: GarageShareLinkItem['permissionLevel']): string => {
  if (level === 'full') return 'Full Access';
  if (level === 'selected') return 'Selected Records';
  return 'Limited View';
};

const formatSectionLabel = (section: string): string => {
  if (section === 'services') return 'Service History';
  if (section === 'documents') return 'Documents';
  return section;
};

const extractErrorMessage = (err: unknown, fallback: string): string => {
  if (err && typeof err === 'object') {
    const errObj = err as { response?: { data?: { message?: string } }; message?: string };
    if (errObj.response?.data?.message) {
      return errObj.response.data.message;
    }
    if (errObj.message) {
      return errObj.message;
    }
  }
  return fallback;
};

export const GarageSharingPage: React.FC = () => {
  const [shareLinks, setShareLinks] = useState<GarageShareLinkItem[]>([]);
  const [statusFilter, setStatusFilter] = useState<ShareFilterStatus>('all');
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [revokingIds, setRevokingIds] = useState<Record<string, boolean>>({});
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const refreshShareLinks = useCallback(async () => {
    setIsRefreshing(true);
    setErrorMessage(null);
    try {
      const res = await api.get<GarageShareLinksApiResponse>('/garage/share-links');
      const list = Array.isArray(res.data?.data?.shareLinks) ? res.data.data.shareLinks : [];
      setShareLinks(list);
    } catch (err: unknown) {
      setErrorMessage(
        extractErrorMessage(err, 'Unable to load garage share links. Please try again.')
      );
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    let isMounted = true;

    api
      .get<GarageShareLinksApiResponse>('/garage/share-links')
      .then((res) => {
        if (!isMounted) return;
        const list = Array.isArray(res.data?.data?.shareLinks) ? res.data.data.shareLinks : [];
        setShareLinks(list);
        setErrorMessage(null);
      })
      .catch((err: unknown) => {
        if (!isMounted) return;
        setErrorMessage(
          extractErrorMessage(err, 'Unable to load garage share links. Please try again.')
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

  const handleRevoke = async (link: GarageShareLinkItem) => {
    if (link.status !== 'active' || revokingIds[link._id]) return;

    setRevokingIds((prev) => ({ ...prev, [link._id]: true }));
    setErrorMessage(null);
    setStatusMessage(null);

    try {
      const res = await api.patch<RevokeGarageShareLinkResponse>(
        `/garage/share-links/${link._id}/revoke`
      );
      if (res.status < 200 || res.status >= 300 || res.data?.success !== true) {
        throw new Error(res.data?.message || 'Failed to revoke share link.');
      }

      const updated = res.data?.data?.shareLink;
      setShareLinks((prev) =>
        prev.map((item) =>
          item._id === link._id
            ? updated || { ...item, status: 'revoked', revokedAt: new Date().toISOString() }
            : item
        )
      );
      setStatusMessage(res.data?.message || 'Share link revoked successfully.');
    } catch (err: unknown) {
      setErrorMessage(extractErrorMessage(err, 'Failed to revoke share link.'));
    } finally {
      setRevokingIds((prev) => {
        const next = { ...prev };
        delete next[link._id];
        return next;
      });
    }
  };

  const activeCount = shareLinks.filter((item) => item.status === 'active').length;
  const revokedCount = shareLinks.filter((item) => item.status === 'revoked').length;
  const expiredCount = shareLinks.filter((item) => item.status === 'expired').length;
  const totalViews = shareLinks.reduce((sum, item) => sum + (item.viewCount || 0), 0);

  const visibleLinks =
    statusFilter === 'all'
      ? shareLinks
      : shareLinks.filter((item) => item.status === statusFilter);

  return (
    <GarageLayout activeItem="Sharing" breadcrumbCurrent="Sharing">
      {/* Header */}
      <div
        className="autocare-garage-title-row"
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '16px',
          flexWrap: 'wrap',
          marginBottom: '18px',
        }}
      >
        <div>
          <h1 className="autocare-garage-main-title">Garage Sharing</h1>
          <p className="autocare-garage-main-subtitle">
            View and revoke share links created by your workshop account. Raw access tokens are never stored or re-displayed.
          </p>
        </div>

        <button
          type="button"
          onClick={refreshShareLinks}
          disabled={isLoading || isRefreshing}
          style={{
            background: '#FFFFFF',
            border: '1px solid #DCE5EF',
            borderRadius: '8px',
            padding: '8px 14px',
            color: '#15263D',
            fontWeight: 600,
            fontSize: '13px',
            cursor: isLoading || isRefreshing ? 'not-allowed' : 'pointer',
            opacity: isLoading || isRefreshing ? 0.65 : 1,
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
          }}
        >
          <RefreshCw size={14} className={isRefreshing ? 'spin' : ''} />
          <span>{isRefreshing ? 'Refreshing...' : 'Refresh'}</span>
        </button>
      </div>

      {/* Truthful Scope Notice (Owner-Exclusive Link Generation) */}
      <div
        style={{
          padding: '12px 16px',
          borderRadius: '10px',
          background: '#EFF6FF',
          border: '1px solid #BFDBFE',
          color: '#1E3A8A',
          display: 'flex',
          alignItems: 'flex-start',
          gap: '10px',
          fontSize: '13px',
          marginBottom: '18px',
          lineHeight: 1.5,
        }}
      >
        <Info size={16} style={{ flexShrink: 0, marginTop: '2px' }} />
        <span>
          <strong>Owner-controlled sharing:</strong> New public vehicle passport share links and QR codes can only be created by the registered vehicle owner. Any share links attributed to your workshop account are listed below for status monitoring and revocation.
        </span>
      </div>

      {/* Error / Status Banners */}
      {errorMessage && (
        <div
          role="alert"
          style={{
            marginBottom: '16px',
            padding: '12px 16px',
            borderRadius: '10px',
            background: '#FEF2F2',
            border: '1px solid #FECACA',
            color: '#B91C1C',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
            fontSize: '13.5px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <AlertCircle size={16} />
            <span>{errorMessage}</span>
          </div>
          <button
            type="button"
            onClick={refreshShareLinks}
            style={{
              background: '#FFFFFF',
              border: '1px solid #FCA5A5',
              borderRadius: '6px',
              padding: '5px 12px',
              color: '#B91C1C',
              fontWeight: 600,
              fontSize: '12.5px',
              cursor: 'pointer',
            }}
          >
            Retry
          </button>
        </div>
      )}

      {statusMessage && !errorMessage && (
        <div
          role="status"
          style={{
            marginBottom: '16px',
            padding: '12px 16px',
            borderRadius: '10px',
            background: '#F0FDF4',
            border: '1px solid #BBF7D0',
            color: '#15803D',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            fontSize: '13.5px',
            fontWeight: 600,
          }}
        >
          <CheckCircle2 size={16} />
          <span>{statusMessage}</span>
        </div>
      )}

      {/* Real Metric Summary Cards */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
          gap: '14px',
          marginBottom: '20px',
        }}
      >
        <div style={{ background: '#FFFFFF', borderRadius: '12px', border: '1px solid #DCE5EF', padding: '16px 18px' }}>
          <div style={{ fontSize: '11px', fontWeight: 700, color: '#64748B', letterSpacing: '0.04em' }}>ACTIVE LINKS</div>
          <div style={{ fontSize: '26px', fontWeight: 800, color: '#0F172A', marginTop: '4px' }}>{activeCount}</div>
        </div>
        <div style={{ background: '#FFFFFF', borderRadius: '12px', border: '1px solid #DCE5EF', padding: '16px 18px' }}>
          <div style={{ fontSize: '11px', fontWeight: 700, color: '#64748B', letterSpacing: '0.04em' }}>REVOKED</div>
          <div style={{ fontSize: '26px', fontWeight: 800, color: '#0F172A', marginTop: '4px' }}>{revokedCount}</div>
        </div>
        <div style={{ background: '#FFFFFF', borderRadius: '12px', border: '1px solid #DCE5EF', padding: '16px 18px' }}>
          <div style={{ fontSize: '11px', fontWeight: 700, color: '#64748B', letterSpacing: '0.04em' }}>EXPIRED</div>
          <div style={{ fontSize: '26px', fontWeight: 800, color: '#0F172A', marginTop: '4px' }}>{expiredCount}</div>
        </div>
        <div style={{ background: '#FFFFFF', borderRadius: '12px', border: '1px solid #DCE5EF', padding: '16px 18px' }}>
          <div style={{ fontSize: '11px', fontWeight: 700, color: '#64748B', letterSpacing: '0.04em' }}>TOTAL VIEWS</div>
          <div style={{ fontSize: '26px', fontWeight: 800, color: '#0F172A', marginTop: '4px' }}>{totalViews}</div>
        </div>
      </div>

      {/* Main Share Links Card */}
      <div
        style={{
          background: '#FFFFFF',
          borderRadius: '14px',
          border: '1px solid #DCE5EF',
          boxShadow: '0 2px 8px rgba(18, 52, 90, 0.04)',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            padding: '14px 20px',
            borderBottom: '1px solid #E2E8F0',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '10px',
          }}
        >
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            {(
              [
                { key: 'all', label: `All (${shareLinks.length})` },
                { key: 'active', label: `Active (${activeCount})` },
                { key: 'revoked', label: `Revoked (${revokedCount})` },
                { key: 'expired', label: `Expired (${expiredCount})` },
              ] as const
            ).map((tab) => {
              const isSelected = statusFilter === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setStatusFilter(tab.key)}
                  style={{
                    background: isSelected ? '#0056A2' : '#F1F5F9',
                    color: isSelected ? '#FFFFFF' : '#475569',
                    border: 'none',
                    borderRadius: '20px',
                    padding: '5px 14px',
                    fontSize: '12px',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <span style={{ fontSize: '12.5px', fontWeight: 600, color: '#617187' }}>
            {isLoading
              ? 'Loading...'
              : `${visibleLinks.length} share link${visibleLinks.length === 1 ? '' : 's'}`}
          </span>
        </div>

        {isLoading ? (
          <div
            style={{
              padding: '56px 24px',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '10px',
              color: '#617187',
            }}
          >
            <Loader2 size={28} color="#0056A2" style={{ animation: 'spin 1s linear infinite' }} />
            <span style={{ fontSize: '13.5px', fontWeight: 600 }}>
              Loading workshop share links...
            </span>
          </div>
        ) : visibleLinks.length === 0 ? (
          <div style={{ padding: '56px 24px', textAlign: 'center' }}>
            <div
              style={{
                width: '58px',
                height: '58px',
                background: '#EFF6FF',
                color: '#0056A2',
                borderRadius: '50%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                margin: '0 auto 14px auto',
              }}
            >
              <Share2 size={26} />
            </div>
            <h2 style={{ fontSize: '17px', fontWeight: 700, color: '#15263D', margin: '0 0 8px 0' }}>
              {statusFilter === 'all'
                ? 'No Workshop Share Links Found'
                : `No ${statusFilter} share links`}
            </h2>
            <p
              style={{
                color: '#617187',
                fontSize: '13.5px',
                maxWidth: '460px',
                margin: '0 auto',
                lineHeight: 1.5,
              }}
            >
              {statusFilter === 'all'
                ? 'There are currently no share links created by your garage account. Vehicle owners manage public share-link creation from their own passport workspace.'
                : 'No share links match the selected status filter.'}
            </p>
          </div>
        ) : (
          <div style={{ width: '100%', overflowX: 'auto' }}>
            <table
              style={{
                width: '100%',
                borderCollapse: 'collapse',
                textAlign: 'left',
                fontSize: '13px',
              }}
            >
              <thead>
                <tr style={{ background: '#F8FAFC', borderBottom: '1px solid #E2E8F0' }}>
                  <th style={{ padding: '12px 16px', color: '#475569', fontSize: '11.5px', fontWeight: 700, textTransform: 'uppercase' }}>
                    Vehicle
                  </th>
                  <th style={{ padding: '12px 16px', color: '#475569', fontSize: '11.5px', fontWeight: 700, textTransform: 'uppercase' }}>
                    Permission & Scope
                  </th>
                  <th style={{ padding: '12px 16px', color: '#475569', fontSize: '11.5px', fontWeight: 700, textTransform: 'uppercase' }}>
                    Status
                  </th>
                  <th style={{ padding: '12px 16px', color: '#475569', fontSize: '11.5px', fontWeight: 700, textTransform: 'uppercase' }}>
                    Created / Expires
                  </th>
                  <th style={{ padding: '12px 16px', color: '#475569', fontSize: '11.5px', fontWeight: 700, textTransform: 'uppercase' }}>
                    Views
                  </th>
                  <th style={{ padding: '12px 16px', color: '#475569', fontSize: '11.5px', fontWeight: 700, textTransform: 'uppercase', textAlign: 'right' }}>
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody>
                {visibleLinks.map((item) => {
                  const isRevoking = Boolean(revokingIds[item._id]);

                  return (
                    <tr
                      key={item._id}
                      style={{ borderBottom: '1px solid #F1F5F9', verticalAlign: 'middle' }}
                    >
                      <td style={{ padding: '14px 16px', whiteSpace: 'nowrap' }}>
                        {item.vehicle ? (
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <Car size={15} color="#0056A2" />
                            <div>
                              <div style={{ fontWeight: 700, color: '#15263D' }}>
                                {item.vehicle.registrationNumber}
                              </div>
                              <div style={{ fontSize: '12px', color: '#64748B' }}>
                                {item.vehicle.manufacturer} {item.vehicle.model}
                                {item.vehicle.manufacturingYear
                                  ? ` (${item.vehicle.manufacturingYear})`
                                  : ''}
                              </div>
                            </div>
                          </div>
                        ) : (
                          <span style={{ color: '#94A3B8' }}>—</span>
                        )}
                      </td>

                      <td style={{ padding: '14px 16px' }}>
                        <div style={{ fontWeight: 600, color: '#15263D' }}>
                          {formatPermissionLabel(item.permissionLevel)}
                        </div>
                        {item.allowedSections.length > 0 && (
                          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '4px' }}>
                            {item.allowedSections.map((section) => (
                              <span
                                key={section}
                                style={{
                                  fontSize: '11px',
                                  fontWeight: 600,
                                  padding: '2px 7px',
                                  borderRadius: '9999px',
                                  background: '#EFF6FF',
                                  color: '#0056A2',
                                }}
                              >
                                {formatSectionLabel(section)}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>

                      <td style={{ padding: '14px 16px', whiteSpace: 'nowrap' }}>
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '5px',
                            padding: '3px 10px',
                            borderRadius: '9999px',
                            fontSize: '11.5px',
                            fontWeight: 700,
                            background:
                              item.status === 'active'
                                ? '#ECFDF5'
                                : item.status === 'revoked'
                                  ? '#FEF2F2'
                                  : '#F1F5F9',
                            color:
                              item.status === 'active'
                                ? '#059669'
                                : item.status === 'revoked'
                                  ? '#DC2626'
                                  : '#64748B',
                          }}
                        >
                          {item.status === 'active' && <ShieldCheck size={12} />}
                          {item.status === 'revoked' && <XCircle size={12} />}
                          {item.status === 'expired' && <Clock size={12} />}
                          <span>{item.status.toUpperCase()}</span>
                        </span>
                      </td>

                      <td style={{ padding: '14px 16px', whiteSpace: 'nowrap', color: '#334155' }}>
                        <div>Created: {formatDate(item.createdAt)}</div>
                        <div style={{ fontSize: '12px', color: '#64748B' }}>
                          Expires: {formatDate(item.expiresAt)}
                        </div>
                      </td>

                      <td style={{ padding: '14px 16px', whiteSpace: 'nowrap', color: '#334155' }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontWeight: 600 }}>
                          <Eye size={13} color="#64748B" />
                          <span>
                            {item.viewCount}
                            {item.maxViews ? ` / ${item.maxViews}` : ''}
                          </span>
                        </span>
                      </td>

                      <td style={{ padding: '14px 16px', whiteSpace: 'nowrap', textAlign: 'right' }}>
                        {item.status === 'active' ? (
                          <button
                            type="button"
                            onClick={() => handleRevoke(item)}
                            disabled={isRevoking}
                            style={{
                              background: '#FEF2F2',
                              border: '1px solid #FCA5A5',
                              borderRadius: '6px',
                              padding: '6px 12px',
                              color: '#DC2626',
                              fontSize: '12px',
                              fontWeight: 700,
                              cursor: isRevoking ? 'not-allowed' : 'pointer',
                              opacity: isRevoking ? 0.6 : 1,
                            }}
                          >
                            {isRevoking ? 'Revoking...' : 'Revoke'}
                          </button>
                        ) : (
                          <span style={{ fontSize: '12px', color: '#94A3B8' }}>—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </GarageLayout>
  );
};

export default GarageSharingPage;
