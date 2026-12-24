// Codes on screen and codes in the camera. The two libraries are nearly half of the app's script and Home needs neither, so each is a
// file of its own that preloadQr() fetches after the first picture.

/** The library behind `load`, fetched by whoever asks first. A download that failed is tried again by the next one who asks. */
function library<T>(load: () => Promise<T>): () => Promise<T> {
  let loading: Promise<T> | null = null;
  return () =>
    (loading ??= load().catch((e: unknown) => {
      loading = null;
      throw e;
    }));
}
const writer = library(() => import('qrcode'));
const reader = library(() => import('jsqr'));

const SCAN_MAX_SIDE = 640;
const SCAN_FRAME_MS = 100; // at most 10 frames per second

interface QrDetector {
  detect(source: CanvasImageSource): Promise<Array<{ rawValue: string }>>;
}

interface QrDetectorClass {
  new (options: { formats: string[] }): QrDetector;
  getSupportedFormats(): Promise<string[]>;
}

/** Loads what this device will need: the first code then appears at once, and pairing works even if the network goes away now. */
export function preloadQr(): Promise<unknown> {
  return Promise.allSettled([writer(), 'BarcodeDetector' in globalThis ? null : reader()]);
}

export async function qrDataUrl(text: string): Promise<string> {
  const { default: QRCode } = await writer();
  return QRCode.toDataURL(text, { errorCorrectionLevel: 'L', margin: 2, scale: 8 });
}

/**
 * Decodes QR codes from a playing video until the returned stop function is called. Calls onCode once per distinct text in
 * a row. The caller owns the camera stream.
 */
export function scanFrames(video: HTMLVideoElement, onCode: (text: string) => void): () => void {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  const detector = qrDetector();
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = '';

  const tick = async () => {
    const started = performance.now();
    const text = await decodeFrame().catch(() => null);
    if (stopped) return;
    if (text && text !== last) {
      last = text;
      onCode(text);
    }
    if (!stopped) timer = setTimeout(tick, Math.max(0, SCAN_FRAME_MS - (performance.now() - started)));
  };

  async function decodeFrame(): Promise<string | null> {
    const { videoWidth, videoHeight } = video;
    if (!videoWidth || !videoHeight) return null;
    const scale = Math.min(1, SCAN_MAX_SIDE / Math.max(videoWidth, videoHeight));
    const width = Math.round(videoWidth * scale);
    const height = Math.round(videoHeight * scale);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    context.drawImage(video, 0, 0, width, height);
    const native = await detector;
    if (native) return (await native.detect(canvas))[0]?.rawValue ?? null;
    const { default: jsQR } = await reader();
    const image = context.getImageData(0, 0, width, height);
    return jsQR(image.data, width, height, { inversionAttempts: 'attemptBoth' })?.data ?? null;
  }

  void tick();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

async function qrDetector(): Promise<QrDetector | null> {
  const Detector = (globalThis as { BarcodeDetector?: QrDetectorClass }).BarcodeDetector;
  try {
    if (Detector && (await Detector.getSupportedFormats()).includes('qr_code')) return new Detector({ formats: ['qr_code'] });
  } catch {
    // Some platforms expose the class without a working backend; jsQR covers them.
  }
  return null;
}
