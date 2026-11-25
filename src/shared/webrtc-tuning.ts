import { ContentHintMode, PeerRole, StreamTelemetrySnapshot } from "./types";

export interface DualTrackEncodingOptions {
  /** Target Peer Role: 'production-receiver' gets 12-20 Mbps 1080p60; 'operator-grid' gets 600 Kbps 360p30 */
  targetRole: PeerRole;
  /** Broadcast bitrate in bps for production receiver (default: 15_000_000 / 15 Mbps, range 12M-20M) */
  productionMaxBitrateBps?: number;
  /** Preview mesh bitrate in bps for operator grid (default: 650_000 / 650 Kbps) */
  operatorPreviewBitrateBps?: number;
  /** Production target framerate (default: 60) */
  productionMaxFps?: number;
  /** Operator preview framerate (default: 30) */
  operatorPreviewFps?: number;
  /** Resolution downscale factor for operator preview mesh (default: 3.0 -> 1080p becomes 360p) */
  operatorScaleDownBy?: number;
}

export const DEFAULT_PRODUCTION_BITRATE_BPS = 15_000_000; // 15 Mbps (within 12-20 Mbps spec)
export const MIN_PRODUCTION_BITRATE_BPS = 12_000_000;
export const MAX_PRODUCTION_BITRATE_BPS = 20_000_000;
export const DEFAULT_OPERATOR_PREVIEW_BITRATE_BPS = 650_000; // 650 Kbps

/**
 * Clamp production bitrate to the 12-20 Mbps broadcast window (or user override)
 */
export function clampProductionBitrate(bitrateBps: number): number {
  return Math.max(MIN_PRODUCTION_BITRATE_BPS, Math.min(MAX_PRODUCTION_BITRATE_BPS, bitrateBps));
}

/**
 * Applies dynamic contentHint ('motion' for fast gameplay, 'detail' for tactical HUD/OCR/draft)
 * to a MediaStreamTrack.
 */
export function applyVideoTrackContentHint(
  videoTrack: MediaStreamTrack | null | undefined,
  hint: ContentHintMode
): void {
  if (!videoTrack) return;
  try {
    if ("contentHint" in videoTrack) {
      videoTrack.contentHint = hint;
    }
  } catch {
    // Ignore on browsers without contentHint support
  }
}

/**
 * Configures RTCRtpSender encoding parameters to enforce SRT-like stability:
 * - Production Receiver: 12-20 Mbps, 60fps, scaleResolutionDownBy=1.0, degradationPreference="maintain-resolution"
 * - Operator Mesh Grid: 650 Kbps, 30fps, scaleResolutionDownBy=3.0, degradationPreference="balanced"
 */
export async function applyDualTrackSenderParameters(
  sender: RTCRtpSender,
  options: DualTrackEncodingOptions
): Promise<RTCRtpSendParameters> {
  const isProduction = options.targetRole === "production-receiver";
  const maxBitrate = isProduction
    ? clampProductionBitrate(options.productionMaxBitrateBps ?? DEFAULT_PRODUCTION_BITRATE_BPS)
    : options.operatorPreviewBitrateBps ?? DEFAULT_OPERATOR_PREVIEW_BITRATE_BPS;

  const maxFramerate = isProduction
    ? options.productionMaxFps ?? 60
    : options.operatorPreviewFps ?? 30;

  const scaleResolutionDownBy = isProduction
    ? 1.0
    : options.operatorScaleDownBy ?? 3.0;

  const params: RTCRtpSendParameters = sender.getParameters() || {
    encodings: [{}],
    codecs: [],
    headerExtensions: [],
    rtcp: {},
    transactionId: "0",
  };

  if (!params.encodings || params.encodings.length === 0) {
    params.encodings = [{}];
  }

  // Enforce "maintain-resolution" on production feeds so WebRTC never downscales 1080p on minor packet loss
  (params as RTCRtpSendParameters & { degradationPreference?: string }).degradationPreference =
    isProduction ? "maintain-resolution" : "balanced";

  const encoding = params.encodings[0] as RTCRtpEncodingParameters & {
    priority?: "very-low" | "low" | "medium" | "high";
    networkPriority?: "very-low" | "low" | "medium" | "high";
  };

  encoding.active = true;
  encoding.maxBitrate = maxBitrate;
  encoding.maxFramerate = maxFramerate;
  encoding.scaleResolutionDownBy = scaleResolutionDownBy;
  encoding.priority = isProduction ? "high" : "low";
  encoding.networkPriority = isProduction ? "high" : "low";

  await sender.setParameters(params);
  return params;
}

/**
 * Reorders transceiver codec preferences to prioritize hardware-accelerated H.264 or VP9.
 */
export function preferHardwareFriendlyCodecs(
  pc: RTCPeerConnection,
  preferredMimeTypes: string[] = ["video/H264", "video/VP9", "video/AV1", "video/VP8"]
): void {
  if (typeof RTCRtpSender === "undefined" || typeof RTCRtpSender.getCapabilities !== "function") {
    return;
  }

  const capabilities = RTCRtpSender.getCapabilities("video");
  if (!capabilities || !capabilities.codecs) return;

  const normalizedPrefs = preferredMimeTypes.map((m) => m.toLowerCase());
  const sortedCodecs = [...capabilities.codecs].sort((a, b) => {
    const aMime = a.mimeType.toLowerCase();
    const bMime = b.mimeType.toLowerCase();
    const aIdx = normalizedPrefs.indexOf(aMime);
    const bIdx = normalizedPrefs.indexOf(bMime);
    const aRank = aIdx === -1 ? 999 : aIdx;
    const bRank = bIdx === -1 ? 999 : bIdx;
    return aRank - bRank;
  });

  for (const transceiver of pc.getTransceivers()) {
    const senderTrack = transceiver.sender?.track;
    const receiverTrack = transceiver.receiver?.track;
    const isVideo =
      senderTrack?.kind === "video" || receiverTrack?.kind === "video";
    if (isVideo && typeof transceiver.setCodecPreferences === "function") {
      try {
        transceiver.setCodecPreferences(sortedCodecs);
      } catch {
        // Fallback smoothly if browser rejects specific codec combinations
      }
    }
  }
}

/**
 * Configures receiver playoutDelayHint (200ms - 500ms jitter buffer) on incoming WebRTC tracks.
 * Giving WebRTC 0.2s - 0.5s buffer allows NACK retransmissions to recover lost UDP packets
 * before frame decode, eliminating pixelation/macroblocking like SRT.
 */
export function applyReceiverPlayoutDelay(
  receiver: RTCRtpReceiver,
  delayMs: number = 350
): number {
  const clampedMs = Math.max(50, Math.min(1000, delayMs));
  const delaySeconds = Number((clampedMs / 1000).toFixed(3));
  const extReceiver = receiver as RTCRtpReceiver & {
    playoutDelayHint?: number;
    jitterBufferTarget?: number;
  };

  try {
    if ("playoutDelayHint" in extReceiver) {
      extReceiver.playoutDelayHint = delaySeconds;
    }
    if ("jitterBufferTarget" in extReceiver) {
      extReceiver.jitterBufferTarget = clampedMs;
    }
  } catch {
    // Ignore if unsupported by host browser engine
  }
  return delaySeconds;
}

/**
 * Computes a StreamTelemetrySnapshot from an RTCPeerConnection.getStats() report.
 */
export async function extractWebRtcTelemetry(
  pc: RTCPeerConnection,
  slotId: string,
  previousState: { bytesTotal: number; timestamp: number },
  contentHint: ContentHintMode = "motion"
): Promise<{
  snapshot: StreamTelemetrySnapshot;
  nextState: { bytesTotal: number; timestamp: number };
}> {
  const stats = await pc.getStats();
  let bytesTotal = 0;
  let now = Date.now();
  let fps = 0;
  let width = 0;
  let height = 0;
  let packetsLost = 0;
  let packetsTotal = 0;
  let rttMs = 0;
  let jitterBufferMs = 0;
  let codecId = "";
  const codecMap = new Map<string, string>();

  stats.forEach((report: Record<string, any>) => {
    if (report.type === "codec" && report.id && report.mimeType) {
      codecMap.set(report.id, report.mimeType);
    }
    if (
      (report.type === "inbound-rtp" || report.type === "outbound-rtp") &&
      report.kind === "video"
    ) {
      bytesTotal = report.bytesReceived ?? report.bytesSent ?? bytesTotal;
      now = report.timestamp ?? now;
      fps = Math.round(report.framesPerSecond ?? fps);
      width = report.frameWidth ?? width;
      height = report.frameHeight ?? height;
      packetsLost = report.packetsLost ?? packetsLost;
      packetsTotal =
        (report.packetsReceived ?? report.packetsSent ?? 0) + Math.max(0, packetsLost);
      if (report.codecId) {
        codecId = report.codecId;
      }
      if (
        typeof report.jitterBufferDelay === "number" &&
        typeof report.jitterBufferEmittedCount === "number" &&
        report.jitterBufferEmittedCount > 0
      ) {
        jitterBufferMs = Math.round(
          (report.jitterBufferDelay / report.jitterBufferEmittedCount) * 1000
        );
      }
    }
    if (report.type === "candidate-pair" && report.state === "succeeded") {
      if (typeof report.currentRoundTripTime === "number") {
        rttMs = Math.round(report.currentRoundTripTime * 1000);
      }
    }
  });

  const elapsedSec = Math.max(0.001, (now - previousState.timestamp) / 1000);
  const deltaBytes = Math.max(0, bytesTotal - previousState.bytesTotal);
  const bitrateBps = previousState.timestamp > 0 ? Math.round((deltaBytes * 8) / elapsedSec) : 0;
  const packetLossPct =
    packetsTotal > 0 ? Number(((Math.max(0, packetsLost) / packetsTotal) * 100).toFixed(2)) : 0;

  return {
    snapshot: {
      slotId,
      bitrateBps,
      fps,
      width,
      height,
      packetLossPct,
      rttMs,
      jitterBufferMs,
      codec: codecMap.get(codecId) ?? "video/H264",
      contentHint,
      updatedAt: Date.now(),
    },
    nextState: {
      bytesTotal,
      timestamp: now,
    },
  };
}
