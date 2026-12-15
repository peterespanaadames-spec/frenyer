/**
 * Motor de lectura de códigos de barras.
 *
 * Estrategia en dos niveles:
 * 1. `BarcodeDetector` nativo cuando el navegador lo soporta (rápido y sin
 *    descargar nada).
 * 2. `zxing-wasm` como respaldo universal (iPhone/Safari incluidos), con el
 *    WebAssembly servido desde el propio dominio y cargado solo al escanear.
 */

import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';
import { normalizeScannedCode } from './codeMatching';

export interface DetectedCode {
  value: string;
  format: string;
}

/** Formatos 1D comerciales y 2D habituales en etiquetas de producto. */
const ZXING_FORMATS = [
  'EAN13',
  'EAN8',
  'UPCA',
  'UPCE',
  'Code128',
  'Code39',
  'ITF',
  'QRCode',
  'DataMatrix',
  'Aztec',
  'PDF417'
];

const NATIVE_FORMATS = [
  'ean_13',
  'ean_8',
  'upc_a',
  'upc_e',
  'code_128',
  'code_39',
  'itf',
  'qr_code',
  'data_matrix',
  'aztec',
  'pdf417'
];

let zxingPrepared = false;

function prepareZXing(): void {
  if (zxingPrepared) return;
  zxingPrepared = true;
  try {
    prepareZXingModule({
      overrides: {
        locateFile: (path, prefix) => (path.endsWith('.wasm') ? wasmUrl : prefix + path)
      },
      fireImmediately: true
    });
  } catch {
    zxingPrepared = false;
  }
}

let nativeDetector: any = null;
let nativeChecked = false;

async function getNativeDetector(): Promise<any> {
  if (nativeChecked) return nativeDetector;
  nativeChecked = true;
  const Detector = (globalThis as any).BarcodeDetector;
  if (!Detector) return null;
  try {
    const supported: string[] = (await Detector.getSupportedFormats?.()) || [];
    const formats = NATIVE_FORMATS.filter((format) => supported.includes(format));
    nativeDetector = new Detector(formats.length ? { formats } : undefined);
  } catch {
    nativeDetector = null;
  }
  return nativeDetector;
}

/**
 * Decodifica un recorte ya dibujado en canvas (o sus píxeles) y devuelve el
 * primer código válido. Nunca lanza: si no puede leer, devuelve null.
 */
export async function decodeSource(
  source: HTMLCanvasElement | ImageData
): Promise<DetectedCode | null> {
  const detector = await getNativeDetector();
  if (detector) {
    try {
      const results = await detector.detect(source as any);
      const first = (results || []).find((result: any) => result?.rawValue);
      if (first) {
        return {
          value: normalizeScannedCode(first.rawValue),
          format: String(first.format || '')
        };
      }
    } catch {
      // El detector nativo puede fallar con canvas: se intenta zxing.
    }
  }

  try {
    prepareZXing();
    let imageData: ImageData;
    if (source instanceof ImageData) {
      imageData = source;
    } else {
      const ctx = source.getContext('2d', { willReadFrequently: true });
      if (!ctx) return null;
      imageData = ctx.getImageData(0, 0, source.width, source.height);
    }

    const results = await readBarcodes(imageData, {
      formats: ZXING_FORMATS as any,
      tryHarder: true,
      tryRotate: true,
      tryInvert: false,
      tryDownscale: true,
      maxNumberOfSymbols: 1
    });

    const first = (results || []).find((result) => result?.isValid && result.text);
    if (!first) return null;
    return {
      value: normalizeScannedCode(first.text),
      format: String(first.format || '')
    };
  } catch {
    return null;
  }
}

/**
 * Recorta la franja central del video (ROI), la dibuja a resolución útil y la
 * decodifica. Recortar reduce píxeles: más lecturas por segundo y menos
 * falsos positivos. Devuelve null si no hay imagen o no se leyó nada.
 */
export async function decodeVideoFrame(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement
): Promise<DetectedCode | null> {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return null;

  // Franja central de ancho completo: los códigos 1D largos no se cortan.
  const roiWidth = vw;
  const roiHeight = Math.round(vh * 0.56);
  const sourceX = 0;
  const sourceY = Math.round((vh - roiHeight) / 2);

  const scale = Math.min(1, 1280 / roiWidth);
  const canvasWidth = Math.max(1, Math.round(roiWidth * scale));
  const canvasHeight = Math.max(1, Math.round(roiHeight * scale));

  canvas.width = canvasWidth;
  canvas.height = canvasHeight;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  ctx.drawImage(video, sourceX, sourceY, roiWidth, roiHeight, 0, 0, canvasWidth, canvasHeight);
  return decodeSource(canvas);
}

/** ¿Este navegador tiene el detector nativo (sin descargar el respaldo)? */
export function hasNativeBarcodeDetector(): boolean {
  return typeof (globalThis as any).BarcodeDetector === 'function';
}
