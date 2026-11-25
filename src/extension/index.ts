import { Server as HttpServer } from "http";
import {
   createDefaultGameProfileState,
  GAME_PROFILE_REGISTRY,
} from "../shared/profiles";
import {
  ActiveGameProfileState,
  CoreMatchState,
  GameProfileId,
  GraphicsControlState,
  PeerDescriptor,
  StreamTelemetrySnapshot,
} from "../shared/types";
import { IglooSignalingServer } from "./signaling-server";
import { setByDotPath, VmixSyncEndpoint } from "./vmix-sync-endpoint";

export interface NodeCGReplicant<T> {
  value: T;
  on(event: "change", listener: (newVal: T, oldVal?: T) => void): void;
}

export interface NodeCGServerAPI {
  log: {
    info: (...args: unknown[]) => void;
    warn: (...args: unknown[]) => void;
    error: (...args: unknown[]) => void;
  };
  bundleConfig?: {
    authToken?: string;
    signalingPort?: number;
  };
  Replicant<T>(
    name: string,
    options?: { defaultValue?: T; persistent?: boolean }
  ): NodeCGReplicant<T>;
  listenFor(
    messageName: string,
    handler: (data: any, ack?: (err: Error | null, result?: any) => void) => void
  ): void;
  sendMessage(messageName: string, data: unknown): void;
  mount?: (app: any) => void;
  _server?: HttpServer;
}

export interface IglooExtensionRuntime {
  signalingServer: IglooSignalingServer;
  vmixSyncEndpoint: VmixSyncEndpoint;
  replicants: {
    matchState: NodeCGReplicant<CoreMatchState>;
    controlState: NodeCGReplicant<GraphicsControlState>;
    activeGameState: NodeCGReplicant<ActiveGameProfileState>;
    peerTelemetry: NodeCGReplicant<{
      peers: PeerDescriptor[];
      telemetryBySlot: Record<string, StreamTelemetrySnapshot>;
    }>;
  };
  attachHttpServer: (server: HttpServer) => void;
}

export function initIglooExtension(nodecg: NodeCGServerAPI): IglooExtensionRuntime {
  const authToken =
    process.env.IGLOO_AUTH_TOKEN || nodecg.bundleConfig?.authToken || "";

  // 1. Initialize NodeCG Replicants
  const matchState = nodecg.Replicant<CoreMatchState>("matchState", {
    defaultValue: {
      matchId: "match-001",
      eventTitle: "IGLOO Invitational Championship",
      stageName: "Grand Finals",
      bestOf: 5,
      currentGameNumber: 1,
      activeGameProfile: "valorant",
      teamA: {
        id: "team-a",
        name: "ARCTIC WOLVES",
        tag: "ARC",
        logoUrl: "",
        score: 0,
        primaryColor: "#00E5FF",
        secondaryColor: "#0A192F",
        players: [],
      },
      teamB: {
        id: "team-b",
        name: "SOLAR FLARE",
        tag: "SLR",
        logoUrl: "",
        score: 0,
        primaryColor: "#FF3D71",
        secondaryColor: "#2B0918",
        players: [],
      },
      casters: [
        { name: "Caster One", handle: "@caster1", title: "Play-by-Play" },
        { name: "Caster Two", handle: "@caster2", title: "Analyst" },
      ],
      revision: 1,
      lastUpdatedBy: "system",
      updatedAt: Date.now(),
    },
  });

  const controlState = nodecg.Replicant<GraphicsControlState>("controlState", {
    defaultValue: {
      scoreboardVisible: true,
      tickerVisible: true,
      gameHudVisible: true,
      draftOverlayVisible: false,
      lowerThird: {
        visible: false,
        template: "match-update",
        headline: "WELCOME TO IGLOO CENTRAL HUB",
        subline: "LIVE REMOTE PRODUCTION • ZERO-LATENCY P2P",
        accentColor: "#00E5FF",
        autoHideSeconds: 0,
      },
      stinger: {
        triggerId: "init",
        style: "replay",
        label: "INSTANT REPLAY",
      },
      revision: 1,
      lastUpdatedBy: "system",
      updatedAt: Date.now(),
    },
  });

  const activeGameState = nodecg.Replicant<ActiveGameProfileState>(
    "activeGameState",
    {
      defaultValue: createDefaultGameProfileState(
        matchState.value?.activeGameProfile || "valorant"
      ),
    }
  );

  const peerTelemetry = nodecg.Replicant<{
    peers: PeerDescriptor[];
    telemetryBySlot: Record<string, StreamTelemetrySnapshot>;
  }>("peerTelemetry", {
    persistent: false,
    defaultValue: {
      peers: [],
      telemetryBySlot: {},
    },
  });

  // 2. Initialize WebRTC Signaling Server ("The Brain")
  const signalingServer = new IglooSignalingServer({
    authToken,
    logger: nodecg.log,
    onRosterOrTelemetryUpdate: (peers, telemetryBySlot) => {
      peerTelemetry.value = {
        peers,
        telemetryBySlot,
      };
    },
  });

  // 3. Initialize Two-Way vMix GT Sync Endpoint
  const vmixSyncEndpoint = new VmixSyncEndpoint({
    authToken,
    logger: nodecg.log,
    getSnapshot: () => ({
      matchState: matchState.value,
      controlState: controlState.value,
      activeGameState: activeGameState.value,
    }),
    applyVmixPatches: (patches) => {
      let matchChanged = false;
      let controlChanged = false;
      let gameChanged = false;

      const nextMatch = structuredClone(matchState.value);
      const nextControl = structuredClone(controlState.value);
      const nextGame = structuredClone(activeGameState.value);

      for (const patch of patches) {
        if (patch.replicantPath.startsWith("matchState.")) {
          const subPath = patch.replicantPath.slice("matchState.".length);
          if (setByDotPath(nextMatch, subPath, patch.value)) {
            matchChanged = true;
          }
        } else if (patch.replicantPath.startsWith("controlState.")) {
          const subPath = patch.replicantPath.slice("controlState.".length);
          if (setByDotPath(nextControl, subPath, patch.value)) {
            controlChanged = true;
          }
        } else if (patch.replicantPath.startsWith("activeGameState.")) {
          const subPath = patch.replicantPath.slice("activeGameState.".length);
          if (setByDotPath(nextGame, subPath, patch.value)) {
            gameChanged = true;
          }
        }
      }

      const now = Date.now();
      if (matchChanged) {
        nextMatch.revision += 1;
        nextMatch.lastUpdatedBy = "vmix-bridge";
        nextMatch.updatedAt = now;
        matchState.value = nextMatch;
      }
      if (controlChanged) {
        nextControl.revision += 1;
        nextControl.lastUpdatedBy = "vmix-bridge";
        nextControl.updatedAt = now;
        controlState.value = nextControl;
      }
      if (gameChanged) {
        nextGame.revision += 1;
        nextGame.lastUpdatedBy = "vmix-bridge";
        nextGame.updatedAt = now;
        activeGameState.value = nextGame;
      }
    },
  });

  // 4. Forward Replicant changes to connected vMix GT Bridges (when not originating from vMix)
  matchState.on("change", (newVal) => {
    if (newVal) {
      vmixSyncEndpoint.broadcastReplicantState(
        newVal.lastUpdatedBy,
        newVal.revision
      );
    }
  });
  controlState.on("change", (newVal) => {
    if (newVal) {
      vmixSyncEndpoint.broadcastReplicantState(
        newVal.lastUpdatedBy,
        newVal.revision
      );
    }
  });
  activeGameState.on("change", (newVal) => {
    if (newVal) {
      vmixSyncEndpoint.broadcastReplicantState(
        newVal.lastUpdatedBy,
        newVal.revision
      );
    }
  });

  // 5. Register NodeCG Message Listeners for Operator Dashboard & API
  nodecg.listenFor("switchGameProfile", (payload: { profileId: GameProfileId }, ack) => {
    const profileId = payload?.profileId;
    if (!profileId || !GAME_PROFILE_REGISTRY[profileId]) {
      ack?.(new Error(`Unknown game profile: ${String(profileId)}`));
      return;
    }

    const nextMatch = structuredClone(matchState.value);
    nextMatch.activeGameProfile = profileId;
    nextMatch.revision += 1;
    nextMatch.lastUpdatedBy = "dashboard";
    nextMatch.updatedAt = Date.now();
    matchState.value = nextMatch;

    const freshProfile = createDefaultGameProfileState(profileId);
    freshProfile.revision = (activeGameState.value?.revision ?? 0) + 1;
    freshProfile.lastUpdatedBy = "dashboard";
    activeGameState.value = freshProfile;

    nodecg.log.info(`[IGLOO] Switched active game profile to ${profileId}`);
    ack?.(null, { profileId });
  });

  nodecg.listenFor("triggerStinger", (payload: { style?: GraphicsControlState["stinger"]["style"]; label?: string }, ack) => {
    const nextControl = structuredClone(controlState.value);
    nextControl.stinger = {
      triggerId: `stinger-${Date.now()}`,
      style: payload?.style ?? "replay",
      label: payload?.label ?? "INSTANT REPLAY",
    };
    nextControl.revision += 1;
    nextControl.lastUpdatedBy = "dashboard";
    nextControl.updatedAt = Date.now();
    controlState.value = nextControl;
    ack?.(null, nextControl.stinger);
  });

  // 6. Attach WebSocket Upgrade Handler to NodeCG's HTTP server
  const attachHttpServer = (server: HttpServer) => {
    server.on("upgrade", (req, socket, head) => {
      if (signalingServer.handleUpgrade(req, socket, head)) return;
      if (vmixSyncEndpoint.handleUpgrade(req, socket, head)) return;
    });
    nodecg.log.info(
      "[IGLOO] Mounted WebSocket endpoints: /igloo-signaling & /igloo-vmix-sync"
    );
  };

  if (nodecg._server) {
    attachHttpServer(nodecg._server);
  }

  nodecg.log.info("[IGLOO] Central Hub NodeCG Extension initialized (Zero-Video VPS Mode)");

  return {
    signalingServer,
    vmixSyncEndpoint,
    replicants: {
      matchState,
      controlState,
      activeGameState,
      peerTelemetry,
    },
    attachHttpServer,
  };
}

// CommonJS export required by NodeCG extension loader while preserving named export
const nodecgEntry = function (nodecg: NodeCGServerAPI) {
  return initIglooExtension(nodecg);
};
nodecgEntry.initIglooExtension = initIglooExtension;
export default nodecgEntry;
module.exports = Object.assign(nodecgEntry, { initIglooExtension, default: nodecgEntry });

