import { IncomingMessage } from "http";
import { WebSocket, WebSocketServer } from "ws";
import {
  PeerDescriptor,
  PeerRole,
  SignalingEnvelope,
  StreamTelemetrySnapshot,
} from "../shared/types";

interface ConnectedPeer extends PeerDescriptor {
  ws: WebSocket;
}

export interface SignalingServerOptions {
  /** Expected shared auth token (if empty, allows open local dev connections) */
  authToken?: string;
  /** Callback invoked whenever room roster or stream telemetry updates */
  onRosterOrTelemetryUpdate?: (
    peers: PeerDescriptor[],
    telemetryBySlot: Record<string, StreamTelemetrySnapshot>
  ) => void;
  logger?: {
    info: (...args: unknown[]) => void;
    warn: (...args: unknown[]) => void;
    error: (...args: unknown[]) => void;
  };
}

/**
 * Pure P2P WebRTC Signaling Server ("The Brain").
 * Coordinates room discovery, observer slot assignment, SDP offers/answers,
 * and ICE candidates with ZERO video/audio relay on the VPS.
 */
export class IglooSignalingServer {
  private wss: WebSocketServer;
  private peers = new Map<string, ConnectedPeer>();
  private telemetryBySlot: Record<string, StreamTelemetrySnapshot> = {};
  private options: SignalingServerOptions;

  constructor(options: SignalingServerOptions = {}) {
    this.options = options;
    this.wss = new WebSocketServer({ noServer: true });
    this.wss.on("connection", (ws, req) => this.handleConnection(ws, req));
  }

  public getWebSocketServer(): WebSocketServer {
    return this.wss;
  }

  public handleUpgrade(req: IncomingMessage, socket: any, head: Buffer): boolean {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname !== "/igloo-signaling") {
      return false;
    }

    if (this.options.authToken) {
      const token =
        url.searchParams.get("token") ??
        req.headers["x-igloo-token"]?.toString() ??
        "";
      if (token !== this.options.authToken) {
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.destroy();
        return true;
      }
    }

    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.wss.emit("connection", ws, req);
    });
    return true;
  }

  public getActivePeers(roomId?: string): PeerDescriptor[] {
    const list: PeerDescriptor[] = [];
    for (const peer of this.peers.values()) {
      if (!roomId || peer.roomId === roomId) {
        list.push(this.toDescriptor(peer));
      }
    }
    return list;
  }

  public getTelemetryBySlot(): Record<string, StreamTelemetrySnapshot> {
    return { ...this.telemetryBySlot };
  }

  private handleConnection(ws: WebSocket, _req: IncomingMessage): void {
    let registeredPeerId: string | null = null;

    ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as SignalingEnvelope;
        if (!msg || typeof msg.type !== "string") return;

        switch (msg.type) {
          case "join-room": {
            registeredPeerId = msg.senderId;
            const peer: ConnectedPeer = {
              peerId: msg.senderId,
              roomId: msg.roomId || "main-production",
              role: (msg.role as PeerRole) || "operator-grid",
              slotId: msg.slotId || msg.senderId,
              displayName: msg.displayName || msg.slotId || msg.senderId,
              connectedAt: Date.now(),
              ws,
            };
            this.peers.set(peer.peerId, peer);

            // 1. Send current room peer list back to the joining peer
            const roomPeers = this.getActivePeers(peer.roomId).filter(
              (p) => p.peerId !== peer.peerId
            );
            this.sendToPeer(peer.ws, {
              type: "peer-list",
              roomId: peer.roomId,
              senderId: "server",
              targetId: peer.peerId,
              role: peer.role,
              payload: { peers: roomPeers },
              timestamp: Date.now(),
            });

            // 2. Broadcast peer-joined to all other peers in the room
            this.broadcastToRoom(
              peer.roomId,
              {
                type: "peer-joined",
                roomId: peer.roomId,
                senderId: peer.peerId,
                role: peer.role,
                slotId: peer.slotId,
                displayName: peer.displayName,
                payload: { peer: this.toDescriptor(peer) },
                timestamp: Date.now(),
              },
              peer.peerId
            );

            this.notifyStateChange();
            this.options.logger?.info(
              `[Signaling] Peer joined: ${peer.peerId} (${peer.role}, slot=${peer.slotId}, room=${peer.roomId})`
            );
            break;
          }

          case "sdp-offer":
          case "sdp-answer":
          case "ice-candidate": {
            if (!msg.targetId) return;
            const target = this.peers.get(msg.targetId);
            const sender = this.peers.get(msg.senderId);
            if (target && target.ws.readyState === WebSocket.OPEN) {
              this.sendToPeer(target.ws, {
                ...msg,
                role: sender?.role ?? msg.role,
                slotId: sender?.slotId ?? msg.slotId,
                displayName: sender?.displayName ?? msg.displayName,
                timestamp: Date.now(),
              });
            }
            break;
          }

          case "stream-telemetry": {
            const sender = this.peers.get(msg.senderId);
            const snapshot = msg.payload as unknown as StreamTelemetrySnapshot;
            if (snapshot && snapshot.slotId) {
              this.telemetryBySlot[snapshot.slotId] = {
                ...snapshot,
                updatedAt: Date.now(),
              };
              if (sender) {
                sender.telemetry = this.telemetryBySlot[snapshot.slotId];
              }
              this.broadcastToRoom(
                msg.roomId || sender?.roomId || "main-production",
                {
                  type: "stream-telemetry",
                  roomId: msg.roomId || sender?.roomId || "main-production",
                  senderId: msg.senderId,
                  role: sender?.role ?? msg.role,
                  slotId: snapshot.slotId,
                  payload: snapshot as unknown as Record<string, unknown>,
                  timestamp: Date.now(),
                },
                msg.senderId
              );
              this.notifyStateChange();
            }
            break;
          }
        }
      } catch (err) {
        this.options.logger?.warn("[Signaling] Failed to parse message:", err);
      }
    });

    ws.on("close", () => {
      if (registeredPeerId && this.peers.has(registeredPeerId)) {
        const peer = this.peers.get(registeredPeerId)!;
        this.peers.delete(registeredPeerId);
        if (peer.role === "observer" && peer.slotId) {
          delete this.telemetryBySlot[peer.slotId];
        }
        this.broadcastToRoom(peer.roomId, {
          type: "peer-left",
          roomId: peer.roomId,
          senderId: peer.peerId,
          role: peer.role,
          slotId: peer.slotId,
          displayName: peer.displayName,
          payload: { peerId: peer.peerId, slotId: peer.slotId },
          timestamp: Date.now(),
        });
        this.notifyStateChange();
        this.options.logger?.info(`[Signaling] Peer left: ${peer.peerId}`);
      }
    });
  }

  private toDescriptor(peer: ConnectedPeer): PeerDescriptor {
    return {
      peerId: peer.peerId,
      roomId: peer.roomId,
      role: peer.role,
      slotId: peer.slotId,
      displayName: peer.displayName,
      connectedAt: peer.connectedAt,
      telemetry: peer.telemetry,
    };
  }

  private sendToPeer(ws: WebSocket, envelope: SignalingEnvelope): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(envelope));
    }
  }

  private broadcastToRoom(
    roomId: string,
    envelope: SignalingEnvelope,
    excludePeerId?: string
  ): void {
    for (const peer of this.peers.values()) {
      if (peer.roomId === roomId && peer.peerId !== excludePeerId) {
        this.sendToPeer(peer.ws, envelope);
      }
    }
  }

  private notifyStateChange(): void {
    this.options.onRosterOrTelemetryUpdate?.(
      this.getActivePeers(),
      this.getTelemetryBySlot()
    );
  }
}
