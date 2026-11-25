import {
  GAME_PROFILE_REGISTRY,
  GameProfileDefinition,
} from "../shared/profiles";
import {
  ActiveGameProfileState,
  ContentHintMode,
  CoreMatchState,
  GameProfileId,
  GraphicsControlState,
  PeerDescriptor,
  PeerRole,
  SignalingEnvelope,
  StreamTelemetrySnapshot,
} from "../shared/types";
import {
  applyDualTrackSenderParameters,
  applyReceiverPlayoutDelay,
  applyVideoTrackContentHint,
  clampProductionBitrate,
  DEFAULT_OPERATOR_PREVIEW_BITRATE_BPS,
  DEFAULT_PRODUCTION_BITRATE_BPS,
  extractWebRtcTelemetry,
  preferHardwareFriendlyCodecs,
} from "../shared/webrtc-tuning";

// ============================================================================
// 1. Universal NodeCG Browser Bridge (Native NodeCG + Standalone Shim Support)
// ============================================================================

export interface BrowserReplicant<T> {
  name: string;
  value: T | undefined;
  on(event: "change", cb: (newVal: T, oldVal?: T) => void): void;
}

class StandaloneNodeCGShim {
  private ws: WebSocket | null = null;
  private replicants = new Map<
    string,
    {
      value: any;
      listeners: Array<(newVal: any, oldVal?: any) => void>;
    }
  >();
  private sendQueue: string[] = [];

  constructor() {
    this.connect();
  }

  private connect(): void {
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const url = `${proto}//${window.location.host}/igloo-nodecg-shim`;
    this.ws = new WebSocket(url);

    this.ws.onopen = () => {
      while (this.sendQueue.length > 0) {
        const msg = this.sendQueue.shift()!;
        this.ws?.send(msg);
      }
    };

    this.ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data));
        if (msg.type === "replicant-init" || msg.type === "replicant-change") {
          const entry = this.getOrCreateEntry(msg.name);
          const prev = entry.value;
          entry.value = msg.value;
          for (const fn of entry.listeners) {
            fn(entry.value, prev);
          }
        }
      } catch {
        // Ignore malformed packets
      }
    };

    this.ws.onclose = () => {
      setTimeout(() => this.connect(), 2000);
    };
  }

  private getOrCreateEntry(name: string) {
    if (!this.replicants.has(name)) {
      this.replicants.set(name, { value: undefined, listeners: [] });
    }
    return this.replicants.get(name)!;
  }

  private dispatch(payload: Record<string, unknown>): void {
    const raw = JSON.stringify(payload);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(raw);
    } else {
      this.sendQueue.push(raw);
    }
  }

  public Replicant<T>(name: string): BrowserReplicant<T> {
    const entry = this.getOrCreateEntry(name);
    this.dispatch({ type: "subscribe-replicant", name });

    const self = this;
    return {
      name,
      get value(): T | undefined {
        return entry.value;
      },
      set value(next: T | undefined) {
        const prev = entry.value;
        entry.value = next;
        self.dispatch({ type: "set-replicant", name, value: next });
        for (const fn of entry.listeners) {
          fn(next, prev);
        }
      },
      on(_event: "change", cb: (newVal: T, oldVal?: T) => void) {
        entry.listeners.push(cb);
        if (entry.value !== undefined) {
          cb(entry.value, undefined);
        }
      },
    };
  }

  public sendMessage(
    messageName: string,
    data?: unknown,
    cb?: (err: Error | null, res?: unknown) => void
  ): void {
    this.dispatch({ type: "send-message", messageName, data });
    if (cb) setTimeout(() => cb(null, { ok: true }), 20);
  }
}

export function getNodeCG(): {
  Replicant<T>(name: string): BrowserReplicant<T>;
  sendMessage(
    messageName: string,
    data?: unknown,
    cb?: (err: Error | null, res?: unknown) => void
  ): void;
} {
  const win = window as unknown as {
    nodecg?: any;
    __iglooNodecgShim?: StandaloneNodeCGShim;
  };
  if (win.nodecg && typeof win.nodecg.Replicant === "function") {
    return win.nodecg;
  }
  if (!win.__iglooNodecgShim) {
    win.__iglooNodecgShim = new StandaloneNodeCGShim();
  }
  return win.__iglooNodecgShim;
}

// ============================================================================
// 2. Dual-Track P2P WebRTC Session Manager (Sender, Receiver & Operator Grid)
// ============================================================================

export interface IglooPeerSessionConfig {
  roomId: string;
  role: PeerRole;
  slotId: string;
  displayName: string;
  token?: string;
  iceServers?: RTCIceServer[];
  /** Production stream maxBitrate (12M - 20M bps) */
  productionMaxBitrateBps?: number;
  /** Operator mesh preview bitrate (default 650 Kbps) */
  operatorPreviewBitrateBps?: number;
  /** Receiver jitter buffer playoutDelayHint in ms (200 - 500ms) */
  receiverBufferMs?: number;
  /** Content hint for observer sender */
  contentHint?: ContentHintMode;
  onPeerListUpdate?: (peers: PeerDescriptor[]) => void;
  onRemoteTrack?: (
    peer: PeerDescriptor,
    stream: MediaStream,
    receiver: RTCRtpReceiver
  ) => void;
  onPeerDisconnected?: (peerId: string, slotId?: string) => void;
  onTelemetry?: (snapshot: StreamTelemetrySnapshot) => void;
  onConnectionStatus?: (status: "connecting" | "connected" | "disconnected") => void;
}

export class IglooPeerSession {
  public readonly peerId: string;
  private config: IglooPeerSessionConfig;
  private ws: WebSocket | null = null;
  private localStream: MediaStream | null = null;
  private peerConnections = new Map<string, RTCPeerConnection>();
  private remotePeers = new Map<string, PeerDescriptor>();
  private telemetryTimer: number | null = null;
  private prevStatsMap = new Map<string, { bytesTotal: number; timestamp: number }>();

  constructor(config: IglooPeerSessionConfig) {
    this.config = config;
    this.peerId = `${config.role}-${config.slotId}-${Math.random()
      .toString(36)
      .slice(2, 7)}`;
  }

  public start(localStream?: MediaStream | null): void {
    if (localStream) {
      this.setLocalStream(localStream);
    }
    this.connectSignaling();
    this.startTelemetryLoop();
  }

  public stop(): void {
    if (this.telemetryTimer) {
      window.clearInterval(this.telemetryTimer);
      this.telemetryTimer = null;
    }
    for (const pc of this.peerConnections.values()) {
      pc.close();
    }
    this.peerConnections.clear();
    this.ws?.close();
  }

  public setLocalStream(stream: MediaStream | null): void {
    this.localStream = stream;
    if (stream) {
      const videoTrack = stream.getVideoTracks()[0];
      applyVideoTrackContentHint(videoTrack, this.config.contentHint ?? "motion");
    }

    // Replace or attach tracks on existing peer connections
    for (const [remotePeerId, pc] of this.peerConnections.entries()) {
      const remotePeer = this.remotePeers.get(remotePeerId);
      if (stream && remotePeer) {
        void this.attachAndTuneLocalTracks(pc, remotePeer.role);
      }
    }
  }

  public async updateSenderEncodingConfig(opts: {
    productionMaxBitrateBps?: number;
    contentHint?: ContentHintMode;
  }): Promise<void> {
    if (opts.productionMaxBitrateBps !== undefined) {
      this.config.productionMaxBitrateBps = clampProductionBitrate(
        opts.productionMaxBitrateBps
      );
    }
    if (opts.contentHint !== undefined) {
      this.config.contentHint = opts.contentHint;
      const videoTrack = this.localStream?.getVideoTracks()[0];
      applyVideoTrackContentHint(videoTrack, opts.contentHint);
    }

    for (const [remotePeerId, pc] of this.peerConnections.entries()) {
      const remotePeer = this.remotePeers.get(remotePeerId);
      if (!remotePeer) continue;
      for (const sender of pc.getSenders()) {
        if (sender.track?.kind === "video") {
          await applyDualTrackSenderParameters(sender, {
            targetRole: remotePeer.role,
            productionMaxBitrateBps: this.config.productionMaxBitrateBps,
            operatorPreviewBitrateBps: this.config.operatorPreviewBitrateBps,
          });
        }
      }
    }
  }

  public updateReceiverBufferMs(bufferMs: number): void {
    this.config.receiverBufferMs = bufferMs;
    for (const pc of this.peerConnections.values()) {
      for (const receiver of pc.getReceivers()) {
        if (receiver.track?.kind === "video") {
          applyReceiverPlayoutDelay(receiver, bufferMs);
        }
      }
    }
  }

  private connectSignaling(): void {
    this.config.onConnectionStatus?.("connecting");
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const tokenParam = this.config.token
      ? `?token=${encodeURIComponent(this.config.token)}`
      : "";
    const wsUrl = `${proto}//${window.location.host}/igloo-signaling${tokenParam}`;

    this.ws = new WebSocket(wsUrl);

    this.ws.onopen = () => {
      this.config.onConnectionStatus?.("connected");
      this.sendSignaling({
        type: "join-room",
        roomId: this.config.roomId,
        senderId: this.peerId,
        role: this.config.role,
        slotId: this.config.slotId,
        displayName: this.config.displayName,
        payload: {},
        timestamp: Date.now(),
      });
    };

    this.ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as SignalingEnvelope;
        void this.handleSignalingMessage(msg);
      } catch {
        // Ignore invalid signaling payload
      }
    };

    this.ws.onclose = () => {
      this.config.onConnectionStatus?.("disconnected");
    };
  }

  private async handleSignalingMessage(msg: SignalingEnvelope): Promise<void> {
    switch (msg.type) {
      case "peer-list": {
        const peers = ((msg.payload as any)?.peers || []) as PeerDescriptor[];
        for (const p of peers) {
          this.remotePeers.set(p.peerId, p);
          if (this.shouldInitiateOfferTo(p)) {
            await this.initiateOffer(p);
          }
        }
        this.config.onPeerListUpdate?.(Array.from(this.remotePeers.values()));
        break;
      }

      case "peer-joined": {
        const peer = (msg.payload as any)?.peer as PeerDescriptor;
        if (peer && peer.peerId !== this.peerId) {
          this.remotePeers.set(peer.peerId, peer);
          this.config.onPeerListUpdate?.(Array.from(this.remotePeers.values()));
          if (this.shouldInitiateOfferTo(peer)) {
            await this.initiateOffer(peer);
          }
        }
        break;
      }

      case "peer-left": {
        const leftId = msg.senderId;
        const leftPeer = this.remotePeers.get(leftId);
        this.remotePeers.delete(leftId);
        const pc = this.peerConnections.get(leftId);
        if (pc) {
          pc.close();
          this.peerConnections.delete(leftId);
        }
        this.config.onPeerDisconnected?.(leftId, leftPeer?.slotId);
        this.config.onPeerListUpdate?.(Array.from(this.remotePeers.values()));
        break;
      }

      case "sdp-offer": {
        const remotePeer: PeerDescriptor = this.remotePeers.get(msg.senderId) || {
          peerId: msg.senderId,
          roomId: msg.roomId,
          role: msg.role,
          slotId: msg.slotId || msg.senderId,
          displayName: msg.displayName || msg.slotId || msg.senderId,
          connectedAt: Date.now(),
        };
        this.remotePeers.set(remotePeer.peerId, remotePeer);

        const pc = await this.getOrCreatePeerConnection(remotePeer);
        const sdp = (msg.payload as any)?.sdp as RTCSessionDescriptionInit;
        await pc.setRemoteDescription(new RTCSessionDescription(sdp));
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);

        this.sendSignaling({
          type: "sdp-answer",
          roomId: this.config.roomId,
          senderId: this.peerId,
          targetId: remotePeer.peerId,
          role: this.config.role,
          slotId: this.config.slotId,
          displayName: this.config.displayName,
          payload: { sdp: pc.localDescription },
          timestamp: Date.now(),
        });
        break;
      }

      case "sdp-answer": {
        const pc = this.peerConnections.get(msg.senderId);
        if (pc) {
          const sdp = (msg.payload as any)?.sdp as RTCSessionDescriptionInit;
          await pc.setRemoteDescription(new RTCSessionDescription(sdp));
        }
        break;
      }

      case "ice-candidate": {
        const pc = this.peerConnections.get(msg.senderId);
        const candidate = (msg.payload as any)?.candidate as RTCIceCandidateInit;
        if (pc && candidate) {
          try {
            await pc.addIceCandidate(new RTCIceCandidate(candidate));
          } catch {
            // Ignore late ICE candidates
          }
        }
        break;
      }

      case "stream-telemetry": {
        const snapshot = msg.payload as unknown as StreamTelemetrySnapshot;
        if (snapshot && snapshot.slotId) {
          this.config.onTelemetry?.(snapshot);
        }
        break;
      }
    }
  }

  /**
   * Determines whether this peer should create the WebRTC offer when discovering a remote peer.
   * - Observers initiate offers to matching `production-receiver` (same slotId) and all `operator-grid` peers.
   */
  private shouldInitiateOfferTo(remote: PeerDescriptor): boolean {
    if (this.config.role === "observer") {
      if (remote.role === "production-receiver") {
        return remote.slotId === this.config.slotId || remote.slotId === "all";
      }
      if (remote.role === "operator-grid") {
        return true;
      }
    }
    return false;
  }

  private async initiateOffer(remote: PeerDescriptor): Promise<void> {
    const pc = await this.getOrCreatePeerConnection(remote);
    preferHardwareFriendlyCodecs(pc);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

    this.sendSignaling({
      type: "sdp-offer",
      roomId: this.config.roomId,
      senderId: this.peerId,
      targetId: remote.peerId,
      role: this.config.role,
      slotId: this.config.slotId,
      displayName: this.config.displayName,
      payload: { sdp: pc.localDescription },
      timestamp: Date.now(),
    });
  }

  private async getOrCreatePeerConnection(
    remote: PeerDescriptor
  ): Promise<RTCPeerConnection> {
    if (this.peerConnections.has(remote.peerId)) {
      return this.peerConnections.get(remote.peerId)!;
    }

    const pc = new RTCPeerConnection({
      iceServers: this.config.iceServers || [
        { urls: "stun:stun.l.google.com:19302" },
        { urls: "stun:stun1.l.google.com:19302" },
      ],
    });

    this.peerConnections.set(remote.peerId, pc);

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        this.sendSignaling({
          type: "ice-candidate",
          roomId: this.config.roomId,
          senderId: this.peerId,
          targetId: remote.peerId,
          role: this.config.role,
          slotId: this.config.slotId,
          payload: { candidate: ev.candidate.toJSON() },
          timestamp: Date.now(),
        });
      }
    };

    pc.ontrack = (ev) => {
      if (ev.track.kind === "video") {
        applyReceiverPlayoutDelay(
          ev.receiver,
          this.config.receiverBufferMs ?? 350
        );
      }
      const stream = ev.streams[0] || new MediaStream([ev.track]);
      this.config.onRemoteTrack?.(remote, stream, ev.receiver);
    };

    if (this.localStream) {
      await this.attachAndTuneLocalTracks(pc, remote.role);
    }

    return pc;
  }

  private async attachAndTuneLocalTracks(
    pc: RTCPeerConnection,
    targetRole: PeerRole
  ): Promise<void> {
    if (!this.localStream) return;

    const existingSenders = pc.getSenders();
    for (const track of this.localStream.getTracks()) {
      let sender = existingSenders.find((s) => s.track?.kind === track.kind);
      if (sender) {
        await sender.replaceTrack(track);
      } else {
        sender = pc.addTrack(track, this.localStream);
      }

      if (track.kind === "video") {
        await applyDualTrackSenderParameters(sender, {
          targetRole,
          productionMaxBitrateBps:
            this.config.productionMaxBitrateBps ?? DEFAULT_PRODUCTION_BITRATE_BPS,
          operatorPreviewBitrateBps:
            this.config.operatorPreviewBitrateBps ??
            DEFAULT_OPERATOR_PREVIEW_BITRATE_BPS,
        });
      }
    }

    preferHardwareFriendlyCodecs(pc);
  }

  private startTelemetryLoop(): void {
    this.telemetryTimer = window.setInterval(async () => {
      for (const [remotePeerId, pc] of this.peerConnections.entries()) {
        const remote = this.remotePeers.get(remotePeerId);
        if (!remote) continue;

        const prev = this.prevStatsMap.get(remotePeerId) || {
          bytesTotal: 0,
          timestamp: 0,
        };
        const { snapshot, nextState } = await extractWebRtcTelemetry(
          pc,
          this.config.role === "observer" ? this.config.slotId : remote.slotId,
          prev,
          this.config.contentHint ?? "motion"
        );
        this.prevStatsMap.set(remotePeerId, nextState);

        this.config.onTelemetry?.(snapshot);

        // If we are the observer sending to a production-receiver (or sole peer), publish telemetry to room
        if (
          this.config.role === "observer" &&
          (remote.role === "production-receiver" || this.peerConnections.size === 1)
        ) {
          this.sendSignaling({
            type: "stream-telemetry",
            roomId: this.config.roomId,
            senderId: this.peerId,
            role: this.config.role,
            slotId: this.config.slotId,
            payload: snapshot as unknown as Record<string, unknown>,
            timestamp: Date.now(),
          });
        }
      }
    }, 1000);
  }

  private sendSignaling(envelope: SignalingEnvelope): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(envelope));
    }
  }
}

// ============================================================================
// 3. Direct Browser OBS-WebSocket v5 Controller (Tailscale / Port-Forwarded)
// ============================================================================

export interface ObsSceneSummary {
  sceneName: string;
  sceneIndex: number;
}

export class IglooObsController {
  private ws: WebSocket | null = null;
  private reqCounter = 1;
  private pendingRequests = new Map<
    string,
    { resolve: (data: any) => void; reject: (err: Error) => void }
  >();
  public onStatusChange?: (
    status: "disconnected" | "connecting" | "connected",
    detail?: string
  ) => void;
  public onScenesUpdated?: (
    scenes: ObsSceneSummary[],
    currentProgramScene: string
  ) => void;

  public async connect(url: string, password: string = ""): Promise<void> {
    this.disconnect();
    this.onStatusChange?.("connecting", url);

    return new Promise((resolve, reject) => {
      try {
        const ws = new WebSocket(url);
        this.ws = ws;

        ws.onmessage = async (ev) => {
          const msg = JSON.parse(String(ev.data));
          // OpCode 0: Hello (Authenticate with SHA-256 challenge/salt if required)
          if (msg.op === 0) {
            let authentication: string | undefined;
            if (msg.d?.authentication && password) {
              const { challenge, salt } = msg.d.authentication;
              const secretHash = await this.sha256Base64(password + salt);
              authentication = await this.sha256Base64(secretHash + challenge);
            }
            ws.send(
              JSON.stringify({
                op: 1, // Identify
                d: {
                  rpcVersion: 1,
                  authentication,
                },
              })
            );
          }
          // OpCode 2: Identified
          else if (msg.op === 2) {
            this.onStatusChange?.("connected", url);
            await this.refreshScenes();
            resolve();
          }
          // OpCode 5: Event
          else if (msg.op === 5) {
            if (
              msg.d?.eventType === "CurrentProgramSceneChanged" ||
              msg.d?.eventType === "SceneListChanged"
            ) {
              await this.refreshScenes();
            }
          }
          // OpCode 7: RequestResponse
          else if (msg.op === 7) {
            const reqId = msg.d?.requestId;
            const pending = this.pendingRequests.get(reqId);
            if (pending) {
              this.pendingRequests.delete(reqId);
              if (msg.d?.requestStatus?.result) {
                pending.resolve(msg.d.responseData);
              } else {
                pending.reject(
                  new Error(msg.d?.requestStatus?.comment || "OBS Request Failed")
                );
              }
            }
          }
        };

        ws.onerror = () => {
          this.onStatusChange?.("disconnected", "Connection error");
          reject(new Error("Failed to connect to OBS-WebSocket v5"));
        };

        ws.onclose = (ev) => {
          this.onStatusChange?.("disconnected", `Closed (${ev.code})`);
        };
      } catch (err) {
        reject(err);
      }
    });
  }

  public disconnect(): void {
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }

  public async call(
    requestType: string,
    requestData: Record<string, unknown> = {}
  ): Promise<any> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error("OBS-WebSocket is not connected");
    }
    const requestId = `req-${this.reqCounter++}`;
    return new Promise((resolve, reject) => {
      this.pendingRequests.set(requestId, { resolve, reject });
      this.ws!.send(
        JSON.stringify({
          op: 6,
          d: {
            requestType,
            requestId,
            requestData,
          },
        })
      );
    });
  }

  public async refreshScenes(): Promise<void> {
    try {
      const data = await this.call("GetSceneList");
      const scenes = (data?.scenes || []) as ObsSceneSummary[];
      const currentProgramScene = String(data?.currentProgramSceneName || "");
      this.onScenesUpdated?.(scenes, currentProgramScene);
    } catch {
      // Ignore if scene query fails
    }
  }

  public async setProgramScene(sceneName: string): Promise<void> {
    await this.call("SetCurrentProgramScene", { sceneName });
  }

  public async triggerStudioTransition(): Promise<void> {
    await this.call("TriggerStudioModeTransition");
  }

  private async sha256Base64(input: string): Promise<string> {
    const encoder = new TextEncoder();
    const data = encoder.encode(input);
    const hashBuffer = await crypto.subtle.digest("SHA-256", data);
    const bytes = new Uint8Array(hashBuffer);
    let binary = "";
    for (let i = 0; i < bytes.byteLength; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
  }
}

// Expose everything on window.IglooClient for Dashboard & Graphics HTML files
export const IglooClient = {
  getNodeCG,
  IglooPeerSession,
  IglooObsController,
  GAME_PROFILE_REGISTRY,
  DEFAULT_PRODUCTION_BITRATE_BPS,
  DEFAULT_OPERATOR_PREVIEW_BITRATE_BPS,
  clampProductionBitrate,
};

if (typeof window !== "undefined") {
  (window as any).IglooClient = IglooClient;
}
