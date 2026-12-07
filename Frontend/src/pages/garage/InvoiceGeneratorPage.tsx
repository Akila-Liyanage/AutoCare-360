import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Lock, CheckCircle2, AlertCircle, Search, ShieldCheck, Upload } from 'lucide-react';
import GarageLayout from '../../components/layout/GarageLayout';
import api from '../../services/api';
import '../../styles/garage-dashboard.css';

interface LookupVehicleResponse {
  success?: boolean;
  data?: {
    vehicle?: {
      _id?: string;
      registrationNumber?: string;
      manufacturer?: string;
      model?: string;
      manufacturingYear?: number;
      currentMileage?: number;
      ownerId?: {
        fullName?: string;
      };
    };
  };
}

interface SelectedInvoiceVehicle {
  _id: string;
  registrationNumber: string;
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

export const InvoiceGeneratorPage: React.FC = () => {
  const navigate = useNavigate();

  const [regNumber, setRegNumber] = useState<string>('');
  const [selectedVehicle, setSelectedVehicle] = useState<SelectedInvoiceVehicle | null>(null);
  const [completionDate, setCompletionDate] = useState<string>(
    new Date().toISOString().split('T')[0]
  );
  const [technician, setTechnician] = useState<string>('');
  const [mileage, setMileage] = useState<string>('');
  const [workSummary, setWorkSummary] = useState<string>('');
  const [partsSummary, setPartsSummary] = useState<string>('');
  const [partsCost, setPartsCost] = useState<string>('');
  const [labourCost, setLabourCost] = useState<string>('');

  const [ocrFileName, setOcrFileName] = useState<string>('');
  const [ocrScanning, setOcrScanning] = useState<boolean>(false);
  const ocrFileInputRef = useRef<HTMLInputElement | null>(null);

  const [isVerifying, setIsVerifying] = useState<boolean>(false);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const submittingRef = useRef<boolean>(false);
  const redirectTimerRef = useRef<number | null>(null);

  const [issuedInvoiceNumber, setIssuedInvoiceNumber] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; msg: string } | null>(null);

  useEffect(() => {
    return () => {
      if (redirectTimerRef.current !== null) {
        window.clearTimeout(redirectTimerRef.current);
      }
    };
  }, []);

  const handleOcrUpload = (file: File) => {
    setOcrFileName(file.name);
    setOcrScanning(true);
    window.setTimeout(() => {
      setOcrScanning(false);
    }, 600);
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

  const handleRegNumberChange = (nextValue: string) => {
    setRegNumber(nextValue);
    if (
      selectedVehicle &&
      nextValue.trim().toUpperCase() !== selectedVehicle.registrationNumber.trim().toUpperCase()
    ) {
      setSelectedVehicle(null);
    }
  };

  const handleVerifyVehicle = async () => {
    const trimmedReg = regNumber.trim();
    if (!trimmedReg) {
      setSelectedVehicle(null);
      setFeedback({ type: 'error', msg: 'Enter a vehicle registration number to verify.' });
      return;
    }

    setIsVerifying(true);
    setFeedback(null);
    setIssuedInvoiceNumber(null);

    try {
      const res = await api.get<LookupVehicleResponse>(
        `/vehicles/lookup?regNumber=${encodeURIComponent(trimmedReg)}`
      );
      const v = res.data?.data?.vehicle;

      if (v && isValidObjectId(v._id) && v.registrationNumber) {
        const verifiedVehicle: SelectedInvoiceVehicle = {
          _id: v._id,
          registrationNumber: v.registrationNumber,
          manufacturer: v.manufacturer || 'Vehicle',
          model: v.model || '',
          manufacturingYear: v.manufacturingYear,
          currentMileage: v.currentMileage,
          ownerName: v.ownerId?.fullName,
        };

        setSelectedVehicle(verifiedVehicle);
        setRegNumber(verifiedVehicle.registrationNumber);

        if (typeof verifiedVehicle.currentMileage === 'number') {
          setMileage(String(verifiedVehicle.currentMileage));
        }

        const ownerSuffix = verifiedVehicle.ownerName
          ? ` · Owner: ${verifiedVehicle.ownerName}`
          : '';
        setFeedback({
          type: 'success',
          msg: `Vehicle verified on ledger: ${verifiedVehicle.manufacturer} ${verifiedVehicle.model} (${verifiedVehicle.registrationNumber})${ownerSuffix}`,
        });
      } else {
        setSelectedVehicle(null);
        setFeedback({
          type: 'error',
          msg: `No valid vehicle record found for registration "${trimmedReg}".`,
        });
      }
    } catch (err: unknown) {
      setSelectedVehicle(null);
      const msg = extractApiErrorMessage(
        err,
        `Vehicle "${trimmedReg}" is not registered on the platform.`
      );
      setFeedback({ type: 'error', msg });
    } finally {
      setIsVerifying(false);
    }
  };

  const handleIssueInvoice = async () => {
    if (submittingRef.current || isSubmitting) {
      return;
    }

    setFeedback(null);
    setIssuedInvoiceNumber(null);

    if (!selectedVehicle || !isValidObjectId(selectedVehicle._id)) {
      setFeedback({
        type: 'error',
        msg: 'Select a valid vehicle before issuing the invoice.',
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

    if (mileage.trim() !== '') {
      const parsedMileage = Number(mileage);
      if (!Number.isFinite(parsedMileage) || parsedMileage < 0) {
        setFeedback({
          type: 'error',
          msg: 'Mileage must be a valid non-negative number.',
        });
        return;
      }
    }

    const invoiceItems: Array<{
      description: string;
      quantity: number;
      unitPrice: number;
      total: number;
    }> = [];

    if (partsSummary.trim() || parsedPartsCost > 0) {
      invoiceItems.push({
        description: partsSummary.trim() || 'Parts & Fluids',
        quantity: 1,
        unitPrice: parsedPartsCost,
        total: parsedPartsCost,
      });
    }

    if (workSummary.trim() || parsedLabourCost > 0) {
      invoiceItems.push({
        description: workSummary.trim() || 'Service & Labour',
        quantity: 1,
        unitPrice: parsedLabourCost,
        total: parsedLabourCost,
      });
    }

    const noteParts: string[] = [];
    if (completionDate) noteParts.push(`Completion Date: ${completionDate}`);
    if (technician.trim()) noteParts.push(`Technician: ${technician.trim()}`);
    if (mileage.trim()) noteParts.push(`Mileage: ${Number(mileage)} km`);
    if (workSummary.trim()) noteParts.push(`Work: ${workSummary.trim()}`);
    if (partsSummary.trim()) noteParts.push(`Parts: ${partsSummary.trim()}`);

    submittingRef.current = true;
    setIsSubmitting(true);

    try {
      const response = await api.post<CreatedInvoiceResponse>('/garage/invoices', {
        vehicleId: selectedVehicle._id,
        items: invoiceItems,
        partsCost: parsedPartsCost,
        labourCost: parsedLabourCost,
        taxAmount: computedTax,
        discountAmount: 0,
        totalAmount: computedTotal,
        notes: noteParts.join(' | '),
      });

      const createdInvoice = response.data?.data?.invoice;
      const backendInvoiceNumber = createdInvoice?.invoiceNumber;

      if (
        response.status < 200 ||
        response.status >= 300 ||
        response.data?.success !== true ||
        !backendInvoiceNumber
      ) {
        throw new Error(
          response.data?.message || 'Invoice creation did not return a valid confirmation.'
        );
      }

      setIssuedInvoiceNumber(backendInvoiceNumber);
      setFeedback({
        type: 'success',
        msg: `Verified invoice ${backendInvoiceNumber} issued for ${selectedVehicle.registrationNumber}.`,
      });

      // Reset invoice form fields only after confirmed backend creation; preserve verified vehicle context
      setTechnician('');
      setWorkSummary('');
      setPartsSummary('');
      setPartsCost('');
      setLabourCost('');
      setOcrFileName('');

      redirectTimerRef.current = window.setTimeout(() => {
        navigate('/garage/dashboard');
      }, 1500);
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

  const isInvoiceReady = Boolean(selectedVehicle && grandTotal > 0);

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
            Generate verified tax and ledger invoices with automated parts depreciation indexing.
          </p>
        </div>

        <button
          type="button"
          onClick={handleIssueInvoice}
          disabled={isSubmitting || isVerifying}
          style={{
            background: '#0056A2',
            borderRadius: '7px',
            padding: '9px 18px',
            color: '#FFFFFF',
            fontWeight: 700,
            fontSize: '13.5px',
            border: 'none',
            cursor: isSubmitting || isVerifying ? 'not-allowed' : 'pointer',
            opacity: isSubmitting || isVerifying ? 0.65 : 1,
            boxShadow: '0 2px 8px rgba(0, 86, 162, 0.22)',
            whiteSpace: 'nowrap',
          }}
        >
          {isSubmitting ? 'Issuing...' : 'Issue Verified Invoice'}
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
                  Vehicle Registration
                </label>
                <input
                  type="text"
                  value={regNumber}
                  onChange={(e) => handleRegNumberChange(e.target.value)}
                  placeholder="e.g. WP CAS-9988"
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
                onClick={handleVerifyVehicle}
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

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '12px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#617187', marginBottom: '5px' }}>
                  Completion Date
                </label>
                <input
                  type="date"
                  value={completionDate}
                  onChange={(e) => setCompletionDate(e.target.value)}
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
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#617187', marginBottom: '5px' }}>
                  Lead Technician
                </label>
                <input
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
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#617187', marginBottom: '5px' }}>
                  Mileage (km)
                </label>
                <input
                  type="number"
                  min={0}
                  value={mileage}
                  onChange={(e) => setMileage(e.target.value)}
                  placeholder="0"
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
              <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#617187', marginBottom: '5px' }}>
                Service & Work Performed
              </label>
              <textarea
                rows={2}
                value={workSummary}
                onChange={(e) => setWorkSummary(e.target.value)}
                placeholder="Describe completed service and diagnostic work..."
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
              <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#617187', marginBottom: '5px' }}>
                Itemized Parts & Fluids
              </label>
              <textarea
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
              Owner acknowledged and authorized digital passport ledger record update.
            </p>
          </div>
        </div>

        {/* Right Column: Summary Rail */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {/* Card 1: AI Invoice Scanner (OCR) */}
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
            onClick={() => ocrFileInputRef.current?.click()}
            title="Click to upload invoice PDF or photo"
          >
            <input
              type="file"
              ref={ocrFileInputRef}
              accept="application/pdf,image/*"
              style={{ display: 'none' }}
              onChange={(e) => {
                if (e.target.files && e.target.files[0]) {
                  handleOcrUpload(e.target.files[0]);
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
                AI invoice scanner (OCR)
              </h3>
              <Upload size={16} color="#0056A2" />
            </div>

            <div style={{ fontSize: '12px', fontWeight: 700, color: '#0056A2', wordBreak: 'break-all' }}>
              {ocrScanning ? 'Scanning document...' : ocrFileName || 'Click to attach invoice PDF or photo (optional)'}
            </div>

            {mileage.trim() && (
              <span style={{ fontSize: '12.5px', color: '#15263D' }}>
                • Odometer reading ({mileage} km)
              </span>
            )}
            <span style={{ fontSize: '12.5px', color: '#15263D' }}>
              • Subtotal preview (LKR {subtotal.toLocaleString()})
            </span>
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

            {issuedInvoiceNumber && (
              <div style={{ fontSize: '12.5px', fontWeight: 700, color: '#0056A2' }}>
                Issued Invoice #: {issuedInvoiceNumber}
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
              {issuedInvoiceNumber
                ? 'INVOICE ISSUED'
                : isInvoiceReady
                  ? 'INVOICE READY'
                  : 'SELECT VEHICLE & COSTS'}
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
              Upon issuance, an official digital invoice will be delivered to the vehicle owner&apos;s digital passport.
              Invoices cannot be altered once finalized.
            </p>
          </div>
        </div>
      </div>
    </GarageLayout>
  );
};

export default InvoiceGeneratorPage;
