import React, { useState, useCallback } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { QRCodeSVG } from 'qrcode.react';
import {
  ArrowLeft,
  CheckCircle2,
  AlertCircle,
  Download,
  Printer,
  Share2,
  X,
  QrCode,
  Link as LinkIcon,
  ShieldCheck,
  ExternalLink
} from 'lucide-react';
import Navbar from '../../components/layout/Navbar';
import Footer from '../../components/layout/Footer';
import { useAuth } from '../../hooks/useAuth';
import { getMyVehicles, type Vehicle } from '../../services/vehicleService';
import {
  createShareLink,
  getShareLinks,
  SHARE_SECTION_OPTIONS,
  type ShareAllowedSection,
  type ShareLinkPermissionLevel
} from '../../services/shareLinkService';
import {
  saveQRShareDraft,
  loadQRShareDraft,
  clearQRShareDraft,
  type QRSharePurpose,
} from '../../utils/shareDraftStorage';
import '../../styles/qr-sharing.css';

interface ToastState {
  message: string;
  type: 'success' | 'info' | 'error';
}

const DEFAULT_QR_DRAFT_FIELDS = {
  purpose: 'Vehicle sale' as QRSharePurpose,
  permissionScope: 'limited' as ShareLinkPermissionLevel,
  selectedSections: ['services'] as ShareAllowedSection[],
  durationHours: 48,
  scanLimit: '10 scans',
};

interface RecentQRCodeItem {
  id: string;
  purpose: string;
  date: string;
  scans: string;
  status: 'Expired' | 'Revoked' | 'Active';
}

export const QRCodeSharingPage: React.FC = () => {
  const { user } = useAuth();
  const ownerId = user?._id;
  const navigate = useNavigate();

  // Registered vehicles state
  const [vehiclesList, setVehiclesList] = useState<Vehicle[]>([]);
  const [isLoadingVehicles, setIsLoadingVehicles] = useState<boolean>(true);
  const [selectedVehicleId, setSelectedVehicleId] = useState<string>('');
  const [hasSavedDraft, setHasSavedDraft] = useState<boolean>(false);

  // Sharing Purpose state (BR-05)
  const [purpose, setPurpose] = useState<QRSharePurpose>(
    DEFAULT_QR_DRAFT_FIELDS.purpose
  );

  // Vehicle & Record scope state (BR-06)
  const [vehicle, setVehicle] = useState<string>('');
  const [permissionScope, setPermissionScope] = useState<ShareLinkPermissionLevel>(
    DEFAULT_QR_DRAFT_FIELDS.permissionScope
  );
  const [selectedSections, setSelectedSections] = useState<ShareAllowedSection[]>([
    ...DEFAULT_QR_DRAFT_FIELDS.selectedSections,
  ]);

  // Limits state (BR-05, BRULE-03)
  const [durationHours, setDurationHours] = useState<number>(
    DEFAULT_QR_DRAFT_FIELDS.durationHours
  );
  const [scanLimit, setScanLimit] = useState(DEFAULT_QR_DRAFT_FIELDS.scanLimit);
  const [recipientName, setRecipientName] = useState('Prospective Buyer');

  // Recent QR codes (real backend history only — never seeded with fake entries)
  const [recentCodes, setRecentCodes] = useState<RecentQRCodeItem[]>([]);
  const [isLoadingHistory, setIsLoadingHistory] = useState<boolean>(true);

  // Dynamic QR Payload state (real backend-generated token only — null until created)
  const [qrToken, setQrToken] = useState<string | null>(null);
  const [activeExpiryHours, setActiveExpiryHours] = useState<number>(DEFAULT_QR_DRAFT_FIELDS.durationHours);
  const [isGenerating, setIsGenerating] = useState<boolean>(false);

  const applyDraftForVehicle = useCallback(
    (targetVehicleId: string) => {
      const savedDraft = loadQRShareDraft(ownerId, targetVehicleId);
      if (savedDraft) {
        setPurpose(savedDraft.purpose);
        setPermissionScope(savedDraft.permissionLevel);
        setSelectedSections(
          savedDraft.allowedSections.length > 0
            ? savedDraft.allowedSections
            : [...DEFAULT_QR_DRAFT_FIELDS.selectedSections]
        );
        setDurationHours(savedDraft.durationHours);
        setScanLimit(savedDraft.scanLimit || DEFAULT_QR_DRAFT_FIELDS.scanLimit);
        setHasSavedDraft(true);
      } else {
        setPurpose(DEFAULT_QR_DRAFT_FIELDS.purpose);
        setPermissionScope(DEFAULT_QR_DRAFT_FIELDS.permissionScope);
        setSelectedSections([...DEFAULT_QR_DRAFT_FIELDS.selectedSections]);
        setDurationHours(DEFAULT_QR_DRAFT_FIELDS.durationHours);
        setScanLimit(DEFAULT_QR_DRAFT_FIELDS.scanLimit);
        setHasSavedDraft(false);
      }
    },
    [ownerId]
  );

  // Load real user vehicles and recent share links on mount
  React.useEffect(() => {
    let isMounted = true;

    getMyVehicles()
      .then((vehicles) => {
        if (!isMounted) return;
        const list = Array.isArray(vehicles) ? vehicles : [];
        setVehiclesList(list);
        if (list.length > 0) {
          setSelectedVehicleId(list[0]._id);
          setVehicle(`${list[0].registrationNumber} · ${list[0].manufacturer} ${list[0].model}`);
          applyDraftForVehicle(list[0]._id);
        } else {
          setSelectedVehicleId('');
          setVehicle('');
        }
      })
      .catch(() => {
        if (!isMounted) return;
        setVehiclesList([]);
        setSelectedVehicleId('');
        setVehicle('');
      })
      .finally(() => {
        if (isMounted) setIsLoadingVehicles(false);
      });

    getShareLinks()
      .then((links) => {
        if (!isMounted) return;
        if (Array.isArray(links) && links.length > 0) {
          const mapped: RecentQRCodeItem[] = links.slice(0, 5).map((l) => ({
            id: l._id,
            purpose: l.purpose || 'Vehicle verification',
            date: new Date(l.createdAt).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }),
            scans: `${l.viewCount} / ${l.maxViews || 10} scans`,
            status: l.status === 'active' ? 'Active' : l.status === 'expired' ? 'Expired' : 'Revoked',
          }));
          setRecentCodes(mapped);
        } else {
          setRecentCodes([]);
        }
      })
      .catch(() => {
        if (isMounted) setRecentCodes([]);
      })
      .finally(() => {
        if (isMounted) setIsLoadingHistory(false);
      });

    return () => {
      isMounted = false;
    };
  }, [applyDraftForVehicle]);

  // Toast feedback state
  const [toast, setToast] = useState<ToastState | null>(null);

  const showToast = (message: string, type: 'success' | 'info' | 'error' = 'success') => {
    setToast({ message, type });
    setTimeout(() => {
      setToast(null);
    }, 4000);
  };

  // Extract vehicle number or short title
  const vehicleNumber = vehicle.includes('·') ? vehicle.split('·')[0].trim() : vehicle;

  const handlePurposeSelect = (selected: 'Vehicle sale' | 'Insurance inspection' | 'Vehicle verification') => {
    setPurpose(selected);
    if (selected === 'Vehicle sale') {
      setRecipientName('Prospective Buyer');
      setPermissionScope('limited');
    } else if (selected === 'Insurance inspection') {
      setRecipientName('Insurance Inspector');
      setPermissionScope('limited');
    } else {
      setRecipientName('Verification Officer');
      setPermissionScope('limited');
    }
  };

  const handleSaveDraft = () => {
    if (!selectedVehicleId) {
      showToast('Select a vehicle before saving a QR draft.', 'error');
      return;
    }

    const result = saveQRShareDraft(ownerId, selectedVehicleId, {
      purpose,
      permissionLevel: permissionScope,
      allowedSections: selectedSections,
      durationHours,
      scanLimit,
    });

    if (!result.ok) {
      showToast(result.error, 'error');
      return;
    }

    setHasSavedDraft(true);
    showToast(`Draft QR configuration saved locally for ${vehicleNumber} (${purpose}).`, 'success');
  };

  const handleDiscardDraft = () => {
    if (!selectedVehicleId) return;
    clearQRShareDraft(ownerId, selectedVehicleId);
    applyDraftForVehicle(selectedVehicleId);
    showToast(`Saved QR draft discarded for ${vehicleNumber}.`, 'info');
  };

  const handleSectionToggle = (section: ShareAllowedSection) => {
    setSelectedSections((prev) =>
      prev.includes(section)
        ? prev.filter((item) => item !== section)
        : [...prev, section]
    );
  };

  const handleGenerateQR = async () => {
    const targetVehicle = vehiclesList.find((v) => v._id === selectedVehicleId);
    if (!targetVehicle) {
      showToast('No vehicles available. Add a vehicle before generating a QR share link.', 'error');
      return;
    }

    if (permissionScope === 'selected' && selectedSections.length === 0) {
      showToast('Select at least one section for Selected Records QR sharing.', 'info');
      return;
    }

    try {
      setIsGenerating(true);
      const parsedLimit = parseInt(scanLimit, 10) || 10;
      const expiresDate = new Date(Date.now() + durationHours * 3600 * 1000).toISOString();

      const res = await createShareLink({
        vehicleId: targetVehicle._id,
        recipientName: recipientName.trim() || (purpose === 'Vehicle sale' ? 'Prospective Buyer' : 'Verification Officer'),
        purpose: purpose,
        permissionLevel: permissionScope,
        allowedSections: permissionScope === 'selected' ? selectedSections : [],
        expiresAt: expiresDate,
        maxViews: parsedLimit,
      });

      const token = res?.rawToken;
      if (!token) {
        throw new Error('Server did not return a valid share token. Please try again.');
      }

      setQrToken(token);
      setActiveExpiryHours(durationHours);

      const newRecentItem: RecentQRCodeItem = {
        id: res.shareLink._id,
        purpose,
        date: new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }),
        scans: `0 / ${parsedLimit} scans`,
        status: 'Active',
      };
      setRecentCodes((prev) => [newRecentItem, ...prev.slice(0, 4)]);
      clearQRShareDraft(ownerId, targetVehicle._id);
      setHasSavedDraft(false);
      showToast(`Purpose-bound QR code generated for ${purpose}!`, 'success');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to generate QR code.';
      showToast(msg, 'error');
    } finally {
      setIsGenerating(false);
    }
  };

  const handleDownload = () => {
    if (!qrToken) {
      showToast('Generate a QR share link first before downloading.', 'info');
      return;
    }
    const svg = document.getElementById('autocare-qr-code-svg');
    if (!svg) {
      showToast('QR code asset not ready for download.', 'info');
      return;
    }

    try {
      const svgData = new XMLSerializer().serializeToString(svg);
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      const img = new Image();

      img.onload = () => {
        canvas.width = img.width + 48;
        canvas.height = img.height + 48;
        if (ctx) {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 24, 24);
          const pngUrl = canvas.toDataURL('image/png');
          const downloadLink = document.createElement('a');
          downloadLink.href = pngUrl;
          downloadLink.download = `autocare-qr-${purpose.toLowerCase().replace(/\s+/g, '-')}.png`;
          document.body.appendChild(downloadLink);
          downloadLink.click();
          document.body.removeChild(downloadLink);
        }
      };

      img.src = 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(svgData)));
      showToast('QR code downloaded successfully as PNG image!', 'success');
    } catch {
      showToast('Failed to export QR code image.', 'error');
    }
  };

  const handlePrint = () => {
    if (!qrToken) {
      showToast('Generate a QR share link first before printing.', 'info');
      return;
    }
    showToast('Opening browser print dialogue for QR certificate...', 'info');
    setTimeout(() => {
      window.print();
    }, 400);
  };

  const handleShare = () => {
    if (!qrToken) {
      showToast('Generate a QR share link first before copying.', 'info');
      return;
    }
    const verificationUrl = `${window.location.origin}/buyer-qr?token=${qrToken}`;
    if (navigator?.clipboard?.writeText) {
      navigator.clipboard.writeText(verificationUrl).catch(() => { });
    }
    showToast(`QR verification link copied to clipboard: ${verificationUrl}`, 'success');
  };

  const fullQrPayload = qrToken ? `${window.location.origin}/buyer-qr?token=${qrToken}` : '';

  return (
    <div className="autocare-qr-page">
      <Navbar />

      <main className="autocare-qr-main">
        <div className="autocare-qr-container">
          {/* Breadcrumb / Back Link */}
          <div className="autocare-qr-back-nav">
            <button
              type="button"
              className="autocare-qr-back-btn"
              onClick={() => navigate(selectedVehicleId ? `/vehicles/${selectedVehicleId}` : '/vehicles')}
              title={selectedVehicleId ? 'Return to vehicle details' : 'Return to My Vehicles'}
            >
              <ArrowLeft size={16} />
              <span>{selectedVehicleId ? 'Back to vehicle details' : 'Back to My Vehicles'}</span>
            </button>
          </div>

          {/* Top Header Row matching Figma */}
          <header className="autocare-qr-header-row">
            <div className="autocare-qr-title-group">
              <h1 className="autocare-qr-title">QR Code Sharing</h1>
              <p className="autocare-qr-subtitle">
                Create purpose-bound QR access for verified vehicle records.
              </p>
            </div>

            <div className="autocare-qr-header-actions">
              <Link
                to="/sharing/permissions"
                className="autocare-qr-btn-draft"
                style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '6px' }}
                title="Manage access permissions"
              >
                <ShieldCheck size={14} />
                <span>Access permissions</span>
              </Link>

              <Link
                to="/sharing/secure-link"
                className="autocare-qr-btn-draft"
                style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '6px' }}
                title="Navigate to Secure Link Sharing"
              >
                <LinkIcon size={14} />
                <span>Secure Link</span>
              </Link>

              <button
                type="button"
                className="autocare-qr-btn-draft"
                onClick={handleSaveDraft}
              >
                Save draft
              </button>

              {hasSavedDraft && (
                <button
                  type="button"
                  className="autocare-qr-btn-draft"
                  onClick={handleDiscardDraft}
                  title="Discard saved local QR draft for this vehicle"
                >
                  Discard draft
                </button>
              )}

              <button
                type="button"
                className="autocare-qr-btn-generate"
                onClick={handleGenerateQR}
                disabled={isGenerating || isLoadingVehicles || !selectedVehicleId}
                style={{
                  opacity: isGenerating || isLoadingVehicles || !selectedVehicleId ? 0.65 : 1,
                  cursor: isGenerating || isLoadingVehicles || !selectedVehicleId ? 'not-allowed' : 'pointer',
                }}
              >
                <QrCode size={16} />
                <span>{isGenerating ? 'Generating...' : 'Generate QR code'}</span>
              </button>
            </div>
          </header>

          {/* 2-Column Grid Layout */}
          <div className="autocare-qr-grid">
            {/* Left Form Column */}
            <div className="autocare-qr-form-column">
              {/* Card 1: Sharing Purpose Chips */}
              <section className="autocare-qr-card" aria-label="Sharing Purpose Selection">
                <h2 className="autocare-qr-card-title">Sharing purpose</h2>

                <div className="autocare-qr-chips-row">
                  <button
                    type="button"
                    className={`autocare-qr-chip ${purpose === 'Vehicle sale' ? 'is-active' : ''}`}
                    onClick={() => handlePurposeSelect('Vehicle sale')}
                  >
                    Vehicle sale
                  </button>

                  <button
                    type="button"
                    className={`autocare-qr-chip ${purpose === 'Insurance inspection' ? 'is-active' : ''
                      }`}
                    onClick={() => handlePurposeSelect('Insurance inspection')}
                  >
                    Insurance inspection
                  </button>

                  <button
                    type="button"
                    className={`autocare-qr-chip ${purpose === 'Vehicle verification' ? 'is-active' : ''
                      }`}
                    onClick={() => handlePurposeSelect('Vehicle verification')}
                  >
                    Vehicle verification
                  </button>
                </div>
              </section>

              {/* Card 2: Vehicle & record scope (BR-06) */}
              <section className="autocare-qr-card" aria-label="Vehicle and Record Scope">
                <h2 className="autocare-qr-card-title">Vehicle &amp; Record Scope (BR-06)</h2>

                <div className="autocare-qr-form-group">
                  <label htmlFor="qr-vehicle-select" className="autocare-qr-label">
                    Select Vehicle
                  </label>
                  {isLoadingVehicles ? (
                    <p style={{ margin: '6px 0 0', fontSize: '13px', color: '#64748b' }}>
                      Loading your vehicles...
                    </p>
                  ) : vehiclesList.length > 0 ? (
                    <select
                      id="qr-vehicle-select"
                      className="autocare-field-select"
                      value={selectedVehicleId}
                      onChange={(e) => {
                        const nextId = e.target.value;
                        setSelectedVehicleId(nextId);
                        const v = vehiclesList.find((item) => item._id === nextId);
                        if (v) setVehicle(`${v.registrationNumber} · ${v.manufacturer} ${v.model}`);
                        setQrToken(null);
                        applyDraftForVehicle(nextId);
                      }}
                    >
                      {vehiclesList.map((v) => (
                        <option key={v._id} value={v._id}>
                          {v.registrationNumber} - {v.manufacturer} {v.model} ({v.manufacturingYear})
                        </option>
                      ))}
                    </select>
                  ) : (
                    <div
                      style={{
                        padding: '12px 14px',
                        borderRadius: '8px',
                        border: '1px solid #e2e8f0',
                        background: '#f8fafc',
                        fontSize: '13px',
                        color: '#475569',
                      }}
                    >
                      No vehicles available.{' '}
                      <Link to="/vehicles/add" style={{ color: '#0056a2', fontWeight: 600 }}>
                        Add a vehicle
                      </Link>{' '}
                      to create a QR share link.
                    </div>
                  )}
                </div>

                <div className="autocare-qr-form-group has-spacing">
                  <label htmlFor="qr-records-select" className="autocare-qr-label">
                    Permission Scope (BR-06)
                  </label>
                  <select
                    id="qr-records-select"
                    className="autocare-field-select"
                    value={permissionScope}
                    onChange={(e) => setPermissionScope(e.target.value as ShareLinkPermissionLevel)}
                  >
                    <option value="limited">Limited Access (Buyer Default - Costs &amp; Owner Masked)</option>
                    <option value="full">Full Access (Complete History, Costs &amp; Documents)</option>
                    <option value="selected">Selected Records (Specific milestones only)</option>
                  </select>
                </div>

                {permissionScope === 'selected' && (
                  <div className="autocare-qr-form-group has-spacing">
                    <span className="autocare-qr-label">Allowed Sections (Select at least one)</span>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '6px' }}>
                      {SHARE_SECTION_OPTIONS.map((option) => (
                        <label
                          key={option.value}
                          style={{
                            display: 'flex',
                            alignItems: 'flex-start',
                            gap: '8px',
                            fontSize: '13px',
                            color: '#1e293b',
                            cursor: 'pointer',
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={selectedSections.includes(option.value)}
                            onChange={() => handleSectionToggle(option.value)}
                            style={{ marginTop: '3px' }}
                          />
                          <span>
                            <strong>{option.label}</strong>
                            <small style={{ display: 'block', color: '#64748b', fontSize: '11.5px' }}>
                              {option.description}
                            </small>
                          </span>
                        </label>
                      ))}
                    </div>
                    {selectedSections.length === 0 && (
                      <p role="alert" style={{ margin: '8px 0 0', fontSize: '12px', color: '#dc2626', fontWeight: 600 }}>
                        Select at least one section to generate a Selected Records QR code.
                      </p>
                    )}
                  </div>
                )}
              </section>

              {/* Card 3: Limits (BR-05, BRULE-03) */}
              <section className="autocare-qr-card" aria-label="Access Limits">
                <h2 className="autocare-qr-card-title">Access Limits &amp; Expiry (BRULE-03)</h2>

                <div className="autocare-qr-field-row-3">
                  <div className="autocare-qr-form-group">
                    <label htmlFor="qr-expiration-select" className="autocare-qr-label">
                      Expiration Duration
                    </label>
                    <select
                      id="qr-expiration-select"
                      className="autocare-field-select"
                      value={durationHours}
                      onChange={(e) => setDurationHours(Number(e.target.value))}
                    >
                      <option value={24}>24 Hours (1 Day)</option>
                      <option value={48}>48 Hours (2 Days - Recommended)</option>
                      <option value={168}>7 Days (1 Week)</option>
                      <option value={720}>30 Days (1 Month)</option>
                    </select>
                  </div>

                  <div className="autocare-qr-form-group">
                    <label htmlFor="qr-scanlimit-input" className="autocare-qr-label">
                      Scan limit
                    </label>
                    <input
                      id="qr-scanlimit-input"
                      type="text"
                      className="autocare-qr-input"
                      value={scanLimit}
                      onChange={(e) => setScanLimit(e.target.value)}
                      placeholder="e.g. 10 scans"
                    />
                  </div>

                  <div className="autocare-qr-form-group">
                    <label htmlFor="qr-recipient-input" className="autocare-qr-label">
                      Recipient / Buyer Name
                    </label>
                    <input
                      id="qr-recipient-input"
                      type="text"
                      className="autocare-qr-input"
                      value={recipientName}
                      onChange={(e) => setRecipientName(e.target.value)}
                      placeholder="e.g. Prospective Buyer"
                    />
                  </div>
                </div>
              </section>

              {/* Card 4: Recent QR codes */}
              <section className="autocare-qr-card" aria-label="Recent QR Codes">
                <h2 className="autocare-qr-card-title">Recent QR codes</h2>

                {isLoadingHistory ? (
                  <p style={{ margin: '8px 0 0', fontSize: '13px', color: '#64748b' }}>
                    Loading QR share history...
                  </p>
                ) : recentCodes.length === 0 ? (
                  <div
                    style={{
                      padding: '18px 14px',
                      textAlign: 'center',
                      borderRadius: '8px',
                      border: '1px dashed #cbd5e1',
                      background: '#f8fafc',
                      color: '#64748b',
                      fontSize: '13px',
                    }}
                  >
                    No QR share links have been created yet.
                  </div>
                ) : (
                  <div className="autocare-qr-recent-table">
                    {recentCodes.map((item) => (
                      <div key={item.id} className="autocare-qr-recent-row">
                        <span className="autocare-qr-col-purpose">{item.purpose}</span>
                        <span className="autocare-qr-col-date">{item.date}</span>
                        <span className="autocare-qr-col-scans">{item.scans}</span>
                        <span
                          className={`autocare-qr-col-status is-${item.status.toLowerCase()}`}
                        >
                          {item.status}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>

            {/* Right Side Column (Generated QR Preview Card) */}
            <aside className="autocare-qr-side-column" aria-label="Generated QR Code Preview">
              <div className="autocare-qr-preview-card">
                <div className="autocare-qr-preview-header">
                  <h2 className="autocare-qr-preview-title">Generated QR preview</h2>
                </div>

                {qrToken ? (
                  <>
                    <div className="autocare-qr-visual-frame">
                      <QRCodeSVG
                        id="autocare-qr-code-svg"
                        value={fullQrPayload}
                        size={210}
                        level="H"
                        includeMargin={true}
                        fgColor="#0f172a"
                        bgColor="#ffffff"
                      />
                    </div>

                    <div className="autocare-qr-preview-label">
                      {vehicleNumber} · {purpose}
                    </div>

                    <div className="autocare-qr-expiry-badge">
                      EXPIRES IN {activeExpiryHours} HOURS
                    </div>

                    <div className="autocare-qr-preview-actions">
                      <button
                        type="button"
                        className="autocare-qr-btn-action is-primary"
                        onClick={handleDownload}
                        title="Download QR code image"
                      >
                        <Download size={14} />
                        <span>Download</span>
                      </button>

                      <Link
                        to={`/buyer-qr?token=${qrToken}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="autocare-qr-btn-action"
                        title="Preview Buyer Shared Record View"
                        style={{ textDecoration: 'none' }}
                      >
                        <ExternalLink size={14} />
                        <span>Preview</span>
                      </Link>

                      <button
                        type="button"
                        className="autocare-qr-btn-action"
                        onClick={handlePrint}
                        title="Print QR code"
                      >
                        <Printer size={14} />
                        <span>Print</span>
                      </button>

                      <button
                        type="button"
                        className="autocare-qr-btn-action"
                        onClick={handleShare}
                        title="Share verification link"
                      >
                        <Share2 size={14} />
                        <span>Share</span>
                      </button>
                    </div>
                  </>
                ) : (
                  <div
                    style={{
                      padding: '28px 18px',
                      textAlign: 'center',
                      borderRadius: '12px',
                      border: '1px dashed #cbd5e1',
                      background: '#f8fafc',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: '12px',
                    }}
                  >
                    <QrCode size={40} color="#94a3b8" />
                    <p style={{ margin: 0, fontSize: '13.5px', fontWeight: 600, color: '#1e293b' }}>
                      {vehiclesList.length === 0 && !isLoadingVehicles
                        ? 'No vehicles available.'
                        : 'No active QR share generated yet.'}
                    </p>
                    <p style={{ margin: 0, fontSize: '12.5px', color: '#64748b', lineHeight: 1.5 }}>
                      {vehiclesList.length === 0 && !isLoadingVehicles
                        ? 'Register a vehicle first to create a purpose-bound QR share link.'
                        : 'Configure your sharing scope and create a real backend-verified QR share link.'}
                    </p>
                    {vehiclesList.length > 0 && (
                      <button
                        type="button"
                        className="autocare-qr-btn-generate"
                        onClick={handleGenerateQR}
                        disabled={isGenerating || !selectedVehicleId}
                        style={{
                          marginTop: '4px',
                          opacity: isGenerating || !selectedVehicleId ? 0.65 : 1,
                          cursor: isGenerating || !selectedVehicleId ? 'not-allowed' : 'pointer',
                        }}
                      >
                        <QrCode size={15} />
                        <span>{isGenerating ? 'Creating Share...' : 'Create QR Share'}</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            </aside>
          </div>
        </div>
      </main>

      {/* Floating Toast Notification */}
      {toast && (
        <div
          className={`autocare-qr-toast is-${toast.type}`}
          role="alert"
          aria-live="polite"
        >
          {toast.type === 'success' ? (
            <CheckCircle2 size={18} color="#22c55e" />
          ) : toast.type === 'error' ? (
            <AlertCircle size={18} color="#ef4444" />
          ) : (
            <AlertCircle size={18} color="#38bdf8" />
          )}
          <span>{toast.message}</span>
          <button
            type="button"
            className="autocare-qr-toast-close"
            onClick={() => setToast(null)}
            aria-label="Dismiss message"
          >
            <X size={16} />
          </button>
        </div>
      )}

      <Footer />
    </div>
  );
};

export default QRCodeSharingPage;
