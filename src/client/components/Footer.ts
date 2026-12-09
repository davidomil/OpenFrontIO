import { LitElement, html } from "lit";
import { customElement } from "lit/decorators.js";
import { currentGameVersion } from "../GameVersion";

@customElement("page-footer")
export class Footer extends LitElement {
  createRenderRoot() {
    return this;
  }

  render() {
    return html`<footer
      class="relative flex flex-wrap items-center justify-center gap-4 border-t border-white/10 bg-zinc-900/90 p-4 text-sm text-white/60"
    >
      <span>OpenFront Local · ${currentGameVersion()}</span>
      <span data-i18n="main.copyright"></span>
      <a href="/source.tar.gz" class="hover:text-white">Source</a>
      <a href="/licenses/LICENSE" class="hover:text-white">AGPL-3.0 license</a>
      <lang-selector></lang-selector>
    </footer>`;
  }
}
