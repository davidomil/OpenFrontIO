import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const authenticate = vi.hoisted(() => vi.fn());
vi.mock("../../src/client/Auth", () => ({
  authenticateLocalAccount: authenticate,
}));
import { ClientEnv } from "../../src/client/ClientEnv";
import { LocalAccountForm } from "../../src/client/components/LocalAccountForm";

describe("local account form", () => {
  let view: LocalAccountForm;
  let form: HTMLFormElement;

  beforeEach(async () => {
    authenticate.mockReset();
    view = new LocalAccountForm();
    document.body.appendChild(view);
    await view.updateComplete;
    form = view.querySelector("form")!;
    (form.elements.namedItem("username") as HTMLInputElement).value =
      "Local Player";
    (form.elements.namedItem("password") as HTMLInputElement).value =
      "local-password";
  });

  afterEach(() => {
    view.remove();
    vi.restoreAllMocks();
  });

  it("renders no password login or registration form in SSO mode", async () => {
    vi.spyOn(ClientEnv, "ssoEnabled").mockReturnValue(true);
    view.requestUpdate();
    await view.updateComplete;
    expect(view.querySelector("form, input, button")).toBeNull();
    expect(authenticate).not.toHaveBeenCalled();
  });

  it("signs in with a password and tells the page to load the account", async () => {
    authenticate.mockResolvedValue({ ok: true });
    const signedIn = vi.fn();
    document.addEventListener("local-account-signed-in", signedIn, {
      once: true,
    });
    form.requestSubmit();
    await vi.waitFor(() => expect(signedIn).toHaveBeenCalledOnce());
    expect(authenticate).toHaveBeenCalledWith(
      "login",
      "Local Player",
      "local-password",
    );
    expect(
      (form.elements.namedItem("password") as HTMLInputElement).value,
    ).toBe("");
  });

  it("creates an account through the same local form", async () => {
    authenticate.mockResolvedValue({ ok: true });
    view.querySelector<HTMLButtonElement>('button[type="button"]')!.click();
    await view.updateComplete;
    expect(
      view.querySelector<HTMLInputElement>('input[name="password"]')!
        .autocomplete,
    ).toBe("new-password");
    form.requestSubmit();
    await vi.waitFor(() =>
      expect(authenticate).toHaveBeenCalledWith(
        "register",
        "Local Player",
        "local-password",
      ),
    );
  });

  it("shows the server's refusal and leaves the form usable", async () => {
    authenticate.mockResolvedValue({
      ok: false,
      error: "Invalid username or password",
    });
    form.requestSubmit();
    await vi.waitFor(() =>
      expect(view.querySelector('[role="alert"]')?.textContent).toContain(
        "Invalid username or password",
      ),
    );
    expect(
      view.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled,
    ).toBe(false);
    expect(
      (form.elements.namedItem("password") as HTMLInputElement).value,
    ).toBe("local-password");
  });

  it("prevents duplicate submissions while the server is answering", async () => {
    let finish!: (value: { ok: false; error: string }) => void;
    authenticate.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    form.requestSubmit();
    form.requestSubmit();
    await view.updateComplete;
    expect(authenticate).toHaveBeenCalledOnce();
    expect(
      view.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled,
    ).toBe(true);
    finish({ ok: false, error: "Username is already taken" });
    await vi.waitFor(() =>
      expect(view.querySelector('[role="alert"]')).not.toBeNull(),
    );
  });

  it("requires credentials before contacting the server", () => {
    (form.elements.namedItem("username") as HTMLInputElement).value = "";
    form.requestSubmit();
    expect(authenticate).not.toHaveBeenCalled();
    expect(
      view.querySelectorAll('iframe, [href*="auth/login"], img'),
    ).toHaveLength(0);
  });
});
