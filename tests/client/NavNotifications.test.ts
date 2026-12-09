import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const { fetchFriendRequests, getCosmeticsHash, getGamesPlayed } = vi.hoisted(
  () => ({
    fetchFriendRequests: vi.fn(),
    getCosmeticsHash: vi.fn(async () => "hash-2"),
    getGamesPlayed: vi.fn(() => 0),
  }),
);
vi.mock("../../src/client/Cosmetics", () => ({ getCosmeticsHash }));
vi.mock("../../src/client/Utils", () => ({ getGamesPlayed }));
vi.mock("../../src/client/FriendsApi", () => ({ fetchFriendRequests }));
vi.mock("resources/version.txt?raw", () => ({ default: "v9.9.9" }));
import {
  NavNotificationsController,
  navNotifications,
} from "../../src/client/components/NavNotificationsController";
function host() {
  const requestUpdate = vi.fn();
  const controller = new NavNotificationsController({
    requestUpdate,
    addController: () => {},
    removeController: () => {},
    updateComplete: Promise.resolve(true),
  } as never);
  controller.hostConnected();
  return { controller, requestUpdate };
}
async function flush() {
  await Promise.resolve();
  await Promise.resolve();
}
describe("local nav notifications", () => {
  beforeEach(() => {
    navNotifications.reset();
    localStorage.clear();
    localStorage.setItem("newsSeenVersion", "v9.9.8");
    localStorage.setItem("storeSeenHash", "hash-1");
  });
  afterEach(() => {
    navNotifications.reset();
    vi.useRealTimers();
    vi.clearAllMocks();
  });
  it("shares release and catalog state between nav hosts", async () => {
    const bell = host(),
      navbar = host();
    await flush();
    expect(bell.controller.showBellDot()).toBe(true);
    expect(navbar.controller.showStoreDot()).toBe(false);
    bell.controller.markVersionSeen();
    expect(bell.controller.showBellDot()).toBe(false);
    expect(navbar.controller.showStoreDot()).toBe(true);
    expect(navbar.requestUpdate).toHaveBeenCalled();
    expect(getCosmeticsHash).toHaveBeenCalledTimes(1);
  });
  it("keeps help last in the notification priority", async () => {
    const { controller } = host();
    await flush();
    expect(controller.showHelpDot()).toBe(false);
    controller.markVersionSeen();
    expect(controller.showHelpDot()).toBe(false);
    controller.onStoreClick();
    expect(controller.showHelpDot()).toBe(true);
    controller.onHelpClick();
    expect(controller.showHelpDot()).toBe(false);
    expect(localStorage.getItem("helpSeen")).toBe("true");
  });
  it("never polls the unavailable Friends service after local login or lifecycle changes", async () => {
    vi.useFakeTimers();
    host();
    host();
    document.dispatchEvent(
      new CustomEvent("userMeResponse", {
        detail: {
          user: { local: { username: "Player" } },
          player: { publicId: "me" },
        },
      }),
    );
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new CustomEvent("game-starting"));
    document.dispatchEvent(new CustomEvent("menu-restored"));
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(fetchFriendRequests).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
