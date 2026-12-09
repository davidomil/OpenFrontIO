import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ─── Mocks (mirrors tests/client/clan/ClanModalTestUtils.ts factories) ──────

vi.mock("../../src/client/Api", () => ({
  getUserMe: vi.fn(async () => false as const),
  invalidateUserMe: vi.fn(),
  fetchPlayerById: vi.fn(async () => null),
  setMarketingConsent: vi.fn(async () => true),
  getApiBase: vi.fn(() => ""),
}));

vi.mock("../../src/client/Auth", () => ({
  discordLogin: vi.fn(),
  googleLogin: vi.fn(),
  linkGoogle: vi.fn(async () => true),
  linkSteam: vi.fn(async () => true),
  steamLogin: vi.fn(),
  logOut: vi.fn(async () => true),
  reauthAfterPortalChange: vi.fn(async () => false),
  sendMagicLink: vi.fn(async () => true),
  getAuthHeader: vi.fn(async () => "Bearer test-token"),
}));

vi.mock("../../src/client/Utils", () => ({
  translateText: vi.fn((key: string) => key),
  showToast: vi.fn(),
  getDiscordAvatarUrl: vi.fn(() => null),
  copyToClipboard: vi.fn(),
  getMapName: vi.fn((m: string) => m),
  renderDuration: vi.fn(() => ""),
}));
vi.mock("@openfront/engine-lib/Format", () => ({
  renderNumber: vi.fn((n: number) => String(n)),
}));

vi.mock("../../src/client/CrazyGamesSDK", () => ({
  crazyGamesSDK: {
    isOnCrazyGames: vi.fn(() => false),
    getUserProfile: vi.fn(async () => null),
    showAuthPrompt: vi.fn(async () => null),
    isAvailable: false,
  },
}));

vi.mock("../../src/client/Cosmetics", () => ({
  fetchCosmetics: vi.fn(async () => null),
  translateCosmetic: vi.fn((v: unknown) => v),
}));

vi.stubGlobal("localStorage", {
  getItem: vi.fn(() => null),
  setItem: vi.fn(),
  removeItem: vi.fn(),
  clear: vi.fn(),
});

import { AccountModal } from "../../src/client/AccountModal";
import { ClientEnv } from "../../src/client/ClientEnv";
import { fetchCosmetics } from "../../src/client/Cosmetics";

function makeUserMe(
  overrides: Partial<UserMeResponse["user"]>,
): UserMeResponse {
  return {
    user: { ...overrides },
    steamLicence: false,
    steamLicenceSince: null,
    noticesSeen: [],
    pendingMessages: [],
    player: {
      publicId: "test-player",
      adfree: false,
      unlimitedRanked: false,
      canCreatePublicLobbies: false,
      achievements: { singleplayerMap: [], player: [] },
      friends: [],
      subscription: null,
      currency: { soft: 100, hard: 10 },
    },
  };
}

describe("AccountModal — rendering", () => {
  let modal: AccountModal;

  beforeEach(async () => {
    if (!customElements.get("account-modal")) {
      customElements.define("account-modal", AccountModal);
    }
    modal = document.createElement("account-modal") as AccountModal;
    modal.setAttribute("inline", "");
    document.body.appendChild(modal);
    await modal.updateComplete;
  });

  afterEach(() => {
    document.body.removeChild(modal);
    vi.clearAllMocks();
    vi.restoreAllMocks();
    delete (window as { openfrontDesktop?: unknown }).openfrontDesktop;
  });

  // Directly install a resolved userMeResponse and flip off the loading state,
  // bypassing onOpen()'s network calls — this mirrors ClanModalTestUtils'
  // setState() helper, but userMeResponse is a plain private field (not a Lit
  // @state), so we force a render manually afterward.
  async function setLoggedInUser(userMe: UserMeResponse): Promise<void> {
    (
      modal as unknown as { userMeResponse: UserMeResponse | null }
    ).userMeResponse = userMe;
    (modal as unknown as { isLoadingUser: boolean }).isLoadingUser = false;
    modal.requestUpdate();
    await modal.updateComplete;
  }

  // onOpen kicks off getUserMe(); let the microtasks settle before asserting on
  // the rendered output.
  async function flushOpen(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await modal.updateComplete;
  }

  describe("the player card header", () => {
    function withCard(owns: boolean): UserMeResponse {
      const me = makeUserMe({ email: "a@b.c" });
      me.player.username = "iamlewis";
      me.player.flares = owns ? ["playerCard:standard"] : [];
      me.player.progress = {
        level: 80,
        prestige: 2,
        legend: false,
        xp: 204,
        xpInLevel: 204,
        xpForNext: 690,
      } as unknown as UserMeResponse["player"]["progress"];
      me.player.card = owns ? { trackers: [] } : null;
      return me;
    }

    it("a failed catalogue read is retried at the next opening; a good one is kept", async () => {
      const fetchMock = vi.mocked(fetchCosmetics);
      fetchMock.mockClear();
      fetchMock.mockResolvedValueOnce(null);
      const openAsOwner = async () => {
        modal.open();
        await flushOpen();
        await setLoggedInUser(withCard(true));
        await flushOpen();
      };
      await openAsOwner();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      // Not on every render: offline, that would be a request loop.
      modal.requestUpdate();
      await flushOpen();
      expect(fetchMock).toHaveBeenCalledTimes(1);

      modal.close();
      fetchMock.mockResolvedValueOnce({} as never);
      await openAsOwner();
      expect(fetchMock).toHaveBeenCalledTimes(2);

      modal.close();
      await openAsOwner();
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("account tab header is the player card for owners", async () => {
      await setLoggedInUser(withCard(true));
      expect(
        modal.querySelector("[data-account-card-header] player-card"),
      ).toBeTruthy();
      expect(
        modal.querySelector(
          "[data-xp-bar], prestige-flow, profile-progression",
        ),
      ).toBeNull();
      // The header is one of the cards that animates.
      const card = modal.querySelector(
        "[data-account-card-header] player-card",
      ) as unknown as { animated: boolean };
      expect(card.animated).toBe(true);
      expect(modal.querySelector("[data-account-edit-card]")).toBeTruthy();
    });

    it("non-owners keep the local card-customization link without XP", async () => {
      await setLoggedInUser(withCard(false));
      expect(modal.querySelector("player-card")).toBeNull();
      expect(modal.querySelector("profile-card")).toBeNull();
      expect(
        modal.querySelector("[data-account-get-card]")!.textContent,
      ).toContain("account_modal.get_card_background");
    });

    it("a background alone is the card: the header is the card", async () => {
      const me = withCard(false);
      me.player.flares = ["cardBackground:bg_pacific"];
      await setLoggedInUser(me);
      expect(modal.querySelector("player-card")).toBeTruthy();
      expect(modal.querySelector("[data-account-get-card]")).toBeNull();
    });

    it("Edit card opens the Inventory's Player card tab", async () => {
      await setLoggedInUser(withCard(true));
      window.location.hash = "";
      (modal.querySelector("[data-account-edit-card]") as HTMLElement).click();
      expect(window.location.hash).toBe("#modal=inventory&tab=card");
    });

    it("Get the card opens the Inventory's Player card tab too", async () => {
      await setLoggedInUser(withCard(false));
      window.location.hash = "";
      (modal.querySelector("[data-account-get-card]") as HTMLElement).click();
      expect(window.location.hash).toBe("#modal=inventory&tab=card");
    });

    it("keeps creator sponsorship out of the local account", async () => {
      await setLoggedInUser(withCard(true));
      const panels = modal.querySelector("[data-account-panels]");
      expect(panels).toBeTruthy();
      expect(panels!.querySelector("creator-code-panel")).toBeNull();
    });
  });

  it("shows the local identity without social sign-in or linking", async () => {
    await setLoggedInUser(makeUserMe({ local: { username: "Local Player" } }));
    expect(modal.textContent).toContain("Local account: Local Player");
    expect(
      modal.querySelector(
        "discord-user-header, steam-user-header, creator-code-panel",
      ),
    ).toBeNull();
    expect(modal.textContent).not.toContain("account_modal.link_google");
    expect(modal.textContent).not.toContain("account_modal.link_steam");
  });

  it("offers username and password authentication while signed out", async () => {
    modal.open();
    await flushOpen();
    expect(modal.querySelector("local-account-form")).not.toBeNull();
    expect(modal.querySelector('input[type="email"]')).toBeNull();
    expect(modal.textContent).not.toContain("main.login_google");
    expect(modal.textContent).not.toContain("main.login_steam");
  });

  it("clears the account view when the local session ends", async () => {
    await setLoggedInUser(makeUserMe({ local: { username: "Local Player" } }));
    document.dispatchEvent(
      new CustomEvent("userMeResponse", { detail: false }),
    );
    await modal.updateComplete;
    expect(modal.querySelector("local-account-form")).not.toBeNull();
    expect(modal.textContent).not.toContain("Local account: Local Player");
  });
  it("offers only local account, statistics and game tabs without Friends requests", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await setLoggedInUser(makeUserMe({ local: { username: "Player" } }));
    const config = (
      modal as unknown as { modalConfig(): { tabs: { key: string }[] } }
    ).modalConfig();
    expect(config.tabs.map((tab) => tab.key)).toEqual([
      "account",
      "stats",
      "games",
    ]);
    expect(
      modal.querySelector("friends-list, profile-progression, prestige-flow"),
    ).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("shows the display name separately from the unchanged local login username", async () => {
    await setLoggedInUser(
      makeUserMe({
        profile: { displayName: "New display name" },
        local: { username: "original-login" },
      }),
    );
    expect(modal.textContent).toContain("New display name");
    expect(modal.textContent).toContain("Local account: original-login");
  });
  it("recognizes a profile session without offering a password account login", async () => {
    await setLoggedInUser(
      makeUserMe({ profile: { displayName: "Profile Player" } }),
    );
    expect(modal.textContent).toContain("Profile Player");
    expect(modal.textContent).not.toContain("Local account:");
    expect(modal.querySelector("local-account-form")).toBeNull();
  });

  it("identifies the SSO profile without a local password username", async () => {
    vi.spyOn(ClientEnv, "ssoEnabled").mockReturnValue(true);
    await setLoggedInUser(
      makeUserMe({ profile: { displayName: "SSO Player" } }),
    );
    expect(modal.textContent).toContain("SSO Player");
    expect(modal.textContent).toContain("account_modal.sso_identity");
    expect(modal.textContent).not.toContain("Local account:");
    expect(modal.querySelector("local-account-form")).toBeNull();
  });

  it("explains an unavailable SSO session without showing password login", async () => {
    vi.spyOn(ClientEnv, "ssoEnabled").mockReturnValue(true);
    modal.open();
    await flushOpen();
    expect(modal.querySelector("local-account-form, input")).toBeNull();
    expect(modal.textContent).toContain("account_modal.sso_unavailable");
  });
});
