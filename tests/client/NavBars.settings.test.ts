import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Layout tests do not depend on account cosmetics or a catalog request.
vi.mock("../../src/client/Cosmetics", async (original) => ({
  ...(await original<typeof import("../../src/client/Cosmetics")>()),
  getPlayerCosmetics: vi.fn(async () => ({})),
  getCosmeticsHash: vi.fn(async () => null),
}));

import "../../src/client/components/DesktopNavBar";
import "../../src/client/components/NavUtilityIcons";
import "../../src/client/components/PlayPage";
import { navNotifications } from "../../src/client/components/NavNotificationsController";
import { initNavigation } from "../../src/client/Navigation";

// jsdom has no ResizeObserver, and the mobile top bar shares a subtree with
// <steam-wishlist>, which constructs one on first update.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

type Mountable = HTMLElement & { updateComplete: Promise<unknown> };

async function mount(tag: string): Promise<Mountable> {
  const el = document.createElement(tag) as Mountable;
  document.body.appendChild(el);
  await el.updateComplete;
  // Wait for the real child components before the fixture can be removed.
  await Promise.all(
    [
      ...el.querySelectorAll<Mountable>(
        "nav-utility-icons, nav-account-menu, cosmetic-background",
      ),
    ].map((child) => child.updateComplete),
  );
  return el;
}

afterEach(() => {
  document.body.replaceChildren();
  navNotifications.reset();
});

const settingsButton = (root: ParentNode) =>
  root.querySelector<HTMLElement>('.nav-menu-item[data-page="page-settings"]');

// Settings is reachable from the nav again (OPE-173): it used to be found only
// in the account dropdown, which renders as "Sign in" when logged out. It is a
// cogwheel icon button in the utility cluster, paired with the help "?".
describe("nav-utility-icons settings cogwheel", () => {
  let icons: Mountable;

  beforeEach(async () => {
    document.body.innerHTML = "";
    window.currentPageId = "page-play";
    icons = await mount("nav-utility-icons");
  });

  it("renders a settings button the delegated router can route", () => {
    const button = settingsButton(icons);
    expect(button).not.toBeNull();
    // Navigation.ts routes every .nav-menu-item[data-page] click through
    // showPage(), and index.html carries <user-setting id="page-settings"
    // inline>, whose first tab is Gameplay. No routing code is needed.
    expect(button!.tagName).toBe("BUTTON");
    expect(button!.querySelector("svg")).not.toBeNull();
  });

  it("labels the button for screen readers and on hover", () => {
    const button = settingsButton(icons)!;
    expect(button.getAttribute("data-i18n-aria-label")).toBe("main.settings");
    expect(button.getAttribute("data-i18n-title")).toBe("main.settings");
    // The cogwheel itself must not be announced separately.
    expect(button.querySelector("svg")!.getAttribute("aria-hidden")).toBe(
      "true",
    );
  });

  it("matches the help icon's box and hover treatment", () => {
    // The two have to read as a pair, so they share buttonClass().
    const help = icons.querySelector<HTMLElement>(
      '.nav-menu-item[data-page="page-help"]',
    )!;
    const settings = settingsButton(icons)!;
    const shared = (el: HTMLElement) =>
      el.className
        .split(/\s+/)
        .filter((c) => c !== "active" && c !== "")
        .sort();
    expect(shared(settings)).toEqual(shared(help));
  });

  it("sits last in the cluster, immediately left of the profile control", () => {
    const buttons = Array.from(
      icons.querySelectorAll<HTMLElement>(".nav-menu-item[data-page]"),
    ).map((b) => b.dataset.page);
    // The bell owns a notification menu now, so only help/settings are direct
    // page links.
    expect(buttons).toEqual(["page-help", "page-settings"]);
  });

  it("marks the button active once the settings page is shown", async () => {
    expect(settingsButton(icons)!.classList.contains("active")).toBe(false);

    // Drive the real caller: initNavigation installs the showPage that sets
    // currentPageId and dispatches the event this component listens for.
    initNavigation();
    window.showPage!("page-settings");
    await icons.updateComplete;

    expect(settingsButton(icons)!.classList.contains("active")).toBe(true);
  });
});

describe("the nav bars that host the cluster", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    window.currentPageId = "page-play";
  });

  it("puts the cogwheel in the desktop bar, immediately left of the avatar", async () => {
    const bar = await mount("desktop-nav-bar");
    expect(settingsButton(bar)).not.toBeNull();

    const cluster = bar.querySelector("nav-utility-icons")!;
    expect(cluster.nextElementSibling?.tagName.toLowerCase()).toBe(
      "nav-account-menu",
    );
  });

  it("puts the cogwheel in the mobile top bar too", async () => {
    const page = await mount("play-page");
    const cluster = page.querySelector("nav-utility-icons")!;
    expect(cluster.getAttribute("size")).toBe("mobile");
    expect(settingsButton(cluster)).not.toBeNull();
    expect(cluster.nextElementSibling?.tagName.toLowerCase()).toBe(
      "nav-account-menu",
    );
  });
});
