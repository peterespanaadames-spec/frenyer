/**
 * Control de la cámara para el lector de códigos.
 *
 * Pide la mejor resolución disponible (con descenso automático si el equipo no
 * la acepta), intenta enfoque continuo y expone zoom/linterna solo cuando el
 * dispositivo los soporta (en iPhone/Safari no existen).
 */

export interface BarcodeCameraSession {
  stream: MediaStream;
  track: MediaStreamTrack;
  /** Capacidades reales del track; zoom, torch y focusMode no están tipados en el DOM. */
  capabilities: Record<string, any>;
}

const RESOLUTIONS: Array<{ width: ConstrainULong; height: ConstrainULong }> = [
  { width: { ideal: 1920 }, height: { ideal: 1080 } },
  { width: { ideal: 1280 }, height: { ideal: 720 } },
  { width: { ideal: 640 }, height: { ideal: 480 } }
];

async function openStream(
  deviceId: string | null,
  resolution: { width: ConstrainULong; height: ConstrainULong }
): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      ...(deviceId
        ? { deviceId: { exact: deviceId } }
        : { facingMode: { ideal: 'environment' } }),
      ...resolution,
      frameRate: { ideal: 30, min: 10 }
    }
  });
}

/** Abre la cámara en el video indicado y devuelve la sesión lista para leer. */
export async function startBarcodeCamera(
  video: HTMLVideoElement,
  preferredDeviceId?: string | null
): Promise<BarcodeCameraSession> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('Este navegador no permite usar la cámara.');
  }

  let stream: MediaStream | null = null;
  let lastError: unknown = null;
  const deviceAttempts = preferredDeviceId ? [preferredDeviceId, null] : [null];

  outer: for (const deviceId of deviceAttempts) {
    for (const resolution of RESOLUTIONS) {
      try {
        stream = await openStream(deviceId, resolution);
        break outer;
      } catch (error) {
        lastError = error;
        const name = (error as any)?.name;
        if (name === 'NotAllowedError' || name === 'SecurityError') break outer;
      }
    }
  }

  if (!stream) {
    throw lastError instanceof Error ? lastError : new Error('No se pudo abrir la cámara.');
  }

  video.srcObject = stream;
  video.muted = true;
  video.setAttribute('playsinline', 'true');
  await video.play().catch(() => undefined);

  const track = stream.getVideoTracks()[0];
  const capabilities: Record<string, any> =
    track && typeof track.getCapabilities === 'function' ? (track.getCapabilities() as any) : {};

  if (Array.isArray(capabilities.focusMode) && capabilities.focusMode.includes('continuous')) {
    await track
      .applyConstraints({ advanced: [{ focusMode: 'continuous' }] } as any)
      .catch(() => undefined);
  }

  return { stream, track, capabilities };
}

/** Detiene la cámara y libera el video. */
export function stopBarcodeCamera(
  session: BarcodeCameraSession | null,
  video?: HTMLVideoElement | null
): void {
  try {
    session?.stream?.getTracks().forEach((track) => track.stop());
  } catch {
    // La cámara ya pudo haberse cerrado.
  }
  if (video) {
    try {
      video.pause();
      video.srcObject = null;
    } catch {
      // Nada que liberar.
    }
  }
}

/** Cámaras disponibles (sus nombres solo aparecen tras dar permiso). */
export async function listBarcodeCameras(): Promise<MediaDeviceInfo[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((device) => device.kind === 'videoinput');
  } catch {
    return [];
  }
}

/** Aplica zoom si el equipo lo soporta; devuelve el valor aplicado o null. */
export async function setBarcodeCameraZoom(
  track: MediaStreamTrack,
  value: number
): Promise<number | null> {
  const capabilities: any =
    typeof track.getCapabilities === 'function' ? track.getCapabilities() : {};
  const zoom = capabilities?.zoom;
  if (!zoom || typeof zoom.max !== 'number') return null;
  const clamped = Math.min(Math.max(value, zoom.min ?? 1), zoom.max);
  try {
    await track.applyConstraints({ advanced: [{ zoom: clamped }] } as any);
    return clamped;
  } catch {
    return null;
  }
}

/** Enciende o apaga la linterna si el equipo la tiene. */
export async function setBarcodeCameraTorch(
  track: MediaStreamTrack,
  enabled: boolean
): Promise<boolean> {
  const capabilities: any =
    typeof track.getCapabilities === 'function' ? track.getCapabilities() : {};
  if (!capabilities?.torch) return false;
  try {
    await track.applyConstraints({ advanced: [{ torch: enabled }] } as any);
    return true;
  } catch {
    return false;
  }
}

/** Mensaje claro en español para un error de cámara. */
export function describeCameraError(error: unknown): string {
  const name = (error as any)?.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'No diste permiso para usar la cámara. Habilítalo en el navegador o escribe el código a mano.';
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return 'No se encontró una cámara disponible. Escribe el código a mano.';
  }
  if (name === 'NotReadableError') {
    return 'La cámara está siendo usada por otra aplicación. Ciérrala e intenta de nuevo.';
  }
  return 'No se pudo abrir la cámara. Escribe el código a mano.';
}
