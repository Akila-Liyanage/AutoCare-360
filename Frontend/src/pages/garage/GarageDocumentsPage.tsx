import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  FileText,
  ExternalLink,
  RefreshCw,
  AlertCircle,
  Loader2,
  ShieldCheck,
  Clock,
  Plus,
} from 'lucide-react';
import GarageLayout from '../../components/layout/GarageLayout';
import api from '../../services/api';
import { resolveImageUrl } from '../../utils/imageUrl';
import '../../styles/garage-dashboard.css';

interface GarageDocumentVehicle {
  _id: string;
  registrationNumber: string;
  manufacturer: string;
  model: string;
  manufacturingYear?: number | null;
}

interface GarageDocumentItem {
  _id: string;
  title: string;
  documentType: string;
  description?: string;
  fileName: string;
  originalName?: string;
  fileUrl: string;
  mimeType?: string;
  fileSize?: number;
  issueDate?: string | null;
  expiryDate?: string | null;
  source: 'owner_upload' | 'verified_garage';
  verificationStatus: 'self_reported' | 'pending' | 'verified';
  notes?: string;
  createdAt: string;
  vehicle: GarageDocumentVehicle | null;
}

interface GarageDocumentsApiResponse {
  success: boolean;
  count: number;
  data?: {
    documents?: GarageDocumentItem[];
  };
}

const formatDate = (dateValue?: string | null): string => {
  if (!dateValue) return '—';
  const parsed = new Date(dateValue);
  if (Number.isNaN(parsed.getTime())) return '—';
  return parsed.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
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

const getStatusBadgeStyle = (
  status: GarageDocumentItem['verificationStatus']
): { background: string; color: string; border: string; label: string } => {
  if (status === 'verified') {
    return {
      background: '#EDF8EC',
      color: '#15803D',
      border: '#BBF7D0',
      label: 'Verified',
    };
  }
  if (status === 'pending') {
    return {
      background: '#FFFBEB',
      color: '#92400E',
      border: '#FDE68A',
      label: 'Pending',
    };
  }
  return {
    background: '#F1F5F9',
    color: '#475569',
    border: '#CBD5E1',
    label: 'Self Reported',
  };
};

export const GarageDocumentsPage: React.FC = () => {
  const [documents, setDocuments] = useState<GarageDocumentItem[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleOpenDocument = async (doc: GarageDocumentItem) => {
    if (openingId) return;
    setErrorMessage(null);

    if (doc.fileUrl && /^https?:\/\//i.test(doc.fileUrl.trim())) {
      const externalUrl = resolveImageUrl(doc.fileUrl);
      if (externalUrl) {
        window.open(externalUrl, '_blank', 'noopener,noreferrer');
      }
      return;
    }

    setOpeningId(doc._id);
    try {
      const res = await api.get<Blob>(`/documents/${doc._id}/file`, {
        responseType: 'blob',
      });
      const blobUrl = URL.createObjectURL(res.data);
      const opened = window.open(blobUrl, '_blank', 'noopener,noreferrer');
      if (!opened) {
        const link = document.createElement('a');
        link.href = blobUrl;
        link.download = doc.originalName || doc.fileName || 'document';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
      }
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
    } catch (err: unknown) {
      setErrorMessage(
        extractErrorMessage(err, 'Unable to open this private document. Please verify your permissions.')
      );
    } finally {
      setOpeningId(null);
    }
  };

  const refreshDocuments = useCallback(async () => {
    setIsRefreshing(true);
    setErrorMessage(null);
    try {
      const res = await api.get<GarageDocumentsApiResponse>('/garage/documents');
      const list = Array.isArray(res.data?.data?.documents) ? res.data.data.documents : [];
      setDocuments(list);
    } catch (err: unknown) {
      setErrorMessage(
        extractErrorMessage(err, 'Unable to load garage documents. Please try again.')
      );
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    let isMounted = true;

    api
      .get<GarageDocumentsApiResponse>('/garage/documents')
      .then((res) => {
        if (!isMounted) return;
        const list = Array.isArray(res.data?.data?.documents) ? res.data.data.documents : [];
        setDocuments(list);
        setErrorMessage(null);
      })
      .catch((err: unknown) => {
        if (!isMounted) return;
        setErrorMessage(
          extractErrorMessage(err, 'Unable to load garage documents. Please try again.')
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

  return (
    <GarageLayout activeItem="Documents" breadcrumbCurrent="Documents">
        <div
          className="autocare-garage-title-row"
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '16px',
            flexWrap: 'wrap',
          }}
        >
          <div>
            <h1 className="autocare-garage-main-title">Garage Documents</h1>
            <p className="autocare-garage-main-subtitle">
              Verified service invoices, inspection reports, and vehicle documents uploaded by your workshop.
            </p>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={refreshDocuments}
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

            <Link
              to="/garage/maintenance/new"
              style={{
                background: '#0056A2',
                borderRadius: '8px',
                padding: '9px 15px',
                color: '#FFFFFF',
                fontWeight: 700,
                fontSize: '13px',
                textDecoration: 'none',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                boxShadow: '0 2px 8px rgba(0, 86, 162, 0.2)',
              }}
            >
              <Plus size={15} />
              <span>Attach via Maintenance Record</span>
            </Link>
          </div>
        </div>

        {errorMessage && (
          <div
            role="alert"
            style={{
              marginTop: '16px',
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
              onClick={refreshDocuments}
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

        <div
          style={{
            background: '#FFFFFF',
            borderRadius: '14px',
            border: '1px solid #DCE5EF',
            boxShadow: '0 2px 8px rgba(18, 52, 90, 0.04)',
            marginTop: '20px',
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
              gap: '8px',
            }}
          >
            <span style={{ fontSize: '14px', fontWeight: 700, color: '#15263D' }}>
              Workshop Verified Documents
            </span>
            <span style={{ fontSize: '12.5px', fontWeight: 600, color: '#617187' }}>
              {isLoading
                ? 'Loading...'
                : `${documents.length} document${documents.length === 1 ? '' : 's'}`}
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
                Loading workshop documents...
              </span>
            </div>
          ) : documents.length === 0 ? (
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
                <FileText size={26} />
              </div>
              <h2 style={{ fontSize: '17px', fontWeight: 700, color: '#15263D', margin: '0 0 8px 0' }}>
                No Garage Documents Yet
              </h2>
              <p
                style={{
                  color: '#617187',
                  fontSize: '13.5px',
                  maxWidth: '460px',
                  margin: '0 auto 18px auto',
                  lineHeight: 1.5,
                }}
              >
                Documents uploaded or attached by your workshop during customer maintenance records will appear here.
              </p>
              <Link
                to="/garage/maintenance/new"
                style={{
                  background: '#0056A2',
                  color: '#FFFFFF',
                  borderRadius: '8px',
                  padding: '9px 16px',
                  fontSize: '13px',
                  fontWeight: 700,
                  textDecoration: 'none',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                }}
              >
                <Plus size={15} />
                <span>Add Maintenance Record</span>
              </Link>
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
                      Document
                    </th>
                    <th style={{ padding: '12px 16px', color: '#475569', fontSize: '11.5px', fontWeight: 700, textTransform: 'uppercase' }}>
                      Type
                    </th>
                    <th style={{ padding: '12px 16px', color: '#475569', fontSize: '11.5px', fontWeight: 700, textTransform: 'uppercase' }}>
                      Vehicle
                    </th>
                    <th style={{ padding: '12px 16px', color: '#475569', fontSize: '11.5px', fontWeight: 700, textTransform: 'uppercase' }}>
                      Issued / Expiry
                    </th>
                    <th style={{ padding: '12px 16px', color: '#475569', fontSize: '11.5px', fontWeight: 700, textTransform: 'uppercase' }}>
                      Status
                    </th>
                    <th style={{ padding: '12px 16px', color: '#475569', fontSize: '11.5px', fontWeight: 700, textTransform: 'uppercase', textAlign: 'right' }}>
                      File
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {documents.map((doc) => {
                    const statusBadge = getStatusBadgeStyle(doc.verificationStatus);
                    const resolvedUrl = resolveImageUrl(doc.fileUrl);

                    return (
                      <tr
                        key={doc._id}
                        style={{ borderBottom: '1px solid #F1F5F9', verticalAlign: 'middle' }}
                      >
                        <td style={{ padding: '14px 16px', maxWidth: '300px' }}>
                          <div style={{ fontWeight: 700, color: '#15263D', marginBottom: '2px' }}>
                            {doc.title}
                          </div>
                          <div style={{ fontSize: '12px', color: '#64748B', wordBreak: 'break-word' }}>
                            {doc.originalName || doc.fileName}
                          </div>
                        </td>

                        <td style={{ padding: '14px 16px', whiteSpace: 'nowrap' }}>
                          <span
                            style={{
                              display: 'inline-block',
                              padding: '3px 9px',
                              borderRadius: '9999px',
                              background: '#EFF6FF',
                              color: '#0056A2',
                              fontSize: '11.5px',
                              fontWeight: 700,
                            }}
                          >
                            {doc.documentType}
                          </span>
                        </td>

                        <td style={{ padding: '14px 16px', whiteSpace: 'nowrap' }}>
                          {doc.vehicle ? (
                            <div>
                              <div style={{ fontWeight: 700, color: '#15263D' }}>
                                {doc.vehicle.registrationNumber}
                              </div>
                              <div style={{ fontSize: '12px', color: '#64748B' }}>
                                {doc.vehicle.manufacturer} {doc.vehicle.model}
                                {doc.vehicle.manufacturingYear
                                  ? ` (${doc.vehicle.manufacturingYear})`
                                  : ''}
                              </div>
                            </div>
                          ) : (
                            <span style={{ color: '#94A3B8' }}>—</span>
                          )}
                        </td>

                        <td style={{ padding: '14px 16px', whiteSpace: 'nowrap', color: '#334155' }}>
                          <div>Issued: {formatDate(doc.issueDate || doc.createdAt)}</div>
                          {doc.expiryDate && (
                            <div style={{ fontSize: '12px', color: '#64748B' }}>
                              Expires: {formatDate(doc.expiryDate)}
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
                              background: statusBadge.background,
                              color: statusBadge.color,
                              border: `1px solid ${statusBadge.border}`,
                              fontSize: '11.5px',
                              fontWeight: 700,
                            }}
                          >
                            {doc.verificationStatus === 'verified' ? (
                              <ShieldCheck size={12} />
                            ) : (
                              <Clock size={12} />
                            )}
                            <span>{statusBadge.label}</span>
                          </span>
                        </td>

                        <td style={{ padding: '14px 16px', whiteSpace: 'nowrap', textAlign: 'right' }}>
                          {resolvedUrl ? (
                            <button
                              type="button"
                              onClick={() => handleOpenDocument(doc)}
                              disabled={openingId === doc._id}
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '6px',
                                padding: '6px 12px',
                                borderRadius: '7px',
                                border: '1px solid #CBD5E1',
                                background: '#FFFFFF',
                                color: '#0056A2',
                                fontWeight: 600,
                                fontSize: '12.5px',
                                cursor: openingId === doc._id ? 'not-allowed' : 'pointer',
                                opacity: openingId === doc._id ? 0.65 : 1,
                              }}
                            >
                              <ExternalLink size={13} />
                              <span>{openingId === doc._id ? 'Opening...' : 'View File'}</span>
                            </button>
                          ) : (
                            <span style={{ fontSize: '12px', color: '#94A3B8' }}>No file URL</span>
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

export default GarageDocumentsPage;
