/**
 * Shared TypeScript Contracts for IGLOOcentralHUB
 * Covers NodeCG Replicants, P2P WebRTC Signaling, Game Profiles, and vMix GT Two-Way Sync.
 */

export type GameProfileId = "valorant" | "codm" | "mlbb" | "wildrift";
export type StateUpdateSource = "system" | "dashboard" | "vmix-bridge" | "api";

// ============================================================================
// 1. Core Broadcast Replicant Types (matchState & controlState)
// ============================================================================

export interface PlayerInfo {
  id: string;
  ign: string;
  realName?: string;
  role: string;
  avatarUrl?: string;
  observerSlot?: string;
}

export interface TeamInfo {
  id: string;
  name: string;
  tag: string;
  logoUrl: string;
  score: number;
  primaryColor: string;
  secondaryColor: string;
  players: PlayerInfo[];
}

export interface CasterInfo {
  name: string;
  handle: string;
  title: string;
}

export interface CoreMatchState {
  matchId: string;
  eventTitle: string;
  stageName: string;
  bestOf: 1 | 3 | 5 | 7;
  currentGameNumber: number;
  activeGameProfile: GameProfileId;
  teamA: TeamInfo;
  teamB: TeamInfo;
  casters: CasterInfo[];
  revision: number;
  lastUpdatedBy: StateUpdateSource;
  updatedAt: number;
}

export interface LowerThirdState {
  visible: boolean;
  template: "caster-duo" | "player-spotlight" | "match-update" | "interview" | "custom";
  headline: string;
  subline: string;
  accentColor: string;
  autoHideSeconds: number;
}

export interface StingerTriggerState {
  triggerId: string;
  style: "replay" | "map-transition" | "tech-pause";
  label: string;
}

export interface GraphicsControlState {
  scoreboardVisible: boolean;
  tickerVisible: boolean;
  gameHudVisible: boolean;
  draftOverlayVisible: boolean;
  lowerThird: LowerThirdState;
  stinger: StingerTriggerState;
  revision: number;
  lastUpdatedBy: StateUpdateSource;
  updatedAt: number;
}

// ============================================================================
// 2. Modular Game Profile State Definitions
// ============================================================================

export interface ValorantProfileData {
  mapName: string;
  roundNumber: number;
  teamARounds: number;
  teamBRounds: number;
  attackingTeam: "teamA" | "teamB";
  spikeState: "carried" | "planted" | "defused" | "detonated";
  teamAEconomy: "eco" | "half-buy" | "full-buy" | "bonus";
  teamBEconomy: "eco" | "half-buy" | "full-buy" | "bonus";
  mapVeto: Array<{
    mapName: string;
    action: "ban" | "pick" | "decider";
    team?: "teamA" | "teamB";
    winner?: "teamA" | "teamB";
    scoreText?: string;
  }>;
  agentPicksTeamA: string[];
  agentPicksTeamB: string[];
}

export interface CodmProfileData {
  gameMode: "hardpoint" | "snd" | "control";
  mapName: string;
  teamAPoints: number;
  teamBPoints: number;
  hardpointHillStatus: "uncontested" | "contested" | "locked" | "teamA" | "teamB";
  hardpointTimerSeconds: number;
  controlTeamALives: number;
  controlTeamBLives: number;
  seriesModes: Array<{
    gameNumber: number;
    mode: "Hardpoint" | "Search & Destroy" | "Control";
    mapName: string;
    winner?: "teamA" | "teamB";
  }>;
}

export interface MlbbProfileData {
  gameTimeFormatted: string;
  teamAKills: number;
  teamBKills: number;
  teamAGoldK: number;
  teamBGoldK: number;
  teamATowers: number;
  teamBTowers: number;
  turtleStatus: "alive" | "respawning" | "inactive";
  turtleTimerSeconds: number;
  lordStatus: "alive" | "enhanced" | "evolved" | "respawning";
  lordTimerSeconds: number;
  draftPhase: "ban-1" | "pick-1" | "ban-2" | "pick-2" | "locked";
  bansTeamA: string[];
  bansTeamB: string[];
  picksTeamA: string[];
  picksTeamB: string[];
}

export interface WildRiftProfileData {
  gameTimeFormatted: string;
  teamAKills: number;
  teamBKills: number;
  teamAGoldK: number;
  teamBGoldK: number;
  drakesTeamA: string[];
  drakesTeamB: string[];
  baronStatus: "alive" | "buff-teamA" | "buff-teamB" | "respawning";
  baronTimerSeconds: number;
  elderStatus: "alive" | "buff-teamA" | "buff-teamB" | "respawning";
  elderTimerSeconds: number;
  bansTeamA: string[];
  bansTeamB: string[];
  picksTeamA: string[];
  picksTeamB: string[];
}

export type AnyGameProfileData =
  | ValorantProfileData
  | CodmProfileData
  | MlbbProfileData
  | WildRiftProfileData
  | Record<string, unknown>;

export interface ActiveGameProfileState<T = AnyGameProfileData> {
  profileId: GameProfileId;
  profileName: string;
  data: T;
  revision: number;
  lastUpdatedBy: StateUpdateSource;
  updatedAt: number;
}

// ============================================================================
// 3. P2P WebRTC Signaling & Dual-Track Telemetry Protocol
// ============================================================================

export type PeerRole = "observer" | "production-receiver" | "operator-grid";
export type ContentHintMode = "motion" | "detail";

export interface PeerDescriptor {
  peerId: string;
  roomId: string;
  role: PeerRole;
  slotId: string; // e.g., "obs-1", "obs-2", "operator-1"
  displayName: string;
  connectedAt: number;
  telemetry?: StreamTelemetrySnapshot;
}

export interface StreamTelemetrySnapshot {
  slotId: string;
  bitrateBps: number;
  fps: number;
  width: number;
  height: number;
  packetLossPct: number;
  rttMs: number;
  jitterBufferMs: number;
  codec: string;
  contentHint: ContentHintMode;
  updatedAt: number;
}

export type SignalingMessageType =
  | "join-room"
  | "peer-list"
  | "peer-joined"
  | "peer-left"
  | "sdp-offer"
  | "sdp-answer"
  | "ice-candidate"
  | "stream-telemetry"
  | "error";

export interface SignalingEnvelope<TPayload = Record<string, unknown>> {
  type: SignalingMessageType;
  roomId: string;
  senderId: string;
  targetId?: string;
  role: PeerRole;
  slotId?: string;
  displayName?: string;
  payload: TPayload;
  timestamp: number;
}

// ============================================================================
// 4. Two-Way vMix GT Sync Protocol
// ============================================================================

export interface VmixFieldMapping {
  /** Dot-path inside matchState, controlState, or activeGameState (e.g., "matchState.teamA.score") */
  replicantPath: string;
  /** vMix Input Name or GUID (e.g., "IGLOO_Scoreboard.gtzip") */
  vmixInput: string;
  /** vMix GT Title Field Name (e.g., "TeamAScore.Text" or "TeamALogo.Source") */
  vmixField: string;
  /** Field value type for automatic coercion between vMix XML strings and Replicant types */
  valueType: "string" | "number" | "boolean" | "image";
  /** Optional vMix visibility overlay index (1-4) if boolean controls OverlayInputXIn/Out */
  overlayChannel?: 1 | 2 | 3 | 4;
}

export interface VmixSyncMessage {
  type: "full-snapshot" | "replicant-update" | "vmix-field-patch" | "ping" | "pong";
  source: StateUpdateSource;
  revision: number;
  timestamp: number;
  snapshot?: {
    matchState: CoreMatchState;
    controlState: GraphicsControlState;
    activeGameState: ActiveGameProfileState;
  };
  patches?: Array<{
    replicantPath: string;
    value: string | number | boolean;
  }>;
}
