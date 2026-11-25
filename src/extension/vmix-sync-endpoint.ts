import { IncomingMessage } from "http";
import { WebSocket, WebSocketServer } from "ws";
import {
  ActiveGameProfileState,
  CoreMatchState,
  GraphicsControlState,
  VmixSyncMessage,
} from "../shared/types";

export interface VmixSyncEndpointCallbacks {
  authToken?: string;
  getSnapshot: () => {
    matchState: CoreMatchState;
    controlState: GraphicsControlState;
    activeGameState: ActiveGameProfileState;
  };
  applyVmixPatches: (
    patches: Array<{ replicantPath: string; value: string | number | boolean }>
  ) => void;
  logger?: {
    info: (...args: unknown[]) => void;
    warn: (...args: unknown[]) => void;
    error: (...args: unknown[]) => void;
  };
}

/**
 * Sets a nested property on an object using a dot-separated path (e.g., "teamA.score").
 */
export function setByDotPath(
  target: Record<string, any>,
  dotPath: string,
  value: unknown
): boolean {
  const parts = dotPath.split(".").filter(Boolean);
  if (parts.length === 0) return false;

  let cursor: Record<string, any> = target;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i];
    if (typeof cursor[key] !== "object" || cursor[key] === null) {
      cursor[key] = {};
    }
    cursor = cursor[key];
  }

  const leafKey = parts[parts.length - 1];
  if (cursor[leafKey] === value) {
    return false;
  }
  cursor[leafKey] = value;
  return true;
}

/**
 * Reads a nested property from an object using a dot-separated path.
 */
export function getByDotPath(target: Record<string, any>, dotPath: string): unknown {
  const parts = dotPath.split(".").filter(Boolean);
  let cursor: any = target;
  for (const key of parts) {
    if (cursor == null || typeof cursor !== "object") return undefined;
    cursor = cursor[key];
  }
  return cursor;
}

/**
 * WebSocket Endpoint (/igloo-vmix-sync) connecting the VPS NodeCG Replicants
 * to the Local Production PC's vMix GT Two-Way Sync Bridge.
 */
export class VmixSyncEndpoint {
  private wss: WebSocketServer;
  private clients = new Set<WebSocket>();
  private callbacks: VmixSyncEndpointCallbacks;

  constructor(callbacks: VmixSyncEndpointCallbacks) {
    this.callbacks = callbacks;
    this.wss = new WebSocketServer({ noServer: true });
    this.wss.on("connection", (ws) => this.handleConnection(ws));
  }

  public handleUpgrade(req: IncomingMessage, socket: any, head: Buffer): boolean {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname !== "/igloo-vmix-sync") {
      return false;
    }

    if (this.callbacks.authToken) {
      const token =
        url.searchParams.get("token") ??
        req.headers["x-igloo-token"]?.toString() ??
        "";
      if (token !== this.callbacks.authToken) {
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

  /**
   * Broadcasts updated NodeCG Replicant state to all connected local vMix GT bridges.
   * Skips broadcasting back if the change originated from "vmix-bridge" to prevent echo loops.
   */
  public broadcastReplicantState(
    source: CoreMatchState["lastUpdatedBy"],
    revision: number
  ): void {
    if (source === "vmix-bridge") {
      return;
    }

    const msg: VmixSyncMessage = {
      type: "replicant-update",
      source,
      revision,
      timestamp: Date.now(),
      snapshot: this.callbacks.getSnapshot(),
    };
    const serialized = JSON.stringify(msg);
    for (const client of this.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(serialized);
      }
    }
  }

  private handleConnection(ws: WebSocket): void {
    this.clients.add(ws);
    this.callbacks.logger?.info(
      `[vMix-Sync] Local vMix GT Bridge connected (${this.clients.size} active)`
    );

    // Send immediate full Replicant snapshot upon connection
    const snapshot = this.callbacks.getSnapshot();
    const initMsg: VmixSyncMessage = {
      type: "full-snapshot",
      source: "system",
      revision: Math.max(
        snapshot.matchState.revision,
        snapshot.controlState.revision,
        snapshot.activeGameState.revision
      ),
      timestamp: Date.now(),
      snapshot,
    };
    ws.send(JSON.stringify(initMsg));

    ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as VmixSyncMessage;
        if (msg.type === "ping") {
          ws.send(
            JSON.stringify({
              type: "pong",
              source: "system",
              revision: 0,
              timestamp: Date.now(),
            } satisfies VmixSyncMessage)
          );
          return;
        }

        if (msg.type === "vmix-field-patch" && Array.isArray(msg.patches)) {
          this.callbacks.applyVmixPatches(msg.patches);
        }
      } catch (err) {
        this.callbacks.logger?.warn("[vMix-Sync] Invalid message from vMix bridge:", err);
      }
    });

    ws.on("close", () => {
      this.clients.delete(ws);
      this.callbacks.logger?.info(
        `[vMix-Sync] Local vMix GT Bridge disconnected (${this.clients.size} active)`
      );
    });
  }
}
