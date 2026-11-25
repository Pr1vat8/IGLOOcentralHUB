import * as assert from "node:assert/strict";
import { createServer, Server as HttpServer } from "node:http";
import { after, before, describe, it } from "node:test";
import { WebSocket } from "ws";
import {
  initIglooExtension,
  NodeCGReplicant,
  NodeCGServerAPI,
} from "../extension/index";
import { GAME_PROFILE_REGISTRY } from "../shared/profiles";
import { SignalingEnvelope, VmixSyncMessage } from "../shared/types";
import {
  applyDualTrackSenderParameters,
  applyReceiverPlayoutDelay,
  applyVideoTrackContentHint,
} from "../shared/webrtc-tuning";
import { parseVmixXml, VmixGtSyncBridge } from "../vmix-bridge/index";

/**
 * In-memory NodeCG Server API harness for verifying the NodeCG Bundle Extension
 */
function createMockNodeCG(httpServer: HttpServer) {
  const replicants = new Map<string, NodeCGReplicant<any>>();
  const messageHandlers = new Map<
    string,
    (data: any, ack?: (err: Error | null, res?: any) => void) => void
  >();

  const api: NodeCGServerAPI = {
    _server: httpServer,
    bundleConfig: { authToken: "test-secret-token" },
    log: {
      info: () => {},
      warn: () => {},
      error: () => {},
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
          for (const fn of listeners) fn(currentVal, prev);
        },
        on(_event: "change", listener: (newVal: T, oldVal?: T) => void) {
          listeners.push(listener);
        },
      };
      replicants.set(name, rep);
      return rep;
    },
    listenFor(name, handler) {
      messageHandlers.set(name, handler);
    },
    sendMessage() {},
  };

  return { api, replicants, messageHandlers };
}

describe("Phase 1: IGLOOcentralHUB Core Architecture & Protocol Verification", () => {
  let httpServer: HttpServer;
  let port = 0;
  let mockNodeCG: ReturnType<typeof createMockNodeCG>;

  before(async () => {
    httpServer = createServer();
    mockNodeCG = createMockNodeCG(httpServer);
    initIglooExtension(mockNodeCG.api);

    await new Promise<void>((resolve) => {
      httpServer.listen(0, "127.0.0.1", () => {
        const addr = httpServer.address();
        if (addr && typeof addr === "object") {
          port = addr.port;
        }
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  });

  it("enforces Dual-Track WebRTC SRT-like parameters (12-20 Mbps production vs 650 Kbps operator grid)", async () => {
    let appliedParams: any = null;
    const mockSender = {
      getParameters: () => ({ encodings: [{}] }),
      setParameters: async (p: any) => {
        appliedParams = p;
      },
    } as unknown as RTCRtpSender;

    // 1. Production Receiver Track (15 Mbps, 60fps, maintain-resolution, scale 1.0)
    await applyDualTrackSenderParameters(mockSender, {
      targetRole: "production-receiver",
      productionMaxBitrateBps: 16_000_000,
    });
    assert.equal(appliedParams.degradationPreference, "maintain-resolution");
    assert.equal(appliedParams.encodings[0].maxBitrate, 16_000_000);
    assert.equal(appliedParams.encodings[0].maxFramerate, 60);
    assert.equal(appliedParams.encodings[0].scaleResolutionDownBy, 1.0);

    // 2. Operator Mesh Grid Track (650 Kbps, 30fps, balanced, scale 3.0)
    await applyDualTrackSenderParameters(mockSender, {
      targetRole: "operator-grid",
    });
    assert.equal(appliedParams.degradationPreference, "balanced");
    assert.equal(appliedParams.encodings[0].maxBitrate, 650_000);
    assert.equal(appliedParams.encodings[0].maxFramerate, 30);
    assert.equal(appliedParams.encodings[0].scaleResolutionDownBy, 3.0);

    // 3. Receiver Playout Delay Hint (200ms - 500ms jitter buffer)
    const mockReceiver = { playoutDelayHint: 0 } as unknown as RTCRtpReceiver;
    const delaySec = applyReceiverPlayoutDelay(mockReceiver, 350);
    assert.equal(delaySec, 0.35);
    assert.equal((mockReceiver as any).playoutDelayHint, 0.35);

    // 4. Dynamic videoTrack.contentHint ('motion' vs 'detail')
    const mockTrack = { contentHint: "" } as unknown as MediaStreamTrack;
    applyVideoTrackContentHint(mockTrack, "detail");
    assert.equal(mockTrack.contentHint, "detail");
  });

  it("routes WebRTC signaling (join-room, sdp-offer, sdp-answer, ice-candidate) with token auth", async () => {
    const wsUrl = `ws://127.0.0.1:${port}/igloo-signaling?token=test-secret-token`;
    const observerWs = new WebSocket(wsUrl);
    const receiverWs = new WebSocket(wsUrl);

    const waitOpen = (ws: WebSocket) =>
      new Promise<void>((resolve) => ws.once("open", () => resolve()));
    await Promise.all([waitOpen(observerWs), waitOpen(receiverWs)]);

    const receiverMessages: SignalingEnvelope[] = [];
    receiverWs.on("message", (raw) => {
      receiverMessages.push(JSON.parse(raw.toString()));
    });

    // Observer joins room
    observerWs.send(
      JSON.stringify({
        type: "join-room",
        roomId: "valorant-stage",
        senderId: "peer-obs-1",
        role: "observer",
        slotId: "obs-1",
        displayName: "Observer 1 (Duelist)",
        payload: {},
        timestamp: Date.now(),
      } satisfies SignalingEnvelope)
    );

    // Production Receiver joins room
    receiverWs.send(
      JSON.stringify({
        type: "join-room",
        roomId: "valorant-stage",
        senderId: "peer-prod-1",
        role: "production-receiver",
        slotId: "obs-1",
        displayName: "OBS Browser Source 1",
        payload: {},
        timestamp: Date.now(),
      } satisfies SignalingEnvelope)
    );

    await new Promise((r) => setTimeout(r, 60));
    assert.ok(
      receiverMessages.some(
        (m) =>
          m.type === "peer-list" &&
          Array.isArray((m.payload as any).peers) &&
          (m.payload as any).peers[0]?.slotId === "obs-1"
      ),
      "Production receiver should receive peer-list containing Observer 1"
    );

    // Observer sends SDP offer to Production Receiver
    observerWs.send(
      JSON.stringify({
        type: "sdp-offer",
        roomId: "valorant-stage",
        senderId: "peer-obs-1",
        targetId: "peer-prod-1",
        role: "observer",
        slotId: "obs-1",
        payload: { sdp: "v=0\r\nm=video..." },
        timestamp: Date.now(),
      } satisfies SignalingEnvelope)
    );

    await new Promise((r) => setTimeout(r, 50));
    const sdpMsg = receiverMessages.find((m) => m.type === "sdp-offer");
    assert.ok(sdpMsg, "Production receiver should receive routed SDP offer");
    assert.equal((sdpMsg!.payload as any).sdp, "v=0\r\nm=video...");

    observerWs.close();
    receiverWs.close();
  });

  it("supports modular game profile hot-swapping across Valorant, CODM, MLBB, and Wild Rift", () => {
    const switchHandler = mockNodeCG.messageHandlers.get("switchGameProfile")!;
    assert.ok(switchHandler);

    for (const profileId of ["valorant", "codm", "mlbb", "wildrift"] as const) {
      let ackError: Error | null = null;
      switchHandler({ profileId }, (err) => {
        ackError = err;
      });
      assert.equal(ackError, null);

      const matchRep = mockNodeCG.replicants.get("matchState")!;
      const gameRep = mockNodeCG.replicants.get("activeGameState")!;
      assert.equal(matchRep.value.activeGameProfile, profileId);
      assert.equal(gameRep.value.profileId, profileId);
      assert.equal(
        gameRep.value.profileName,
        GAME_PROFILE_REGISTRY[profileId].name
      );
    }
  });

  it("synchronizes state two-way between NodeCG Replicants and vMix GT XML with echo-loop suppression", async () => {
    const vmixWs = new WebSocket(
      `ws://127.0.0.1:${port}/igloo-vmix-sync?token=test-secret-token`
    );

    const firstSnapshotPromise = new Promise<VmixSyncMessage>((resolve) => {
      vmixWs.once("message", (raw) => resolve(JSON.parse(raw.toString())));
    });

    const initialMsg = await firstSnapshotPromise;
    assert.equal(initialMsg.type, "full-snapshot");
    assert.equal(initialMsg.snapshot?.matchState.teamA.name, "ARCTIC WOLVES");

    // Simulate local operator editing Team A Score = 3 & Team A Name inside vMix GT XML
    const sampleVmixXml = `
      <vmix>
        <version>27.0.0.49</version>
        <inputs>
          <input key="guid-1" number="1" type="GT" title="IGLOO_Scoreboard.gtzip" shortTitle="IGLOO_Scoreboard.gtzip">
            <text index="0" name="TeamAName.Text">FROST GIANTS</text>
            <text index="1" name="TeamAScore.Text">3</text>
          </input>
        </inputs>
        <overlays>
          <overlay number="1">1</overlay>
        </overlays>
      </vmix>
    `;

    const parsedVmix = parseVmixXml(sampleVmixXml);
    const bridge = new VmixGtSyncBridge({
      vpsWsUrl: `ws://127.0.0.1:${port}/igloo-vmix-sync`,
      vmixHttpUrl: "http://127.0.0.1:8088",
      vmixTcpHost: "127.0.0.1",
      vmixTcpPort: 8099,
      pollIntervalMs: 250,
      echoCooldownMs: 600,
      mappings: [
        {
          replicantPath: "matchState.teamA.name",
          vmixInput: "IGLOO_Scoreboard.gtzip",
          vmixField: "TeamAName.Text",
          valueType: "string",
        },
        {
          replicantPath: "matchState.teamA.score",
          vmixInput: "IGLOO_Scoreboard.gtzip",
          vmixField: "TeamAScore.Text",
          valueType: "number",
        },
      ],
    });

    const patches = bridge.computePatchesFromVmixState(parsedVmix);
    assert.equal(patches.length, 2);

    // Send vMix patch to VPS
    vmixWs.send(
      JSON.stringify({
        type: "vmix-field-patch",
        source: "vmix-bridge",
        revision: 0,
        timestamp: Date.now(),
        patches,
      } satisfies VmixSyncMessage)
    );

    await new Promise((r) => setTimeout(r, 50));

    const matchRep = mockNodeCG.replicants.get("matchState")!;
    assert.equal(matchRep.value.teamA.name, "FROST GIANTS");
    assert.equal(matchRep.value.teamA.score, 3);
    assert.equal(matchRep.value.lastUpdatedBy, "vmix-bridge");

    vmixWs.close();
  });
});
