import React, { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { QRCodeSVG } from 'qrcode.react';
import {
  Lock,
  CheckCircle2,
  AlertCircle,
  Search,
  ShieldCheck,
  Upload,
  QrCode,
  Copy,
  Printer,
  RefreshCw,
  ArrowLeft,
} from 'lucide-react';
import GarageLayout from '../../components/layout/GarageLayout';
import api from '../../services/api';
import { identifiersEqual } from '../../utils/vehicleIdentifier';
import '../../styles/garage-dashboard.css';

const SERVICE_TYPE_OPTIONS = [
  'Routine Maintenance',
  'Oil & Filter Change',
  'Braking System',
  'Tires & Wheel Alignment',
  'Electrical & Battery',
  'Transmission & Drivetrain',
  'Suspension & Steering',
  'Air Conditioning & Heating',
  'Inspection & Diagnostics',
  'Body & Paint',
  'General Repair',
  'Other',
] as const;

interface LookupVehicleResponse {
  success?: boolean;
  data?: {
    vehicle?: {
      _id?: string;
      registrationNumber?: string;
      vin?: string;
      manufacturer?: string;
      model?: string;
      manufacturingYear?: number;
      currentMileage?: number;
      status?: string;
      ownerId?: {
        fullName?: string;
      };
    };
  };
}

interface GarageRecordOption {
  _id: string;
  serviceType: string;
  serviceDate: string;
  mileage: number;
  workPerformed?: string;
  recordSource?: string;
  invoiceId?: string | null;
  vehicleId?: string | { _id?: string };
}

interface GarageRecordsResponse {
  success?: boolean;
  data?: {
    records?: GarageRecordOption[];
  };
}

interface SelectedInvoiceVehicle {
  _id: string;
  registrationNumber: string;
  vin?: string;
  manufacturer: string;
  model: string;
  manufacturingYear?: number;
  currentMileage?: number;
  ownerName?: string;
}

interface CreatedInvoiceResponse {
  success?: boolean;
  message?: string;
  data?: {
    invoice?: {
      _id?: string;
      invoiceNumber?: string;
      totalAmount?: number;
    };
  };
}

interface CreateImportTokenResponse {
  success?: boolean;
  message?: string;
  data?: {
    token?: string;
    expiresAt?: string;
    invoiceId?: string;
  };
}

interface IssuedInvoiceSnapshot {
  _id: string;
  invoiceNumber: string;
  vehicleRegistration: string;
  vehicleLabel: string;
  serviceDate: string;
  serviceType: string;
  mileage: number;
  technicianName: string;
  workPerformed: string;
  partsReplaced: string[];
  partsCost: number;
  labourCost: number;
  taxAmount: number;
  totalAmount: number;
}

interface QrTokenState {
  token: string;
  expiresAt: string;
}

const OBJECT_ID_REGEX = /^[a-f\d]{24}$/i;

const isValidObjectId = (value?: string | null): value is string =>
  typeof value === 'string' && OBJECT_ID_REGEX.test(value);

const extractApiErrorMessage = (err: unknown, fallback: string): string => {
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

const parsePartsSummaryToArray = (raw: string): string[] =>
  raw
    .split(/[\n,]+/)
    .map((entry) => entry.trim())
    .filter(Boolean);

const formatExpiryDisplay = (isoDate: string): string => {
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) {
    return isoDate;
  }
  return parsed.toLocaleString('en-US', {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
};

export const InvoiceGeneratorPage: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const initialRegParam = searchParams.get('regNumber') || '';

  const [regNumber, setRegNumber] = useState<string>(initialRegParam);
  const [selectedVehicle, setSelectedVehicle] = useState<SelectedInvoiceVehicle | null>(null);
  const [matchingServiceRecords, setMatchingServiceRecords] = useState<GarageRecordOption[]>([]);
  const [selectedServiceRecordId, setSelectedServiceRecordId] = useState<string>('');

  const [completionDate, setCompletionDate] = useState<string>(
    new Date().toISOString().split('T')[0]
  );
  const [serviceType, setServiceType] = useState<string>('');
  const [technician, setTechnician] = useState<string>('');
  const [mileage, setMileage] = useState<string>('');
  const [workSummary, setWorkSummary] = useState<string>('');
  const [partsSummary, setPartsSummary] = useState<string>('');
  const [partsCost, setPartsCost] = useState<string>('');
  const [labourCost, setLabourCost] = useState<string>('');

  const [referenceFileName, setReferenceFileName] = useState<string>('');
  const referenceFileInputRef = useRef<HTMLInputElement | null>(null);

  const [isVerifying, setIsVerifying] = useState<boolean>(false);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const submittingRef = useRef<boolean>(false);

  // Issued invoice & in-memory-only QR token state (never stored in browser storage)
  const [issuedInvoice, setIssuedInvoice] = useState<IssuedInvoiceSnapshot | null>(null);
  const [qrTokenData, setQrTokenData] = useState<QrTokenState | null>(null);
  const [isGeneratingQr, setIsGeneratingQr] = useState<boolean>(false);
  const [qrTokenError, setQrTokenError] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState<boolean>(false);

  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; msg: string } | null>(null);

  const handleReferenceFileSelect = (file: File) => {
    setReferenceFileName(file.name);
  };

  const parsedPartsForPreview = partsCost.trim() === '' ? 0 : Number(partsCost);
  const parsedLabourForPreview = labourCost.trim() === '' ? 0 : Number(labourCost);
  const safePartsPreview =
    Number.isFinite(parsedPartsForPreview) && parsedPartsForPreview > 0 ? parsedPartsForPreview : 0;
  const safeLabourPreview =
    Number.isFinite(parsedLabourForPreview) && parsedLabourForPreview > 0 ? parsedLabourForPreview : 0;
  const subtotal = safePartsPreview + safeLabourPreview;
  const tax = Math.round(subtotal * 0.08); // 8% VAT
  const grandTotal = subtotal + tax;

  const qrImportUrl = qrTokenData?.token
    ? `${window.location.origin}/service-history?importToken=${encodeURIComponent(qrTokenData.token)}`
    : '';

  const requestImportToken = async (invoiceId: string) => {
    setIsGeneratingQr(true);
    setQrTokenError(null);
    setQrTokenData(null);
    setCopiedLink(false);

    try {
      const tokenRes = await api.post<CreateImportTokenResponse>('/service-import/tokens', {
        invoiceId,
      });
      const token = tokenRes.data?.data?.token;
      const expiresAt = tokenRes.data?.data?.expiresAt;

      if (tokenRes.data?.success !== true || !token || !expiresAt) {
        throw new Error(tokenRes.data?.message || 'Service QR token could not be issued.');
      }

      setQrTokenData({ token, expiresAt });
    } catch {
      setQrTokenError('Invoice created, but the Service QR could not be generated.');
    } finally {
      setIsGeneratingQr(false);
    }
  };

  const loadMatchingGarageRecords = async (vehicleId: string) => {
    try {
      const res = await api.get<GarageRecordsResponse>('/garage/my-records');
      const allRecords = res.data?.data?.records || [];
      const matching = allRecords.filter((rec) => {
        const recVehId =
          typeof rec.vehicleId === 'string' ? rec.vehicleId : rec.vehicleId?._id || '';
        return (
          recVehId === vehicleId &&
          rec.recordSource === 'verified_garage' &&
          !rec.invoiceId
        );
      });
      setMatchingServiceRecords(matching.slice(0, 10));
    } catch {
      setMatchingServiceRecords([]);
    }
  };

  const handleRegNumberChange = (nextValue: string) => {
    setRegNumber(nextValue);
    if (
      selectedVehicle &&
      !identifiersEqual(nextValue, selectedVehicle.registrationNumber) &&
      !identifiersEqual(nextValue, selectedVehicle.vin)
    ) {
      setSelectedVehicle(null);
      setMatchingServiceRecords([]);
      setSelectedServiceRecordId('');
    }
  };

  const handleVerifyVehicle = async (overrideTerm?: string) => {
    const trimmedReg = (overrideTerm ?? regNumber).trim();
    if (!trimmedReg) {
      setSelectedVehicle(null);
      setMatchingServiceRecords([]);
      setSelectedServiceRecordId('');
      setFeedback({ type: 'error', msg: 'Enter a vehicle registration number or chassis/VIN to verify.' });
      return;
    }

    setIsVerifying(true);
    setFeedback(null);

    try {
      const res = await api.get<LookupVehicleResponse>(
        `/vehicles/lookup?regNumber=${encodeURIComponent(trimmedReg)}`
      );
      const v = res.data?.data?.vehicle;

      if (v && isValidObjectId(v._id) && v.registrationNumber) {
        const verifiedVehicle: SelectedInvoiceVehicle = {
          _id: v._id,
          registrationNumber: v.registrationNumber,
          vin: v.vin,
          manufacturer: v.manufacturer || 'Vehicle',
          model: v.model || '',
          manufacturingYear: v.manufacturingYear,
          currentMileage: v.currentMileage,
          ownerName: v.ownerId?.fullName,
        };

        setSelectedVehicle(verifiedVehicle);
        setRegNumber(verifiedVehicle.registrationNumber);
        setSelectedServiceRecordId('');

        if (typeof verifiedVehicle.currentMileage === 'number') {
          setMileage(String(verifiedVehicle.currentMileage));
        }

        void loadMatchingGarageRecords(verifiedVehicle._id);

        const ownerSuffix = verifiedVehicle.ownerName
          ? ` · Owner: ${verifiedVehicle.ownerName}`
          : '';
        setFeedback({
          type: 'success',
          msg: `Vehicle verified on ledger: ${verifiedVehicle.manufacturer} ${verifiedVehicle.model} (${verifiedVehicle.registrationNumber})${ownerSuffix}`,
        });
      } else {
        setSelectedVehicle(null);
        setMatchingServiceRecords([]);
        setSelectedServiceRecordId('');
        setFeedback({
          type: 'error',
          msg: `No valid vehicle record found for registration "${trimmedReg}".`,
        });
      }
    } catch (err: unknown) {
      setSelectedVehicle(null);
      setMatchingServiceRecords([]);
      setSelectedServiceRecordId('');
      const msg = extractApiErrorMessage(
        err,
        `Vehicle "${trimmedReg}" is not registered on the platform.`
      );
      setFeedback({ type: 'error', msg });
    } finally {
      setIsVerifying(false);
    }
  };

  useEffect(() => {
    if (initialRegParam.trim()) {
      void handleVerifyVehicle(initialRegParam);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialRegParam]);

  const handleIssueInvoice = async () => {
    if (submittingRef.current || isSubmitting) {
      return;
    }

    setFeedback(null);

    if (!selectedVehicle || !isValidObjectId(selectedVehicle._id)) {
      setFeedback({
        type: 'error',
        msg: 'Select a valid vehicle before issuing the invoice.',
      });
      return;
    }

    if (!completionDate || Number.isNaN(new Date(completionDate).getTime())) {
      setFeedback({
        type: 'error',
        msg: 'Select a valid service completion date before issuing the invoice.',
      });
      return;
    }

    const trimmedServiceType = serviceType.trim();
    if (!trimmedServiceType) {
      setFeedback({
        type: 'error',
        msg: 'Select a service type before issuing a QR-importable invoice.',
      });
      return;
    }

    if (mileage.trim() === '') {
      setFeedback({
        type: 'error',
        msg: 'Enter the vehicle odometer mileage before issuing the invoice.',
      });
      return;
    }
    const parsedMileage = Number(mileage);
    if (!Number.isFinite(parsedMileage) || parsedMileage < 0) {
      setFeedback({
        type: 'error',
        msg: 'Mileage must be a valid non-negative number.',
      });
      return;
    }

    const trimmedWorkPerformed = workSummary.trim();
    if (!trimmedWorkPerformed) {
      setFeedback({
        type: 'error',
        msg: 'Enter the service & work performed summary before issuing the invoice.',
      });
      return;
    }

    const parsedPartsCost = partsCost.trim() === '' ? 0 : Number(partsCost);
    const parsedLabourCost = labourCost.trim() === '' ? 0 : Number(labourCost);

    if (
      !Number.isFinite(parsedPartsCost) ||
      parsedPartsCost < 0 ||
      !Number.isFinite(parsedLabourCost) ||
      parsedLabourCost < 0
    ) {
      setFeedback({
        type: 'error',
        msg: 'Parts cost and labour cost must be valid non-negative numbers.',
      });
      return;
    }

    const computedSubtotal = parsedPartsCost + parsedLabourCost;
    const computedTax = Math.round(computedSubtotal * 0.08);
    const computedTotal = computedSubtotal + computedTax;

    if (computedTotal <= 0) {
      setFeedback({
        type: 'error',
        msg: 'Enter a parts or labour amount greater than 0 before issuing the invoice.',
      });
      return;
    }

    const partsReplaced = parsePartsSummaryToArray(partsSummary);
    const trimmedTechnician = technician.trim();

    const invoiceItems: Array<{
      description: string;
      quantity: number;
      unitPrice: number;
      total: number;
    }> = [];

    if (partsReplaced.length > 0 || parsedPartsCost > 0) {
      invoiceItems.push({
        description: partsReplaced.join(', ') || 'Parts & Fluids',
        quantity: 1,
        unitPrice: parsedPartsCost,
        total: parsedPartsCost,
      });
    }

    if (trimmedWorkPerformed || parsedLabourCost > 0) {
      invoiceItems.push({
        description: trimmedWorkPerformed || 'Service & Labour',
        quantity: 1,
        unitPrice: parsedLabourCost,
        total: parsedLabourCost,
      });
    }

    const noteParts: string[] = [];
    noteParts.push(`Service Type: ${trimmedServiceType}`);
    noteParts.push(`Completion Date: ${completionDate}`);
    if (trimmedTechnician) noteParts.push(`Technician: ${trimmedTechnician}`);
    noteParts.push(`Mileage: ${parsedMileage} km`);
    noteParts.push(`Work: ${trimmedWorkPerformed}`);
    if (partsReplaced.length > 0) noteParts.push(`Parts: ${partsReplaced.join(', ')}`);

    submittingRef.current = true;
    setIsSubmitting(true);
    setIssuedInvoice(null);
    setQrTokenData(null);
    setQrTokenError(null);

    try {
      const payload: Record<string, unknown> = {
        vehicleId: selectedVehicle._id,
        items: invoiceItems,
        partsCost: parsedPartsCost,
        labourCost: parsedLabourCost,
        taxAmount: computedTax,
        discountAmount: 0,
        totalAmount: computedTotal,
        notes: noteParts.join(' | '),
        serviceDate: completionDate,
        mileage: parsedMileage,
        serviceType: trimmedServiceType,
        technicianName: trimmedTechnician,
        workPerformed: trimmedWorkPerformed,
        partsReplaced,
      };

      if (selectedServiceRecordId && isValidObjectId(selectedServiceRecordId)) {
        payload.serviceRecordId = selectedServiceRecordId;
      }

      const response = await api.post<CreatedInvoiceResponse>('/garage/invoices', payload);

      const createdInvoice = response.data?.data?.invoice;
      const backendInvoiceId = createdInvoice?._id;
      const backendInvoiceNumber = createdInvoice?.invoiceNumber;

      if (
        response.status < 200 ||
        response.status >= 300 ||
        response.data?.success !== true ||
        !backendInvoiceId ||
        !backendInvoiceNumber
      ) {
        throw new Error(
          response.data?.message || 'Invoice creation did not return a valid confirmation.'
        );
      }

      const snapshot: IssuedInvoiceSnapshot = {
        _id: backendInvoiceId,
        invoiceNumber: backendInvoiceNumber,
        vehicleRegistration: selectedVehicle.registrationNumber,
        vehicleLabel: `${selectedVehicle.manufacturer} ${selectedVehicle.model}`.trim(),
        serviceDate: completionDate,
        serviceType: trimmedServiceType,
        mileage: parsedMileage,
        technicianName: trimmedTechnician,
        workPerformed: trimmedWorkPerformed,
        partsReplaced,
        partsCost: parsedPartsCost,
        labourCost: parsedLabourCost,
        taxAmount: computedTax,
        totalAmount: createdInvoice?.totalAmount ?? computedTotal,
      };

      setIssuedInvoice(snapshot);
      setFeedback({
        type: 'success',
        msg: `Verified invoice ${backendInvoiceNumber} issued for ${selectedVehicle.registrationNumber}.`,
      });

      // Reset form inputs after confirmed invoice creation (preserve issued snapshot & QR panel)
      setServiceType('');
      setTechnician('');
      setWorkSummary('');
      setPartsSummary('');
      setPartsCost('');
      setLabourCost('');
      setReferenceFileName('');
      setSelectedServiceRecordId('');

      await requestImportToken(backendInvoiceId);
    } catch (err: unknown) {
      const errorMsg = extractApiErrorMessage(
        err,
        'Failed to issue verified invoice. Please check the form details and try again.'
      );
      setFeedback({ type: 'error', msg: errorMsg });
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleCopyQrLink = async () => {
    if (!qrImportUrl) return;
    try {
      await navigator.clipboard.writeText(qrImportUrl);
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 2500);
    } catch {
      setFeedback({
        type: 'error',
        msg: 'Could not copy QR link automatically. Please copy it manually.',
      });
    }
  };

  const handleStartNewInvoice = () => {
    setIssuedInvoice(null);
    setQrTokenData(null);
    setQrTokenError(null);
    setCopiedLink(false);
    setFeedback(null);
  };

  const isInvoiceReady = Boolean(
    selectedVehicle &&
      completionDate &&
      serviceType.trim() &&
      mileage.trim() !== '' &&
      Number.isFinite(Number(mileage)) &&
      Number(mileage) >= 0 &&
      workSummary.trim() &&
      grandTotal > 0
  );

  return (
    <GarageLayout activeItem="Invoices" breadcrumbCurrent="Invoice Generator">
      {/* Top Heading & Actions */}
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
              color: '#15263D',
              margin: '0 0 4px 0',
            }}
          >
            Invoice generator
          </h1>
          <p
            style={{
              fontFamily: "'Inter', sans-serif",
              fontWeight: 400,
              fontSize: '13.5px',
              lineHeight: '18px',
              color: '#617187',
              margin: 0,
            }}
          >
            Generate verified tax and ledger invoices with an AutoCare Verified Service QR for owner import.
          </p>
        </div>

        <button
          type="button"
          onClick={handleIssueInvoice}
          disabled={isSubmitting || isVerifying || isGeneratingQr}
          style={{
            background: '#0056A2',
            borderRadius: '7px',
            padding: '9px 18px',
            color: '#FFFFFF',
            fontWeight: 700,
            fontSize: '13.5px',
            border: 'none',
            cursor: isSubmitting || isVerifying || isGeneratingQr ? 'not-allowed' : 'pointer',
            opacity: isSubmitting || isVerifying || isGeneratingQr ? 0.65 : 1,
            boxShadow: '0 2px 8px rgba(0, 86, 162, 0.22)',
            whiteSpace: 'nowrap',
          }}
        >
          {isSubmitting
            ? 'Issuing...'
            : isGeneratingQr
              ? 'Generating QR...'
              : 'Issue Verified Invoice'}
        </button>
      </div>

      {feedback && (
        <div
          role={feedback.type === 'error' ? 'alert' : 'status'}
          style={{
            padding: '10px 14px',
            background: feedback.type === 'success' ? '#f0fdf4' : '#fef2f2',
            border: `1px solid ${feedback.type === 'success' ? '#bbf7d0' : '#fecaca'}`,
            color: feedback.type === 'success' ? '#15803d' : '#b91c1c',
            borderRadius: '6px',
            marginBottom: '16px',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            fontSize: '13px',
          }}
        >
          {feedback.type === 'success' ? <CheckCircle2 size={16} /> : <AlertCircle size={16} />}
          <span>{feedback.msg}</span>
        </div>
      )}

      {/* Issued Invoice Confirmation + AutoCare Verified Service QR Panel (ONLY on issued invoices) */}
      {issuedInvoice && (
        <section
          aria-label="Issued Invoice and Verified Service QR"
          style={{
            background: '#FFFFFF',
            border: '1.5px solid #0056A2',
            boxShadow: '0 6px 20px rgba(0, 86, 162, 0.08)',
            borderRadius: '12px',
            padding: '20px 22px',
            marginBottom: '20px',
          }}
        >
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'flex-start',
              flexWrap: 'wrap',
              gap: '20px',
            }}
          >
            {/* Left: Issued Invoice Summary */}
            <div style={{ flex: '1 1 340px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#15803d' }}>
                <CheckCircle2 size={20} />
                <h2 style={{ margin: 0, fontSize: '17px', fontWeight: 800, color: '#15263D' }}>
                  Verified Invoice Issued — {issuedInvoice.invoiceNumber}
                </h2>
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
                  gap: '8px 16px',
                  fontSize: '13px',
                  color: '#334155',
                  background: '#F8FAFC',
                  border: '1px solid #E2E8F0',
                  borderRadius: '8px',
                  padding: '12px 14px',
                }}
              >
                <div>
                  <strong style={{ color: '#0F172A' }}>Vehicle:</strong>{' '}
                  {issuedInvoice.vehicleLabel} ({issuedInvoice.vehicleRegistration})
                </div>
                <div>
                  <strong style={{ color: '#0F172A' }}>Service Type:</strong>{' '}
                  {issuedInvoice.serviceType}
                </div>
                <div>
                  <strong style={{ color: '#0F172A' }}>Service Date:</strong>{' '}
                  {issuedInvoice.serviceDate}
                </div>
                <div>
                  <strong style={{ color: '#0F172A' }}>Mileage:</strong>{' '}
                  {issuedInvoice.mileage.toLocaleString()} km
                </div>
                {issuedInvoice.technicianName && (
                  <div>
                    <strong style={{ color: '#0F172A' }}>Technician:</strong>{' '}
                    {issuedInvoice.technicianName}
                  </div>
                )}
                <div>
                  <strong style={{ color: '#0F172A' }}>Total Amount:</strong>{' '}
                  Rs. {issuedInvoice.totalAmount.toLocaleString()}
                </div>
              </div>

              <div style={{ fontSize: '13px', color: '#334155' }}>
                <strong style={{ color: '#0F172A' }}>Work Performed:</strong>{' '}
                {issuedInvoice.workPerformed}
              </div>

              {issuedInvoice.partsReplaced.length > 0 && (
                <div style={{ fontSize: '13px', color: '#334155' }}>
                  <strong style={{ color: '#0F172A' }}>Parts Replaced:</strong>{' '}
                  {issuedInvoice.partsReplaced.join(', ')}
                </div>
              )}

              {/* Token Error & Retry Path (never creates a duplicate invoice) */}
              {qrTokenError && (
                <div
                  role="alert"
                  style={{
                    background: '#FEF3C7',
                    border: '1px solid #F59E0B',
                    color: '#92400E',
                    borderRadius: '8px',
                    padding: '12px 14px',
                    fontSize: '13px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '10px',
                  }}
                >
                  <div>
                    <strong>Invoice created successfully.</strong> {qrTokenError}
                  </div>
                  <div>
                    <button
                      type="button"
                      onClick={() => void requestImportToken(issuedInvoice._id)}
                      disabled={isGeneratingQr}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '6px',
                        background: '#B45309',
                        color: '#FFFFFF',
                        border: 'none',
                        borderRadius: '6px',
                        padding: '8px 14px',
                        fontSize: '12.5px',
                        fontWeight: 700,
                        cursor: isGeneratingQr ? 'not-allowed' : 'pointer',
                        opacity: isGeneratingQr ? 0.65 : 1,
                      }}
                    >
                      <RefreshCw size={14} />
                      <span>{isGeneratingQr ? 'Retrying...' : 'Retry QR Generation'}</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Explicit Action Buttons (no auto-redirect) */}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', marginTop: '6px' }}>
                {qrTokenData && (
                  <>
                    <button
                      type="button"
                      onClick={() => window.print()}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '6px',
                        background: '#0056A2',
                        color: '#FFFFFF',
                        border: 'none',
                        borderRadius: '7px',
                        padding: '8px 14px',
                        fontSize: '13px',
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      <Printer size={15} />
                      <span>Print Bill &amp; QR</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleCopyQrLink()}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '6px',
                        background: '#FFFFFF',
                        color: '#15263D',
                        border: '1px solid #CBD5E1',
                        borderRadius: '7px',
                        padding: '8px 14px',
                        fontSize: '13px',
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      <Copy size={15} />
                      <span>{copiedLink ? 'QR Link Copied' : 'Copy QR Link'}</span>
                    </button>
                  </>
                )}

                <button
                  type="button"
                  onClick={handleStartNewInvoice}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    background: '#F8FAFC',
                    color: '#15263D',
                    border: '1px solid #CBD5E1',
                    borderRadius: '7px',
                    padding: '8px 14px',
                    fontSize: '13px',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  <span>Issue Another Invoice</span>
                </button>

                <button
                  type="button"
                  onClick={() => navigate('/garage/dashboard')}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    background: '#FFFFFF',
                    color: '#0056A2',
                    border: '1px solid #0056A2',
                    borderRadius: '7px',
                    padding: '8px 14px',
                    fontSize: '13px',
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  <ArrowLeft size={15} />
                  <span>Done / Back to Dashboard</span>
                </button>
              </div>
            </div>

            {/* Right: AutoCare Verified Service QR Box */}
            <div
              style={{
                flex: '0 0 250px',
                background: '#F8FAFC',
                border: '1px solid #DCE5EF',
                borderRadius: '10px',
                padding: '16px',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                textAlign: 'center',
                gap: '8px',
              }}
            >
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  fontSize: '13px',
                  fontWeight: 800,
                  color: '#0056A2',
                }}
              >
                <QrCode size={16} />
                <span>AutoCare Verified Service QR</span>
              </div>

              {isGeneratingQr ? (
                <div style={{ padding: '48px 12px', fontSize: '12.5px', color: '#617187' }}>
                  Generating secure service QR...
                </div>
              ) : qrTokenData && qrImportUrl ? (
                <>
                  <div
                    style={{
                      background: '#FFFFFF',
                      padding: '10px',
                      borderRadius: '8px',
                      border: '1px solid #E2E8F0',
                    }}
                  >
                    <QRCodeSVG
                      id="autocare-service-invoice-qr"
                      value={qrImportUrl}
                      size={172}
                      level="M"
                      includeMargin
                    />
                  </div>
                  <p style={{ margin: 0, fontSize: '12px', color: '#334155', lineHeight: '16px' }}>
                    Owner can scan this QR to add this verified service to their AutoCare service history.
                  </p>
                  <div style={{ fontSize: '11.5px', color: '#64748B', fontWeight: 600 }}>
                    Expires: {formatExpiryDisplay(qrTokenData.expiresAt)}
                  </div>
                </>
              ) : (
                <p style={{ margin: '24px 0', fontSize: '12px', color: '#92400E' }}>
                  Service QR unavailable. Use Retry QR Generation to issue a secure QR for this invoice.
                </p>
              )}
            </div>
          </div>
        </section>
      )}

      {/* Invoice Workspace (Two-Column Layout) */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(0, 1.7fr) minmax(300px, 1fr)',
          gap: '20px',
        }}
      >
        {/* Left Column: Invoice Form */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {/* Card 1: Verified Vehicle Lookup */}
          <div
            style={{
              background: '#FFFFFF',
              border: '1px solid #DCE5EF',
              boxShadow: '0px 2px 8px rgba(18, 52, 90, 0.04)',
              borderRadius: '12px',
              padding: '18px 20px',
              display: 'flex',
              flexDirection: 'column',
              gap: '12px',
            }}
          >
            <h3
              style={{
                fontFamily: "'Inter', sans-serif",
                fontWeight: 700,
                fontSize: '15.5px',
                color: '#15263D',
                margin: 0,
              }}
            >
              Verified vehicle lookup
            </h3>

            <div style={{ display: 'flex', gap: '10px', alignItems: 'flex-end' }}>
              <div style={{ flex: 1 }}>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#617187', marginBottom: '5px' }}>
                  Vehicle Registration or Chassis / VIN
                </label>
                <input
                  type="text"
                  value={regNumber}
                  onChange={(e) => handleRegNumberChange(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleVerifyVehicle();
                    }
                  }}
                  placeholder="e.g. WP CBE-4812 or NZT260-3184920"
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    border: '1px solid #DCE5EF',
                    borderRadius: '6px',
                    fontSize: '13.5px',
                    fontWeight: 600,
                    color: '#15263D',
                    boxSizing: 'border-box',
                    height: '38px',
                  }}
                />
              </div>

              <button
                type="button"
                onClick={() => void handleVerifyVehicle()}
                disabled={isVerifying || isSubmitting}
                style={{
                  background: '#FFFFFF',
                  border: '1px solid #DCE5EF',
                  borderRadius: '6px',
                  padding: '8px 14px',
                  color: '#15263D',
                  fontWeight: 600,
                  fontSize: '13px',
                  cursor: isVerifying || isSubmitting ? 'not-allowed' : 'pointer',
                  opacity: isVerifying || isSubmitting ? 0.65 : 1,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  height: '38px',
                }}
              >
                <Search size={15} />
                <span>{isVerifying ? 'Verifying...' : 'Verify Vehicle'}</span>
              </button>
            </div>

            {selectedVehicle ? (
              <p
                style={{
                  fontFamily: "'Inter', sans-serif",
                  fontWeight: 600,
                  fontSize: '12.5px',
                  color: '#50B748',
                  margin: 0,
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                }}
              >
                <ShieldCheck size={16} />
                <span>
                  Verified: {selectedVehicle.manufacturer} {selectedVehicle.model} ({selectedVehicle.registrationNumber})
                  {selectedVehicle.vin ? ` · Chassis/VIN: ${selectedVehicle.vin}` : ''}
                  {selectedVehicle.ownerName ? ` · Owner: ${selectedVehicle.ownerName}` : ''}
                </span>
              </p>
            ) : (
              <p
                style={{
                  fontFamily: "'Inter', sans-serif",
                  fontWeight: 500,
                  fontSize: '12.5px',
                  color: '#617187',
                  margin: 0,
                }}
              >
                Search and verify a registered vehicle before issuing an invoice.
              </p>
            )}

            {selectedVehicle && matchingServiceRecords.length > 0 && (
              <div style={{ marginTop: '4px' }}>
                <label
                  htmlFor="invoice-existing-service-record"
                  style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#617187', marginBottom: '5px' }}
                >
                  Link Existing Verified Service Record (Optional)
                </label>
                <select
                  id="invoice-existing-service-record"
                  value={selectedServiceRecordId}
                  onChange={(e) => setSelectedServiceRecordId(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    border: '1px solid #DCE5EF',
                    borderRadius: '6px',
                    fontSize: '13px',
                    color: '#15263D',
                    background: '#FFFFFF',
                    boxSizing: 'border-box',
                    height: '38px',
                  }}
                >
                  <option value="">
                    None — Owner QR import will create a verified service record from this invoice
                  </option>
                  {matchingServiceRecords.map((rec) => (
                    <option key={rec._id} value={rec._id}>
                      {rec.serviceType} · {new Date(rec.serviceDate).toLocaleDateString('en-US')} ·{' '}
                      {Number(rec.mileage || 0).toLocaleString()} km
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {/* Card 2: Service Details */}
          <div
            style={{
              background: '#FFFFFF',
              border: '1px solid #DCE5EF',
              boxShadow: '0px 2px 8px rgba(18, 52, 90, 0.04)',
              borderRadius: '12px',
              padding: '18px 20px',
              display: 'flex',
              flexDirection: 'column',
              gap: '14px',
            }}
          >
            <h3
              style={{
                fontFamily: "'Inter', sans-serif",
                fontWeight: 700,
                fontSize: '15.5px',
                color: '#15263D',
                margin: 0,
              }}
            >
              Service details
            </h3>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '12px' }}>
              <div>
                <label
                  htmlFor="invoice-service-type"
                  style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#617187', marginBottom: '5px' }}
                >
                  Service Type *
                </label>
                <select
                  id="invoice-service-type"
                  value={serviceType}
                  onChange={(e) => setServiceType(e.target.value)}
                  required
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    border: '1px solid #DCE5EF',
                    borderRadius: '6px',
                    fontSize: '13px',
                    color: '#15263D',
                    background: '#FFFFFF',
                    boxSizing: 'border-box',
                    height: '38px',
                  }}
                >
                  <option value="">Select service type...</option>
                  {SERVICE_TYPE_OPTIONS.map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="invoice-completion-date"
                  style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#617187', marginBottom: '5px' }}
                >
                  Completion Date *
                </label>
                <input
                  id="invoice-completion-date"
                  type="date"
                  value={completionDate}
                  onChange={(e) => setCompletionDate(e.target.value)}
                  required
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    border: '1px solid #DCE5EF',
                    borderRadius: '6px',
                    fontSize: '13px',
                    color: '#15263D',
                    boxSizing: 'border-box',
                    height: '38px',
                  }}
                />
              </div>

              <div>
                <label
                  htmlFor="invoice-technician"
                  style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#617187', marginBottom: '5px' }}
                >
                  Lead Technician
                </label>
                <input
                  id="invoice-technician"
                  type="text"
                  value={technician}
                  onChange={(e) => setTechnician(e.target.value)}
                  placeholder="Certified Master Technician"
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    border: '1px solid #DCE5EF',
                    borderRadius: '6px',
                    fontSize: '13px',
                    color: '#15263D',
                    boxSizing: 'border-box',
                    height: '38px',
                  }}
                />
              </div>

              <div>
                <label
                  htmlFor="invoice-mileage"
                  style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#617187', marginBottom: '5px' }}
                >
                  Mileage (km) *
                </label>
                <input
                  id="invoice-mileage"
                  type="number"
                  min={0}
                  value={mileage}
                  onChange={(e) => setMileage(e.target.value)}
                  placeholder="0"
                  required
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    border: '1px solid #DCE5EF',
                    borderRadius: '6px',
                    fontSize: '13px',
                    fontWeight: 600,
                    color: '#15263D',
                    boxSizing: 'border-box',
                    height: '38px',
                  }}
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="invoice-work-performed"
                style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#617187', marginBottom: '5px' }}
              >
                Service &amp; Work Performed *
              </label>
              <textarea
                id="invoice-work-performed"
                rows={2}
                value={workSummary}
                onChange={(e) => setWorkSummary(e.target.value)}
                placeholder="Describe completed service and diagnostic work..."
                required
                style={{
                  width: '100%',
                  padding: '8px 12px',
                  border: '1px solid #DCE5EF',
                  borderRadius: '6px',
                  fontSize: '13px',
                  color: '#15263D',
                  fontFamily: 'inherit',
                  boxSizing: 'border-box',
                }}
              />
            </div>

            <div>
              <label
                htmlFor="invoice-parts-replaced"
                style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#617187', marginBottom: '5px' }}
              >
                Itemized Parts &amp; Fluids (comma or line separated)
              </label>
              <textarea
                id="invoice-parts-replaced"
                rows={2}
                value={partsSummary}
                onChange={(e) => setPartsSummary(e.target.value)}
                placeholder="List OEM parts, filters, or fluids replaced..."
                style={{
                  width: '100%',
                  padding: '8px 12px',
                  border: '1px solid #DCE5EF',
                  borderRadius: '6px',
                  fontSize: '13px',
                  color: '#15263D',
                  fontFamily: 'inherit',
                  boxSizing: 'border-box',
                }}
              />
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#617187', marginBottom: '5px' }}>
                  Parts Total (LKR)
                </label>
                <input
                  type="number"
                  min={0}
                  value={partsCost}
                  onChange={(e) => setPartsCost(e.target.value)}
                  placeholder="0"
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    border: '1px solid #DCE5EF',
                    borderRadius: '6px',
                    fontSize: '13.5px',
                    color: '#15263D',
                    boxSizing: 'border-box',
                    height: '38px',
                  }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#617187', marginBottom: '5px' }}>
                  Labour Total (LKR)
                </label>
                <input
                  type="number"
                  min={0}
                  value={labourCost}
                  onChange={(e) => setLabourCost(e.target.value)}
                  placeholder="0"
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    border: '1px solid #DCE5EF',
                    borderRadius: '6px',
                    fontSize: '13.5px',
                    color: '#15263D',
                    boxSizing: 'border-box',
                    height: '38px',
                  }}
                />
              </div>
            </div>
          </div>

          {/* Card 3: Owner Authorization */}
          <div
            style={{
              background: '#FFFFFF',
              border: '1px solid #DCE5EF',
              boxShadow: '0px 2px 8px rgba(18, 52, 90, 0.04)',
              borderRadius: '12px',
              padding: '16px 20px',
              display: 'flex',
              flexDirection: 'column',
              gap: '8px',
            }}
          >
            <h3
              style={{
                fontFamily: "'Inter', sans-serif",
                fontWeight: 700,
                fontSize: '15.5px',
                color: '#15263D',
                margin: 0,
              }}
            >
              Owner authorization
            </h3>
            <p style={{ margin: 0, fontSize: '13px', color: '#15263D' }}>
              Upon issuance, a secure one-time AutoCare Verified Service QR will be generated so the owner can review and import this service record into their digital passport.
            </p>
          </div>
        </div>

        {/* Right Column: Summary Rail */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {/* Card 1: Reference Invoice Attachment */}
          <div
            style={{
              background: '#EAF5FD',
              borderRadius: '12px',
              padding: '18px 20px',
              display: 'flex',
              flexDirection: 'column',
              gap: '10px',
              border: '1.2px dashed #0056A2',
              cursor: 'pointer',
            }}
            onClick={() => referenceFileInputRef.current?.click()}
            title="Click to select a reference invoice PDF or photo"
          >
            <input
              type="file"
              ref={referenceFileInputRef}
              accept="application/pdf,image/*"
              style={{ display: 'none' }}
              onChange={(e) => {
                if (e.target.files && e.target.files[0]) {
                  handleReferenceFileSelect(e.target.files[0]);
                  e.target.value = '';
                }
              }}
            />

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3
                style={{
                  fontFamily: "'Inter', sans-serif",
                  fontWeight: 700,
                  fontSize: '15.5px',
                  color: '#15263D',
                  margin: 0,
                }}
              >
                Reference Invoice Upload
              </h3>
              <Upload size={16} color="#0056A2" />
            </div>

            <div style={{ fontSize: '12px', fontWeight: 700, color: '#0056A2', wordBreak: 'break-all' }}>
              {referenceFileName || 'Click to select a reference invoice PDF or photo (optional)'}
            </div>

            <p style={{ margin: 0, fontSize: '12px', color: '#475569', lineHeight: '17px' }}>
              {referenceFileName
                ? 'Reference file selected locally. Automatic extraction is not enabled — enter invoice details in the form.'
                : 'Files selected here are for local reference only. Automatic data extraction is not enabled.'}
            </p>
          </div>

          {/* Card 2: Live Invoice Summary */}
          <div
            style={{
              background: '#FFFFFF',
              border: '1px solid #DCE5EF',
              boxShadow: '0px 2px 8px rgba(18, 52, 90, 0.04)',
              borderRadius: '12px',
              padding: '18px 20px',
              display: 'flex',
              flexDirection: 'column',
              gap: '12px',
            }}
          >
            <h3
              style={{
                fontFamily: "'Inter', sans-serif",
                fontWeight: 700,
                fontSize: '15.5px',
                color: '#15263D',
                margin: 0,
              }}
            >
              Live invoice summary
            </h3>

            {issuedInvoice && (
              <div style={{ fontSize: '12.5px', fontWeight: 700, color: '#0056A2' }}>
                Issued Invoice #: {issuedInvoice.invoiceNumber}
              </div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <span style={{ fontSize: '13px', color: '#15263D' }}>
                Subtotal: <strong>Rs. {subtotal.toLocaleString()}</strong>
              </span>
              <span style={{ fontSize: '13px', color: '#15263D' }}>
                VAT (8%): <strong>Rs. {tax.toLocaleString()}</strong>
              </span>
              <span
                style={{
                  fontSize: '20px',
                  fontWeight: 800,
                  color: '#15263D',
                  marginTop: '4px',
                }}
              >
                Rs. {grandTotal.toLocaleString()}
              </span>
            </div>

            <div
              style={{
                background: isInvoiceReady ? '#EDF8EC' : '#F1F5F9',
                borderRadius: '20px',
                padding: '3px 10px',
                color: isInvoiceReady ? '#50B748' : '#617187',
                fontSize: '11px',
                fontWeight: 700,
                width: 'fit-content',
              }}
            >
              {issuedInvoice
                ? 'INVOICE ISSUED'
                : isInvoiceReady
                  ? 'INVOICE READY'
                  : 'COMPLETE REQUIRED FIELDS'}
            </div>
          </div>

          {/* Card 3: Ledger Notice (Figma #0B1F3A) */}
          <div
            style={{
              background: '#0B1F3A',
              borderRadius: '12px',
              padding: '18px 20px',
              color: '#FFFFFF',
              display: 'flex',
              flexDirection: 'column',
              gap: '10px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Lock size={18} style={{ color: '#00B4EB' }} />
              <h4 style={{ margin: 0, fontSize: '14px', fontWeight: 700, color: '#FFFFFF' }}>
                Invoice notice
              </h4>
            </div>

            <p style={{ margin: 0, fontSize: '12px', lineHeight: '18px', color: '#C4D3E5' }}>
              Upon issuance, an official digital invoice and Verified Service QR are generated for the vehicle owner&apos;s digital passport.
              Invoices cannot be altered once finalized.
            </p>
          </div>
        </div>
      </div>
    </GarageLayout>
  );
};

export default InvoiceGeneratorPage;
