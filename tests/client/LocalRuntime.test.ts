import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { gamePortal } from "../../src/client/GamePortal";
import {
  initTelemetry,
  reportEvent,
  reportGameError,
} from "../../src/client/Telemetry";

function source(path: string) {
  return readFileSync(path, "utf8");
}

describe("local runtime", () => {
  it("ships a page with only same-origin scripts and no remote loaders", () => {
    const html = source("index.html");
    expect(
      [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map(
        (match) => match[1],
      ),
    ).toEqual(["/src/client/BrowserBootstrap.ts"]);
    expect(html).not.toMatch(
      /__loadThirdPartyScript|AdShield|googletagmanager|cloudflareinsights|cdn\.intergient|crazygames-sdk|turnstile\/v0/,
    );
    expect(html).toContain("OpenFront Local");
  });

  it("does not load remote tutorials or streaming widgets", () => {
    expect(source("src/client/HelpModal.ts")).not.toMatch(
      /<iframe|<video|TUTORIAL_VIDEO_URL/,
    );
    expect(source("src/client/components/PlayPage.ts")).not.toMatch(
      /<streaming-now|<news-box|<steam-wishlist|<jj-banner/,
    );
    expect(source("src/client/Main.ts")).not.toMatch(
      /loadAdmiral|crowdControl\(\)\.resume|requestTurnstileToken|initTelemetry\(/,
    );
    expect(source("src/client/components/Footer.ts")).toContain(
      'href="/source.tar.gz"',
    );
  });

  it("does not send telemetry even if configuration contains a collector", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    expect(await initTelemetry()).toBeNull();
    reportEvent("game_end", { gameID: "local" });
    reportGameError("error", "message", "local", "player", "error");
    await Promise.resolve();
    expect(fetch).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("uses local identity rather than a portal SDK", async () => {
    expect(gamePortal.isOnGamePortal()).toBe(false);
    expect(gamePortal.name()).toBeNull();
    expect(await gamePortal.getUserToken()).toBeNull();
    expect(await gamePortal.getUserProfile()).toBeNull();
  });
});
