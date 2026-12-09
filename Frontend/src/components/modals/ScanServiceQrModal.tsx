import React, { useCallback, useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import {
  AlertCircle,
  Camera,
  CheckCircle2,
  ClipboardPaste,
  ImageUp,
  Info,
  Loader2,
  QrCode,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  confirmServiceImport,
  extractServiceImportToken,
  mapServiceConfirmError,
  mapServiceImportError,
  previewServiceImport,
  type ServiceImportPreviewData,
} from '../../services/serviceImportService';
import type { BackendServiceRecord } from '../../services/serviceService';

type ModalState =
  | 'idle'
  | 'camera-scanning'
  | 'image-scanning'
  | 'manual-input'
  | 'resolving'
  | 'preview-loaded'
  | 'imported-success'
  | 'error';

interface BarcodeDetectorResult {
  rawValue?: string;
}

interface BarcodeDetectorInstance {
  detect: (source: ImageBitmapSource) => Promise<BarcodeDetectorResult[]>;
}

interface BarcodeDetectorConstructor {
  new (options?: { formats?: string[] }): BarcodeDetectorInstance;
}

interface WindowWithBarcodeDetector extends Window {
  BarcodeDetector?: BarcodeDetectorConstructor;
}

export interface ServiceImportSuccessPayload {
  alreadyLinked: boolean;
  serviceRecord: BackendServiceRecord;
  vehicleId: string;
  vehicleRegistration: string;
}

export interface ScanServiceQrModalProps {
  isOpen: boolean;
  initialToken?: string | null;
  currentVehicle?: {
    _id: string;
    registrationNumber: string;
  } | null;
  onClose: () => void;
  onImportSuccess?: (result: ServiceImportSuccessPayload) => void | Promise<void>;
  onAlreadyImportedRefresh?: (vehicleId?: string) => void | Promise<void>;
}

interface ImportSuccessSummary {
  alreadyLinked: boolean;
  invoiceNumber: string;
  garageName: string;
  vehicleRegistration: string;
  serviceType: string;
}

const getNativeBarcodeDetector = (): BarcodeDetectorInstance | null => {
  if (typeof window === 'undefined') return null;
  const DetectorCtor = (window as WindowWithBarcodeDetector).BarcodeDetector;
  if (!DetectorCtor) return null;
  try {
    return new DetectorCtor({ formats: ['qr_code'] });
  } catch {
    return null;
  }
};

const decodeQrFromCanvas = async (
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  detector: BarcodeDetectorInstance | null
): Promise<string | null> => {
  if (detector) {
    try {
      const detected = await detector.detect(canvas);
      const firstValue = detected.find((item) => item.rawValue)?.rawValue;
      if (firstValue) return firstValue;
    } catch {
      // Fall through to jsQR fallback
    }
  }

  try {
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const decoded = jsQR(imageData.data, imageData.width, imageData.height, {
      inversionAttempts: 'attemptBoth',
    });
    return decoded?.data || null;
  } catch {
    return null;
  }
};

const formatPreviewDate = (rawDate: string): string => {
  const parsed = new Date(rawDate);
  if (Number.isNaN(parsed.getTime())) {
    return rawDate;
  }
  return parsed.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
  });
};

export const ScanServiceQrModal: React.FC<ScanServiceQrModalProps> = ({
  isOpen,
  initialToken = null,
  currentVehicle = null,
  onClose,
  onImportSuccess,
  onAlreadyImportedRefresh,
}) => {
  const [modalState, setModalState] = useState<ModalState>('idle');
  const [manualInput, setManualInput] = useState<string>('');
  const [errorMessage, setErrorMessage] = useState<string>('');
  const [previewData, setPreviewData] = useState<ServiceImportPreviewData | null>(null);
  // Raw token held strictly in component memory only (never written to browser storage)
  const [activeToken, setActiveToken] = useState<string | null>(null);
  const [isConfirmPromptOpen, setIsConfirmPromptOpen] = useState<boolean>(false);
  const [isConfirming, setIsConfirming] = useState<boolean>(false);
  const [importSuccessSummary, setImportSuccessSummary] = useState<ImportSuccessSummary | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const isMountedRef = useRef<boolean>(true);
  const cameraScanActiveRef = useRef<boolean>(false);
  const confirmingRef = useRef<boolean>(false);
  const handledInitialTokenRef = useRef<string | null>(null);

  const stopCamera = useCallback(() => {
    cameraScanActiveRef.current = false;

    if (rafIdRef.current !== null) {
      window.cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }

    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // Ignore track stop errors during cleanup
        }
      });
      streamRef.current = null;
    }

    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const resolveAndPreview = useCallback(
    async (rawQrText: string) => {
      stopCamera();

      const extracted = extractServiceImportToken(rawQrText);
      if (!extracted.valid) {
        setActiveToken(null);
        setPreviewData(null);
        setErrorMessage(extracted.error);
        setModalState('error');
        return;
      }

      setActiveToken(extracted.token);
      setPreviewData(null);
      setImportSuccessSummary(null);
      setIsConfirmPromptOpen(false);
      setErrorMessage('');
      setModalState('resolving');

      try {
        const preview = await previewServiceImport(extracted.token);
        if (!isMountedRef.current) return;
        setPreviewData(preview);
        setModalState('preview-loaded');
      } catch (err: unknown) {
        if (!isMountedRef.current) return;
        const mapped = mapServiceImportError(err);
        setPreviewData(null);
        setErrorMessage(mapped.message);
        setModalState('error');
      }
    },
    [stopCamera]
  );

  // Track mount status & guarantee camera track cleanup on unmount
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      stopCamera();
    };
  }, [stopCamera]);

  // Stop camera and reset state when modal closes; auto-resolve deep-link initialToken when opened
  useEffect(() => {
    if (!isOpen) {
      stopCamera();
      handledInitialTokenRef.current = null;
      return;
    }

    if (initialToken && handledInitialTokenRef.current !== initialToken) {
      handledInitialTokenRef.current = initialToken;
      const timer = window.setTimeout(() => {
        void resolveAndPreview(initialToken);
      }, 0);
      return () => window.clearTimeout(timer);
    }
  }, [isOpen, initialToken, resolveAndPreview, stopCamera]);

  const handleClose = () => {
    if (confirmingRef.current || isConfirming) return;
    stopCamera();
    setModalState('idle');
    setManualInput('');
    setErrorMessage('');
    setPreviewData(null);
    setActiveToken(null);
    setIsConfirmPromptOpen(false);
    setImportSuccessSummary(null);
    onClose();
  };

  const handleScanAnother = () => {
    if (confirmingRef.current || isConfirming) return;
    stopCamera();
    setModalState('idle');
    setManualInput('');
    setErrorMessage('');
    setPreviewData(null);
    setActiveToken(null);
    setIsConfirmPromptOpen(false);
    setImportSuccessSummary(null);
  };

  const handleConfirmImport = async () => {
    if (confirmingRef.current || isConfirming || !activeToken || !previewData) {
      return;
    }

    confirmingRef.current = true;
    setIsConfirming(true);
    setErrorMessage('');

    const tokenToConfirm = activeToken;
    const confirmedPreview = previewData;

    try {
      const result = await confirmServiceImport(tokenToConfirm);
      if (!isMountedRef.current) return;

      // Clear raw token from component state immediately after successful confirm
      setActiveToken(null);
      setIsConfirmPromptOpen(false);
      setImportSuccessSummary({
        alreadyLinked: result.alreadyLinked,
        invoiceNumber: confirmedPreview.invoice.invoiceNumber,
        garageName: confirmedPreview.garage.name,
        vehicleRegistration: confirmedPreview.vehicle.registrationNumber,
        serviceType: confirmedPreview.invoice.serviceType,
      });
      setModalState('imported-success');

      await onImportSuccess?.({
        alreadyLinked: result.alreadyLinked,
        serviceRecord: result.serviceRecord,
        vehicleId: confirmedPreview.vehicle._id,
        vehicleRegistration: confirmedPreview.vehicle.registrationNumber,
      });
    } catch (err: unknown) {
      if (!isMountedRef.current) return;
      const mapped = mapServiceConfirmError(err);
      setIsConfirmPromptOpen(false);

      if (mapped.status === 409) {
        // Token already imported elsewhere: clear token and refresh Service History cleanly
        setActiveToken(null);
        void onAlreadyImportedRefresh?.(confirmedPreview.vehicle._id);
      }

      setErrorMessage(mapped.message);
      setModalState('error');
    } finally {
      confirmingRef.current = false;
      if (isMountedRef.current) {
        setIsConfirming(false);
      }
    }
  };

  const startCameraScan = async () => {
    stopCamera();
    setErrorMessage('');
    setPreviewData(null);

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      setErrorMessage(
        'Camera scanning is not available in this browser. Please upload a QR image or paste the QR link instead.'
      );
      setModalState('error');
      return;
    }

    setModalState('camera-scanning');

    try {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
      } catch {
        // Fallback to any available video camera if rear/environment constraint fails
        stream = await navigator.mediaDevices.getUserMedia({
          video: true,
          audio: false,
        });
      }

      if (!isMountedRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      streamRef.current = stream;
      cameraScanActiveRef.current = true;

      const video = videoRef.current;
      if (!video) {
        stopCamera();
        setErrorMessage('Camera preview element is unavailable. Please try uploading a QR image instead.');
        setModalState('error');
        return;
      }

      video.srcObject = stream;
      video.setAttribute('playsinline', 'true');
      await video.play();

      const detector = getNativeBarcodeDetector();

      const scanFrame = async () => {
        if (!cameraScanActiveRef.current || !isMountedRef.current) return;

        const currentVideo = videoRef.current;
        const canvas = canvasRef.current;

        if (
          currentVideo &&
          canvas &&
          currentVideo.readyState >= HTMLMediaElement.HAVE_ENOUGH_DATA &&
          currentVideo.videoWidth > 0 &&
          currentVideo.videoHeight > 0
        ) {
          canvas.width = currentVideo.videoWidth;
          canvas.height = currentVideo.videoHeight;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });

          if (ctx) {
            ctx.drawImage(currentVideo, 0, 0, canvas.width, canvas.height);
            const rawValue = await decodeQrFromCanvas(canvas, ctx, detector);
            if (rawValue && cameraScanActiveRef.current) {
              stopCamera();
              void resolveAndPreview(rawValue);
              return;
            }
          }
        }

        if (cameraScanActiveRef.current && isMountedRef.current) {
          rafIdRef.current = window.requestAnimationFrame(() => {
            void scanFrame();
          });
        }
      };

      rafIdRef.current = window.requestAnimationFrame(() => {
        void scanFrame();
      });
    } catch (err: unknown) {
      stopCamera();
      const errName = err instanceof Error ? err.name : '';
      if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
        setErrorMessage(
          'Camera permission was denied. Please allow camera access or use QR Image Upload / Paste QR Link.'
        );
      } else {
        setErrorMessage(
          'Unable to start camera scanner. Please upload a QR image or paste the QR link instead.'
        );
      }
      setModalState('error');
    }
  };

  const handleImageFileSelected = async (file: File) => {
    stopCamera();
    setErrorMessage('');
    setPreviewData(null);
    setModalState('image-scanning');

    const objectUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('Could not read the selected image file.'));
        image.src = objectUrl;
      });

      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth || img.width;
      canvas.height = img.naturalHeight || img.height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });

      if (!ctx || canvas.width === 0 || canvas.height === 0) {
        throw new Error('Selected image could not be decoded.');
      }

      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const detector = getNativeBarcodeDetector();
      const rawValue = await decodeQrFromCanvas(canvas, ctx, detector);

      if (!rawValue) {
        setErrorMessage('No readable QR code was found in the selected image.');
        setModalState('error');
        return;
      }

      await resolveAndPreview(rawValue);
    } catch {
      setErrorMessage('Unable to scan the selected image. Please try another QR image or paste the link.');
      setModalState('error');
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void resolveAndPreview(manualInput);
  };

  if (!isOpen) return null;

  const vehicleDiffersFromCurrent = Boolean(
    previewData &&
      currentVehicle &&
      currentVehicle._id !== previewData.vehicle._id
  );

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="scan-service-qr-modal-title"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1100,
        backgroundColor: 'rgba(15, 23, 42, 0.58)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
      }}
    >
      <div
        style={{
          background: '#FFFFFF',
          borderRadius: '14px',
          width: '100%',
          maxWidth: '620px',
          maxHeight: '90vh',
          overflowY: 'auto',
          boxShadow: '0 20px 50px rgba(15, 23, 42, 0.25)',
          border: '1px solid #E2E8F0',
        }}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '18px 22px',
            borderBottom: '1px solid #E2E8F0',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <div
              style={{
                width: '36px',
                height: '36px',
                borderRadius: '10px',
                background: '#EFF6FF',
                color: '#0056A2',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <QrCode size={20} />
            </div>
            <div>
              <h2
                id="scan-service-qr-modal-title"
                style={{ margin: 0, fontSize: '17px', fontWeight: 800, color: '#0F172A' }}
              >
                {modalState === 'imported-success'
                  ? 'Service History Updated'
                  : modalState === 'preview-loaded'
                    ? 'Verified Garage Service'
                    : 'Scan Service QR'}
              </h2>
              <p style={{ margin: '2px 0 0', fontSize: '12.5px', color: '#64748B' }}>
                {modalState === 'imported-success'
                  ? 'Your verified garage service has been synchronized with your digital passport.'
                  : modalState === 'preview-loaded'
                    ? 'Review verified garage service details before adding to your history.'
                    : 'Scan a garage bill QR, upload a QR image, or paste the AutoCare QR link.'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleClose}
            disabled={isConfirming}
            aria-label="Close Scan Service QR modal"
            style={{
              background: 'transparent',
              border: 'none',
              color: '#64748B',
              cursor: isConfirming ? 'not-allowed' : 'pointer',
              opacity: isConfirming ? 0.45 : 1,
              padding: '6px',
              borderRadius: '8px',
            }}
          >
            <X size={20} />
          </button>
        </div>

        {/* Hidden file input & canvas for QR decoding */}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          style={{ display: 'none' }}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) {
              void handleImageFileSelected(file);
            }
            e.target.value = '';
          }}
        />
        <canvas ref={canvasRef} style={{ display: 'none' }} />

        {/* Body */}
        <div style={{ padding: '20px 22px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {/* Input Mode Picker (shown in idle / manual-input / error states) */}
          {(modalState === 'idle' || modalState === 'manual-input' || modalState === 'error') && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '10px' }}>
              <button
                type="button"
                onClick={() => void startCameraScan()}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: '8px',
                  padding: '14px 10px',
                  borderRadius: '10px',
                  border: '1px solid #CBD5E1',
                  background: '#F8FAFC',
                  color: '#0F172A',
                  fontSize: '12.5px',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                <Camera size={20} color="#0056A2" />
                <span>Live Camera</span>
              </button>

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: '8px',
                  padding: '14px 10px',
                  borderRadius: '10px',
                  border: '1px solid #CBD5E1',
                  background: '#F8FAFC',
                  color: '#0F172A',
                  fontSize: '12.5px',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                <ImageUp size={20} color="#0056A2" />
                <span>Upload QR Image</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  stopCamera();
                  setErrorMessage('');
                  setModalState('manual-input');
                }}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: '8px',
                  padding: '14px 10px',
                  borderRadius: '10px',
                  border: modalState === 'manual-input' ? '1.5px solid #0056A2' : '1px solid #CBD5E1',
                  background: modalState === 'manual-input' ? '#EFF6FF' : '#F8FAFC',
                  color: '#0F172A',
                  fontSize: '12.5px',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                <ClipboardPaste size={20} color="#0056A2" />
                <span>Paste QR Link</span>
              </button>
            </div>
          )}

          {/* Error Banner */}
          {modalState === 'error' && errorMessage && (
            <div
              role="alert"
              style={{
                background: '#FEF2F2',
                border: '1px solid #FECACA',
                color: '#B91C1C',
                borderRadius: '10px',
                padding: '12px 14px',
                display: 'flex',
                alignItems: 'flex-start',
                gap: '10px',
                fontSize: '13px',
              }}
            >
              <AlertCircle size={18} style={{ flexShrink: 0, marginTop: '1px' }} />
              <span>{errorMessage}</span>
            </div>
          )}

          {/* Live Camera View */}
          {modalState === 'camera-scanning' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', alignItems: 'center' }}>
              <div
                style={{
                  width: '100%',
                  borderRadius: '10px',
                  overflow: 'hidden',
                  background: '#0F172A',
                  border: '2px solid #0056A2',
                  position: 'relative',
                  minHeight: '240px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <video
                  ref={videoRef}
                  muted
                  playsInline
                  style={{ width: '100%', maxHeight: '320px', objectFit: 'cover', display: 'block' }}
                />
              </div>
              <p style={{ margin: 0, fontSize: '12.5px', color: '#475569' }}>
                Point your camera at the AutoCare Verified Service QR printed on the garage invoice.
              </p>
              <button
                type="button"
                onClick={handleScanAnother}
                style={{
                  background: '#FFFFFF',
                  border: '1px solid #CBD5E1',
                  borderRadius: '8px',
                  padding: '8px 14px',
                  fontSize: '13px',
                  fontWeight: 600,
                  color: '#334155',
                  cursor: 'pointer',
                }}
              >
                Stop Camera
              </button>
            </div>
          )}

          {/* Manual / Paste Link Form */}
          {(modalState === 'idle' || modalState === 'manual-input' || modalState === 'error') && (
            <form onSubmit={handleManualSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <label
                htmlFor="service-qr-manual-input"
                style={{ fontSize: '12.5px', fontWeight: 700, color: '#334155' }}
              >
                Paste AutoCare QR Link or 64-character Service Token
              </label>
              <div style={{ display: 'flex', gap: '8px' }}>
                <input
                  id="service-qr-manual-input"
                  type="text"
                  value={manualInput}
                  onChange={(e) => setManualInput(e.target.value)}
                  placeholder="https://.../service-history?importToken=... or 64-hex token"
                  autoComplete="off"
                  spellCheck={false}
                  style={{
                    flex: 1,
                    padding: '9px 12px',
                    borderRadius: '8px',
                    border: '1px solid #CBD5E1',
                    fontSize: '13px',
                    color: '#0F172A',
                  }}
                />
                <button
                  type="submit"
                  disabled={!manualInput.trim()}
                  style={{
                    background: '#0056A2',
                    color: '#FFFFFF',
                    border: 'none',
                    borderRadius: '8px',
                    padding: '9px 16px',
                    fontSize: '13px',
                    fontWeight: 700,
                    cursor: manualInput.trim() ? 'pointer' : 'not-allowed',
                    opacity: manualInput.trim() ? 1 : 0.55,
                    whiteSpace: 'nowrap',
                  }}
                >
                  Verify QR
                </button>
              </div>
            </form>
          )}

          {/* Decoding / Resolving Spinner */}
          {(modalState === 'image-scanning' || modalState === 'resolving') && (
            <div
              style={{
                padding: '36px 16px',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: '12px',
                color: '#0056A2',
              }}
            >
              <Loader2 size={32} className="animate-spin" />
              <span style={{ fontSize: '13.5px', fontWeight: 600, color: '#334155' }}>
                {modalState === 'image-scanning'
                  ? 'Reading QR code from image...'
                  : 'Verifying service bill with AutoCare...'}
              </span>
            </div>
          )}

          {/* Verified Service Preview */}
          {modalState === 'preview-loaded' && previewData && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              {/* Verified Garage Banner */}
              <div
                style={{
                  background: '#F0FDF4',
                  border: '1px solid #BBF7D0',
                  borderRadius: '10px',
                  padding: '12px 14px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: '8px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <ShieldCheck size={20} color="#15803D" />
                  <div>
                    <div style={{ fontSize: '14px', fontWeight: 800, color: '#14532D' }}>
                      {previewData.garage.name}
                    </div>
                    <div style={{ fontSize: '12px', color: '#166534' }}>
                      {previewData.garage.verified
                        ? 'Verified AutoCare Garage Partner'
                        : 'Garage Partner'}
                    </div>
                  </div>
                </div>
                <span
                  style={{
                    background: '#DCFCE7',
                    color: '#15803D',
                    borderRadius: '999px',
                    padding: '4px 10px',
                    fontSize: '11.5px',
                    fontWeight: 700,
                  }}
                >
                  Invoice #{previewData.invoice.invoiceNumber}
                </span>
              </div>

              {/* Different Vehicle Context Notice */}
              {vehicleDiffersFromCurrent && (
                <div
                  role="status"
                  style={{
                    background: '#EFF6FF',
                    border: '1px solid #BFDBFE',
                    color: '#1E40AF',
                    borderRadius: '8px',
                    padding: '10px 12px',
                    fontSize: '12.5px',
                    fontWeight: 600,
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                  }}
                >
                  <Info size={16} />
                  <span>This service belongs to {previewData.vehicle.registrationNumber}.</span>
                </div>
              )}

              {/* Already-existing ServiceRecord Notice */}
              {previewData.invoice.existingServiceRecord && (
                <div
                  role="status"
                  style={{
                    background: '#FEFCE8',
                    border: '1px solid #FDE047',
                    color: '#854D0E',
                    borderRadius: '8px',
                    padding: '10px 12px',
                    fontSize: '12.5px',
                    fontWeight: 600,
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                  }}
                >
                  <CheckCircle2 size={16} />
                  <span>Service record already exists for this invoice.</span>
                </div>
              )}

              {/* Vehicle & Service Metadata Grid */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                  gap: '10px 16px',
                  background: '#F8FAFC',
                  border: '1px solid #E2E8F0',
                  borderRadius: '10px',
                  padding: '14px',
                  fontSize: '13px',
                  color: '#334155',
                }}
              >
                <div>
                  <div style={{ fontSize: '11.5px', color: '#64748B', fontWeight: 600 }}>Vehicle</div>
                  <div style={{ fontWeight: 700, color: '#0F172A' }}>
                    {previewData.vehicle.manufacturer} {previewData.vehicle.model} (
                    {previewData.vehicle.registrationNumber})
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: '11.5px', color: '#64748B', fontWeight: 600 }}>Service Type</div>
                  <div style={{ fontWeight: 700, color: '#0F172A' }}>
                    {previewData.invoice.serviceType}
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: '11.5px', color: '#64748B', fontWeight: 600 }}>Service Date</div>
                  <div style={{ fontWeight: 600, color: '#0F172A' }}>
                    {formatPreviewDate(previewData.invoice.serviceDate)}
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: '11.5px', color: '#64748B', fontWeight: 600 }}>Mileage</div>
                  <div style={{ fontWeight: 600, color: '#0F172A' }}>
                    {Number(previewData.invoice.mileage || 0).toLocaleString()} km
                  </div>
                </div>
                {previewData.invoice.technicianName && (
                  <div style={{ gridColumn: '1 / -1' }}>
                    <div style={{ fontSize: '11.5px', color: '#64748B', fontWeight: 600 }}>
                      Technician
                    </div>
                    <div style={{ fontWeight: 600, color: '#0F172A' }}>
                      {previewData.invoice.technicianName}
                    </div>
                  </div>
                )}
              </div>

              {/* Work Performed & Parts Replaced */}
              <div
                style={{
                  border: '1px solid #E2E8F0',
                  borderRadius: '10px',
                  padding: '14px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '10px',
                  fontSize: '13px',
                }}
              >
                <div>
                  <div style={{ fontSize: '11.5px', color: '#64748B', fontWeight: 600, marginBottom: '3px' }}>
                    Work Performed
                  </div>
                  <div style={{ color: '#0F172A', lineHeight: '1.5' }}>
                    {previewData.invoice.workPerformed}
                  </div>
                </div>

                {previewData.invoice.partsReplaced.length > 0 && (
                  <div>
                    <div style={{ fontSize: '11.5px', color: '#64748B', fontWeight: 600, marginBottom: '4px' }}>
                      Parts Replaced
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                      {previewData.invoice.partsReplaced.map((part, idx) => (
                        <span
                          key={`${part}-${idx}`}
                          style={{
                            background: '#F1F5F9',
                            color: '#0F172A',
                            borderRadius: '6px',
                            padding: '3px 8px',
                            fontSize: '12px',
                            fontWeight: 600,
                          }}
                        >
                          {part}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Cost Breakdown */}
              <div
                style={{
                  background: '#F8FAFC',
                  border: '1px solid #E2E8F0',
                  borderRadius: '10px',
                  padding: '14px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '6px',
                  fontSize: '13px',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', color: '#475569' }}>
                  <span>Parts Cost</span>
                  <strong>LKR {Number(previewData.invoice.partsCost || 0).toLocaleString()}</strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', color: '#475569' }}>
                  <span>Labour Cost</span>
                  <strong>LKR {Number(previewData.invoice.labourCost || 0).toLocaleString()}</strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', color: '#475569' }}>
                  <span>Tax</span>
                  <strong>LKR {Number(previewData.invoice.taxAmount || 0).toLocaleString()}</strong>
                </div>
                {Number(previewData.invoice.discountAmount || 0) > 0 && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', color: '#15803D' }}>
                    <span>Discount</span>
                    <strong>
                      - LKR {Number(previewData.invoice.discountAmount).toLocaleString()}
                    </strong>
                  </div>
                )}
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    borderTop: '1px solid #CBD5E1',
                    paddingTop: '8px',
                    marginTop: '4px',
                    fontSize: '15px',
                    fontWeight: 800,
                    color: '#0F172A',
                  }}
                >
                  <span>Total Amount</span>
                  <span>LKR {Number(previewData.invoice.totalAmount || 0).toLocaleString()}</span>
                </div>
              </div>

              {/* Lightweight inline confirmation step before POST /api/service-import/confirm */}
              {isConfirmPromptOpen && (
                <div
                  role="region"
                  aria-label="Confirm service import"
                  style={{
                    background: '#EFF6FF',
                    border: '1.5px solid #0056A2',
                    borderRadius: '10px',
                    padding: '14px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '10px',
                  }}
                >
                  <div style={{ fontSize: '13.5px', fontWeight: 700, color: '#0F172A' }}>
                    {previewData.invoice.existingServiceRecord
                      ? 'Link this existing verified Garage service record to your vehicle history?'
                      : 'Add this verified Garage service to your vehicle history?'}
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
                    <button
                      type="button"
                      disabled={isConfirming}
                      onClick={() => setIsConfirmPromptOpen(false)}
                      style={{
                        background: '#FFFFFF',
                        color: '#334155',
                        border: '1px solid #CBD5E1',
                        borderRadius: '8px',
                        padding: '8px 14px',
                        fontSize: '13px',
                        fontWeight: 600,
                        cursor: isConfirming ? 'not-allowed' : 'pointer',
                        opacity: isConfirming ? 0.55 : 1,
                      }}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={isConfirming}
                      onClick={() => void handleConfirmImport()}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '6px',
                        background: '#0056A2',
                        color: '#FFFFFF',
                        border: 'none',
                        borderRadius: '8px',
                        padding: '8px 16px',
                        fontSize: '13px',
                        fontWeight: 700,
                        cursor: isConfirming ? 'not-allowed' : 'pointer',
                        opacity: isConfirming ? 0.7 : 1,
                      }}
                    >
                      {isConfirming ? (
                        <>
                          <Loader2 size={15} className="animate-spin" />
                          <span>Confirming...</span>
                        </>
                      ) : (
                        <span>Confirm</span>
                      )}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Post-Confirm Success View (Case 1 alreadyLinked vs Case 2 newly created) */}
          {modalState === 'imported-success' && importSuccessSummary && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div
                role="status"
                style={{
                  background: '#F0FDF4',
                  border: '1px solid #BBF7D0',
                  borderRadius: '10px',
                  padding: '16px',
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: '10px',
                }}
              >
                <CheckCircle2 size={22} color="#15803D" style={{ flexShrink: 0, marginTop: '1px' }} />
                <div>
                  <div style={{ fontSize: '14.5px', fontWeight: 800, color: '#14532D' }}>
                    {importSuccessSummary.alreadyLinked
                      ? 'This verified service is already linked and is available in your service history.'
                      : 'Verified service added to your service history.'}
                  </div>
                </div>
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                  gap: '10px 16px',
                  background: '#F8FAFC',
                  border: '1px solid #E2E8F0',
                  borderRadius: '10px',
                  padding: '14px',
                  fontSize: '13px',
                  color: '#334155',
                }}
              >
                <div>
                  <div style={{ fontSize: '11.5px', color: '#64748B', fontWeight: 600 }}>
                    Invoice Number
                  </div>
                  <div style={{ fontWeight: 700, color: '#0F172A' }}>
                    {importSuccessSummary.invoiceNumber}
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: '11.5px', color: '#64748B', fontWeight: 600 }}>Garage</div>
                  <div style={{ fontWeight: 700, color: '#0F172A' }}>
                    {importSuccessSummary.garageName}
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: '11.5px', color: '#64748B', fontWeight: 600 }}>Vehicle</div>
                  <div style={{ fontWeight: 700, color: '#0F172A' }}>
                    {importSuccessSummary.vehicleRegistration}
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: '11.5px', color: '#64748B', fontWeight: 600 }}>
                    Service Type
                  </div>
                  <div style={{ fontWeight: 700, color: '#0F172A' }}>
                    {importSuccessSummary.serviceType}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'flex-end',
            gap: '10px',
            flexWrap: 'wrap',
            padding: '14px 22px',
            borderTop: '1px solid #E2E8F0',
            background: '#F8FAFC',
            borderBottomLeftRadius: '14px',
            borderBottomRightRadius: '14px',
          }}
        >
          {(modalState === 'preview-loaded' ||
            modalState === 'error' ||
            modalState === 'imported-success') && (
            <button
              type="button"
              disabled={isConfirming}
              onClick={handleScanAnother}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                background: '#FFFFFF',
                color: '#0F172A',
                border: '1px solid #CBD5E1',
                borderRadius: '8px',
                padding: '9px 14px',
                fontSize: '13px',
                fontWeight: 600,
                cursor: isConfirming ? 'not-allowed' : 'pointer',
                opacity: isConfirming ? 0.55 : 1,
              }}
            >
              <RefreshCw size={14} />
              <span>Scan Another</span>
            </button>
          )}

          <button
            type="button"
            disabled={isConfirming}
            onClick={handleClose}
            style={{
              background: modalState === 'imported-success' ? '#0056A2' : '#FFFFFF',
              color: modalState === 'imported-success' ? '#FFFFFF' : '#334155',
              border: modalState === 'imported-success' ? 'none' : '1px solid #CBD5E1',
              borderRadius: '8px',
              padding: '9px 16px',
              fontSize: '13px',
              fontWeight: 700,
              cursor: isConfirming ? 'not-allowed' : 'pointer',
              opacity: isConfirming ? 0.55 : 1,
            }}
          >
            {modalState === 'imported-success'
              ? 'Done'
              : modalState === 'preview-loaded'
                ? 'Cancel'
                : 'Cancel'}
          </button>

          {modalState === 'preview-loaded' && previewData && !isConfirmPromptOpen && (
            <button
              type="button"
              disabled={isConfirming || !activeToken}
              onClick={() => setIsConfirmPromptOpen(true)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                background: '#0056A2',
                color: '#FFFFFF',
                border: 'none',
                borderRadius: '8px',
                padding: '9px 18px',
                fontSize: '13px',
                fontWeight: 700,
                cursor: isConfirming || !activeToken ? 'not-allowed' : 'pointer',
                opacity: isConfirming || !activeToken ? 0.6 : 1,
              }}
            >
              <ShieldCheck size={16} />
              <span>
                {previewData.invoice.existingServiceRecord
                  ? 'Link Existing Service Record'
                  : 'Add to My Service History'}
              </span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export default ScanServiceQrModal;
