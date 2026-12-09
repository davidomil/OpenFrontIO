import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Layout tests do not depend on account cosmetics or a catalog request.
vi.mock("../../src/client/Cosmetics", async (original) => ({
  ...(await original<typeof import("../../src/client/Cosmetics")>()),
  getPlayerCosmetics: vi.fn(async () => ({})),
  getCosmeticsHash: vi.fn(async () => null),
}));

const { isOnCrazyGames } = vi.hoisted(() => ({
  isOnCrazyGames: vi.fn(() => false),
}));
vi.mock("../../src/client/CrazyGamesSDK", () => ({
  crazyGamesSDK: {
    isOnCrazyGames,
    getUsername: vi.fn(async () => null),
    getUserProfile: vi.fn(async () => null),
    showAuthPrompt: vi.fn(async () => null),
    addAuthListener: vi.fn(),
  },
}));
vi.mock("@openfront/shared/AssetUrls", () => ({
  assetUrl: (path: string) => path,
}));

// Rendering play-page mounts its children too (steam-wishlist, cosmetic
// background, …), and some reach for browser APIs jsdom doesn't ship.
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

import { navNotifications } from "../../src/client/components/NavNotificationsController";
import { PlayPage } from "../../src/client/components/PlayPage";

describe("play-page mobile top bar", () => {
  let el: PlayPage;

  async function mount() {
    if (!customElements.get("play-page")) {
      customElements.define("play-page", PlayPage);
    }
    el = document.createElement("play-page") as PlayPage;
    document.body.appendChild(el);
    await el.updateComplete;
    await Promise.all(
      [
        ...el.querySelectorAll<
          HTMLElement & { updateComplete: Promise<unknown> }
        >("nav-utility-icons, nav-account-menu, cosmetic-background"),
      ].map((child) => child.updateComplete),
    );
  }

  afterEach(() => {
    el?.remove();
    navNotifications.reset();
    vi.clearAllMocks();
    isOnCrazyGames.mockReturnValue(false);
  });

  const rightSlot = () =>
    Array.from(el.querySelector(".col-start-3")!.children).map((c) =>
      c.tagName.toLowerCase(),
    );

  describe("off CrazyGames", () => {
    beforeEach(mount);

    it("puts the bell/help icons beside the profile menu", () => {
      expect(rightSlot()).toEqual(["nav-utility-icons", "nav-account-menu"]);
    });
  });

  describe("on CrazyGames", () => {
    beforeEach(async () => {
      isOnCrazyGames.mockReturnValue(true);
      await mount();
    });

    it("renders the same controls — the menu covers their sign-in too", () => {
      // News and Help left the hamburger, so the icons have to be here for
      // CrazyGames players; the profile menu's own "Sign in" item hands off to
      // their SDK prompt, so no platform-specific button is needed.
      expect(rightSlot()).toEqual(["nav-utility-icons", "nav-account-menu"]);
    });
  });

  describe("top strip layout", () => {
    beforeEach(mount);

    it("keeps identity controls without external streams or promotions", () => {
      expect(el.querySelector("username-input")).not.toBeNull();
      expect(el.querySelector("game-mode-selector")).not.toBeNull();
      expect(
        el.querySelector("streaming-now, steam-wishlist, jj-banner, news-box"),
      ).toBeNull();
    });
  });
});
