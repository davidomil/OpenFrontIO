import { LitElement, nothing } from "lit";
import { customElement } from "lit/decorators.js";

// Local installations have no purchases or advertisement removal offers.
@customElement("purchase-nudge-modal")
export class PurchaseNudgeModal extends LitElement {
  render() {
    return nothing;
  }
}
