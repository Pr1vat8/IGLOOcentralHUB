# IGLOOcentralHUB — Master Architecture & Protocol Specification

> [!IMPORTANT]
> **Core Architectural Law ("Brain" vs. "Eyes"):**
> The Oracle Cloud Always Free VPS acts strictly as **The Brain** (running **NodeCG** for Replicant state sync, WebRTC SDP/ICE signaling, dashboard/overlay static serving, and control messaging). All video/audio transport (**The Eyes**) flows directly peer-to-peer via WebRTC. **Zero video bytes or server-side graphics rendering ever touch the VPS.**

---

## 1. System Topology & NodeCG Hybrid Architecture

By building on **NodeCG**, we unify signaling, state synchronization, operator dashboards, and client-side HTML graphics into a single battle-tested broadcast framework with near-zero CPU/RAM footprint on an Oracle Always Free VPS.

```mermaid
flowchart TB
    subgraph RemoteCrew["Remote Crew (Observers & Operators)"]
        OBS_SEND["Observer Sender Web Client<br/>(1080p60 Capture + Dual-Track WebRTC)"]
        OP_DASH["NodeCG Operator Dashboard<br/>(Low-Bitrate P2P Mesh Grid + OBS & Graphics Controls)"]
    end

    subgraph VPS["Oracle Always Free VPS ('The Brain' — NodeCG Instance)"]
        SIGNALS["NodeCG Extension: WebRTC Signaling<br/>(SDP Offer/Answer & ICE Relay)"]
        REPLICANTS["NodeCG Replicants (Single Source of Truth)<br/>(Core Match State + Active Game Profile JSON)"]
        GFX_HOST["NodeCG Graphics & Dashboard Static Host<br/>(/bundles/igloo-central-hub/graphics/*)"]
    end

    subgraph LocalProd["Local Production PC ('The Eyes' — OBS Studio & vMix)"]
        OBS_RCV["OBS Browser Sources: Receiver Views<br/>(playoutDelayHint: 200-500ms, 12-20 Mbps)"]
        OBS_GFX["OBS / vMix Browser Sources: HTML Overlays<br/>(GSAP / WAAPI Client-Side Animations)"]
        OBS_WS["Local OBS-WebSocket v5<br/>(Direct via Tailscale / Port-Forward)"]
        VMIX_BRIDGE["Standalone vMix GT Sync Script<br/>(2-Way XML/HTTP + TCP API Poller/Pusher)"]
        VMIX_APP["Local vMix / vMix GT Titles"]
    end

    %% Signaling & Control (Tiny JSON over WSS)
    OBS_SEND <-->|"1. WSS Signaling (SDP/ICE)"| SIGNALS
    OBS_RCV <-->|"1. WSS Signaling (SDP/ICE)"| SIGNALS
    OP_DASH <-->|"1. WSS Signaling & Replicants"| REPLICANTS
    OBS_GFX <-->|"Replicant Delta Sync (JSON)"| REPLICANTS

    %% Direct Media Transport (P2P WebRTC - Never touches VPS)
    OBS_SEND ===>|"2a. Primary Track: 1080p60 @ 12-20 Mbps<br/>(maintain-resolution, H.264/VP9)"| OBS_RCV
    OBS_SEND -.->|"2b. Preview Track: 360p/480p @ 600 Kbps<br/>(P2P Mesh Grid)"| OP_DASH

    %% OBS Control & vMix Sync
    OP_DASH <-->|"3. Direct WSS / Tailscale<br/>(obs-websocket-js v5)"| OBS_WS
    REPLICANTS <-->|"4. Socket.IO / WSS State Sync"| VMIX_BRIDGE
    VMIX_BRIDGE <-->|"HTTP XML API (8088) & TCP (8099)"| VMIX_APP
```

---

## 2. Dual-Track P2P WebRTC Engine (SRT-Like Stability)

Standard WebRTC drops resolution and bitrate at the first sign of jitter, and a naive 5-peer mesh at 15 Mbps would require $4 \times 15 = 60\text{ Mbps}$ upload from each observer. To respect the **15 Mbps Observer Upload Constraint** while delivering broadcast quality to the Production PC, each Observer establishes **two distinct encodings/tracks per peer role**:

### 2.1 Dual-Track Encoding Strategy
| Target Peer Role | Track Profile | Resolution / FPS | Target `maxBitrate` | `degradationPreference` | Total Observer Upload Budget |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`production-receiver`** (OBS Browser Source) | **Broadcast Master** | `1920x1080 @ 60fps` | `12,000,000` – `20,000,000` bps (12–20 Mbps) | `"maintain-resolution"` | **12–14 Mbps** (1 primary receiver) |
| **`operator-grid`** (2–4 Remote Crew Peers) | **Mesh Preview** | `640x360 @ 30fps` (or `854x480`) | `500,000` – `800,000` bps (0.5–0.8 Mbps) | `"balanced"` | **1.5–2.4 Mbps** (across 3 operators) |

* **How Dual-Track is Capturing Locally:** The Observer client calls `getDisplayMedia({ video: { width: 1920, height: 1080, frameRate: 60 }, audio: true })` once, clones the `MediaStreamTrack` (`track.clone()`) or uses `RTCRtpSender.setParameters()` with per-PeerConnection encoding constraints (`scaleResolutionDownBy: 3.0`, `maxBitrate: 600_000`, `maxFramerate: 30` for `operator-grid` peers; `scaleResolutionDownBy: 1.0`, `maxBitrate: 15_000_000`, `degradationPreference: "maintain-resolution"` for `production-receiver` peers).

### 2.2 Sender Tuning (Observer Web Client)
1. **Content Hinting:**
   * Fast-paced gameplay: `videoTrack.contentHint = "motion"`
   * Tactical maps / text-heavy scoreboards / OCR capture: `videoTrack.contentHint = "detail"`
2. **Sender Parameters (`RTCRtpSender.setParameters`):**
   ```ts
   const params = sender.getParameters();
   params.degradationPreference = "maintain-resolution";
   params.encodings[0] = {
     ...params.encodings[0],
     maxBitrate: isProductionPeer ? 15_000_000 : 600_000,
     maxFramerate: isProductionPeer ? 60 : 30,
     scaleResolutionDownBy: isProductionPeer ? 1.0 : 3.0,
     priority: isProductionPeer ? "high" : "low",
     networkPriority: isProductionPeer ? "high" : "low",
   };
   await sender.setParameters(params);
   ```
3. **Codec Preference (`RTCRtpTransceiver.setCodecPreferences`):**
   * Prioritizes hardware-accelerated `video/H264` (High Profile `profile-level-id=640c34` or Constrained Baseline) or `video/VP9` before SDP offer creation so both Observer GPU NVENC/AMF and Production PC OBS CEF hardware decode are utilized.

### 2.3 Receiver Tuning (Production PC OBS Browser Source)
1. **SRT-Like Jitter Buffer (`playoutDelayHint`):**
   * Upon `pc.ontrack`, the receiver enforces a deterministic playout buffer (`0.2` to `0.5` seconds, configurable via URL query param `?bufferMs=350`):
   ```ts
   pc.ontrack = (event) => {
     const receiver = event.receiver as RTCRtpReceiver & { playoutDelayHint?: number };
     if ("playoutDelayHint" in receiver) {
       receiver.playoutDelayHint = bufferMs / 1000; // e.g., 0.35s (350ms)
     }
   };
   ```
   * This gives the WebRTC NACK/RTX subsystem 200–500ms to retransmit dropped UDP packets before frame decode, eliminating macroblocking without adding noticeable broadcast latency.

---

## 3. Protocol Specifications

### 3.1 WebRTC Signaling Protocol (over NodeCG Message Bus / WebSocket)
Signaling messages are scoped by `roomId` and `peerId`, routed through a dedicated NodeCG extension (`extension/signaling.ts`) or lightweight `/signaling` WebSocket namespace on the same NodeCG HTTP server so OBS Browser Sources without full NodeCG dashboard context can also connect cleanly.

```ts
export type PeerRole = "observer" | "production-receiver" | "operator-grid";

export interface SignalingEnvelope {
  type:
    | "join-room"
    | "peer-list"
    | "peer-joined"
    | "peer-left"
    | "sdp-offer"
    | "sdp-answer"
    | "ice-candidate"
    | "stream-telemetry";
  roomId: string;
  senderId: string;
  targetId?: string; // Omit for room broadcast
  role: PeerRole;
  slotId?: string;   // e.g., "obs-1", "obs-2", "player-cam-1"
  payload: Record<string, unknown>;
  timestamp: number;
}
```

### 3.2 NodeCG Replicant State Architecture (Core vs. Modular Game Profiles)
State is strictly partitioned into **Core Broadcast Replicants** (game-agnostic) and **Game Profile Replicants** (hot-swappable schemas):

1. **`core:matchState` Replicant** (Shared across all games)
   * `matchId`, `eventTitle`, `stageName` (e.g., `"Grand Finals"`), `bestOf` (`1 | 3 | 5 | 7`), `currentGameNumber`
   * `teamA` / `teamB`: `{ id, name, tag, logoUrl, score, primaryColor, secondaryColor, players: PlayerInfo[] }`
   * `casters`: `[{ name, handle, title }]`
   * `activeGameProfile`: `"valorant" | "codm" | "mlbb" | "wildrift"`
2. **`graphics:controlState` Replicant** (vMix GT-style Layer & Animation Triggers)
   * `overlays`: `{ scoreboard: { visible: boolean }, lowerThird: { visible: boolean, template: string, headline: string, subline: string }, stinger: { triggerId: string }, draftHud: { visible: boolean } }`
   * `lastUpdatedBy`: `"dashboard" | "vmix-bridge" | "api"` (prevents infinite echo loops in two-way vMix GT sync!)
   * `revision`: monotonically increasing integer (`number`) + `updatedAt` timestamp.
3. **`gameProfile:activeState` Replicant** (Polymorphic per active game)
   * Validated against `schemas/profiles/<game>.schema.json`:
     * **Valorant (`valorant`):** `mapVeto[]`, `attackingTeam`, `roundNumber`, `spikeState` (`"carried" | "planted" | "defused" | "detonated"`), `teamEconomy`, `agentSelect[]`
     * **Call of Duty: Mobile (`codm`):** `gameMode` (`"hardpoint" | "snd" | "control"`), `hardpointTimer`, `hillStatus`, `controlLivesRemaining`, `seriesMapModes[]`
     * **Mobile Legends (`mlbb`):** `draftPhase`, `bansTeamA[]`, `bansTeamB[]`, `picksTeamA[]`, `picksTeamB[]`, `goldLead`, `turtleTimer`, `lordTimer`
     * **Wild Rift (`wildrift`):** `draftState`, `drakeStacks`, `baronTimer`, `elderTimer`, `teamGold`

---

## 4. Two-Way vMix GT Sync Bridge Specification

To keep local **vMix GT Titles** and **NodeCG HTML Overlays / Dashboard** in seamless two-way lockstep without infinite update loops:

```mermaid
sequenceDiagram
    participant Op as NodeCG Operator Dashboard
    participant Rep as VPS NodeCG Replicant (core:matchState)
    participant Bridge as Local vMix GT Sync Script
    participant vMix as Local vMix API (HTTP 8088 / TCP 8099)

    Note over Op,vMix: Direction A: VPS Dashboard -> Local vMix GT
    Op->>Rep: Update Team A Score = 2 (lastUpdatedBy: "dashboard", rev: 42)
    Rep-->>Bridge: Replicant change event (rev: 42, source: "dashboard")
    Bridge->>Bridge: Check shadow cache (vMix Title 'Scoreboard.gtzip' != 2)
    Bridge->>vMix: TCP/HTTP: FUNCTION SetText Input=Scoreboard&SelectedName=TeamAScore.Text&Value=2
    Bridge->>Bridge: Update local shadow cache for TeamAScore.Text = "2"

    Note over Op,vMix: Direction B: Local vMix GT -> VPS Dashboard & HTML Overlays
    vMix->>vMix: Local operator edits TeamAScore.Text = "3" inside vMix GT Title Designer/UI
    Bridge->>vMix: Poll XML API (GET /api, 250ms) or TCP ACTS subscription
    vMix-->>Bridge: XML <text name="TeamAScore.Text">3</text>
    Bridge->>Bridge: Diff against shadow cache ("3" != "2")
    Bridge->>Rep: Emit "vmix:pushPatch" { path: "teamA.score", value: 3, lastUpdatedBy: "vmix-bridge" }
    Rep-->>Op: Replicant broadcasts rev: 43 to Dashboard & OBS HTML Overlays
```

* **Loop Prevention (Echo Suppression):**
  * The bridge maintains an in-memory **Shadow State Map** of all mapped vMix `Input -> SelectedName -> Text/Image` values plus a 500ms per-field cooldown after applying a VPS-originated update.
  * When vMix XML is polled, a push back to the VPS is only triggered if the vMix XML value differs from the bridge's last known shadow state.

---

## 5. Direct OBS-WebSocket Integration (Tailscale / Port-Forward)

* The NodeCG Operator Dashboard includes an **OBS Control Module** using `obs-websocket-js` v5.
* Operators can connect either:
  1. **Direct from Browser over Tailscale / WSS** to the Production PC's OBS-WebSocket (`ws://100.x.y.z:4455` or `wss://...`), OR
  2. **Via the NodeCG OBS Relay Extension** on the VPS (which connects to the Production PC's Tailscale IP / port-forwarded OBS-WebSocket once, and multiplexes scene lists, preview screenshots, transition triggers, and source visibility toggles to all authenticated operators).
* Supporting both modes in the dashboard ensures that even if an operator isn't on the Tailscale tailnet directly, the VPS can securely bridge to the Production PC's Tailscale IP.

---

## 6. Security, Authentication & TLS Architecture

1. **Transport Security:**
   * Caddy or Nginx on the Oracle VPS terminates TLS (`https://` and `wss://`) using Let's Encrypt automatic certificates (required by browsers for `navigator.mediaDevices.getDisplayMedia()` and WebRTC outside `localhost`).
2. **Token & Role Authentication:**
   * **NodeCG Dashboard Login** protects operator controls.
   * **Signed Room / Stream Tokens (`HMAC-SHA256` or static bearer keys in `.env`):** Required on the `/signaling` WebSocket handshake and `/vmix-bridge` namespace so unauthorized users cannot hijack observer slots or spoof vMix state.

---

## 7. Monorepo Directory Structure (`Pr1vat8/IGLOOcentralHUB`)

Designed as a **NodeCG Bundle + Standalone Companion Packages** workspace:

```text
IGLOOcentralHUB/
├── package.json                  # Workspace root (NodeCG bundle + companion scripts)
├── tsconfig.json                 # Shared TypeScript configuration
├── schemas/                      # NodeCG Replicant JSON Schemas (auto-loaded by NodeCG)
│   ├── matchState.json           # Core match metadata, teams, series score
│   ├── controlState.json         # Overlay visibility, lower thirds, trigger IDs
│   └── activeGameState.json      # Polymorphic game profile state
├── src/
│   ├── shared/                   # Shared TypeScript types, SRT-WebRTC helpers, Game Profile Registry
│   │   ├── types.ts
│   │   ├── webrtc-tuning.ts      # setParameters(), playoutDelayHint, codec preference helpers
│   │   └── profiles/             # Modular game schemas (valorant, codm, mlbb, wildrift)
│   ├── extension/                # NodeCG Server-Side Extensions ("The Brain" on VPS)
│   │   ├── index.ts              # Extension entrypoint: Replicants + WS Server attachment
│   │   ├── signaling-server.ts   # P2P WebRTC room/slot signaling & ICE relay
│   │   ├── vmix-sync-endpoint.ts # Socket/WS endpoint for the local vMix GT Sync Bridge
│   │   └── obs-bridge.ts         # Optional server-side obs-websocket-js v5 proxy/helper
│   ├── dashboard/                # NodeCG Operator Dashboard & Observer Sender Panels
│   │   ├── operator-hub.html     # Unified P2P Mesh Grid + OBS Controls + GT Graphics Editor
│   │   └── observer-sender.html  # Observer 1080p60 Dual-Track WebRTC Capture Client
│   ├── graphics/                 # Client-Side HTML Overlays & OBS Receiver Views
│   │   ├── obs-receiver.html     # Clean OBS Browser Source receiver (?slot=obs-1&bufferMs=350)
│   │   └── master-overlay.html   # GSAP/WAAPI animated scoreboard, lower-thirds & game HUD
│   └── vmix-bridge/              # Standalone Local Production PC vMix GT Two-Way Sync CLI
│       ├── index.ts              # Polls local vMix HTTP XML (8088) + pushes via TCP (8099)
│       └── mapping.config.json   # Declarative mapping between Replicant paths & vMix GT fields
```
