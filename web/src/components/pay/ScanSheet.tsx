"use client";

/**
 * Scan a code and route it: a Stellar address or SEP-7 request goes to Send, a
 * merchant QR goes to Pay where Gaian quotes it.
 *
 * A camera is not always there — a judge on a laptop, a desktop browser, a
 * permission that was denied — so paste and image upload are first-class paths,
 * not an apology. Detection is `BarcodeDetector` when the browser has it, and
 * the sheet says so plainly when it does not.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { classifyScan, type ScanRoute } from "@/aevum/pay/scan";
import { AlertIcon, CheckIcon, ScanIcon } from "@/components/pay/icons";
import { Sheet } from "./Sheet";

/** `BarcodeDetector` is not in the DOM lib yet, and is still not universal. */
interface DetectedBarcode {
  rawValue: string;
}
interface BarcodeDetectorLike {
  detect: (source: CanvasImageSource | ImageBitmapSource) => Promise<DetectedBarcode[]>;
}
type BarcodeDetectorConstructor = new (options?: { formats?: string[] }) => BarcodeDetectorLike;

function detectorFactory(): BarcodeDetectorConstructor | null {
  const ctor = (globalThis as { BarcodeDetector?: BarcodeDetectorConstructor }).BarcodeDetector;
  return ctor ?? null;
}

export function ScanSheet({
  open,
  onClose,
  onDetected,
}: {
  open: boolean;
  onClose: () => void;
  onDetected: (route: ScanRoute) => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [found, setFound] = useState<ScanRoute | null>(null);
  const [manual, setManual] = useState("");
  const [cameraLive, setCameraLive] = useState(false);

  const supported = detectorFactory() !== null;

  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    setCameraLive(false);
  }, []);

  const accept = useCallback(
    (raw: string) => {
      const route = classifyScan(raw);
      setFound(route);
      setError(route.kind === "unknown" ? "That code is not a Stellar address or a payment QR." : null);
      if (route.kind !== "unknown") stopCamera();
    },
    [stopCamera],
  );

  const startCamera = useCallback(async () => {
    setError(null);
    setNotice(null);
    if (!supported) {
      setNotice("This browser cannot decode a camera feed. Paste the code or upload a screenshot instead.");
      return;
    }
    if (navigator.mediaDevices?.getUserMedia === undefined) {
      setNotice("This page is not in a secure context, so the camera is unavailable. Paste or upload instead.");
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false,
      });
      streamRef.current = stream;
      setCameraLive(true);
      if (videoRef.current !== null) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
    } catch (cause) {
      const name = cause instanceof DOMException ? cause.name : "";
      setNotice(
        name === "NotAllowedError"
          ? "Camera permission was declined. Paste the code or upload a screenshot instead."
          : "No camera answered. Paste the code or upload a screenshot instead.",
      );
    }
  }, [supported]);

  // The detection loop runs only while the camera is live and nothing is found.
  useEffect(() => {
    if (!open || !cameraLive || found !== null) return;
    const Detector = detectorFactory();
    if (Detector === null) return;

    const detector = new Detector({ formats: ["qr_code"] });
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const tick = async () => {
      if (cancelled || videoRef.current === null) return;
      try {
        const codes = await detector.detect(videoRef.current);
        const first = codes[0];
        if (first !== undefined && first.rawValue.trim() !== "") {
          accept(first.rawValue);
          return;
        }
      } catch {
        // A frame that cannot be decoded is normal; keep looking.
      }
      timer = setTimeout(() => void tick(), 350);
    };

    void tick();
    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
    };
  }, [open, cameraLive, found, accept]);

  useEffect(() => {
    if (!open) {
      stopCamera();
      setFound(null);
      setError(null);
      setNotice(null);
      setManual("");
    }
  }, [open, stopCamera]);

  useEffect(() => stopCamera, [stopCamera]);

  const decodeFile = async (file: File) => {
    setError(null);
    const Detector = detectorFactory();
    if (Detector === null) {
      setError("This browser cannot read a QR from an image. Paste the code instead.");
      return;
    }
    try {
      const bitmap = await createImageBitmap(file);
      const codes = await new Detector({ formats: ["qr_code"] }).detect(bitmap);
      const first = codes[0];
      if (first === undefined) {
        setError("No QR code was found in that image.");
        return;
      }
      accept(first.rawValue);
    } catch {
      setError("That image could not be read.");
    }
  };

  const confirm = () => {
    if (found === null || found.href === null) return;
    onDetected(found);
    onClose();
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Scan to pay"
      sub="Point at a merchant QR, or a Stellar address. Nothing is sent until you confirm."
    >
      <div className="scan-stage">
        <video
          ref={videoRef}
          className="scan-video"
          playsInline
          muted
          aria-label="Camera preview"
          data-live={cameraLive ? "true" : "false"}
        />
        {!cameraLive ? (
          <div className="scan-placeholder">
            <ScanIcon size={30} />
            <span>{found === null ? "The camera is off" : "Code captured"}</span>
          </div>
        ) : null}
        <div className="scan-frame" aria-hidden="true" />
      </div>

      {found !== null ? (
        <div className={`scan-result ${found.kind === "unknown" ? "bad" : "ok"}`} role="status">
          <span className="scan-result-icon">
            {found.kind === "unknown" ? <AlertIcon size={17} /> : <CheckIcon size={17} />}
          </span>
          <span>
            <b>{found.summary}</b>
            <span className="scan-payload">{found.payload.slice(0, 64)}{found.payload.length > 64 ? "…" : ""}</span>
          </span>
        </div>
      ) : null}

      <div className="pay-acts" style={{ marginTop: 14 }}>
        {found === null ? (
          <button type="button" className="pay-btn blue" onClick={() => void startCamera()} disabled={cameraLive}>
            {cameraLive ? "Looking for a code…" : "Use the camera"}
          </button>
        ) : (
          <button type="button" className="pay-btn blue" onClick={confirm} disabled={found.href === null}>
            {found.kind === "merchant-qr" ? "Continue to pay" : "Continue to send"}
          </button>
        )}
        <button type="button" className="pay-btn ghost" onClick={() => fileRef.current?.click()}>
          Upload a screenshot
        </button>
      </div>

      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file !== undefined) void decodeFile(file);
        }}
      />

      <label className="pay-field" style={{ marginTop: 16 }}>
        <span className="scan-label">Or paste the code</span>
        <input
          className="pay-input"
          value={manual}
          onChange={(event) => setManual(event.target.value)}
          placeholder="G… or 000201…"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
        />
      </label>
      <div className="pay-acts" style={{ marginTop: 10 }}>
        <button
          type="button"
          className="pay-btn ghost wide"
          disabled={manual.trim() === ""}
          onClick={() => accept(manual)}
        >
          Read it
        </button>
      </div>

      {notice !== null ? (
        <p className="pay-hint" role="status" style={{ marginTop: 12 }}>
          {notice}
        </p>
      ) : null}
      {error !== null ? (
        <p className="pay-hint bad" role="alert" style={{ marginTop: 12 }}>
          {error}
        </p>
      ) : null}
    </Sheet>
  );
}
