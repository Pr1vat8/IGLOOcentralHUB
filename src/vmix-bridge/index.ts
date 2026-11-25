import { XMLParser } from "fast-xml-parser";
import * as fs from "fs";
import * as net from "net";
import * as path from "path";
import { WebSocket } from "ws";
import { getByDotPath } from "../extension/vmix-sync-endpoint";
import { VmixFieldMapping, VmixSyncMessage } from "../shared/types";

export interface VmixBridgeConfig {
  vpsWsUrl: string;
  authToken?: string;
  vmixHttpUrl: string;
  vmixTcpHost: string;
  vmixTcpPort: number;
  pollIntervalMs: number;
  echoCooldownMs: number;
  mappings: VmixFieldMapping[];
}

export interface ParsedVmixState {
  /** Keyed by `${vmixInput}::${vmixField}` */
  fields: Map<string, string>;
  /** Keyed by overlayChannel (1..4) -> active input title/name */
  activeOverlays: Map<number, string>;
}

/**
 * Parses vMix HTTP XML API response (`GET http://127.0.0.1:8088/api`) into a normalized map
 * of GT Title text/image fields and active overlay channels.
 */
export function parseVmixXml(xmlContent: string): ParsedVmixState {
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@_",
    textNodeName: "#text",
  });
  const parsed = parser.parse(xmlContent);
  const fields = new Map<string, string>();
  const activeOverlays = new Map<number, string>();

  const vmixRoot = parsed?.vmix;
  if (!vmixRoot) {
    return { fields, activeOverlays };
  }

  // Normalize inputs list
  const rawInputs = vmixRoot.inputs?.input;
  const inputsList = Array.isArray(rawInputs)
    ? rawInputs
    : rawInputs
    ? [rawInputs]
    : [];

  const inputNumberToTitle = new Map<string, string>();

  for (const input of inputsList) {
    const title = String(input["@_title"] || input["@_shortTitle"] || "");
    const number = String(input["@_number"] || "");
    if (number && title) {
      inputNumberToTitle.set(number, title);
    }

    // Parse GT <text name="FieldName.Text">Value</text>
    const rawTexts = input.text;
    const textNodes = Array.isArray(rawTexts)
      ? rawTexts
      : rawTexts
      ? [rawTexts]
      : [];
    for (const tNode of textNodes) {
      const fieldName = String(tNode["@_name"] || "");
      const val =
        tNode["#text"] !== undefined ? String(tNode["#text"]) : "";
      if (title && fieldName) {
        fields.set(`${title}::${fieldName}`, val);
      }
    }

    // Parse GT <image name="Logo.Source">Value</image>
    const rawImages = input.image;
    const imageNodes = Array.isArray(rawImages)
      ? rawImages
      : rawImages
      ? [rawImages]
      : [];
    for (const iNode of imageNodes) {
      const fieldName = String(iNode["@_name"] || "");
      const val =
        iNode["#text"] !== undefined ? String(iNode["#text"]) : "";
      if (title && fieldName) {
        fields.set(`${title}::${fieldName}`, val);
      }
    }
  }

  // Parse <overlays><overlay number="1">3</overlay></overlays>
  const rawOverlays = vmixRoot.overlays?.overlay;
  const overlayNodes = Array.isArray(rawOverlays)
    ? rawOverlays
    : rawOverlays
    ? [rawOverlays]
    : [];
  for (const oNode of overlayNodes) {
    const channelNum = Number(oNode["@_number"]);
    const activeInputNumber =
      oNode["#text"] !== undefined ? String(oNode["#text"]).trim() : "";
    if (channelNum >= 1 && channelNum <= 4 && activeInputNumber) {
      const activeTitle =
        inputNumberToTitle.get(activeInputNumber) || activeInputNumber;
      activeOverlays.set(channelNum, activeTitle);
    }
  }

  return { fields, activeOverlays };
}

/**
 * Standalone Local Production PC Bridge for Two-Way vMix GT Synchronization.
 * - VPS -> vMix GT: Receives Replicant snapshots/updates and sends SetText / SetImage / OverlayInput commands.
 * - vMix GT -> VPS: Polls vMix XML API (8088), detects operator edits inside vMix GT, and pushes patches to VPS.
 */
export class VmixGtSyncBridge {
  private config: VmixBridgeConfig;
  private ws: WebSocket | null = null;
  private tcpSocket: net.Socket | null = null;
  private shadowCache = new Map<string, string | number | boolean>();
  private fieldCooldownUntil = new Map<string, number>();
  private pollTimer: NodeJS.Timeout | null = null;

  constructor(config: VmixBridgeConfig) {
    this.config = config;
  }

  public start(): void {
    this.connectVpsWebSocket();
    this.connectVmixTcp();
    this.pollTimer = setInterval(
      () => void this.pollLocalVmixXml(),
      this.config.pollIntervalMs
    );
  }

  public stop(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.ws?.close();
    this.tcpSocket?.destroy();
  }

  private connectVpsWebSocket(): void {
    const url = new URL(this.config.vpsWsUrl);
    if (this.config.authToken) {
      url.searchParams.set("token", this.config.authToken);
    }

    this.ws = new WebSocket(url.toString());

    this.ws.on("open", () => {
      console.log(`[vMix-Bridge] Connected to VPS NodeCG Sync Endpoint: ${url.origin}`);
    });

    this.ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as VmixSyncMessage;
        if (
          (msg.type === "full-snapshot" || msg.type === "replicant-update") &&
          msg.snapshot
        ) {
          void this.applyReplicantSnapshotToVmix(msg.snapshot);
        }
      } catch (err) {
        console.warn("[vMix-Bridge] Error handling VPS message:", err);
      }
    });

    this.ws.on("close", () => {
      console.warn("[vMix-Bridge] VPS connection closed. Reconnecting in 3s...");
      setTimeout(() => this.connectVpsWebSocket(), 3000);
    });

    this.ws.on("error", (err) => {
      console.warn("[vMix-Bridge] VPS WebSocket error:", err.message);
    });
  }

  private connectVmixTcp(): void {
    const socket = new net.Socket();
    socket.connect(this.config.vmixTcpPort, this.config.vmixTcpHost, () => {
      console.log(
        `[vMix-Bridge] Connected to local vMix TCP API (${this.config.vmixTcpHost}:${this.config.vmixTcpPort})`
      );
      this.tcpSocket = socket;
    });

    socket.on("error", () => {
      this.tcpSocket = null;
    });

    socket.on("close", () => {
      this.tcpSocket = null;
    });
  }

  /**
   * Direction A (VPS -> Local vMix GT):
   * Compares incoming NodeCG Replicant values against our shadow cache and pushes
   * changes into local vMix GT via TCP (8099) or HTTP (8088) fallback.
   */
  public async applyReplicantSnapshotToVmix(
    snapshot: NonNullable<VmixSyncMessage["snapshot"]>
  ): Promise<void> {
    const now = Date.now();
    for (const mapping of this.config.mappings) {
      const value = getByDotPath(
        snapshot as unknown as Record<string, any>,
        mapping.replicantPath
      );
      if (value === undefined) continue;

      const prevValue = this.shadowCache.get(mapping.replicantPath);
      if (prevValue === value) continue;

      this.shadowCache.set(mapping.replicantPath, value as string | number | boolean);
      this.fieldCooldownUntil.set(
        mapping.replicantPath,
        now + this.config.echoCooldownMs
      );

      await this.sendVmixCommand(mapping, value as string | number | boolean);
    }
  }

  /**
   * Direction B (Local vMix GT -> VPS NodeCG Replicants):
   * Polls local vMix XML state, diffs mapped GT fields against shadow cache,
   * and emits `vmix-field-patch` to the VPS when local vMix changes are detected.
   */
  public async pollLocalVmixXml(): Promise<void> {
    try {
      const res = await fetch(`${this.config.vmixHttpUrl}/api`);
      if (!res.ok) return;
      const xml = await res.text();
      const parsed = parseVmixXml(xml);
      const patches = this.computePatchesFromVmixState(parsed);

      if (patches.length > 0 && this.ws?.readyState === WebSocket.OPEN) {
        const msg: VmixSyncMessage = {
          type: "vmix-field-patch",
          source: "vmix-bridge",
          revision: 0,
          timestamp: Date.now(),
          patches,
        };
        this.ws.send(JSON.stringify(msg));
      }
    } catch {
      // Local vMix instance not running or unreachable during poll; silent retry on next tick
    }
  }

  public computePatchesFromVmixState(
    parsed: ParsedVmixState,
    now: number = Date.now()
  ): Array<{ replicantPath: string; value: string | number | boolean }> {
    const patches: Array<{ replicantPath: string; value: string | number | boolean }> = [];

    for (const mapping of this.config.mappings) {
      const cooldownUntil = this.fieldCooldownUntil.get(mapping.replicantPath) ?? 0;
      if (now < cooldownUntil) {
        continue; // Skip fields recently updated by VPS to prevent echo oscillation
      }

      if (mapping.valueType === "boolean" && mapping.overlayChannel) {
        const activeTitle = parsed.activeOverlays.get(mapping.overlayChannel);
        const isVisible = activeTitle === mapping.vmixInput;
        const cached = this.shadowCache.get(mapping.replicantPath);
        if (cached !== undefined && cached !== isVisible) {
          this.shadowCache.set(mapping.replicantPath, isVisible);
          patches.push({ replicantPath: mapping.replicantPath, value: isVisible });
        }
        continue;
      }

      const rawText = parsed.fields.get(`${mapping.vmixInput}::${mapping.vmixField}`);
      if (rawText === undefined) continue;

      let coerced: string | number | boolean = rawText;
      if (mapping.valueType === "number") {
        const num = Number(rawText);
        if (Number.isNaN(num)) continue;
        coerced = num;
      } else if (mapping.valueType === "boolean") {
        coerced = rawText.toLowerCase() === "true" || rawText === "1";
      }

      const cached = this.shadowCache.get(mapping.replicantPath);
      if (cached !== coerced) {
        this.shadowCache.set(mapping.replicantPath, coerced);
        patches.push({ replicantPath: mapping.replicantPath, value: coerced });
      }
    }

    return patches;
  }

  private async sendVmixCommand(
    mapping: VmixFieldMapping,
    value: string | number | boolean
  ): Promise<void> {
    let functionName = "SetText";
    let queryParams = `Input=${encodeURIComponent(
      mapping.vmixInput
    )}&SelectedName=${encodeURIComponent(
      mapping.vmixField
    )}&Value=${encodeURIComponent(String(value))}`;

    if (mapping.valueType === "image") {
      functionName = "SetImage";
    } else if (mapping.valueType === "boolean" && mapping.overlayChannel) {
      functionName = value
        ? `OverlayInput${mapping.overlayChannel}In`
        : `OverlayInput${mapping.overlayChannel}Out`;
      queryParams = `Input=${encodeURIComponent(mapping.vmixInput)}`;
    }

    // Prefer fast TCP API (port 8099) if connected
    if (this.tcpSocket && !this.tcpSocket.destroyed) {
      this.tcpSocket.write(`FUNCTION ${functionName} ${queryParams}\r\n`);
      return;
    }

    // Fallback to vMix HTTP API (port 8088)
    try {
      await fetch(
        `${this.config.vmixHttpUrl}/api/?Function=${functionName}&${queryParams}`
      );
    } catch {
      // Ignore if local vMix HTTP API is offline
    }
  }
}

// CLI Runner when invoked via `npm run vmix-bridge`
if (require.main === module) {
  const configPath = path.resolve(
    __dirname,
    "../../src/vmix-bridge/mapping.config.json"
  );
  const rawConfig = JSON.parse(fs.readFileSync(configPath, "utf8"));
  const bridge = new VmixGtSyncBridge({
    vpsWsUrl:
      process.env.IGLOO_VPS_WS_URL || "ws://127.0.0.1:9090/igloo-vmix-sync",
    authToken: process.env.IGLOO_AUTH_TOKEN || "",
    vmixHttpUrl: process.env.VMIX_HTTP_URL || "http://127.0.0.1:8088",
    vmixTcpHost: process.env.VMIX_TCP_HOST || "127.0.0.1",
    vmixTcpPort: Number(process.env.VMIX_TCP_PORT || 8099),
    pollIntervalMs: rawConfig.pollIntervalMs || 250,
    echoCooldownMs: rawConfig.echoCooldownMs || 600,
    mappings: rawConfig.mappings,
  });
  console.log("[vMix-Bridge] Starting Two-Way vMix GT Sync Bridge...");
  bridge.start();
}
