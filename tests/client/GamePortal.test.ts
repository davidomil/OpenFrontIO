import { afterEach, describe, expect, it, vi } from "vitest";
import { gamePortal } from "../../src/client/GamePortal";

const on = vi.hoisted(() => ({ poki: false, viverse: false, crazy: false }));

function fakeSdk(name: string) {
  return { getUserToken: vi.fn(async () => `${name}-token`) };
}

vi.mock("../../src/client/poki/PokiSDK", () => ({
  pokiSDK: { isOnPoki: () => on.poki, ...fakeSdk("poki") },
}));
vi.mock("../../src/client/ViverseSDK", () => ({
  viverseSDK: { isOnViverse: () => on.viverse, ...fakeSdk("viverse") },
}));
vi.mock("../../src/client/CrazyGamesSDK", () => ({
  crazyGamesSDK: { isOnCrazyGames: () => on.crazy, ...fakeSdk("crazygames") },
}));

describe("gamePortal", () => {
  afterEach(() => {
    on.poki = on.viverse = on.crazy = false;
  });

  it("is no portal on the open web", async () => {
    expect(gamePortal.name()).toBeNull();
    expect(gamePortal.isOnGamePortal()).toBe(false);
    expect(await gamePortal.getUserToken()).toBeNull();
  });

  // CrazyGames' detection claims any iframe it can't identify, so on
  // VIVERSE (or Poki) it answers true as well.
  it("ignores VIVERSE and CrazyGames provider detection", async () => {
    on.viverse = on.crazy = true;
    expect(gamePortal.name()).toBeNull();
    expect(await gamePortal.getUserToken()).toBeNull();
  });

  it("ignores all external portal detection", async () => {
    on.poki = on.viverse = on.crazy = true;
    expect(gamePortal.name()).toBeNull();
    expect(await gamePortal.getUserToken()).toBeNull();
  });

  it("keeps CrazyGames frames on the local account flow", async () => {
    on.crazy = true;
    expect(gamePortal.name()).toBeNull();
    expect(await gamePortal.getUserToken()).toBeNull();
  });
});
