import { afterEach, expect, it, vi } from "vitest";
import {
  ClanMapView,
  clanMapOrigin,
} from "../../../src/client/components/clan/ClanMapView";

afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

it("does not mount or authenticate against the upstream clan-map service", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const view = new ClanMapView();
  document.body.appendChild(view);
  await view.updateComplete;
  expect(clanMapOrigin()).toBe(window.location.origin);
  expect(view.querySelector("iframe")).toBeNull();
  expect(view.textContent).toContain("unavailable on this local server");
  expect(fetch).not.toHaveBeenCalled();
});
