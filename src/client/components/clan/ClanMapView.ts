import { html, LitElement } from "lit";
import { customElement, property } from "lit/decorators.js";

export function clanMapOrigin(): string {
  return window.location.origin;
}

@customElement("clan-map-view")
export class ClanMapView extends LitElement {
  @property({ type: Boolean }) full = false;
  createRenderRoot() {
    return this;
  }
  render() {
    return html`<p>
      Clan territory maps are unavailable on this local server.
    </p>`;
  }
}
