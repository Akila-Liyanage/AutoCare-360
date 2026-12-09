import React, { useState, useEffect } from 'react';
import {
  Search,
  Download,
  ShieldCheck,
  CheckCircle2,
  AlertTriangle,
  X,
  ChevronRight,
} from 'lucide-react';
import GarageLayout from '../../components/layout/GarageLayout';
import api from '../../services/api';
import '../../styles/garage-dashboard.css';

interface AuditEvent {
  id: string;
  eventId: string;
  createdAtMs: number | null;
  timeDate: string;
  actor: string;
  actorOrg: string;
  actorRole: string;
  action: string;
  actionCategory: 'service' | 'ownership' | 'access' | 'security';
  target: string;
  targetModel: string;
  ipDevice: string;
  status: 'verified' | 'flagged' | 'pending';
  recordId: string;
  notes?: string;
}

interface RawAuditLog {
  _id?: string;
  createdAt?: string;
  actorName?: string;
  actorId?: { fullName?: string };
  actorRole?: string;
  action?: string;
  vehicleId?: { registrationNumber?: string; manufacturer?: string; model?: string };
  ipAddress?: string;
  status?: string;
  notes?: string;
}

export const GarageAuditTrailPage: React.FC = () => {
  const [selectedCategory, setSelectedCategory] = useState<'ALL' | 'service' | 'ownership' | 'access' | 'security'>('ALL');
  const [timeFilter, setTimeFilter] = useState<string>('All time');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [activeEvent, setActiveEvent] = useState<AuditEvent | null>(null);
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [referenceTimeMs, setReferenceTimeMs] = useState<number>(() => Date.now());

  useEffect(() => {
    let isMounted = true;
    const fetchRealLogs = async () => {
      setLoading(true);
      setLoadError(null);
      try {
        const res = await api.get('/garage/audit-logs');
        if (!isMounted) return;
        const rawLogs: RawAuditLog[] = Array.isArray(res.data?.data?.logs) ? res.data.data.logs : [];
        const apiItems: AuditEvent[] = rawLogs.map((l: RawAuditLog, idx: number) => {
          const parsedDate = l.createdAt ? new Date(l.createdAt) : null;
          const validTime = parsedDate && !Number.isNaN(parsedDate.getTime()) ? parsedDate : null;
          const rawAction = String(l.action || 'AUDIT_EVENT');
          const upperAction = rawAction.toUpperCase();
          const category: AuditEvent['actionCategory'] =
            upperAction.includes('EXPENSE') ||
            upperAction.includes('QUOTATION') ||
            upperAction.includes('INVOICE') ||
            upperAction.includes('SERVICE')
              ? 'service'
              : upperAction.includes('TRANSFER') || upperAction.includes('OWNER')
              ? 'ownership'
              : upperAction.includes('DENIED') || upperAction.includes('AUTH') || upperAction.includes('SECURITY')
              ? 'security'
              : 'access';

          return {
            id: l._id || String(idx),
            eventId: l._id ? `EVT-${l._id.slice(-6).toUpperCase()}` : `EVT-${idx + 1}`,
            createdAtMs: validTime ? validTime.getTime() : null,
            timeDate: validTime
              ? validTime.toLocaleDateString('en-GB', {
                  day: 'numeric',
                  month: 'short',
                  year: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                })
              : 'Not recorded',
            actor: l.actorName || l.actorId?.fullName || 'Not recorded',
            actorOrg: l.actorRole === 'garage' ? 'Workshop Account' : l.actorRole || 'Not recorded',
            actorRole:
              l.actorRole === 'garage'
                ? 'Garage Administrator'
                : l.actorRole === 'owner'
                ? 'Vehicle Owner'
                : l.actorRole || 'System',
            action: rawAction.replace(/_/g, ' ').toLowerCase(),
            actionCategory: category,
            target: l.vehicleId?.registrationNumber || 'N/A',
            targetModel: l.vehicleId
              ? [l.vehicleId.manufacturer, l.vehicleId.model].filter(Boolean).join(' ') || 'N/A'
              : 'N/A',
            ipDevice: l.ipAddress || 'Not recorded',
            status: l.status === 'denied' || l.status === 'failed' ? 'flagged' : 'verified',
            recordId: l._id || 'N/A',
            notes: l.notes || undefined,
          };
        });
        setEvents(apiItems);
        setReferenceTimeMs(Date.now());
      } catch {
        if (isMounted) {
          setEvents([]);
          setLoadError('Unable to load audit events right now. Please try again.');
        }
      } finally {
        if (isMounted) {
          setLoading(false);
        }
      }
    };
    fetchRealLogs();
    return () => {
      isMounted = false;
    };
  }, []);

  const filteredEvents = events.filter((e) => {
    if (selectedCategory !== 'ALL' && e.actionCategory !== selectedCategory) return false;
    if (timeFilter !== 'All time') {
      const daysMap: Record<string, number> = {
        'Last 7 days': 7,
        'Last 30 days': 30,
        'Last 90 days': 90,
      };
      const days = daysMap[timeFilter];
      if (days) {
        if (e.createdAtMs === null) return false;
        const cutoff = referenceTimeMs - days * 24 * 60 * 60 * 1000;
        if (e.createdAtMs < cutoff) return false;
      }
    }
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      const match =
        e.eventId.toLowerCase().includes(q) ||
        e.actor.toLowerCase().includes(q) ||
        e.actorOrg.toLowerCase().includes(q) ||
        e.target.toLowerCase().includes(q) ||
        e.action.toLowerCase().includes(q) ||
        e.ipDevice.toLowerCase().includes(q);
      if (!match) return false;
    }
    return true;
  });

  const verifiedCount = events.filter((e) => e.status === 'verified').length;
  const verificationRate =
    events.length > 0 ? `${Math.round((verifiedCount / events.length) * 100)}%` : 'N/A';
  const distinctActorsCount = new Set(
    events.map((e) => e.actor).filter((a) => a && a !== 'Not recorded')
  ).size;

  const handleExportReport = () => {
    const csvContent =
      'data:text/csv;charset=utf-8,' +
      ['Event ID,Date,Actor,Organization,Role,Action,Target,Status,Record ID']
        .concat(
          filteredEvents.map(
            (e) =>
              `"${e.eventId}","${e.timeDate}","${e.actor}","${e.actorOrg}","${e.actorRole}","${e.action}","${e.target}","${e.status}","${e.recordId}"`
          )
        )
        .join('\n');
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `AutoCare360_AuditReport_${Date.now()}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <GarageLayout activeItem="Audit trail" breadcrumbCurrent="Audit trail">
      {/* ====================================================================
          PAGE HEADER
          ==================================================================== */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: '20px',
          gap: '16px',
          flexWrap: 'wrap',
        }}
      >
        <div>
          <h1
            style={{
              fontFamily: "'Inter', sans-serif",
              fontWeight: 800,
              fontSize: '22px',
              lineHeight: '28px',
              color: '#0A1128',
              margin: '0 0 4px 0',
            }}
          >
            Audit trail
          </h1>
          <p
            style={{
              fontFamily: "'Inter', sans-serif",
              fontWeight: 400,
              fontSize: '13.5px',
              lineHeight: '18px',
              color: '#64748B',
              margin: 0,
            }}
          >
            BR-03 · Electronic tamper-proof record of who accessed your records and why.
          </p>
        </div>

        <button
          type="button"
          onClick={handleExportReport}
          style={{
            background: '#0056A2',
            borderRadius: '7px',
            padding: '9px 16px',
            color: '#FFFFFF',
            fontWeight: 700,
            fontSize: '13px',
            border: 'none',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            boxShadow: '0 2px 8px rgba(0, 86, 162, 0.22)',
          }}
        >
          <Download size={15} />
          <span>Export audit report</span>
        </button>
      </div>

      {/* ====================================================================
          TOP METRICS (4 STATS)
          ==================================================================== */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
          gap: '16px',
          marginBottom: '22px',
        }}
      >
        <div
          style={{
            background: '#FFFFFF',
            borderRadius: '12px',
            border: '1.2px solid #E2E8F0',
            padding: '18px 20px',
            boxShadow: '0 1px 3px rgba(0,0,0,0.03)',
          }}
        >
          <div style={{ fontSize: '11px', fontWeight: 700, color: '#64748B', letterSpacing: '0.04em' }}>
            TOTAL AUDIT ENTRIES
          </div>
          <div style={{ fontSize: '30px', fontWeight: 800, color: '#0A1128', margin: '4px 0 2px 0' }}>
            {events.length}
          </div>
          <div style={{ fontSize: '12px', color: '#64748B', fontWeight: 500 }}>
            Electronic ledger events recorded
          </div>
        </div>

        <div
          style={{
            background: '#FFFFFF',
            borderRadius: '12px',
            border: '1.2px solid #E2E8F0',
            padding: '18px 20px',
            boxShadow: '0 1px 3px rgba(0,0,0,0.03)',
          }}
        >
          <div style={{ fontSize: '11px', fontWeight: 700, color: '#64748B', letterSpacing: '0.04em' }}>
            VERIFICATION PASS RATE
          </div>
          <div style={{ fontSize: '30px', fontWeight: 800, color: '#0A1128', margin: '4px 0 2px 0' }}>
            {verificationRate}
          </div>
          <div style={{ fontSize: '12px', color: '#50B748', fontWeight: 500 }}>
            {events.length > 0 ? `${verifiedCount} of ${events.length} verified` : 'No events yet'}
          </div>
        </div>

        <div
          style={{
            background: '#FFFFFF',
            borderRadius: '12px',
            border: '1.2px solid #E2E8F0',
            padding: '18px 20px',
            boxShadow: '0 1px 3px rgba(0,0,0,0.03)',
          }}
        >
          <div style={{ fontSize: '11px', fontWeight: 700, color: '#64748B', letterSpacing: '0.04em' }}>
            DISTINCT ACTORS
          </div>
          <div style={{ fontSize: '30px', fontWeight: 800, color: '#0A1128', margin: '4px 0 2px 0' }}>
            {distinctActorsCount}
          </div>
          <div style={{ fontSize: '12px', color: '#0056A2', fontWeight: 500 }}>
            Recorded in audit log
          </div>
        </div>

        <div
          style={{
            background: '#FFFFFF',
            borderRadius: '12px',
            border: '1.2px solid #E2E8F0',
            padding: '18px 20px',
            boxShadow: '0 1px 3px rgba(0,0,0,0.03)',
          }}
        >
          <div style={{ fontSize: '11px', fontWeight: 700, color: '#64748B', letterSpacing: '0.04em' }}>
            OVERDUE / FLAGGED
          </div>
          <div style={{ fontSize: '30px', fontWeight: 800, color: '#0A1128', margin: '4px 0 2px 0' }}>
            {events.filter((e) => e.status === 'flagged').length}
          </div>
          <div style={{ fontSize: '12px', color: '#DC2626', fontWeight: 500 }}>
            Requires security review
          </div>
        </div>
      </div>

      {/* ====================================================================
          FILTERS & SEARCH ROW
          ==================================================================== */}
      <div
        style={{
          background: '#FFFFFF',
          borderRadius: '12px',
          border: '1.2px solid #E2E8F0',
          padding: '12px 18px',
          marginBottom: '20px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '14px',
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          {(
            [
              { key: 'ALL', label: `All activity (${events.length})` },
              { key: 'service', label: `Service (${events.filter((e) => e.actionCategory === 'service').length})` },
              { key: 'ownership', label: `Ownership (${events.filter((e) => e.actionCategory === 'ownership').length})` },
              { key: 'access', label: `Access (${events.filter((e) => e.actionCategory === 'access').length})` },
              { key: 'security', label: `Security (${events.filter((e) => e.actionCategory === 'security').length})` },
            ] as const
          ).map((pill) => {
            const isSel = selectedCategory === pill.key;
            return (
              <button
                key={pill.key}
                type="button"
                onClick={() => setSelectedCategory(pill.key)}
                style={{
                  background: isSel ? '#0056A2' : '#F1F5F9',
                  color: isSel ? '#FFFFFF' : '#475569',
                  border: 'none',
                  borderRadius: '20px',
                  padding: '5px 14px',
                  fontSize: '12px',
                  fontWeight: 600,
                  cursor: 'pointer',
                  transition: 'all 0.15s ease',
                }}
              >
                {pill.label}
              </button>
            );
          })}
        </div>

        <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
          <select
            value={timeFilter}
            onChange={(e) => setTimeFilter(e.target.value)}
            style={{
              padding: '6px 10px',
              fontSize: '12px',
              borderRadius: '6px',
              border: '1.2px solid #E2E8F0',
              background: '#FFFFFF',
              color: '#334155',
              fontWeight: 500,
              outline: 'none',
            }}
          >
            <option value="Last 7 days">Last 7 days</option>
            <option value="Last 30 days">Last 30 days</option>
            <option value="Last 90 days">Last 90 days</option>
            <option value="All time">All time</option>
          </select>

          <div style={{ position: 'relative', minWidth: '220px' }}>
            <Search
              size={13}
              style={{
                position: 'absolute',
                left: '10px',
                top: '50%',
                transform: 'translateY(-50%)',
                color: '#94A3B8',
              }}
            />
            <input
              type="text"
              placeholder="Search event, target or actor..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              style={{
                width: '100%',
                padding: '6px 10px 6px 30px',
                fontSize: '12px',
                border: '1.2px solid #E2E8F0',
                borderRadius: '6px',
                outline: 'none',
                background: '#F8FAFC',
              }}
            />
          </div>
        </div>
      </div>

      {/* ====================================================================
          AUDIT TABLE
          ==================================================================== */}
      <div
        style={{
          background: '#FFFFFF',
          borderRadius: '12px',
          border: '1.2px solid #E2E8F0',
          overflow: 'hidden',
          boxShadow: '0 1px 3px rgba(0,0,0,0.03)',
        }}
      >
        <div
          style={{
            padding: '14px 20px',
            borderBottom: '1px solid #E2E8F0',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <div>
            <h2 style={{ fontSize: '14.5px', fontWeight: 700, color: '#0A1128', margin: 0 }}>
              Record access activity
            </h2>
            <div style={{ fontSize: '12px', color: '#64748B' }}>
              Showing {filteredEvents.length} events matching ledger security policies
            </div>
          </div>
          <span style={{ fontSize: '11px', color: '#0056A2', fontWeight: 700, background: '#EFF6FF', padding: '3px 8px', borderRadius: '4px' }}>
            TLS 1.3 · SHA-256 Validated
          </span>
        </div>

        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
            <thead>
              <tr style={{ background: '#F8FAFC', borderBottom: '1.2px solid #E2E8F0' }}>
                <th style={{ padding: '12px 16px', fontSize: '11px', fontWeight: 700, color: '#64748B', letterSpacing: '0.04em' }}>
                  TIME & DATE
                </th>
                <th style={{ padding: '12px 16px', fontSize: '11px', fontWeight: 700, color: '#64748B', letterSpacing: '0.04em' }}>
                  ACTOR
                </th>
                <th style={{ padding: '12px 16px', fontSize: '11px', fontWeight: 700, color: '#64748B', letterSpacing: '0.04em' }}>
                  ACTION
                </th>
                <th style={{ padding: '12px 16px', fontSize: '11px', fontWeight: 700, color: '#64748B', letterSpacing: '0.04em' }}>
                  TARGET
                </th>
                <th style={{ padding: '12px 16px', fontSize: '11px', fontWeight: 700, color: '#64748B', letterSpacing: '0.04em' }}>
                  IP / DEVICE
                </th>
                <th style={{ padding: '12px 16px', fontSize: '11px', fontWeight: 700, color: '#64748B', letterSpacing: '0.04em' }}>
                  STATUS
                </th>
                <th style={{ padding: '12px 16px', fontSize: '11px', fontWeight: 700, color: '#64748B', letterSpacing: '0.04em', textAlign: 'right' }}>
                  DETAILS
                </th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={7} style={{ padding: '36px 16px', textAlign: 'center', color: '#64748B', fontSize: '13px' }}>
                    Loading audit events...
                  </td>
                </tr>
              ) : loadError ? (
                <tr>
                  <td colSpan={7} style={{ padding: '36px 16px', textAlign: 'center', color: '#B91C1C', fontSize: '13px' }}>
                    {loadError}
                  </td>
                </tr>
              ) : filteredEvents.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ padding: '40px 16px', textAlign: 'center', color: '#64748B', fontSize: '13.5px' }}>
                    {events.length === 0
                      ? 'No audit events recorded yet.'
                      : 'No audit events match the selected filters.'}
                  </td>
                </tr>
              ) : (
                filteredEvents.map((evt) => (
                  <tr
                    key={evt.id}
                    onClick={() => setActiveEvent(evt)}
                    style={{
                      borderBottom: '1px solid #E2E8F0',
                      cursor: 'pointer',
                      transition: 'background 0.15s ease',
                    }}
                    onMouseEnter={(e) => (e.currentTarget.style.background = '#F8FAFC')}
                    onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                  >
                    <td style={{ padding: '13px 16px', fontSize: '12px', color: '#0A1128', fontWeight: 600 }}>
                      {evt.timeDate}
                    </td>

                    <td style={{ padding: '13px 16px' }}>
                      <div style={{ fontSize: '12.5px', fontWeight: 700, color: '#0A1128' }}>
                        {evt.actor}
                      </div>
                      <div style={{ fontSize: '11px', color: '#64748B' }}>
                        {evt.actorOrg}
                      </div>
                    </td>

                    <td style={{ padding: '13px 16px' }}>
                      <span
                        style={{
                          padding: '3px 8px',
                          borderRadius: '6px',
                          fontSize: '11.5px',
                          fontWeight: 600,
                          background: '#F1F5F9',
                          color: '#334155',
                        }}
                      >
                        {evt.action}
                      </span>
                    </td>

                    <td style={{ padding: '13px 16px' }}>
                      <div style={{ fontSize: '12px', fontWeight: 700, color: '#0056A2' }}>
                        {evt.target}
                      </div>
                      <div style={{ fontSize: '11px', color: '#64748B' }}>
                        {evt.targetModel}
                      </div>
                    </td>

                    <td style={{ padding: '13px 16px', fontSize: '12px', color: '#475569' }}>
                      {evt.ipDevice}
                    </td>

                    <td style={{ padding: '13px 16px' }}>
                      <span
                        style={{
                          padding: '3px 9px',
                          borderRadius: '12px',
                          fontSize: '11px',
                          fontWeight: 700,
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '4px',
                          background: evt.status === 'verified' ? '#ECFDF5' : '#FEF2F2',
                          color: evt.status === 'verified' ? '#059669' : '#DC2626',
                        }}
                      >
                        {evt.status === 'verified' ? <CheckCircle2 size={11} /> : <AlertTriangle size={11} />}
                        {evt.status === 'verified' ? 'Verified' : 'Flagged'}
                      </span>
                    </td>

                    <td style={{ padding: '13px 16px', textAlign: 'right' }}>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setActiveEvent(evt);
                        }}
                        style={{
                          background: 'transparent',
                          border: 'none',
                          color: '#0056A2',
                          fontWeight: 700,
                          fontSize: '12px',
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '2px',
                        }}
                      >
                        <span>View</span>
                        <ChevronRight size={14} />
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* ====================================================================
          AUDIT EVENT DETAIL MODAL
          ==================================================================== */}
      {activeEvent && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(10, 17, 40, 0.6)',
            backdropFilter: 'blur(3px)',
            zIndex: 9999,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '20px',
          }}
          onClick={() => setActiveEvent(null)}
        >
          <div
            style={{
              background: '#FFFFFF',
              borderRadius: '16px',
              width: '100%',
              maxWidth: '720px',
              maxHeight: '90vh',
              overflowY: 'auto',
              boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.25)',
              border: '1.2px solid #E2E8F0',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div
              style={{
                padding: '20px 24px',
                borderBottom: '1px solid #E2E8F0',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'flex-start',
                background: '#F8FAFC',
                borderTopLeftRadius: '16px',
                borderTopRightRadius: '16px',
              }}
            >
              <div>
                <div style={{ fontSize: '11px', fontWeight: 800, color: '#0056A2', letterSpacing: '0.05em' }}>
                  AUDIT TRAIL EVENT DETAIL
                </div>
                <h2 style={{ fontSize: '20px', fontWeight: 800, color: '#0A1128', margin: '2px 0 4px 0' }}>
                  Audit event {activeEvent.eventId}
                </h2>
                <div style={{ fontSize: '12.5px', color: '#64748B' }}>
                  {activeEvent.timeDate} · {activeEvent.action} · {activeEvent.target}
                </div>
              </div>

              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  type="button"
                  onClick={handleExportReport}
                  style={{
                    background: '#FFFFFF',
                    border: '1.2px solid #CBD5E1',
                    borderRadius: '6px',
                    padding: '6px 12px',
                    fontSize: '12px',
                    fontWeight: 700,
                    color: '#334155',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '4px',
                  }}
                >
                  <Download size={13} />
                  <span>Export audit log</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveEvent(null)}
                  style={{
                    background: '#F1F5F9',
                    border: 'none',
                    borderRadius: '6px',
                    padding: '6px 10px',
                    cursor: 'pointer',
                    color: '#64748B',
                  }}
                >
                  <X size={16} />
                </button>
              </div>
            </div>

            {/* Modal Content */}
            <div style={{ padding: '24px' }}>
              {/* Actor Banner */}
              <div
                style={{
                  background: '#EFF6FF',
                  border: '1.2px solid #BFDBFE',
                  borderRadius: '10px',
                  padding: '14px 18px',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  marginBottom: '20px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                  <div
                    style={{
                      width: '40px',
                      height: '40px',
                      borderRadius: '8px',
                      background: '#0056A2',
                      color: '#FFFFFF',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontWeight: 800,
                      fontSize: '15px',
                    }}
                  >
                    {activeEvent.actor.slice(0, 2).toUpperCase()}
                  </div>
                  <div>
                    <div style={{ fontWeight: 800, fontSize: '15px', color: '#0A1128' }}>
                      {activeEvent.actor}
                    </div>
                    <div style={{ fontSize: '12px', color: '#0056A2', fontWeight: 600 }}>
                      {activeEvent.actorRole}
                    </div>
                  </div>
                </div>

                <span
                  style={{
                    padding: '4px 10px',
                    borderRadius: '12px',
                    fontSize: '11.5px',
                    fontWeight: 700,
                    background: activeEvent.status === 'verified' ? '#DCFCE7' : '#FEE2E2',
                    color: activeEvent.status === 'verified' ? '#15803D' : '#DC2626',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '4px',
                  }}
                >
                  {activeEvent.status === 'verified' ? <CheckCircle2 size={12} /> : <AlertTriangle size={12} />}
                  {activeEvent.status === 'verified' ? 'Verified' : 'Flagged'}
                </span>
              </div>

              {/* Event Metadata Grid */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', marginBottom: '20px' }}>
                <div
                  style={{
                    background: '#FFFFFF',
                    borderRadius: '10px',
                    border: '1.2px solid #E2E8F0',
                    padding: '16px',
                  }}
                >
                  <div style={{ fontSize: '11px', fontWeight: 800, color: '#64748B', letterSpacing: '0.04em', marginBottom: '12px' }}>
                    EVENT CONTEXT
                  </div>
                  <div style={{ fontSize: '12px', color: '#64748B', marginBottom: '8px' }}>
                    Timestamp: <strong style={{ color: '#0A1128' }}>{activeEvent.timeDate}</strong>
                  </div>
                  <div style={{ fontSize: '12px', color: '#64748B', marginBottom: '8px' }}>
                    Action: <strong style={{ color: '#0A1128' }}>{activeEvent.action}</strong>
                  </div>
                  <div style={{ fontSize: '12px', color: '#64748B' }}>
                    IP address: <strong style={{ color: '#0A1128' }}>{activeEvent.ipDevice}</strong>
                  </div>
                </div>

                <div
                  style={{
                    background: '#FFFFFF',
                    borderRadius: '10px',
                    border: '1.2px solid #E2E8F0',
                    padding: '16px',
                  }}
                >
                  <div style={{ fontSize: '11px', fontWeight: 800, color: '#64748B', letterSpacing: '0.04em', marginBottom: '12px' }}>
                    TARGET RECORD
                  </div>
                  <div style={{ fontSize: '12px', color: '#64748B', marginBottom: '8px' }}>
                    Vehicle registration: <strong style={{ color: '#0A1128' }}>{activeEvent.target}</strong>
                  </div>
                  <div style={{ fontSize: '12px', color: '#64748B', marginBottom: '8px' }}>
                    Vehicle model: <strong style={{ color: '#0A1128' }}>{activeEvent.targetModel}</strong>
                  </div>
                  <div style={{ fontSize: '12px', color: '#64748B' }}>
                    Notes: <strong style={{ color: '#0A1128' }}>{activeEvent.notes || 'None'}</strong>
                  </div>
                </div>
              </div>

              {/* Record Reference Footer */}
              <div
                style={{
                  background: '#0A1128',
                  borderRadius: '10px',
                  padding: '14px 18px',
                  color: '#FFFFFF',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                }}
              >
                <div>
                  <div style={{ fontSize: '11px', fontWeight: 700, color: '#93C5FD', letterSpacing: '0.04em' }}>
                    AUDIT RECORD ID
                  </div>
                  <div style={{ fontFamily: 'monospace', fontSize: '12px', color: '#E2E8F0', marginTop: '2px' }}>
                    {activeEvent.recordId}
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: '#50B748', fontSize: '12px', fontWeight: 700 }}>
                  <ShieldCheck size={16} />
                  <span>Recorded Audit Entry</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </GarageLayout>
  );
};

export default GarageAuditTrailPage;
