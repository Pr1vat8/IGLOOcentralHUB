import {
  ActiveGameProfileState,
  CodmProfileData,
  GameProfileId,
  MlbbProfileData,
  ValorantProfileData,
  WildRiftProfileData,
} from "../types";

export interface ProfileControlField {
  key: string;
  label: string;
  type: "number" | "text" | "select" | "csv-list";
  options?: string[];
  step?: number;
}

export interface GameProfileDefinition<TData = Record<string, unknown>> {
  id: GameProfileId;
  name: string;
  shortTag: string;
  accentColor: string;
  defaultContentHint: "motion" | "detail";
  defaultData: TData;
  dashboardFields: ProfileControlField[];
}

export const VALORANT_PROFILE: GameProfileDefinition<ValorantProfileData> = {
  id: "valorant",
  name: "VALORANT / VALORANT Mobile",
  shortTag: "VAL",
  accentColor: "#FF4655",
  defaultContentHint: "motion",
  defaultData: {
    mapName: "Ascent",
    roundNumber: 1,
    teamARounds: 0,
    teamBRounds: 0,
    attackingTeam: "teamA",
    spikeState: "carried",
    teamAEconomy: "full-buy",
    teamBEconomy: "full-buy",
    mapVeto: [
      { mapName: "Bind", action: "ban", team: "teamA" },
      { mapName: "Sunset", action: "ban", team: "teamB" },
      { mapName: "Ascent", action: "pick", team: "teamA" },
      { mapName: "Lotus", action: "pick", team: "teamB" },
      { mapName: "Haven", action: "decider" },
    ],
    agentPicksTeamA: ["Jett", "Omen", "Sova", "Killjoy", "KAY/O"],
    agentPicksTeamB: ["Raze", "Astra", "Fade", "Cypher", "Breach"],
  },
  dashboardFields: [
    {
      key: "mapName",
      label: "Current Map",
      type: "select",
      options: ["Ascent", "Bind", "Haven", "Split", "Lotus", "Sunset", "Abyss", "Icebox", "Pearl"],
    },
    { key: "roundNumber", label: "Round #", type: "number", step: 1 },
    { key: "teamARounds", label: "Team A Rounds", type: "number", step: 1 },
    { key: "teamBRounds", label: "Team B Rounds", type: "number", step: 1 },
    { key: "attackingTeam", label: "Attacking Side", type: "select", options: ["teamA", "teamB"] },
    {
      key: "spikeState",
      label: "Spike Status",
      type: "select",
      options: ["carried", "planted", "defused", "detonated"],
    },
    {
      key: "teamAEconomy",
      label: "Team A Economy",
      type: "select",
      options: ["eco", "half-buy", "full-buy", "bonus"],
    },
    {
      key: "teamBEconomy",
      label: "Team B Economy",
      type: "select",
      options: ["eco", "half-buy", "full-buy", "bonus"],
    },
    { key: "agentPicksTeamA", label: "Team A Agents (CSV)", type: "csv-list" },
    { key: "agentPicksTeamB", label: "Team B Agents (CSV)", type: "csv-list" },
  ],
};

export const CODM_PROFILE: GameProfileDefinition<CodmProfileData> = {
  id: "codm",
  name: "Call of Duty: Mobile",
  shortTag: "CODM",
  accentColor: "#FFCC00",
  defaultContentHint: "motion",
  defaultData: {
    gameMode: "hardpoint",
    mapName: "Summit",
    teamAPoints: 0,
    teamBPoints: 0,
    hardpointHillStatus: "uncontested",
    hardpointTimerSeconds: 60,
    controlTeamALives: 30,
    controlTeamBLives: 30,
    seriesModes: [
      { gameNumber: 1, mode: "Hardpoint", mapName: "Summit" },
      { gameNumber: 2, mode: "Search & Destroy", mapName: "Tunisia" },
      { gameNumber: 3, mode: "Control", mapName: "Raid" },
      { gameNumber: 4, mode: "Hardpoint", mapName: "Slums" },
      { gameNumber: 5, mode: "Search & Destroy", mapName: "Firing Range" },
    ],
  },
  dashboardFields: [
    { key: "gameMode", label: "Active Mode", type: "select", options: ["hardpoint", "snd", "control"] },
    {
      key: "mapName",
      label: "Map",
      type: "select",
      options: ["Summit", "Raid", "Standoff", "Slums", "Firing Range", "Tunisia", "Takeoff", "Hacienda"],
    },
    { key: "teamAPoints", label: "Team A Mode Score", type: "number", step: 1 },
    { key: "teamBPoints", label: "Team B Mode Score", type: "number", step: 1 },
    {
      key: "hardpointHillStatus",
      label: "Hardpoint State",
      type: "select",
      options: ["uncontested", "contested", "locked", "teamA", "teamB"],
    },
    { key: "hardpointTimerSeconds", label: "Hill Timer (s)", type: "number", step: 1 },
    { key: "controlTeamALives", label: "Control Lives (Team A)", type: "number", step: 1 },
    { key: "controlTeamBLives", label: "Control Lives (Team B)", type: "number", step: 1 },
  ],
};

export const MLBB_PROFILE: GameProfileDefinition<MlbbProfileData> = {
  id: "mlbb",
  name: "Mobile Legends: Bang Bang",
  shortTag: "MLBB",
  accentColor: "#D4AF37",
  defaultContentHint: "detail",
  defaultData: {
    gameTimeFormatted: "00:00",
    teamAKills: 0,
    teamBKills: 0,
    teamAGoldK: 1.5,
    teamBGoldK: 1.5,
    teamATowers: 0,
    teamBTowers: 0,
    turtleStatus: "alive",
    turtleTimerSeconds: 120,
    lordStatus: "respawning",
    lordTimerSeconds: 180,
    draftPhase: "locked",
    bansTeamA: ["Fanny", "Ling", "Nolan", "Zhuxin", "Mathilda"],
    bansTeamB: ["Hayabusa", "Chip", "Harith", "Tigreal", "Ruby"],
    picksTeamA: ["Suyou", "Valentina", "Arlott", "Claude", "Chou"],
    picksTeamB: ["Joy", "Yve", "Edith", "Moskov", "Minotaur"],
  },
  dashboardFields: [
    { key: "gameTimeFormatted", label: "Game Clock (MM:SS)", type: "text" },
    { key: "teamAKills", label: "Team A Kills", type: "number", step: 1 },
    { key: "teamBKills", label: "Team B Kills", type: "number", step: 1 },
    { key: "teamAGoldK", label: "Team A Gold (k)", type: "number", step: 0.1 },
    { key: "teamBGoldK", label: "Team B Gold (k)", type: "number", step: 0.1 },
    { key: "teamATowers", label: "Team A Turrets", type: "number", step: 1 },
    { key: "teamBTowers", label: "Team B Turrets", type: "number", step: 1 },
    {
      key: "turtleStatus",
      label: "Turtle Status",
      type: "select",
      options: ["alive", "respawning", "inactive"],
    },
    {
      key: "lordStatus",
      label: "Lord Status",
      type: "select",
      options: ["alive", "enhanced", "evolved", "respawning"],
    },
    {
      key: "draftPhase",
      label: "Draft Phase",
      type: "select",
      options: ["ban-1", "pick-1", "ban-2", "pick-2", "locked"],
    },
    { key: "bansTeamA", label: "Team A Bans (CSV)", type: "csv-list" },
    { key: "bansTeamB", label: "Team B Bans (CSV)", type: "csv-list" },
    { key: "picksTeamA", label: "Team A Picks (CSV)", type: "csv-list" },
    { key: "picksTeamB", label: "Team B Picks (CSV)", type: "csv-list" },
  ],
};

export const WILDRIFT_PROFILE: GameProfileDefinition<WildRiftProfileData> = {
  id: "wildrift",
  name: "League of Legends: Wild Rift",
  shortTag: "WR",
  accentColor: "#00B4D8",
  defaultContentHint: "detail",
  defaultData: {
    gameTimeFormatted: "00:00",
    teamAKills: 0,
    teamBKills: 0,
    teamAGoldK: 2.5,
    teamBGoldK: 2.5,
    drakesTeamA: [],
    drakesTeamB: [],
    baronStatus: "respawning",
    baronTimerSeconds: 210,
    elderStatus: "respawning",
    elderTimerSeconds: 300,
    bansTeamA: ["Lee Sin", "Yone", "Syndra", "Kalista", "Thresh"],
    bansTeamB: ["Viego", "Akali", "Orianna", "Xayah", "Rakan"],
    picksTeamA: ["Aatrox", "Xin Zhao", "Ahri", "Kai'Sa", "Nautilus"],
    picksTeamB: ["Camille", "Maokai", "Zoe", "Ezreal", "Leona"],
  },
  dashboardFields: [
    { key: "gameTimeFormatted", label: "Game Clock (MM:SS)", type: "text" },
    { key: "teamAKills", label: "Team A Kills", type: "number", step: 1 },
    { key: "teamBKills", label: "Team B Kills", type: "number", step: 1 },
    { key: "teamAGoldK", label: "Team A Gold (k)", type: "number", step: 0.1 },
    { key: "teamBGoldK", label: "Team B Gold (k)", type: "number", step: 0.1 },
    {
      key: "baronStatus",
      label: "Baron Nashor",
      type: "select",
      options: ["alive", "buff-teamA", "buff-teamB", "respawning"],
    },
    {
      key: "elderStatus",
      label: "Elder Dragon",
      type: "select",
      options: ["alive", "buff-teamA", "buff-teamB", "respawning"],
    },
    { key: "drakesTeamA", label: "Team A Drakes (CSV)", type: "csv-list" },
    { key: "drakesTeamB", label: "Team B Drakes (CSV)", type: "csv-list" },
    { key: "picksTeamA", label: "Team A Champions (CSV)", type: "csv-list" },
    { key: "picksTeamB", label: "Team B Champions (CSV)", type: "csv-list" },
  ],
};

export const GAME_PROFILE_REGISTRY: Record<GameProfileId, GameProfileDefinition<any>> = {
  valorant: VALORANT_PROFILE,
  codm: CODM_PROFILE,
  mlbb: MLBB_PROFILE,
  wildrift: WILDRIFT_PROFILE,
};

export function createDefaultGameProfileState(profileId: GameProfileId): ActiveGameProfileState {
  const def = GAME_PROFILE_REGISTRY[profileId] ?? VALORANT_PROFILE;
  return {
    profileId: def.id,
    profileName: def.name,
    data: structuredClone(def.defaultData),
    revision: 1,
    lastUpdatedBy: "system",
    updatedAt: Date.now(),
  };
}
