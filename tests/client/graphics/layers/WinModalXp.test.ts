import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { getUserMe, invalidateUserMe, fetchProgressionConfig, isLoggedIn } =
  vi.hoisted(() => ({
    getUserMe: vi.fn(),
    invalidateUserMe: vi.fn(),
    fetchProgressionConfig: vi.fn(),
    isLoggedIn: vi.fn(),
  }));

vi.mock("../../../../src/client/Utils", () => ({
  translateText: (key: string, params?: Record<string, string | number>) =>
    params ? `${key}:${JSON.stringify(params)}` : key,
  getGamesPlayed: vi.fn(() => 10),
  isInIframe: vi.fn(() => false),
  homeHref: vi.fn(() => "/"),
  exitGame: vi.fn(() => {
    window.location.href = "/";
  }),
  renderDuration: (s: number) => `${s}s`,
  formatPercentage: (v: number) => `${v * 100}%`,
  TUTORIAL_VIDEO_URL: "https://example.com/tutorial",
}));

vi.mock("../../../../src/client/Api", () => ({ getUserMe, invalidateUserMe }));

vi.mock("../../../../src/client/Auth", () => ({
  getAuthHeader: vi.fn(async () => "Bearer test-token"),
  isLoggedIn,
  // The end screen's "Get the look" asks the session itself (userAuth)
  // when /users/@me fails; it follows the same mocked session.
  userAuth: vi.fn(async () =>
    (await isLoggedIn()) ? { jwt: "test-token", claims: {} } : false,
  ),
}));

vi.mock("../../../../src/client/ApiBase", () => ({
  getApiBase: () => "https://api.test",
}));

// Only the config lookup is replaced: the poll and the XP fetch run for real
// against the stubbed fetch below.
vi.mock("../../../../src/client/ProgressionApi", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../../src/client/ProgressionApi")
  >()),
  fetchProgressionConfig,
}));

vi.mock("../../../../src/client/Cosmetics", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../../src/client/Cosmetics")
  >()),
  fetchCosmetics: vi.fn(async () => null),
  resolveCosmetics: vi.fn(() => []),
}));

vi.mock("../../../../src/client/CrazyGamesSDK", () => ({
  crazyGamesSDK: {
    happytime: vi.fn(),
    requestAd: vi.fn(),
    gameplayStop: vi.fn(),
    isOnCrazyGames: vi.fn(() => false),
    getUserProfile: vi.fn(async () => null),
  },
}));

import { GameType } from "@openfront/engine-api/game/GameTypes";
import { GameUpdateType } from "@openfront/engine-api/game/GameUpdates";
import { EventBus } from "@openfront/shared/EventBus";
// The game fetches the XP section when it starts and the Legend ceremony
// ahead of its moment; here both are loaded up front, as they are by the
// time a game ends.
import "../../../../src/client/components/GameXpPanel";
import "../../../../src/client/components/LegendCeremony";
import "../../../../src/client/hud/layers/WinModal";
import type { WinModal } from "../../../../src/client/hud/layers/WinModal";
import type { GameView } from "../../../../src/client/view";

const GAME_ID = "gXPTEST01";

// Progression on: /users/@me carries progress, level 1 before any XP.
const signedIn = {
  user: { email: "player@example.com" },
  player: {
    publicId: "me",
    progress: {
      prestige: 0,
      level: 1,
      xpInLevel: 0,
      xpForNext: 150,
      lifetimeXp: 0,
      legend: false,
      canPrestige: false,
    },
  },
};
function makeGame(opts: {
  ended: boolean;
  alive?: boolean;
  replay?: boolean;
  gameType?: GameType;
  resumed?: boolean;
}) {
  const winUpdate = { winner: ["team", "Red"], allPlayersStats: {} };
  let delivered = false;
  return {
    gameID: () => GAME_ID,
    myPlayer: () => ({
      killedBy: () => null,
      isAlive: () => opts.alive ?? true,
      hasSpawned: () => true,
      numTilesOwned: () => 100,
      team: () => "Red",
      clientID: () => "me",
    }),
    inSpawnPhase: () => false,
    ticks: () => 6000,
    elapsedGameSeconds: () => 600,
    numLandTiles: () => 1000,
    numTilesWithFallout: () => 0,
    playerViews: () => [],
    updatesSinceLastTick: () => {
      if (!opts.ended || delivered) return {};
      delivered = true;
      return { [GameUpdateType.Win]: [winUpdate] };
    },
    playerByClientID: () => null,
    playerCardOf: () => ({}),
    config: () => ({
      gameConfig: () => ({
        rankedType: undefined,
        gameType: opts.gameType ?? GameType.Public,
      }),
      isReplay: () => opts.replay ?? false,
    }),
    resumedFromSave: () => opts.resumed ?? false,
  } as unknown as GameView;
}

describe("local end screen without XP", () => {
  let modal: WinModal;
  beforeEach(() => {
    localStorage.clear();
    getUserMe.mockResolvedValue(signedIn);
    isLoggedIn.mockResolvedValue(true);
    fetchProgressionConfig.mockClear();
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    modal?.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  it.each([
    { ended: false, alive: true },
    { ended: false, alive: false },
    { ended: true, alive: true },
  ])(
    "does not read or display XP at start, death or game end: %o",
    async (state) => {
      modal = document.createElement("win-modal") as WinModal;
      modal.game = makeGame(state);
      modal.eventBus = new EventBus();
      document.body.appendChild(modal);
      modal.init();
      modal.tick();
      await modal.updateComplete;
      await Promise.resolve();
      expect(modal.querySelector("game-xp-panel, legend-ceremony")).toBeNull();
      expect(fetchProgressionConfig).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
    },
  );
});
