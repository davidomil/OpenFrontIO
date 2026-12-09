import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const {
  getUserMe,
  fetchPublicPlayerProfile,
  fetchPublicPlayerProgress,
  fetchMyGameXp,
  pollGameXp,
  isLoggedIn,
  crazyGamesSDK,
} = vi.hoisted(() => ({
  getUserMe: vi.fn(),
  fetchPublicPlayerProfile: vi.fn(),
  fetchPublicPlayerProgress: vi.fn(),
  fetchMyGameXp: vi.fn(),
  pollGameXp: vi.fn(),
  isLoggedIn: vi.fn(async () => true),
  crazyGamesSDK: {
    isOnCrazyGames: vi.fn(() => false),
    getUserProfile: vi.fn(async (): Promise<unknown> => null),
  },
}));

vi.mock("../../src/client/Utils", () => ({
  translateText: (key: string, params?: Record<string, string | number>) =>
    params ? `${key}:${JSON.stringify(params)}` : key,
  copyToClipboard: vi.fn(),
  showToast: vi.fn(),
}));
// The card and badge components take translateText from Translate.ts.
vi.mock("../../src/client/Translate", () => ({
  translateText: (key: string, params?: Record<string, string | number>) =>
    params ? `${key}:${JSON.stringify(params)}` : key,
}));

vi.mock("../../src/client/Api", () => ({
  getUserMe,
  fetchPublicPlayerProfile,
}));

vi.mock("../../src/client/Auth", () => ({ isLoggedIn }));

vi.mock("../../src/client/CrazyGamesSDK", () => ({ crazyGamesSDK }));

vi.mock("../../src/client/ProgressionApi", () => ({
  fetchPublicPlayerProgress,
  fetchMyGameXp,
  pollGameXp,
}));

vi.mock(
  "../../src/client/components/baseComponents/stats/PlayerStatsTree",
  () => {
    class FakePlayerStatsTreeView extends HTMLElement {}
    if (!customElements.get("player-stats-tree-view")) {
      customElements.define("player-stats-tree-view", FakePlayerStatsTreeView);
    }
    return { PlayerStatsTreeView: FakePlayerStatsTreeView };
  },
);

// Stands in for the real view: renders what goes under the game summary, and
// the tests say when the game "loaded" (see gameLoaded).
vi.mock(
  "../../src/client/components/baseComponents/stats/GameInfoView",
  async () => {
    const { nothing, render } = await import("lit");
    class FakeGameInfoView extends HTMLElement {
      gameId: string | null = null;
      private extra: unknown = nothing;
      set afterSummary(value: unknown) {
        this.extra = value;
        render(value, this);
      }
      get afterSummary(): unknown {
        return this.extra;
      }
    }
    if (!customElements.get("game-info-view")) {
      customElements.define("game-info-view", FakeGameInfoView);
    }
    return { GameInfoView: FakeGameInfoView };
  },
);

import { GameStatsModal } from "../../src/client/GameStatsModal";
import { modalRouter } from "../../src/client/ModalRouter";
import { initNavigation } from "../../src/client/Navigation";
import { PlayerProfileModal } from "../../src/client/PlayerProfileModal";

type ModalShell = HTMLElement & { updateComplete: Promise<boolean> };

const me = {
  user: { email: "player@example.com" },
  player: {
    publicId: "me",
    progress: {
      prestige: 2,
      level: 64,
      xpInLevel: 10,
      xpForNext: 900,
      lifetimeXp: 123_456,
      legend: false,
      canPrestige: false,
    },
  },
};

let playPage: HTMLElement;

beforeAll(() => {
  playPage = document.createElement("div");
  playPage.id = "page-play";
  document.body.appendChild(playPage);
  initNavigation();
  modalRouter.register("profile", {
    tag: "player-profile-modal",
    pageId: "page-profile",
  });
  modalRouter.register("stats", {
    tag: "game-stats-modal",
    pageId: "page-stats",
  });
  if (!customElements.get("player-profile-modal")) {
    customElements.define("player-profile-modal", PlayerProfileModal);
  }
  if (!customElements.get("game-stats-modal")) {
    customElements.define("game-stats-modal", GameStatsModal);
  }
});

afterAll(() => {
  playPage.remove();
});

async function mountModal<T extends HTMLElement>(
  tag: string,
  id: string,
): Promise<T & ModalShell> {
  const modal = document.createElement(tag) as T & ModalShell;
  modal.id = id;
  modal.setAttribute("inline", "");
  modal.className = "hidden page-content";
  document.body.appendChild(modal);
  await modal.updateComplete;
  return modal;
}

async function settled(modal: ModalShell): Promise<void> {
  await modal.updateComplete;
  const shell = modal.querySelector("o-modal") as ModalShell | null;
  await shell?.updateComplete;
}

describe("local game statistics without XP", () => {
  let modal: GameStatsModal & ModalShell;
  beforeEach(async () => {
    vi.clearAllMocks();
    getUserMe.mockResolvedValue(me);
    modal = await mountModal<GameStatsModal>("game-stats-modal", "page-stats");
  });
  afterEach(() => {
    window.showPage?.("page-play");
    modal.remove();
    history.replaceState(null, "", "/");
  });
  it("opens game statistics without a separate XP request or card", async () => {
    modal.openFromAccount("g1");
    await settled(modal);
    expect(modal.querySelector("game-info-view")).not.toBeNull();
    expect(modal.querySelector("past-game-xp-card")).toBeNull();
    expect(fetchMyGameXp).not.toHaveBeenCalled();
    expect(pollGameXp).not.toHaveBeenCalled();
  });
});
