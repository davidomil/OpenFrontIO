import { html, LitElement, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { authenticateLocalAccount } from "../Auth";
import { ClientEnv } from "../ClientEnv";

@customElement("local-account-form")
export class LocalAccountForm extends LitElement {
  @state() private action: "login" | "register" = "login";
  @state() private busy = false;
  @state() private error = "";

  createRenderRoot() {
    return this;
  }

  private async submit(event: SubmitEvent) {
    event.preventDefault();
    if (this.busy || ClientEnv.ssoEnabled()) return;
    const form = event.currentTarget as HTMLFormElement;
    if (!form.reportValidity()) return;
    const data = new FormData(form);
    this.busy = true;
    this.error = "";
    const result = await authenticateLocalAccount(
      this.action,
      String(data.get("username")).trim(),
      String(data.get("password")),
    );
    this.busy = false;
    if (result.ok === false) {
      this.error = result.error;
      return;
    }
    form.reset();
    this.dispatchEvent(
      new CustomEvent("local-account-signed-in", { bubbles: true }),
    );
  }

  render() {
    if (ClientEnv.ssoEnabled()) return nothing;
    return html`
      <form
        @submit=${this.submit}
        class="mx-auto max-w-md space-y-5 p-6"
        aria-label="Local account"
      >
        <h2 class="text-xl font-bold text-white">
          ${this.action === "login" ? "Sign in" : "Create a local account"}
        </h2>
        <p class="text-sm text-white/60">
          Your account, statistics, and replays stay on this server.
        </p>
        <label class="block text-white"
          >Username
          <input
            name="username"
            required
            minlength="3"
            maxlength="20"
            autocomplete="username"
            ?disabled=${this.busy}
            class="mt-2 block w-full rounded-lg border border-white/20 bg-white/5 px-3 py-2"
          />
        </label>
        <label class="block text-white"
          >Password
          <input
            name="password"
            type="password"
            required
            minlength="8"
            maxlength="128"
            autocomplete=${this.action === "register" ? "new-password" : "current-password"}
            ?disabled=${this.busy}
            class="mt-2 block w-full rounded-lg border border-white/20 bg-white/5 px-3 py-2"
          />
        </label>
        ${this.error ? html`<p role="alert" class="text-red-300">${this.error}</p>` : ""}
        <button
          type="submit"
          ?disabled=${this.busy}
          class="w-full rounded-lg bg-malibu-blue px-4 py-3 font-bold text-white disabled:opacity-50"
        >
          ${this.busy ? "Please wait…" : this.action === "login" ? "Sign in" : "Create account"}
        </button>
        <button
          type="button"
          ?disabled=${this.busy}
          class="w-full text-sm text-blue-300"
          @click=${() => {
            this.action = this.action === "login" ? "register" : "login";
            this.error = "";
          }}
        >
          ${this.action === "login" ? "Create a local account" : "I already have an account"}
        </button>
      </form>
    `;
  }
}
