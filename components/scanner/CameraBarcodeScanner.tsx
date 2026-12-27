"use client";

/**
 * components/scanner/CameraBarcodeScanner.tsx
 *
 * Phone-first live back-camera barcode scanner powered by `@zxing/browser`.
 * - Targets the rear/environment camera (`facingMode: { ideal: "environment" }`).
 * - Enforces a strict 2-second (`2000ms`) per-barcode cooldown so holding a barcode
 *   in frame does not add duplicate scans repeatedly.
 * - Supports flashlight/torch toggle (when supported by device), camera switching,
 *   pause/resume, haptic + audio beep feedback, and actionable camera error messages.
 */

import React, { useCallback, useEffect, useRef, useState } from "react";
import { BrowserMultiFormatReader, type IScannerControls } from "@zxing/browser";
import { BarcodeFormat, DecodeHintType } from "@zxing/library";
import {
  Camera,
  CameraOff,
  Flashlight,
  FlashlightOff,
  Pause,
  Play,
  RefreshCw,
  SwitchCamera,
  AlertTriangle,
} from "lucide-react";
import {
  SCAN_COOLDOWN_MS,
  ScanCooldownTracker,
} from "@/lib/scanner/barcodeScannerHelpers";

interface CameraBarcodeScannerProps {
  onScan: (code: string) => void;
  cooldownMs?: number;
  isLookingUp?: boolean;
  disabled?: boolean;
}

type CameraStatus = "starting" | "active" | "paused" | "error";

function playScanBeep() {
  if (typeof window === "undefined") return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(1180, ctx.currentTime);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.11);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.12);
    setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 250);
  } catch {
    // Audio feedback is best-effort
  }
}

function classifyCameraError(err: unknown): string {
  if (typeof window !== "undefined") {
    const isLocalhost =
      window.location.hostname === "localhost" ||
      window.location.hostname === "127.0.0.1";
    if (!window.isSecureContext && !isLocalhost) {
      return "Camera access requires a secure HTTPS connection on phones. Open this scanner page over HTTPS and try again.";
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return "Your browser does not support camera access. Open this page in Safari (iOS) or Chrome (Android) over HTTPS.";
    }
  }

  const name = err instanceof Error ? err.name : "";
  const message = err instanceof Error ? err.message : String(err || "");

  if (name === "NotAllowedError" || name === "PermissionDeniedError" || message.toLowerCase().includes("permission")) {
    return "Camera permission was denied. Allow Camera access in your browser site settings, then tap Retry.";
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return "No camera was found on this device. You can still type or scan a barcode manually below.";
  }
  if (name === "NotReadableError" || name === "TrackStartError") {
    return "The camera is currently being used by another app or tab. Close other camera apps and tap Retry.";
  }
  if (name === "OverconstrainedError") {
    return "Could not open the back camera with default constraints. Tap Retry or switch cameras.";
  }
  return message || "Unable to start camera. Check browser permissions and try again.";
}

export default function CameraBarcodeScanner({
  onScan,
  cooldownMs = SCAN_COOLDOWN_MS,
  isLookingUp = false,
  disabled = false,
}: CameraBarcodeScannerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const controlsRef = useRef<IScannerControls | null>(null);
  const cooldownRef = useRef<ScanCooldownTracker>(new ScanCooldownTracker(cooldownMs));
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;

  const [status, setStatus] = useState<CameraStatus>("starting");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isPaused, setIsPaused] = useState(false);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null);
  const [flashSuccess, setFlashSuccess] = useState(false);
  const [lastScannedCode, setLastScannedCode] = useState<string | null>(null);
  const [restartTick, setRestartTick] = useState(0);

  useEffect(() => {
    cooldownRef.current = new ScanCooldownTracker(cooldownMs);
  }, [cooldownMs]);

  const stopCamera = useCallback(() => {
    if (controlsRef.current) {
      try {
        controlsRef.current.stop();
      } catch {
        // ignore stop errors
      }
      controlsRef.current = null;
    }
    if (videoRef.current && videoRef.current.srcObject) {
      const stream = videoRef.current.srcObject as MediaStream;
      stream.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // ignore
        }
      });
      videoRef.current.srcObject = null;
    }
    setTorchOn(false);
    setTorchSupported(false);
  }, []);

  useEffect(() => {
    if (disabled || isPaused) {
      stopCamera();
      setStatus(isPaused ? "paused" : "starting");
      return;
    }

    let cancelled = false;

    const startScanner = async () => {
      stopCamera();
      setStatus("starting");
      setErrorMessage(null);

      if (typeof window === "undefined") return;

      const isLocalhost =
        window.location.hostname === "localhost" ||
        window.location.hostname === "127.0.0.1";
      if (!window.isSecureContext && !isLocalhost) {
        setStatus("error");
        setErrorMessage(
          "Camera access requires HTTPS on mobile phones. Open this page over HTTPS (e.g. Cloudflare Tunnel, ngrok, or Vercel) and retry."
        );
        return;
      }

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setStatus("error");
        setErrorMessage(
          "Camera API is unavailable in this browser. Use Safari on iOS or Chrome on Android over HTTPS."
        );
        return;
      }

      const videoEl = videoRef.current;
      if (!videoEl) return;

      try {
        const hints = new Map<DecodeHintType, unknown>();
        hints.set(DecodeHintType.POSSIBLE_FORMATS, [
          BarcodeFormat.EAN_13,
          BarcodeFormat.EAN_8,
          BarcodeFormat.UPC_A,
          BarcodeFormat.UPC_E,
          BarcodeFormat.CODE_128,
          BarcodeFormat.CODE_39,
          BarcodeFormat.CODE_93,
          BarcodeFormat.ITF,
          BarcodeFormat.CODABAR,
          BarcodeFormat.QR_CODE,
          BarcodeFormat.DATA_MATRIX,
        ]);
        hints.set(DecodeHintType.TRY_HARDER, true);

        const reader = new BrowserMultiFormatReader(hints, {
          delayBetweenScanAttempts: 180,
          delayBetweenScanSuccess: 250,
        });

        const videoConstraints: MediaTrackConstraints = selectedDeviceId
          ? {
              deviceId: { exact: selectedDeviceId },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            }
          : {
              facingMode: { ideal: "environment" },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            };

        const controls = await reader.decodeFromConstraints(
          { audio: false, video: videoConstraints },
          videoEl,
          (result) => {
            if (cancelled || !result) return;
            const rawText = result.getText()?.trim();
            if (!rawText) return;

            // Enforce 2-second cooldown per barcode so the same code is not read repeatedly
            if (!cooldownRef.current.shouldAccept(rawText, Date.now())) {
              return;
            }

            setLastScannedCode(rawText);
            setFlashSuccess(true);
            setTimeout(() => setFlashSuccess(false), 380);
            playScanBeep();
            if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
              try {
                navigator.vibrate(45);
              } catch {
                // ignore vibration restrictions
              }
            }

            onScanRef.current(rawText);
          }
        );

        if (cancelled) {
          controls.stop();
          return;
        }

        controlsRef.current = controls;
        setStatus("active");

        // Detect torch support if exposed by browser/device
        try {
          const caps = controls.streamVideoCapabilitiesGet?.((track) => [track]) as
            | (MediaTrackCapabilities & { torch?: boolean })
            | undefined;
          setTorchSupported(Boolean(controls.switchTorch && caps && "torch" in caps));
        } catch {
          setTorchSupported(false);
        }

        // Enumerate cameras after permission is granted so user can switch lenses if needed
        try {
          const devices = await BrowserMultiFormatReader.listVideoInputDevices();
          if (!cancelled) {
            setVideoDevices(devices);
          }
        } catch {
          // ignore device enumeration errors
        }
      } catch (err) {
        if (cancelled) return;
        setStatus("error");
        setErrorMessage(classifyCameraError(err));
      }
    };

    void startScanner();

    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [disabled, isPaused, selectedDeviceId, restartTick, stopCamera]);

  const handleToggleTorch = async () => {
    if (!controlsRef.current?.switchTorch || !torchSupported) return;
    const next = !torchOn;
    try {
      await controlsRef.current.switchTorch(next);
      setTorchOn(next);
    } catch {
      setTorchSupported(false);
    }
  };

  const handleCycleCamera = () => {
    if (videoDevices.length <= 1) return;
    const currentIdx = selectedDeviceId
      ? videoDevices.findIndex((d) => d.deviceId === selectedDeviceId)
      : -1;
    const nextIdx = (currentIdx + 1) % videoDevices.length;
    setSelectedDeviceId(videoDevices[nextIdx].deviceId);
  };

  return (
    <div className="relative w-full h-[36vh] min-h-[220px] max-h-[340px] rounded-2xl overflow-hidden bg-[#0a0c12] border border-white/10 shadow-xl select-none">
      {/* Live Camera Video Element */}
      <video
        ref={videoRef}
        playsInline
        muted
        autoPlay
        className={`w-full h-full object-cover transition-opacity duration-200 ${
          status === "active" ? "opacity-100" : "opacity-0"
        }`}
      />

      {/* Active Viewfinder Frame Overlay */}
      {status === "active" && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center p-5">
          {/* Dimmed corner mask feel + crisp reticle */}
          <div
            className={`relative w-[82%] max-w-[320px] h-[52%] max-h-[155px] rounded-xl transition-all duration-150 ${
              flashSuccess
                ? "ring-2 ring-emerald-400 bg-emerald-400/10 scale-[1.02]"
                : "ring-1 ring-white/25"
            }`}
          >
            {/* Corner brackets */}
            <span className="absolute -top-0.5 -left-0.5 w-6 h-6 border-t-3 border-l-3 border-orange-500 rounded-tl-lg" />
            <span className="absolute -top-0.5 -right-0.5 w-6 h-6 border-t-3 border-r-3 border-orange-500 rounded-tr-lg" />
            <span className="absolute -bottom-0.5 -left-0.5 w-6 h-6 border-b-3 border-l-3 border-orange-500 rounded-bl-lg" />
            <span className="absolute -bottom-0.5 -right-0.5 w-6 h-6 border-b-3 border-r-3 border-orange-500 rounded-br-lg" />

            {/* Center laser guide line */}
            <div
              className={`absolute left-3 right-3 top-1/2 -translate-y-1/2 h-[2px] rounded-full transition-colors ${
                flashSuccess
                  ? "bg-emerald-400 shadow-[0_0_12px_rgba(52,211,153,0.9)]"
                  : "bg-orange-500/85 shadow-[0_0_10px_rgba(249,115,22,0.8)]"
              }`}
            />
          </div>

          <div className="mt-3 px-2.5 py-1 rounded-full bg-black/65 backdrop-blur-md border border-white/10 text-[11px] font-medium text-zinc-200 flex items-center gap-1.5">
            {isLookingUp ? (
              <>
                <span className="w-2 h-2 rounded-full bg-orange-400 animate-ping" />
                <span>Looking up barcode…</span>
              </>
            ) : lastScannedCode ? (
              <>
                <span className="w-2 h-2 rounded-full bg-emerald-400" />
                <span className="font-mono">{lastScannedCode}</span>
                <span className="text-zinc-400">• 2s cooldown</span>
              </>
            ) : (
              <>
                <span className="w-2 h-2 rounded-full bg-emerald-400" />
                <span>Align barcode inside frame</span>
              </>
            )}
          </div>
        </div>
      )}

      {/* Starting Overlay */}
      {status === "starting" && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 text-zinc-300 bg-[#0a0c12]">
          <div className="w-8 h-8 rounded-full border-2 border-orange-500/30 border-t-orange-500 animate-spin" />
          <p className="text-xs font-medium">Opening back camera…</p>
        </div>
      )}

      {/* Paused Overlay */}
      {status === "paused" && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-zinc-300 bg-[#0a0c12]/95 p-4 text-center">
          <div className="w-11 h-11 rounded-2xl bg-white/[0.06] border border-white/10 flex items-center justify-center text-zinc-400">
            <CameraOff className="w-5 h-5" />
          </div>
          <div>
            <p className="text-xs font-semibold text-white">Camera Paused</p>
            <p className="text-[11px] text-zinc-400 mt-0.5">Tap Resume to continue scanning</p>
          </div>
          <button
            type="button"
            onClick={() => setIsPaused(false)}
            className="px-4 py-2 rounded-xl bg-orange-500 hover:bg-orange-400 text-zinc-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" />
            <span>Resume Camera</span>
          </button>
        </div>
      )}

      {/* Error Overlay */}
      {status === "error" && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[#0c0e16] p-5 text-center">
          <div className="w-10 h-10 rounded-2xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-400">
            <AlertTriangle className="w-5 h-5" />
          </div>
          <div className="max-w-xs space-y-1">
            <p className="text-xs font-bold text-white">Camera Unavailable</p>
            <p className="text-[11px] text-rose-200/90 leading-relaxed">
              {errorMessage || "Could not access camera."}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setSelectedDeviceId(null);
              setRestartTick((t) => t + 1);
            }}
            className="px-4 py-2 rounded-xl bg-orange-500 hover:bg-orange-400 text-zinc-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Retry Camera</span>
          </button>
        </div>
      )}

      {/* Floating Camera Controls (Top-Right) */}
      {status === "active" && (
        <div className="absolute top-2.5 right-2.5 flex items-center gap-1.5">
          {torchSupported && (
            <button
              type="button"
              onClick={handleToggleTorch}
              aria-label={torchOn ? "Turn off flashlight" : "Turn on flashlight"}
              className={`w-9 h-9 rounded-xl backdrop-blur-md border flex items-center justify-center cursor-pointer transition-colors ${
                torchOn
                  ? "bg-amber-500 text-zinc-950 border-amber-400"
                  : "bg-black/60 text-white border-white/15 hover:bg-black/80"
              }`}
            >
              {torchOn ? (
                <FlashlightOff className="w-4 h-4" />
              ) : (
                <Flashlight className="w-4 h-4" />
              )}
            </button>
          )}
          {videoDevices.length > 1 && (
            <button
              type="button"
              onClick={handleCycleCamera}
              aria-label="Switch camera"
              className="w-9 h-9 rounded-xl bg-black/60 hover:bg-black/80 backdrop-blur-md border border-white/15 text-white flex items-center justify-center cursor-pointer"
            >
              <SwitchCamera className="w-4 h-4" />
            </button>
          )}
          <button
            type="button"
            onClick={() => setIsPaused(true)}
            aria-label="Pause camera"
            className="w-9 h-9 rounded-xl bg-black/60 hover:bg-black/80 backdrop-blur-md border border-white/15 text-white flex items-center justify-center cursor-pointer"
          >
            <Pause className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Live indicator badge (Top-Left) */}
      {status === "active" && (
        <div className="absolute top-2.5 left-2.5 px-2.5 py-1 rounded-full bg-black/60 backdrop-blur-md border border-white/15 flex items-center gap-1.5 text-[10px] font-semibold text-white">
          <Camera className="w-3 h-3 text-orange-400" />
          <span>LIVE</span>
        </div>
      )}
    </div>
  );
}
