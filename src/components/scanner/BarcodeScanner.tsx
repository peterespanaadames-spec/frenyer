import { useEffect, useRef, useState } from 'react';
import { RefreshCw, X, Zap, ZapOff } from 'lucide-react';
import { normalizeScannedCode } from '../../lib/barcode/codeMatching';
import {
  describeCameraError,
  listBarcodeCameras,
  setBarcodeCameraTorch,
  setBarcodeCameraZoom,
  startBarcodeCamera,
  stopBarcodeCamera,
  type BarcodeCameraSession
} from '../../lib/barcode/camera';
import { decodeVideoFrame, type DetectedCode } from '../../lib/barcode/scanner';
import './scanner.css';

interface BarcodeScannerProps {
  open: boolean;
  onClose: () => void;
  onDetected: (code: DetectedCode) => void;
  title?: string;
  variant?: 'web' | 'm2';
  /** Si es true no se cierra al leer: acumula códigos para conteo o recepción. */
  continuous?: boolean;
  hint?: string;
}

type ScannerStatus = 'starting' | 'active' | 'error';

const SCAN_BEEP_FREQUENCY = 2200;
const SCAN_BEEP_DURATION = 0.12;

export function playBarcodeScanSound(): void {
  try {
    const AudioCtor =
      (window as any).AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtor) return;
    const context = new AudioCtor();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    const now = context.currentTime;

    oscillator.type = 'square';
    oscillator.frequency.setValueAtTime(SCAN_BEEP_FREQUENCY, now);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.18, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + SCAN_BEEP_DURATION);

    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start(now);
    oscillator.stop(now + SCAN_BEEP_DURATION);
    oscillator.onended = () => context.close().catch(() => undefined);
  } catch {
    // El sonido es opcional.
  }
}

/**
 * Lector de códigos con cámara: pantalla completa, recorte central, zoom,
 * linterna y cambio de cámara cuando el equipo lo permite, entrada manual
 * siempre disponible y acumulación opcional para modo continuo.
 */
export function BarcodeScanner({
  open,
  onClose,
  onDetected,
  title = 'Escanear código',
  variant = 'web',
  continuous = false,
  hint
}: BarcodeScannerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sessionRef = useRef<BarcodeCameraSession | null>(null);
  const loopRef = useRef(0);
  const lockRef = useRef(false);
  const lastAttemptRef = useRef(0);
  const lastCodeRef = useRef<{ value: string; at: number } | null>(null);
  const detectedHandlerRef = useRef<(code: DetectedCode) => void>(() => undefined);

  const [status, setStatus] = useState<ScannerStatus>('starting');
  const [errorMessage, setErrorMessage] = useState('');
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState('');
  const [currentDeviceId, setCurrentDeviceId] = useState('');
  const [capabilities, setCapabilities] = useState<Record<string, any>>({});
  const [torchOn, setTorchOn] = useState(false);
  const [zoom, setZoom] = useState<number | null>(null);
  const [flash, setFlash] = useState(false);
  const [manualText, setManualText] = useState('');
  const [scanned, setScanned] = useState<Array<DetectedCode & { at: number }>>([]);

  const feedback = () => {
    playBarcodeScanSound();
    try {
      navigator.vibrate?.(80);
    } catch {
      // Vibración no disponible.
    }
    setFlash(true);
    window.setTimeout(() => setFlash(false), 220);
  };

  const handleDetected = (code: DetectedCode) => {
    const value = normalizeScannedCode(code.value);
    if (!value) return;
    const now = Date.now();
    const last = lastCodeRef.current;
    if (last && last.value === value && now - last.at < 1500) return;
    lastCodeRef.current = { value, at: now };
    feedback();

    if (continuous) {
      setScanned((prev) => [{ ...code, value, at: now }, ...prev].slice(0, 12));
      return;
    }
    onDetected({ ...code, value });
    window.setTimeout(() => onClose(), 180);
  };
  detectedHandlerRef.current = handleDetected;

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) return;

    setStatus('starting');
    setErrorMessage('');
    setScanned([]);
    setManualText('');
    setTorchOn(false);
    setZoom(null);
    lastCodeRef.current = null;

    const boot = async () => {
      try {
        const session = await startBarcodeCamera(video, deviceId || undefined);
        if (cancelled) {
          stopBarcodeCamera(session, video);
          return;
        }
        sessionRef.current = session;
        setCapabilities(session.capabilities || {});
        setStatus('active');
        const settings = session.track.getSettings?.() || {};
        if (settings.deviceId) setCurrentDeviceId(settings.deviceId);
        const devices = await listBarcodeCameras();
        if (!cancelled) setCameras(devices);

        const tick = async () => {
          if (cancelled) return;
          const now = performance.now();
          if (
            !lockRef.current &&
            video.readyState >= 2 &&
            now - lastAttemptRef.current >= 120
          ) {
            lockRef.current = true;
            lastAttemptRef.current = now;
            try {
              const code = await decodeVideoFrame(video, canvas);
              if (code && !cancelled) detectedHandlerRef.current(code);
            } catch {
              // Se reintenta en el siguiente cuadro.
            }
            lockRef.current = false;
          }
          loopRef.current = requestAnimationFrame(tick);
        };
        loopRef.current = requestAnimationFrame(tick);
      } catch (error) {
        if (!cancelled) {
          setStatus('error');
          setErrorMessage(describeCameraError(error));
        }
      }
    };
    void boot();

    return () => {
      cancelled = true;
      cancelAnimationFrame(loopRef.current);
      stopBarcodeCamera(sessionRef.current, video);
      sessionRef.current = null;
      lockRef.current = false;
    };
  }, [open, deviceId]);

  if (!open) return null;

  const track = sessionRef.current?.track;
  const zoomCaps = capabilities.zoom;
  const zoomOptions =
    zoomCaps && Number.isFinite(zoomCaps.max)
      ? [1, 2, 3].filter(
          (value) => value >= (zoomCaps.min ?? 1) && value <= Number(zoomCaps.max)
        )
      : [];

  const toggleTorch = async () => {
    if (!track) return;
    const enabled = await setBarcodeCameraTorch(track, !torchOn);
    if (enabled) setTorchOn((prev) => !prev);
  };

  const applyZoom = async (value: number) => {
    if (!track) return;
    const applied = await setBarcodeCameraZoom(track, value);
    if (applied !== null) setZoom(applied);
  };

  const switchCamera = () => {
    if (cameras.length < 2) return;
    const index = cameras.findIndex((camera) => camera.deviceId === currentDeviceId);
    const next = cameras[(index + 1 + cameras.length) % cameras.length];
    if (next) setDeviceId(next.deviceId);
  };

  const submitManual = (event: React.FormEvent) => {
    event.preventDefault();
    const value = normalizeScannedCode(manualText);
    if (!value) return;
    if (continuous) {
      setScanned((prev) => [{ value, format: 'MANUAL', at: Date.now() }, ...prev].slice(0, 12));
      setManualText('');
      return;
    }
    onDetected({ value, format: 'MANUAL' });
    onClose();
  };

  return (
    <div
      className={`bcscan${variant === 'm2' ? ' bcscan--m2' : ''}${flash ? ' is-flash' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div className="bcscan__head">
        <h2 className="bcscan__title">{title}</h2>
        <button type="button" className="bcscan__close" onClick={onClose} aria-label="Cerrar">
          <X size={22} strokeWidth={2.5} />
        </button>
      </div>

      <div className="bcscan__stage">
        <video ref={videoRef} className="bcscan__video" playsInline muted autoPlay aria-hidden="true" />
        <canvas ref={canvasRef} className="bcscan__canvas" aria-hidden="true" />
        <div className="bcscan__frame" aria-hidden="true">
          <span className="bcscan__laser" />
        </div>
        {status === 'starting' ? (
          <div className="bcscan__status">Abriendo cámara…</div>
        ) : null}
        {status === 'error' ? (
          <div className="bcscan__status bcscan__status--error">{errorMessage}</div>
        ) : null}
        <p className="bcscan__hint">{hint || 'Apunta al código dentro del marco.'}</p>
      </div>

      <div className="bcscan__controls">
        {cameras.length > 1 ? (
          <button type="button" className="bcscan__control" onClick={switchCamera}>
            <RefreshCw size={16} strokeWidth={2.4} /> Cambiar
          </button>
        ) : null}
        {capabilities.torch ? (
          <button
            type="button"
            className={`bcscan__control${torchOn ? ' is-active' : ''}`}
            onClick={toggleTorch}
            aria-pressed={torchOn}
          >
            {torchOn ? <ZapOff size={16} strokeWidth={2.4} /> : <Zap size={16} strokeWidth={2.4} />}
            Linterna
          </button>
        ) : null}
        {zoomOptions.map((value) => (
          <button
            key={value}
            type="button"
            className={`bcscan__control${zoom === value ? ' is-active' : ''}`}
            onClick={() => applyZoom(value)}
            aria-pressed={zoom === value}
          >
            {value}x
          </button>
        ))}
      </div>

      {continuous && scanned.length > 0 ? (
        <ul className="bcscan__list">
          {scanned.map((code, index) => (
            <li key={`${code.value}-${code.at}-${index}`}>
              <strong>{code.value}</strong>
              <span>{code.format}</span>
            </li>
          ))}
        </ul>
      ) : null}

      <form className="bcscan__manual" onSubmit={submitManual}>
        <input
          value={manualText}
          onChange={(event) => setManualText(event.target.value)}
          placeholder="O escribe el código"
          aria-label="Código manual"
          autoComplete="off"
        />
        <button type="submit" className="bcscan__manual-btn">
          Usar
        </button>
      </form>
    </div>
  );
}
