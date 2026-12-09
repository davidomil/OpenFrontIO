import { afterEach, expect, it, vi } from "vitest";
import "../../src/client/components/PurchaseNudgeModal";

afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});
it("never opens a purchase prompt or writes purchase state on local sign-in", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  localStorage.clear();
  localStorage.setItem("gamesPlayed", "51");
  const element = document.createElement(
    "purchase-nudge-modal",
  ) as HTMLElement & { updateComplete: Promise<unknown> };
  document.body.appendChild(element);
  for (const detail of [
    false,
    { user: { local: { username: "Player" } }, player: { adfree: false } },
  ]) {
    document.dispatchEvent(new CustomEvent("userMeResponse", { detail }));
    await element.updateComplete;
    expect(element.querySelector('[role="dialog"]')).toBeNull();
  }
  expect(localStorage.getItem("purchaseNudgeShown")).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});
