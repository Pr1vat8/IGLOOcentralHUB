import * as fs from "node:fs";
import { createServer, IncomingMessage, ServerResponse } from "node:http";
import * as path from "node:path";
import { WebSocket, WebSocketServer } from "ws";
import {
  initIglooExtension,
  NodeCGReplicant,
  NodeCGServerAPI,
} from "../extension/index";

export interface StandaloneServerHandle {
  port: number;
  close: () => Promise<void>;
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};

export async function startStandaloneIglooServer(
  port: number = Number(process.env.PORT || 9090)
): Promise<StandaloneServerHandle> {
  const repoRoot = path.resolve(__dirname, "../..");
  const replicants = new Map<string, NodeCGReplicant<any>>();
  const messageHandlers = new Map<
    string,
    (data: any, ack?: (err: Error | null, res?: any) => void) => void
  >();
  const shimClients = new Set<WebSocket>();

  function broadcastReplicantToBrowsers(name: string, value: unknown) {
    const packet = JSON.stringify({
      type: "replicant-change",
      name,
      value,
    });
    for (const ws of shimClients) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(packet);
      }
    }
  }

  const httpServer = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const pathname = decodeURIComponent(url.pathname);

    if (pathname === "/" || pathname === "/dashboard") {
      res.writeHead(302, {
        Location: "/bundles/igloo-central-hub/dashboard/operator-hub.html",
      });
      res.end();
      return;
    }

    if (pathname === "/healthz") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          status: "ok",
          mode: "zero-video-vps-brain",
          replicants: Array.from(replicants.keys()),
        })
      );
      return;
    }

    const prefix = "/bundles/igloo-central-hub/";
    if (pathname.startsWith(prefix)) {
      const rel = pathname.slice(prefix.length);
      let filePath = "";

      if (rel.startsWith("dashboard/")) {
        filePath = path.resolve(repoRoot, rel);
      } else if (rel.startsWith("graphics/")) {
        filePath = path.resolve(repoRoot, rel);
      } else if (rel.startsWith("client/")) {
        filePath = path.resolve(repoRoot, "dist", rel);
      }

      if (
        filePath &&
        filePath.startsWith(repoRoot) &&
        fs.existsSync(filePath) &&
        fs.statSync(filePath).isFile()
      ) {
        const ext = path.extname(filePath);
        res.writeHead(200, {
          "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
          "Cache-Control": "no-cache",
        });
        fs.createReadStream(filePath).pipe(res);
        return;
      }
    }

    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Not Found");
  });

  // NodeCG Server API Adapter
  const nodecgApi: NodeCGServerAPI = {
    _server: httpServer,
    bundleConfig: {
      authToken: process.env.IGLOO_AUTH_TOKEN || "",
    },
    log: {
      info: (...args) => console.log("[NodeCG]", ...args),
      warn: (...args) => console.warn("[NodeCG]", ...args),
      error: (...args) => console.error("[NodeCG]", ...args),
    },
    Replicant<T>(name: string, options?: { defaultValue?: T }) {
      if (replicants.has(name)) {
        return replicants.get(name)!;
      }
      let currentVal = structuredClone(options?.defaultValue) as T;
      const listeners: Array<(newVal: T, oldVal?: T) => void> = [];
      const rep: NodeCGReplicant<T> = {
        get value() {
          return currentVal;
        },
        set value(next: T) {
          const prev = currentVal;
          currentVal = next;
          for (const fn of listeners) {
            fn(currentVal, prev);
          }
          broadcastReplicantToBrowsers(name, currentVal);
        },
        on(_event: "change", listener: (newVal: T, oldVal?: T) => void) {
          listeners.push(listener);
        },
      };
      replicants.set(name, rep);
      return rep;
    },
    listenFor(messageName, handler) {
      messageHandlers.set(messageName, handler);
    },
    sendMessage(messageName, data) {
      const h = messageHandlers.get(messageName);
      if (h) h(data);
    },
  };

  // Initialize IGLOO NodeCG Extension
  initIglooExtension(nodecgApi);

  // Browser NodeCG Replicant WebSocket Shim (/igloo-nodecg-shim)
  const shimWss = new WebSocketServer({ noServer: true });
  shimWss.on("connection", (ws) => {
    shimClients.add(ws);

    // Send current state of all replicants on connect
    for (const [name, rep] of replicants.entries()) {
      ws.send(
        JSON.stringify({
          type: "replicant-init",
          name,
          value: rep.value,
        })
      );
    }

    ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.type === "subscribe-replicant" && typeof msg.name === "string") {
          const rep = replicants.get(msg.name);
          if (rep) {
            ws.send(
              JSON.stringify({
                type: "replicant-init",
                name: msg.name,
                value: rep.value,
              })
            );
          }
        } else if (
          msg.type === "set-replicant" &&
          typeof msg.name === "string"
        ) {
          const rep = replicants.get(msg.name);
          if (rep) {
            rep.value = msg.value;
          }
        } else if (
          msg.type === "send-message" &&
          typeof msg.messageName === "string"
        ) {
          const handler = messageHandlers.get(msg.messageName);
          if (handler) {
            handler(msg.data, () => {});
          }
        }
      } catch {
        // Ignore invalid shim frame
      }
    });

    ws.on("close", () => {
      shimClients.delete(ws);
    });
  });

  httpServer.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname === "/igloo-nodecg-shim") {
      shimWss.handleUpgrade(req, socket, head, (ws) => {
        shimWss.emit("connection", ws, req);
      });
    }
  });

  return new Promise((resolve) => {
    httpServer.listen(port, "0.0.0.0", () => {
      const addr = httpServer.address();
      const boundPort = addr && typeof addr === "object" ? addr.port : port;
      console.log(`
================================================================================
  IGLOO CENTRAL HUB — Hybrid Low-Latency Esports Production Server ("The Brain")
================================================================================
  • Operator Hub Dashboard : http://localhost:${boundPort}/bundles/igloo-central-hub/dashboard/operator-hub.html
  • Observer Capture Sender: http://localhost:${boundPort}/bundles/igloo-central-hub/dashboard/observer-sender.html
  • OBS 1080p60 Receiver   : http://localhost:${boundPort}/bundles/igloo-central-hub/graphics/obs-receiver.html?slot=obs-1&bufferMs=350
  • Master HTML Overlay    : http://localhost:${boundPort}/bundles/igloo-central-hub/graphics/master-overlay.html
  • vMix GT Sync Endpoint  : ws://localhost:${boundPort}/igloo-vmix-sync
================================================================================
`);
      resolve({
        port: boundPort,
        close: () =>
          new Promise<void>((resClose) => httpServer.close(() => resClose())),
      });
    });
  });
}

if (require.main === module) {
  void startStandaloneIglooServer();
}
