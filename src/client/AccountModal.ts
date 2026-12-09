import { PlayerStatsTree, UserMeResponse } from "@openfront/shared/ApiSchemas";
import {
  type Cosmetics,
  effectiveCardBackground,
  ownsPlayerCard,
} from "@openfront/shared/CosmeticSchemas";
import { html, nothing, TemplateResult } from "lit";
import { customElement, state } from "lit/decorators.js";
import "./components/card/PlayerCard";
import { ClientEnv } from "src/client/ClientEnv";
import {
  hasLinkedIdentity,
  responseHasLinkedIdentity,
} from "./AccountIdentity";
import { fetchFfaRankPosition, fetchPlayerById, getUserMe } from "./Api";
import type { PlayerGameHistoryCache } from "./components/baseComponents/stats/PlayerGameHistoryView";
import { BaseModal } from "./components/BaseModal";
import "./components/LocalAccountForm";
import { EDIT_CARD_HASH } from "./components/card/CardLinks";
import { buildPlayerCardView } from "./components/card/PlayerCardModel";
import "./components/baseComponents/stats/PlayerGameHistoryView";
import { ffaSummaryFromMe } from "./components/ffaRating/FfaRatingSummary";
import "./components/baseComponents/stats/PlayerStatsTable";
import "./components/baseComponents/stats/PlayerStatsTree";
import "./components/CopyButton";
import type { RewardsChangedDetail } from "./components/RewardsPanel";
import "./components/CurrencyDisplay";
import "./components/Difficulties";
import "./components/ProfileCard";
import "./components/RewardsPanel";
import { modalHeader } from "./components/ui/ModalHeader";
import { fetchCosmetics } from "./Cosmetics";
import "./GameStatsModal";
import "./PlayerProfileModal";
import { playerProfileUrl } from "./utilities/PlayerProfileUrl";
import { currentPagePath, translateText } from "./Utils";

// Every opening of the account, numbered: keys the once-per-opening
// flourishes.
let accountOpenings = 0;

@customElement("account-modal")
export class AccountModal extends BaseModal {
  protected routerName = "account";

  @state() private isLoadingUser: boolean = false;
  // Counts openings so a stale account read cannot replace a newer one.
  private openCount = 0;
  // The tab a link or caller asked for. BaseModal picks it when the tab is
  // listed at open, but the tabs wait for the account: a modal loaded after
  // the page's /users/@me broadcast doesn't know the player yet, and an
  // opening lists none while it reads /users/@me. Picked once that lands.
  private requestedTab: string | null = null;
  // Global FFA position, read from the rank-position call (not /users/@me).
  @state() private ffaGlobalPosition: number | null = null;

  // State, so the page re-renders when a fresh profile arrives (a card
  // saved in the Inventory, say).
  @state() private userMeResponse: UserMeResponse | null = null;
  private statsTree: PlayerStatsTree | null = null;
  // The card's clan tag, from the player's own profile (displayClanTag).
  private displayClanTag: string | null = null;
  // Preserves the Games tab's accumulated list + cursor across tab switches.
  private gameHistoryCache: PlayerGameHistoryCache | null = null;
  private gamesScrollTop = 0;
  private restoreGamesScrollAfterOpen = false;

  constructor() {
    super();

    document.addEventListener("userMeResponse", (event: Event) => {
      const customEvent = event as CustomEvent;
      if (customEvent.detail) {
        const previousPublicId = this.userMeResponse?.player?.publicId;
        this.userMeResponse = customEvent.detail as UserMeResponse;
        // Reset whenever the player identity changes (login, or switching to a
        // different account) so stats/history from the previous player don't
        // linger.
        if (this.userMeResponse?.player?.publicId !== previousPublicId) {
          this.resetPlayerData();
          this.requestUpdate();
        }
      } else {
        this.userMeResponse = null;
        this.resetPlayerData();
        this.requestUpdate();
      }
    });
  }

  private hasAnyStats(): boolean {
    if (!this.statsTree) return false;
    // Check if statsTree has any data
    return (
      Object.keys(this.statsTree).length > 0 &&
      Object.values(this.statsTree).some(
        (gameTypeStats) =>
          gameTypeStats && Object.keys(gameTypeStats).length > 0,
      )
    );
  }

  protected renderHeaderSlot() {
    const isLoggedIn = !!this.userMeResponse?.user;
    const publicId = this.userMeResponse?.player?.publicId ?? "";
    return modalHeader({
      title: translateText("account_modal.title"),
      onBack: () => this.close(),
      ariaLabel: translateText("common.back"),
      rightContent:
        isLoggedIn && !this.isLoadingUser && publicId
          ? html`
              <copy-button
                class="shrink-0"
                .copyText=${playerProfileUrl(publicId)}
                .displayText=${translateText("player_profile.share")}
                .showVisibilityToggle=${false}
              ></copy-button>
            `
          : undefined,
    });
  }

  private isLinkedAccount(): boolean {
    return hasLinkedIdentity(this.userMeResponse?.user);
  }

  protected modalConfig() {
    if (this.isLoadingUser || !this.isLinkedAccount()) {
      return {};
    }
    return {
      tabs: [
        { key: "account", label: translateText("account_modal.tab_account") },
        { key: "stats", label: translateText("account_modal.tab_stats") },
        { key: "games", label: translateText("account_modal.tab_games") },
      ],
    };
  }

  protected renderBody(tab: string) {
    if (this.isLoadingUser) {
      return this.renderLoadingSpinner(
        translateText("account_modal.fetching_account"),
      );
    }
    if (!this.isLinkedAccount()) {
      return html`<div class="custom-scrollbar mr-1">
        ${this.renderLoginOptions()}
      </div>`;
    }
    return html`
      <div class="custom-scrollbar mr-1">
        <div class="p-6">${this.renderTab(tab)}</div>
      </div>
    `;
  }

  private renderTab(tab: string): TemplateResult {
    switch (tab) {
      case "stats":
        return this.renderStatsTab();
      case "games":
        return this.renderGamesTab();
      default:
        return this.renderAccountTab();
    }
  }

  // The card is edited (or bought) on the Inventory's Player card tab.
  private editCard(): void {
    window.location.hash = EDIT_CARD_HASH;
  }

  private renderAccountTab(): TemplateResult {
    return html`
      <div class="flex flex-col gap-6">
        ${this.renderAccountHeader()}
        <div
          data-account-panels
          class="grid gap-6 md:grid-cols-2 md:items-start"
        >
          <div class="flex flex-col gap-6">
            <div class="bg-white/5 rounded-xl border border-white/10 p-6">
              <div class="flex flex-col items-center gap-4">
                <div
                  class="text-xs text-white/40 uppercase tracking-widest font-bold border-b border-white/5 pb-2 px-8"
                >
                  ${translateText("account_modal.connected_as")}
                </div>
                <div class="flex items-center gap-8 justify-center flex-wrap">
                  ${this.renderLoggedInAs()}
                </div>
              </div>
            </div>
            ${this.renderRewardsPanel()}
          </div>
        </div>
      </div>
    `;
  }

  // The catalogue the card header resolves the equipped items from: read
  // once, or once per opening until a read succeeds (the store's cache makes
  // it cheap).
  private cardCosmetics: Cosmetics | null = null;
  private cardCosmeticsRequested = false;
  private headerCosmetics(): Cosmetics | null {
    if (!this.cardCosmeticsRequested) {
      this.cardCosmeticsRequested = true;
      void fetchCosmetics()
        .then((c) => {
          this.cardCosmetics = c;
          this.requestUpdate();
        })
        .catch(() => {});
    }
    return this.cardCosmetics;
  }

  private renderAccountHeader(): TemplateResult | typeof nothing {
    const player = this.userMeResponse?.player;
    if (!player || !ownsPlayerCard(player.flares ?? [])) {
      return html`<div class="flex flex-col gap-1.5">
        ${this.renderProfileCard("compact")}
        <button
          type="button"
          data-account-get-card
          class="self-end text-xs font-bold text-sky-300 hover:underline"
          @click=${() => this.editCard()}
        >
          ${translateText("account_modal.get_card_background")}
        </button>
      </div>`;
    }
    const cosmetics = this.headerCosmetics();
    const saved = player.card ?? { trackers: [] };
    const card = {
      ...saved,
      background: effectiveCardBackground(
        saved.background,
        player.flares ?? [],
        (name) => cosmetics?.cardBackgrounds?.[name] !== undefined,
      ),
    };
    const view = buildPlayerCardView(
      {
        username: player.username ?? player.publicId ?? "",
        clanTag: this.displayClanTag,
        badge: null,
        card,
      },
      cosmetics,
    );
    return html`<div data-account-card-header class="flex flex-col gap-2">
      <button
        type="button"
        data-account-edit-card
        class="self-end text-xs font-bold text-sky-300 hover:underline"
        @click=${() => this.editCard()}
      >
        ${translateText("account_modal.edit_card")}
      </button>
      <player-card size="account" animated .view=${view}></player-card>
    </div>`;
  }

  // Re-entry to the desktop shell's account-linking gate shown at first
  // launch. Absent entirely on plain web (no window.openfrontDesktop there),
  // present whenever the desktop bridge exposes a callable showLinkGate —
  // see desktopLinkGate() in DesktopShell.ts for why the guard is scoped
  // that way. Needed because the desktop app's menu bar will eventually be
  // hidden and the game runs fullscreen borderless, so a dismissed or
  // since-linked player needs another way back to that gate.
  private renderStatsTab(): TemplateResult {
    return html`
      ${this.renderProfileCard("full")}
      ${
        this.hasAnyStats()
          ? html`<player-stats-tree-view
              .statsTree=${this.statsTree}
            ></player-stats-tree-view>`
          : this.renderEmptyState("📊", translateText("account_modal.no_stats"))
      }
    `;
  }

  private renderGamesTab(): TemplateResult {
    const publicId = this.userMeResponse?.player?.publicId ?? "";
    if (!publicId) {
      return this.renderEmptyState(
        "🎮",
        translateText("account_modal.no_games"),
      );
    }
    return html`
      <player-game-history-view
        .publicId=${publicId}
        .cachedState=${
          this.gameHistoryCache?.publicId === publicId
            ? this.gameHistoryCache
            : null
        }
        @history-updated=${(e: CustomEvent<PlayerGameHistoryCache>) => {
          this.gameHistoryCache = e.detail;
        }}
        @view-stats=${(e: CustomEvent<{ gameId: string }>) =>
          this.openGameStats(e.detail.gameId)}
        @view-game=${(e: CustomEvent<{ gameId: string }>) =>
          void this.viewGame(e.detail.gameId)}
      ></player-game-history-view>
    `;
  }

  private renderEmptyState(icon: string, message: string): TemplateResult {
    return html`
      <div
        class="bg-white/5 rounded-xl border border-white/10 p-12 flex flex-col items-center justify-center text-center"
      >
        <div class="text-4xl mb-3">${icon}</div>
        <p class="text-white/60 text-sm">${message}</p>
      </div>
    `;
  }

  private renderRewardsPanel(): TemplateResult | "" {
    const rewards = this.userMeResponse?.player?.rewards ?? [];
    if (rewards.length === 0) return "";
    return html`<rewards-panel
      .rewards=${rewards}
      .signedIn=${responseHasLinkedIdentity(this.userMeResponse ?? false)}
      @rewards-changed=${this.handleRewardsChanged}
    ></rewards-panel>`;
  }

  // Not rendered on the portal account branch (renderPortalAccount) — the
  // portal identity comes from the SDK, not the /users/@me `player`
  // record this panel reads its state from.
  // A claim moved unclaimed rewards into the balances; both were returned by
  // the claim endpoint, so update in place instead of re-fetching /users/@me.
  private handleRewardsChanged = (
    event: CustomEvent<RewardsChangedDetail>,
  ): void => {
    if (!this.userMeResponse) return;
    this.userMeResponse.player.rewards = event.detail.rewards;
    if (event.detail.currency) {
      this.userMeResponse.player.currency = event.detail.currency;
    }
    this.requestUpdate();
  };

  // The panel already re-fetched /users/@me itself (its mutating calls
  // invalidate the cache) after a successful set/switch/unsupport — patch the
  // fresh creator field into our own cached copy in place, same idiom as
  // handleRewardsChanged above, rather than reloading the page.
  // The local FFA summary appears above the statistics.
  private renderProfileCard(
    variant: "full" | "compact",
  ): TemplateResult | typeof nothing {
    const player = this.userMeResponse?.player;
    const meRating = ffaSummaryFromMe(player?.leaderboard?.ffa);
    const ffaRating =
      meRating?.kind === "rated"
        ? { ...meRating, globalPosition: this.ffaGlobalPosition }
        : meRating;
    return variant === "full" && ffaRating !== null
      ? html`<ffa-rating-summary
          class="mb-4 block"
          .rating=${ffaRating}
        ></ffa-rating-summary>`
      : nothing;
  }

  private renderLoggedInAs(): TemplateResult {
    const user = this.userMeResponse?.user;
    return html`<div class="text-white/70">
      <p>
        ${user?.profile?.displayName ?? this.userMeResponse?.player.username ?? ""}
      </p>
      ${
        ClientEnv.ssoEnabled()
          ? html`<p>${translateText("account_modal.sso_identity")}</p>`
          : user?.local === undefined
            ? nothing
            : html`<p>Local account: ${user.local.username}</p>`
      }
    </div>`;
  }

  private async viewGame(gameId: string): Promise<void> {
    this.close();
    const encodedGameId = encodeURIComponent(gameId);
    const newUrl = currentPagePath(ClientEnv.gamePath(gameId));

    history.pushState({ join: gameId }, "", newUrl);
    window.dispatchEvent(
      new CustomEvent("join-changed", { detail: { gameId: encodedGameId } }),
    );
  }

  private openGameStats(gameId: string): void {
    this.gamesScrollTop = this.modalEl?.getScrollTop() ?? 0;
    const statsModal = document.querySelector<
      HTMLElement & { openFromAccount(gameId: string): void }
    >("game-stats-modal");
    statsModal?.openFromAccount(gameId);
  }

  public returnToGames(): void {
    this.restoreGamesScrollAfterOpen = true;
    this.open({ tab: "games" });
  }

  private async restoreGamesScroll(): Promise<void> {
    await this.updateComplete;
    await this.modalEl?.updateComplete;
    const historyView = this.querySelector<
      HTMLElement & { updateComplete?: Promise<boolean> }
    >("player-game-history-view");
    await historyView?.updateComplete;
    this.modalEl?.setScrollTop(this.gamesScrollTop);
  }

  private finishLoadingUser(opening: number): void {
    if (opening !== this.openCount) return;
    this.isLoadingUser = false;
    this.requestUpdate();
    // Select the requested local tab after the account has loaded.
    const tab = this.requestedTab;
    this.requestedTab = null;
    if (tab !== null && this.isOpen()) this.setActiveTab(tab);
    if (this.restoreGamesScrollAfterOpen) {
      this.restoreGamesScrollAfterOpen = false;
      void this.restoreGamesScroll();
    }
  }

  private resetPlayerData(): void {
    this.statsTree = null;
    this.displayClanTag = null;
    this.gameHistoryCache = null;
    this.gamesScrollTop = 0;
    this.restoreGamesScrollAfterOpen = false;
  }

  private renderLoginOptions() {
    if (ClientEnv.ssoEnabled()) {
      return html`<p role="status" class="p-6 text-white/70">
        ${translateText("account_modal.sso_unavailable")}
      </p>`;
    }
    return html`<local-account-form></local-account-form>`;
  }

  protected onOpen(args?: Record<string, unknown>): void {
    // Number each opening to discard superseded account responses.
    const opening = (this.openCount = ++accountOpenings);
    // A catalogue read that failed (or is still missing) is tried again at
    // this opening; a good one stays cached.
    if (this.cardCosmetics === null) this.cardCosmeticsRequested = false;
    this.isLoadingUser = true;
    this.requestedTab = typeof args?.tab === "string" ? args.tab : null;

    void getUserMe()
      .then((userMe) => {
        if (userMe) {
          this.userMeResponse = userMe;
          if (this.userMeResponse?.player?.publicId) {
            void this.loadPlayerProfile(this.userMeResponse.player.publicId);
            void this.loadFfaGlobalPosition(this.userMeResponse);
          }
        }
        this.finishLoadingUser(opening);
      })
      .catch((err) => {
        console.warn("Failed to fetch user info in AccountModal.open():", err);
        this.finishLoadingUser(opening);
      });
    this.requestUpdate();
  }

  // Global position only comes from the rank-position endpoint, and only a
  // rated player has one.
  private async loadFfaGlobalPosition(userMe: UserMeResponse): Promise<void> {
    this.ffaGlobalPosition = null;
    if (ffaSummaryFromMe(userMe.player.leaderboard?.ffa)?.kind !== "rated") {
      return;
    }
    const result = await fetchFfaRankPosition();
    if (this.userMeResponse?.player?.publicId !== userMe.player.publicId) {
      return;
    }
    this.ffaGlobalPosition = result?.globalPosition ?? null;
  }

  protected onClose(): void {
    this.dispatchEvent(
      new CustomEvent("close", { bubbles: true, composed: true }),
    );
  }

  private async loadPlayerProfile(publicId: string): Promise<void> {
    try {
      const data = await fetchPlayerById(publicId);
      if (!data) {
        this.requestUpdate();
        return;
      }

      this.statsTree = data.stats;
      this.displayClanTag = data.displayClanTag ?? null;

      this.requestUpdate();
    } catch (err) {
      console.warn("Failed to load player data:", err);
      this.requestUpdate();
    }
  }
}
