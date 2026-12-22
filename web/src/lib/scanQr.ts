// QR reading with the browser's own BarcodeDetector (Chrome, Edge, Android): no library.
type Detector = { detect: (s: ImageBitmapSource) => Promise<{ rawValue: string }[]> };
function detector(): Detector | null {
  const D = (window as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => Detector }).BarcodeDetector;
  return D ? new D({ formats: ["qr_code"] }) : null;
}
export const NO_DETECTOR = "This browser cannot read QR codes: paste the code text instead";

/** Reads one QR code with the back camera. `onReady` runs once the camera is on. */
export async function scanCamera(onReady: () => void): Promise<string> {
  const d = detector();
  if (!d) throw new Error(NO_DETECTOR);
  const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
  try {
    const v = document.createElement("video");
    v.srcObject = stream; v.muted = true; v.playsInline = true;
    await v.play();
    onReady();
    for (let n = 0; n < 150; n++) {
      const [hit] = await d.detect(v);
      if (hit?.rawValue) return hit.rawValue;
      await new Promise((x) => setTimeout(x, 200));
    }
    throw new Error("No QR code seen in 30 seconds");
  } finally {
    stream.getTracks().forEach((x) => x.stop());
  }
}

/** Reads a QR code out of a picture, such as a screenshot of a shop's QRIS. */
export async function scanImage(file: Blob): Promise<string> {
  const d = detector();
  if (!d) throw new Error(NO_DETECTOR);
  const [hit] = await d.detect(await createImageBitmap(file));
  if (!hit?.rawValue) throw new Error("No QR code found in that picture");
  return hit.rawValue;
}
