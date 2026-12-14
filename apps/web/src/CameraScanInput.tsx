import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { MessageKey } from './i18n.ts';

type DetectedBarcode = { rawValue?: string };
type BrowserBarcodeDetector = { detect: (source: HTMLVideoElement) => Promise<DetectedBarcode[]> };
type BrowserBarcodeDetectorConstructor = {
  new (options: { formats: string[] }): BrowserBarcodeDetector;
  getSupportedFormats?: () => Promise<string[]>;
};

const COMMON_FORMATS = [
  'code_128', 'code_39', 'codabar', 'ean_13', 'ean_8', 'upc_a', 'upc_e', 'itf', 'qr_code', 'data_matrix',
];

export function CameraScanInput({
  label,
  value,
  onChange,
  t,
  description,
  maxLength = 80,
  required = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  t: (key: MessageKey) => string;
  description?: string;
  maxLength?: number;
  required?: boolean;
}) {
  const inputId = useId();
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<'starting' | 'scanning' | 'error'>('starting');
  const [errorKey, setErrorKey] = useState<MessageKey | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const onChangeRef = useRef(onChange);
  const wasOpenRef = useRef(false);
  onChangeRef.current = onChange;

  useEffect(() => {
    if (!open) return;

    let active = true;
    let stream: MediaStream | null = null;
    let timeoutId: number | null = null;
    let hasReportedResult = false;
    const stopStream = () => {
      if (!stream) return;
      stream?.getTracks().forEach((track) => track.stop());
      if (videoRef.current?.srcObject === stream) videoRef.current.srcObject = null;
      stream = null;
    };
    const fail = (key: MessageKey) => {
      if (!active) return;
      setErrorKey(key);
      setStatus('error');
      stopStream();
    };
    const detectorApi = (globalThis as typeof globalThis & { BarcodeDetector?: BrowserBarcodeDetectorConstructor }).BarcodeDetector;

    const start = async () => {
      if (!window.isSecureContext) {
        fail('cameraScanSecureContext');
        return;
      }
      if (!navigator.mediaDevices?.getUserMedia) {
        fail('cameraScanNoCamera');
        return;
      }

      let detector: BrowserBarcodeDetector | undefined;
      try {
        if (detectorApi) {
          const supported = await detectorApi.getSupportedFormats?.() ?? COMMON_FORMATS;
          if (COMMON_FORMATS.every(format=>supported.includes(format)))
            detector = new detectorApi({ formats: COMMON_FORMATS });
        }
      } catch { /* Continue with local decoding. */ }
      if (!active) return;
      try {
        detector ??= (await import('./local-barcode.ts')).localBarcodeReader();
      } catch {
        fail('cameraScanUnsupported');
        return;
      }
      if (!active) return;

      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
      } catch (error) {
        const name = error instanceof DOMException ? error.name : '';
        fail(name === 'NotFoundError' || name === 'OverconstrainedError' ? 'cameraScanNoCamera'
          : name === 'NotAllowedError' || name === 'SecurityError' ? 'cameraScanPermission'
            : 'cameraScanError');
        return;
      }
      if (!active) {
        stopStream();
        return;
      }

      const video = videoRef.current;
      if (!video) {
        fail('cameraScanError');
        return;
      }
      video.srcObject = stream;
      try {
        await video.play();
      } catch {
        fail('cameraScanError');
        return;
      }
      if (!active) return;
      setStatus('scanning');

      const scan = async () => {
        if (!active || hasReportedResult) return;
        if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
          try {
            const results = await detector.detect(video);
            if (!active) return;
            const rawValue = results.find((result) => typeof result.rawValue === 'string' && result.rawValue.trim())?.rawValue?.trim();
            if (rawValue) {
              if (rawValue.length > maxLength) {
                fail('cameraScanError');
                return;
              }
              hasReportedResult = true;
              onChangeRef.current(rawValue);
              setOpen(false);
              return;
            }
          } catch {
            fail('cameraScanError');
            return;
          }
        }
        timeoutId = window.setTimeout(() => void scan(), 180);
      };
      void scan();
    };

    setStatus('starting');
    setErrorKey(null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    const hide = () => { if (document.hidden) setOpen(false); };
    document.addEventListener('visibilitychange',hide);
    void start();
    return () => {
      active = false;
      if (timeoutId !== null) window.clearTimeout(timeoutId);
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('visibilitychange',hide);
      stopStream();
    };
  }, [open, maxLength]);

  useEffect(() => {
    if (!open && wasOpenRef.current) triggerRef.current?.focus();
    wasOpenRef.current = open;
  }, [open]);

  const dialog = open && typeof document !== 'undefined' ? createPortal(
    <div className="camera-scan-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setOpen(false); }}>
      <section className="camera-scan-dialog" role="dialog" aria-modal="true" aria-labelledby="camera-scan-title" onKeyDown={(event) => {
        if (event.key !== 'Tab') return;
        const focusable = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'))
          .filter((element) => element.offsetParent !== null);
        const first = focusable[0];
        const last = focusable.at(-1);
        if (!first || !last) return;
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }}>
        <header className="camera-scan-dialog-heading">
          <div><h2 id="camera-scan-title">{t('cameraScanTitle')}</h2><p>{t('cameraScanHint')}</p></div>
          <button ref={closeRef} className="camera-scan-close" type="button" aria-label={t('cameraScanClose')} onClick={() => setOpen(false)} autoFocus>×</button>
        </header>
        <div className="camera-scan-view">
          <video ref={videoRef} autoPlay muted playsInline aria-label={t('cameraScanTitle')} />
          {status === 'scanning' && <span className="camera-scan-reticle" aria-hidden="true"><i /></span>}
        </div>
        <p className={`camera-scan-status ${status === 'error' ? 'is-error' : ''}`} role="status" aria-live="polite">
          {errorKey ? t(errorKey) : status === 'starting' ? t('cameraScanStarting') : t('cameraScanReady')}
        </p>
        <div className="camera-scan-dialog-actions"><button className="button button-secondary" type="button" onClick={() => setOpen(false)}>{t('cameraScanClose')}</button></div>
      </section>
    </div>,
    document.body,
  ) : null;

  return <>
    <div className="camera-scan-field">
      <label className="camera-scan-label" htmlFor={inputId}>{label}</label>
      {description && <small className="camera-scan-description">{description}</small>}
      <span className="camera-scan-control">
      <input id={inputId} aria-label={label} placeholder={label} value={value} onChange={(event) => onChange(event.target.value)} maxLength={maxLength} autoComplete="off" required={required} />
      <button ref={triggerRef} className="camera-scan-trigger" type="button" aria-label={t('openCameraScanner')} title={t('openCameraScanner')} onClick={() => setOpen(true)}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8V5.8c0-1 .8-1.8 1.8-1.8H8M16 4h2.2c1 0 1.8.8 1.8 1.8V8M20 16v2.2c0 1-.8 1.8-1.8 1.8H16M8 20H5.8c-1 0-1.8-.8-1.8-1.8V16"/><circle cx="12" cy="12" r="4"/><path d="M12 8v8M8 12h8"/></svg>
      </button>
      </span>
    </div>
    {dialog}
  </>;
}
