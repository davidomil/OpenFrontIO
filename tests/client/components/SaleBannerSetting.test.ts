import type { Promotion } from "@openfront/shared/CosmeticSchemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountSettingsPanel } from "../../../src/client/components/AccountSettingsPanel";
import {
  bannerSales,
  visibleBannerSales,
} from "../../../src/client/components/SaleBanner";
import { UserSettings } from "../../../src/client/UserSettings";

vi.mock("../../../src/client/Utils", () => ({
  translateText: vi.fn((key: string) => key),
}));

vi.mock("../../../src/client/Api", () => ({
  setMarketingConsent: vi.fn(async () => true),
  deleteAccount: vi.fn(async () => ({ ok: true })),
  getIdentityTokenAudiences: vi.fn(async () => []),
  setLevelVisibility: vi.fn(async (hidden: boolean) => ({ ok: true, hidden })),
  setSearchVisibility: vi.fn(async (hidden: boolean) => ({ ok: true, hidden })),
  getUserMe: vi.fn(async () => false),
}));

vi.mock("../../../src/client/InGameModal", () => ({
  showInGameAlert: vi.fn(async () => {}),
}));

vi.mock("../../../src/client/Auth", () => ({
  clearLocalSession: vi.fn(),
  linkGoogle: vi.fn(async () => true),
  sendMagicLink: vi.fn(async () => true),
}));

function sale(id: string, kind: "flash" | "sale"): Promotion {
  return {
    id,
    kind,
    name: id,
    percentOff: 20,
    endsAt: new Date(Date.now() + 3_600_000).toISOString(),
  } as Promotion;
}

const FLASH = sale("flash-1", "flash");
const STORE_WIDE = sale("sale-1", "sale");

// The Steam app's preload exposes `openfrontDesktop.steam`; the web, Android
// and portals don't (DesktopShell.isSteamShell).
function inSteamApp(on: boolean): void {
  (window as { openfrontDesktop?: unknown }).openfrontDesktop = on
    ? { steam: {} }
    : undefined;
}

beforeEach(() => {
  localStorage.clear();
  new UserSettings().removeCached("settings.hideSaleBanners");
  inSteamApp(false);
});

afterEach(() => {
  inSteamApp(false);
});

describe("bannerSales", () => {
  it("drops every sale, flash or not, in the Steam app with banners off", () => {
    expect(bannerSales([STORE_WIDE, FLASH], true, true)).toEqual([]);
  });

  it("keeps every sale in the Steam app while banners are on", () => {
    expect(bannerSales([STORE_WIDE, FLASH], true, false)).toEqual([
      STORE_WIDE,
      FLASH,
    ]);
  });

  it("ignores the setting outside the Steam app", () => {
    expect(bannerSales([STORE_WIDE, FLASH], false, true)).toEqual([
      STORE_WIDE,
      FLASH,
    ]);
  });
});

describe("visibleBannerSales", () => {
  it("hides the banners in the Steam app once they're turned off", () => {
    inSteamApp(true);
    expect(visibleBannerSales([STORE_WIDE, FLASH])).toEqual([
      STORE_WIDE,
      FLASH,
    ]);
    new UserSettings().setHideSaleBanners(true);
    expect(visibleBannerSales([STORE_WIDE, FLASH])).toEqual([]);
  });

  it("shows them outside the Steam app even with the setting saved", () => {
    new UserSettings().setHideSaleBanners(true);
    expect(visibleBannerSales([STORE_WIDE, FLASH])).toEqual([
      STORE_WIDE,
      FLASH,
    ]);
  });
});

describe("AccountSettingsPanel local store controls", () => {
  it.each([false, true])(
    "omits cash-store preferences even when a Steam bridge is present (%s)",
    async (steam) => {
      inSteamApp(steam);
      const panel = new AccountSettingsPanel();
      panel.user = { local: { username: "Local Player" } };
      document.body.appendChild(panel);
      await panel.updateComplete;
      expect(panel.querySelector("[data-store-settings]")).toBeNull();
      expect(panel.textContent).not.toContain(
        "account_modal.sale_banners_title",
      );
      panel.remove();
    },
  );
});
