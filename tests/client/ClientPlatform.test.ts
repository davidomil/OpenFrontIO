import { afterEach, describe, expect, it, vi } from "vitest";
import { clientPlatform } from "../../src/client/ClientPlatform";

const { onCrazyGames, onPoki, onViverse } = vi.hoisted(() => ({
  onCrazyGames: { value: false },
  onPoki: { value: false },
  onViverse: { value: false },
}));
vi.mock("../../src/client/CrazyGamesSDK", () => ({
  crazyGamesSDK: { isOnCrazyGames: () => onCrazyGames.value },
}));
vi.mock("../../src/client/poki/PokiSDK", () => ({
  pokiSDK: { isOnPoki: () => onPoki.value },
}));
vi.mock("../../src/client/ViverseSDK", () => ({
  viverseSDK: { isOnViverse: () => onViverse.value },
}));

describe("clientPlatform", () => {
  afterEach(() => {
    onCrazyGames.value = false;
    onPoki.value = false;
    onViverse.value = false;
    delete (window as { openfrontDesktop?: unknown }).openfrontDesktop;
  });

  it("is web by default", () => {
    expect(clientPlatform()).toBe("web");
  });

  it("uses the local web platform inside a CrazyGames frame", () => {
    onCrazyGames.value = true;
    expect(clientPlatform()).toBe("web");
  });

  it("uses the local web platform inside a Poki frame", () => {
    onPoki.value = true;
    expect(clientPlatform()).toBe("web");
  });

  // CrazyGames' detection claims any iframe it can't identify (Safari
  // private), which includes Poki's.
  it("uses the local web platform when several portals claim a frame", () => {
    onPoki.value = true;
    onCrazyGames.value = true;
    expect(clientPlatform()).toBe("web");
  });

  it("uses the local web platform inside the VIVERSE wrapper", () => {
    onViverse.value = true;
    onCrazyGames.value = true;
    expect(clientPlatform()).toBe("web");
  });

  // The Steam preload exposes `steam` whether or not Steam itself is running.
  it("is steam inside the Steam shell, even when Steam is not running", () => {
    (window as { openfrontDesktop?: unknown }).openfrontDesktop = {
      steam: {},
    };
    onCrazyGames.value = true;
    expect(clientPlatform()).toBe("steam");
  });

  // The Android shell's bridge has no `steam` key.
  it("is not steam inside a shell without a Steam bridge", () => {
    (window as { openfrontDesktop?: unknown }).openfrontDesktop = {
      shell: { version: "1.0.0", api: 7, platform: "android" },
    };
    expect(clientPlatform()).toBe("web");
  });
});
