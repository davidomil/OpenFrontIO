import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type ProfileClan = {
  tag: string;
  name: string;
  role: string;
  joinedAt: string;
  memberCount: number;
};

let profileClans: ProfileClan[] | undefined;
// fetchPublicPlayerProfile() returns false when the load fails.
let profileFails = false;

vi.mock("../../src/client/Api", () => ({
  fetchPublicPlayerProfile: vi.fn(async () =>
    profileFails
      ? false
      : {
          createdAt: "2026-01-01T00:00:00.000Z",
          username: "SomePlayer",
          stats: {},
          clans: profileClans,
        },
  ),
  fetchPublicPlayerGames: vi.fn(async () => ({
    results: [],
    nextCursor: null,
  })),
}));

// The visitor banner asks who is viewing; these tests don't sign anyone in.
vi.mock("../../src/client/ProgressionAccount", () => ({
  resolveXpAccount: vi.fn(async () => ({ kind: "unknown" })),
}));

vi.mock("src/client/ClientEnv", () => ({
  ClientEnv: {
    workerPath: vi.fn(() => "w0"),
    // The profile header's copy-link button builds its URL from this; the web
    // answer is the document itself (see deriveShareBase).
    shareOrigin: vi.fn(() => window.location.origin),
    shareBase: vi.fn(
      () => `${window.location.origin}${window.location.pathname}`,
    ),
  },
}));

vi.mock("../../src/client/Utils", () => ({
  getMapName: vi.fn((name: string) => name),
  renderDuration: vi.fn((seconds: number) => `${seconds}s`),
  translateText: vi.fn((key: string) => key),
}));

vi.mock(
  "../../src/client/components/baseComponents/stats/PlayerGameHistoryView",
  () => ({}),
);
vi.mock(
  "../../src/client/components/baseComponents/stats/PlayerStatsTree",
  () => ({}),
);

import { modalRouter } from "../../src/client/ModalRouter";
import { initNavigation } from "../../src/client/Navigation";
import { PlayerProfileModal } from "../../src/client/PlayerProfileModal";

type ModalShell = HTMLElement & { updateComplete: Promise<boolean> };

async function waitForModal(
  modal: PlayerProfileModal,
  assertion: () => void,
): Promise<void> {
  await vi.waitFor(async () => {
    await modal.updateComplete;
    const shell = modal.querySelector("o-modal") as ModalShell | null;
    await shell?.updateComplete;
    assertion();
  });
}

describe("Player profile Clans tab", () => {
  let modal: PlayerProfileModal;
  let clanModal: HTMLElement;
  let playPage: HTMLElement;
  let clanOpenCalls: number;
  let leaderboardModal: HTMLElement;

  beforeEach(async () => {
    vi.clearAllMocks();
    profileClans = undefined;
    profileFails = false;
    clanOpenCalls = 0;
    history.replaceState(null, "", "/");

    playPage = document.createElement("div");
    playPage.id = "page-play";
    document.body.appendChild(playPage);
    initNavigation();

    modalRouter.register("profile", {
      tag: "player-profile-modal",
      pageId: "page-profile",
    });
    if (!customElements.get("player-profile-modal")) {
      customElements.define("player-profile-modal", PlayerProfileModal);
    }

    // Stand-in for the real clan modal.
    clanModal = document.createElement("clan-modal");
    clanModal.id = "page-clan";
    (clanModal as HTMLElement & { openFromProfile: unknown }).openFromProfile =
      (tag: string, publicId: string, origin: string | null) => {
        clanOpenCalls++;
        // The real modal switches pages, closing this one.
        window.showPage?.("page-clan");
      };
    document.body.appendChild(clanModal);

    leaderboardModal = document.createElement("leaderboard-modal");
    (leaderboardModal as HTMLElement & { open: unknown }).open = () => {};
    document.body.appendChild(leaderboardModal);

    modal = document.createElement(
      "player-profile-modal",
    ) as PlayerProfileModal;
    modal.id = "page-profile";
    modal.setAttribute("inline", "");
    modal.className = "hidden page-content";
    document.body.appendChild(modal);
    await modal.updateComplete;
  });

  afterEach(() => {
    window.showPage?.("page-play");
    modal.remove();
    clanModal.remove();
    leaderboardModal.remove();
    playPage.remove();
    history.replaceState(null, "", "/");
  });

  it("keeps the local profile's statistics and games without an official clan-service tab", async () => {
    modal.open({ publicID: "nmTH13FD" });
    await waitForModal(modal, () => {
      const shell = modal.querySelector("o-modal") as ModalShell;
      expect(shell.shadowRoot?.textContent).toContain(
        "account_modal.tab_stats",
      );
      expect(shell.shadowRoot?.textContent).toContain(
        "account_modal.tab_games",
      );
      expect(shell.shadowRoot?.textContent).not.toContain(
        "account_modal.tab_clans",
      );
    });
    expect(modal.querySelector("clan-card, clan-map-view, iframe")).toBeNull();
    expect(clanOpenCalls).toBe(0);
  });
});
