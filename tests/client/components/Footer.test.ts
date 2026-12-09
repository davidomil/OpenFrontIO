import { afterEach, expect, it } from "vitest";
import { Footer } from "../../../src/client/components/Footer";

afterEach(() => {
  document.body.innerHTML = "";
});

it("identifies the local fork and keeps source and license downloads on this server", async () => {
  const footer = new Footer();
  document.body.appendChild(footer);
  await footer.updateComplete;
  expect(footer.textContent).toContain("OpenFront Local");
  expect(footer.querySelector('a[href="/source.tar.gz"]')?.textContent).toBe(
    "Source",
  );
  expect(footer.querySelector('a[href="/licenses/LICENSE"]')).not.toBeNull();
  expect(footer.querySelector("[data-i18n='main.copyright']")).not.toBeNull();
  expect(
    [...footer.querySelectorAll("a")].every(
      (a) => a.origin === window.location.origin,
    ),
  ).toBe(true);
  expect(footer.querySelector("steam-wishlist-button, iframe")).toBeNull();
});
