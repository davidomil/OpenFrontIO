import { afterEach, expect, it, vi } from "vitest";
import { initNavigation } from "../../src/client/Navigation";

afterEach(() => {
  document.body.innerHTML = "";
  window.showPage = undefined;
});

it("does not open the removed clan-service page from an old navigation request", () => {
  const play = document.createElement("div");
  play.id = "page-play";
  const clan = document.createElement("div");
  clan.id = "page-clan";
  clan.className = "hidden page-content";
  const open = vi.fn();
  Object.assign(clan, { open });
  document.body.append(play, clan);
  initNavigation();
  window.showPage?.("page-clan");
  expect(open).not.toHaveBeenCalled();
  expect(clan.classList.contains("hidden")).toBe(true);
  expect(play.classList.contains("hidden")).toBe(false);
});
