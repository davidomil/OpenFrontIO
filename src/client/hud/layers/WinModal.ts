import { GameUpdateType } from "@openfront/engine-api/game/GameUpdates";
import type {
  AllPlayersStats,
  ClientID,
  Winner,
} from "@openfront/engine-api/Schemas";
import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { assetUrl } from "@openfront/shared/AssetUrls";
import type { Cosmetics, Pattern } from "@openfront/shared/CosmeticSchemas";
import { EventBus } from "@openfront/shared/EventBus";
import { html, LitElement, nothing, PropertyValues, TemplateResult } from "lit";
import { customElement, state } from "lit/decorators.js";
import {
  exitGame,
  formatPercentage,
  getGamesPlayed,
  getTranslatedPlayerTeamLabel,
  isInIframe,
  renderDuration,
  translateText,
} from "../../../client/Utils";
import { getUserMe } from "../../Api";
import { knownSignedOut, sessionUncertain, userAuth } from "../../Auth";
import "../../components/CosmeticCard";
import {
  CARD_ITEM_GROUP,
  type CardItem,
} from "../../components/card/CardItems";
import { EDIT_CARD_HREF } from "../../components/card/CardLinks";
import {
  buildPlayerCardView,
  type PlayerCardView,
} from "../../components/card/PlayerCardModel";
import {
  endScreenLookRows,
  type LookRow,
  type SavedLook,
  onSavedLooksChanged,
  savedLooks,
} from "../../components/card/SavedLooks";
import "../../components/OfIcon";
import "./EndCardSection";
import { cosmeticSelectionLabel } from "../../components/CosmeticPresentation";
import {
  ffaRatingGameOf,
  type FfaRatingGame,
  viewerHasFfaRating,
} from "../../components/ffaRating/FfaRatingEligibility";
import type { OfIconName } from "../../components/OfIcon";
import { Controller } from "../../Controller";
import {
  currentPrice,
  fetchCosmetics,
  getCachedCosmetics,
  purchaseCosmetic,
  resolveCosmetics,
  type ResolvedCosmetic,
} from "../../Cosmetics";
import { isDesktopShell } from "../../DesktopShell";
import { COSMETICS_CHANGED } from "../../Experiments";
import { gamePortal } from "../../GamePortal";
import "../../components/ProfileShare";
import "../../components/PurchaseButton";
import "../../components/SteamWishlist";
import { lobbyPublicGameType } from "../../LobbyPublicGameType";
import { lobbyLevelBadge } from "../../LobbyRosterLevels";
import type { MatchmakingMode } from "../../Matchmaking";
import { fetchNemesisCount, nemesisLine } from "../../NemesisApi";
import { resolveXpAccount } from "../../ProgressionAccount";
import { promotionsHidden } from "../../Promotions";
import { requeueModeForRankedType } from "../../RequeueUrl";
import { PlaySoundEffectEvent } from "../../sound/Sounds";
import { StoreTracker } from "../../StoreTracking";
import { SendWinnerEvent } from "../../Transport";
import { UserSettings } from "../../UserSettings";
import { shareGame } from "../../utilities/ShareGame";
import { GameView } from "../../view";
import { endScreenStats, type EndScreenStats } from "../EndScreenStats";
import { HUD_BUTTON_MAIN, HUD_BUTTON_QUIET } from "../HudModal";
import type { EndCardClan, EndCardMode } from "./EndCardSection";
import {
  eliminatedByCard,
  type EndCardGame,
  type EndScreenCard,
  winnerCard,
} from "./EndScreenCard";
import {
  type LoadoutItem,
  loadoutItems,
  type PromoChoice,
  promoChoice,
} from "./LoadoutRow";

// What the end-of-game provisional figure is worked out from: the result and
// the stats this client votes to the server, which the archived record holds.
interface GameEndUpdate {
  winner: Winner;
  allPlayersStats: AllPlayersStats;
  // The tick the Win update came on: the figure counts time played up to it,
  // not up to the later moment the worker's snapshot is taken.
  tick: number;
}

// The rating panel is only worth its bytes after a rated FFA game: fetched
// when the win screen finds the viewer has a rating to show.
function loadFfaRatingPanel(): Promise<unknown> {
  return import("../../components/ffaRating/FfaRatingPanel");
}

// The glyphs proprietary/fonts/OpenFront.ttf has. A title with any other
// character falls back to the UI font as a whole, never letter by letter.
const DISPLAY_FONT_GLYPHS = /^[ !"$%&'()+,\-.0-9=?@A-Z[\]a-z]*$/;

// The font has no accented letters, so "gagné" is drawn as "gagne"; the
// no-break spaces French puts before "!" and "?" become plain ones.
function foldForDisplayFont(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[\u00A0\u202F]/g, " ");
}

// In OpenFront.ttf "!" and "?" are as tall as the capitals but sit lower, by
// 80 and 33 units of 1000, so each is raised by that much to line up. A
// translate, not `top`: layout rounds `top` to whole pixels, the text is not.
const RAISED_GLYPHS: Record<string, string> = {
  "!": "inline-block -translate-y-[0.08em]",
  "?": "inline-block -translate-y-[0.033em]",
};

function raisePunctuation(text: string): (string | TemplateResult)[] {
  return text
    .split(/([!?])/)
    .map((part) =>
      part in RAISED_GLYPHS
        ? html`<span class=${RAISED_GLYPHS[part]}>${part}</span>`
        : part,
    );
}

/** The patterns a post-game offer can show. */
function purchasablePatterns(
  cosmetics: Cosmetics | null,
  me: Awaited<ReturnType<typeof getUserMe>>,
): ResolvedCosmetic[] {
  return resolveCosmetics(cosmetics, me, null).filter(
    (r) => r.type === "pattern" && r.relationship === "purchasable",
  );
}

/** One offered pattern and colour, across catalogs. */
function offerKey(resolved: ResolvedCosmetic): string {
  return `${resolved.cosmetic?.name ?? ""}:${resolved.colorPalette?.name ?? ""}`;
}

@customElement("win-modal")
export class WinModal extends LitElement implements Controller {
  public game: GameView;
  public eventBus: EventBus;

  private hasShownDeathModal = false;

  @state()
  isVisible = false;

  @state()
  private isWin = false;

  // The card at the top: the player who eliminated you, or the winner (a
  // player, or a Clan Wars clan). "none" shows today's screen.
  @state()
  private endCardMode: EndCardMode = "none";
  @state()
  private endCardView: PlayerCardView | null = null;
  @state()
  private endCardClan: EndCardClan | null = null;
  // "Your nemesis · N times this week", on the eliminated-by card.
  @state()
  private nemesis: { count: number } | null = null;
  // Whether the viewer owns the card: "Edit my card" under a winner card.
  @state()
  private canEditCard = false;
  // "Get {name}'s look": what the killer's card offers this viewer.
  @state()
  private loadout: LoadoutItem[] = [];
  // While the killer's row is still loading, saved looks wait, so the
  // killer's saved look never shows on its own and then jumps.
  @state()
  private loadoutPending = false;
  // What the viewer owns, read when the screen shows: saved looks are
  // filtered against it, not what they owned when saving. Null until read.
  @state()
  private viewerFlares: readonly string[] | null = null;
  // Whether the viewer is signed in ("Sign in to buy" otherwise), following
  // the /users/@me broadcast.
  @state()
  private signedIn = false;
  // Items bought from the block this screen, each with the account that
  // bought it: for that account they stay in their row, read Owned ✓ there,
  // and aren't filtered out as owned, even after a failed refresh. Another
  // account never sees them as its own.
  @state()
  private boughtHereBy: ReadonlyMap<string, string | null> = new Map();
  // The account the viewer's profile was last read for; kept across a
  // failed read, null once signed out.
  @state()
  private viewerAccount: string | null = null;
  /** What the viewer now bought here. */
  private get boughtHere(): ReadonlySet<string> {
    const keys = new Set<string>();
    for (const [key, account] of this.boughtHereBy) {
      if (account === this.viewerAccount) keys.add(key);
    }
    return keys;
  }
  private onUserMe = (e: Event) =>
    void this.applyUserMe((e as CustomEvent<UserMeResponse | false>).detail);
  private unsubscribeLooks: (() => void) | null = null;
  private userSettings = new UserSettings();
  private nemesisAbort: AbortController | null = null;
  private lastEndCard: EndScreenCard | null = null;
  private endCardCosmetics: Cosmetics | null = null;

  // The queue to rejoin from "Play Again"; null when the game has none (an
  // unranked game, or a ranked FFA game, which has no queue any more).
  @state()
  private requeueMode: MatchmakingMode | null = null;

  @state()
  private patternContent: TemplateResult | null = null;

  // The FFA rating this game may have changed; null shows no panel.
  @state()
  private ffaRating: FfaRatingGame | null = null;
  // Decided once per game.
  private ffaRatingChecked = false;
  // The game's result, from its Win update: a player still in the game at
  // the end gets a provisional figure worked out from it.
  private gameEnd: GameEndUpdate | null = null;
  private _title: string;
  // A fixed headline ("You Won!"), as opposed to a title with a name in it:
  // only a headline may be drawn in the pixel font.
  private titleIsHeadline = false;

  // Time, land and rank, worked out when the screen opens. A player who died
  // keeps the time and the rank from their death when the game ends later.
  @state()
  private stats: EndScreenStats | null = null;
  private statsAtDeath: EndScreenStats | null = null;

  private rand = Math.random();

  // Override to prevent shadow DOM creation
  createRenderRoot() {
    return this;
  }

  constructor() {
    super();
  }

  render() {
    // No scrim: the map stays visible and clickable around the dialog.
    return html`
      <div
        class="${
          this.isVisible
            ? "pointer-events-none fixed inset-0 z-[10010] grid place-items-center p-3"
            : "hidden"
        }"
      >
        <div
          role="dialog"
          aria-labelledby="win-modal-title"
          class="hud-modal pointer-events-auto flex max-h-[calc(100dvh/var(--hud-zoom,1)-24px)] w-[min(640px,100%)] flex-col overflow-hidden text-white animate-hud-rise motion-reduce:animate-none"
        >
          <div class="px-3 pt-6 pb-4 text-center">
            <div class="flex items-center gap-4">
              <span
                aria-hidden="true"
                class="h-px min-w-0 flex-1 bg-linear-to-r from-transparent to-white/20"
              ></span>
              ${this.renderTitle()}
              <span
                aria-hidden="true"
                class="h-px min-w-0 flex-1 bg-linear-to-l from-transparent to-white/20"
              ></span>
            </div>
            ${this.renderStats()}
          </div>
          <div class="min-h-0 flex-1 overflow-y-auto px-3">
            <end-card-section
              .mode=${this.endCardMode}
              .view=${this.endCardView}
              .clan=${this.endCardClan}
              .nemesis=${this.nemesis}
              .canEdit=${this.canEditCard}
              @edit-card=${this.onEditCard}
            ></end-card-section>
            ${
              this.ffaRating === null
                ? nothing
                : html`<ffa-rating-panel
                    class="mt-3 block"
                    .gameId=${this.ffaRating.gameId}
                    .lobbyHumans=${this.ffaRating.lobbyHumans}
                  ></ffa-rating-panel>`
            }
            ${this.innerHtml()}
          </div>
          <!-- Leaving is the quieter action, on the left; staying in the game
               is the main one, on the right. Sharing a milestone sits between
               them, or on its own row above where three don't fit. -->
          <div class="@container flex flex-wrap gap-2 p-3">
            ${this.actionButton(
              "quiet",
              translateText("win_modal.exit"),
              () => this._handleExit(),
              "exit",
            )}
            ${
              this.requeueMode !== null
                ? this.actionButton(
                    "main",
                    translateText("win_modal.requeue"),
                    () => this._handleRequeue(),
                    "requeue",
                  )
                : null
            }
            ${this.actionButton(
              "main",
              this.game?.myPlayer()?.isAlive()
                ? translateText("win_modal.keep")
                : translateText("win_modal.spectate"),
              () => this.hide(),
              "keep",
            )}
            ${
              this.game?.resumedFromSave?.()
                ? null
                : html`<button
                    type="button"
                    data-win-action="share"
                    data-win-tone="quiet"
                    class="${HUD_BUTTON_QUIET} w-12 shrink-0"
                    title=${translateText("win_modal.share")}
                    aria-label=${translateText("win_modal.share")}
                    @click=${this._handleShare}
                  >
                    <of-icon name="share" size="20"></of-icon>
                  </button>`
            }
          </div>
        </div>
      </div>
    `;
  }

  private setTitle(title: string, headline: boolean): void {
    this._title = title;
    this.titleIsHeadline = headline;
  }

  // "main" is the blue action (keep playing, play again); "quiet" is leaving.
  // min-w-28 makes long labels (German, Russian) wrap the row rather than
  // crush the buttons. In a narrow dialog (phones) a main action takes a full
  // row under the others, so its label stays on one line.
  private actionButton(
    tone: "main" | "quiet",
    label: string,
    onClick: () => void,
    action: string,
  ): TemplateResult {
    return html`<button
      type="button"
      data-win-action=${action}
      data-win-tone=${tone}
      class="${
        tone === "main"
          ? `${HUD_BUTTON_MAIN} @max-md:order-last @max-md:basis-full`
          : HUD_BUTTON_QUIET
      } min-w-28 flex-1"
      @click=${onClick}
    >
      ${label}
    </button>`;
  }

  // A fixed headline is drawn in the game's pixel font when the font has
  // every letter of it. A title with a name in it never is: a name can be in
  // any script, and uppercase would rewrite it.
  private renderTitle(): TemplateResult {
    const title = this._title ?? "";
    const folded = this.titleIsHeadline ? foldForDisplayFont(title) : null;
    // The text to draw in the pixel font, or null for the UI font.
    const displayText =
      folded !== null && DISPLAY_FONT_GLYPHS.test(folded) ? folded : null;
    const display = displayText !== null;
    return html`<h2
      id="win-modal-title"
      data-title-font=${display ? "display" : "ui"}
      class="m-0 min-w-0 text-balance break-words ${
        display
          ? "hud-caps font-display uppercase leading-none tracking-wide text-[clamp(1.875rem,calc(9vw/var(--hud-zoom,1)),3.5rem)]"
          : "text-2xl font-extrabold leading-tight"
      } ${this.isWin ? "text-cyber-yellow" : "text-white/90"}"
    >
      ${
        displayText === null
          ? title
          : displayText !== title
            ? html`<span aria-hidden="true"
                  >${raisePunctuation(displayText)}</span
                ><span class="sr-only">${title}</span>`
            : raisePunctuation(title)
      }
    </h2>`;
  }

  private renderStats(): TemplateResult | typeof nothing {
    const stats = this.stats;
    if (stats === null) return nothing;
    return html`<ul
      data-win-stats
      class="m-0 mt-4 flex list-none flex-wrap justify-center gap-2 p-0 text-sm font-bold tabular-nums text-white/70"
    >
      ${this.statChip(
        "time",
        "hourglass",
        translateText("win_modal.stat_time"),
        renderDuration(stats.seconds),
      )}
      ${
        stats.landShare === null
          ? nothing
          : this.statChip(
              "land",
              "land",
              translateText(
                stats.team ? "win_modal.stat_team_land" : "win_modal.stat_land",
              ),
              formatPercentage(stats.landShare),
            )
      }
      ${
        stats.rank === null
          ? nothing
          : this.statChip(
              "rank",
              // The team icon says the rank is among teammates.
              stats.team ? "team" : "leaderboard",
              translateText(
                stats.team ? "win_modal.stat_team_rank" : "win_modal.stat_rank",
              ),
              translateText("win_modal.stat_rank_value", {
                rank: stats.rank,
                players: stats.players,
              }),
            )
      }
    </ul>`;
  }

  private statChip(
    stat: string,
    icon: OfIconName,
    label: string,
    value: string,
  ): TemplateResult {
    return html`<li
      data-win-stat=${stat}
      title=${label}
      class="inline-flex items-center gap-2 rounded-sm bg-white/6 px-3 py-1"
    >
      <of-icon
        name=${icon}
        size="16"
        class=${this.isWin ? "text-cyber-yellow/75" : "text-white/55"}
      ></of-icon>
      <span class="sr-only">${label}</span>
      <span>${value}</span>
    </li>`;
  }

  // The saved looks this viewer may see, and whether anything could become a
  // look row at all (a killer card loading or offering items, or a saved
  // look). Null without a game.
  private lookCandidates(): {
    visible: readonly SavedLook[];
    couldShow: boolean;
  } | null {
    const gameID = this.game?.gameID();
    if (gameID === undefined) return null;
    const card = this.lastEndCard;
    // As visiblePlayerCard: while the viewer anonymises names, no one else's
    // look under their real name.
    const me = this.game.myPlayer()?.clientID() ?? null;
    const anonymous = this.userSettings.anonymousNames();
    const visible = savedLooks(gameID).filter(
      (look) => !anonymous || look.clientID === me,
    );
    const killerCard =
      card?.kind === "eliminatedBy" &&
      (this.loadoutPending || this.loadout.length > 0);
    return { visible, couldShow: killerCard || visible.length > 0 };
  }

  // The "Get the look" block's players: the killer (their card's items, as
  // the end screen offered them before) and then looks saved from the player
  // panel this game, newest first. Filtered against what the viewer owns
  // now: the player card under the first name only, no item twice, and
  // players left with nothing to buy dropped. "pending" while the killer's
  // items or the viewer's are still loading.
  private lookRows(): LookRow[] | "pending" {
    const candidates = this.lookCandidates();
    if (candidates === null) return [];
    const { visible, couldShow } = candidates;
    const card = this.lastEndCard;
    // Nothing that could become a look: the promo is as today, without
    // waiting for the viewer's /users/@me.
    if (!couldShow) return [];
    if (this.viewerFlares === null || this.loadoutPending) return "pending";
    // What the viewer owns, but for what they bought here: that stays.
    const flares = this.viewerFlares.filter((f) => !this.boughtHere.has(f));
    // The killer's current card when it has something to buy; otherwise
    // their saved look (if any) stands in for it.
    const killer: LookRow | null =
      card?.kind === "eliminatedBy" &&
      this.loadout.some((i) => i.state === "buy")
        ? {
            clientID: card.clientID,
            name: this.endCardView?.username ?? "",
            items: this.loadout,
          }
        : null;
    const saved = visible.map((look) => ({
      ...look,
      items: this.repriced(look.items),
    }));
    if (killer !== null) {
      // The killer's saved look is left out only while their live card
      // still offers something once what the viewer owns is filtered out:
      // owning all of it mustn't take the saved offer down with it.
      const rows = endScreenLookRows(
        [killer, ...saved.filter((look) => look.clientID !== killer.clientID)],
        flares,
      );
      if (rows[0]?.clientID === killer.clientID) return rows;
    }
    return endScreenLookRows(saved, flares);
  }

  // A saved look holds its items as the catalogue was when it was saved,
  // mid-game. Each is taken again, by type and name, from the catalogue the
  // card uses now, so a look shows (and its confirm sends) the price now: a
  // reload after price_changed then re-prices it rather than 409 each retry.
  // An item the catalogue doesn't have is kept as saved.
  private repriced(items: readonly LoadoutItem[]): LoadoutItem[] {
    const cosmetics = this.cardCatalogue();
    if (cosmetics === null) return [...items];
    return items.map((entry) => {
      const group = cosmetics[CARD_ITEM_GROUP[entry.type]] as
        | Record<string, CardItem>
        | undefined;
      const fresh = group?.[entry.item.name];
      return fresh === undefined ? entry : { ...entry, item: fresh };
    });
  }

  // The promo slot: the "Get the look" block whenever there is a look to
  // get, else today's random promo. Empty while the looks load, so the
  // block never replaces a promo already shown. Like the card, the looks are
  // a decoration: if anything goes wrong the promo is as today.
  private promo(): PromoChoice | "pending" {
    let looks: LookRow[] | "pending" = [];
    const inIframe = isInIframe();
    if (!inIframe) {
      try {
        looks = this.lookRows();
      } catch (error) {
        console.warn("Get the look left off the end screen:", error);
      }
    }
    if (looks === "pending") return "pending";
    return promoChoice({
      isWin: this.isWin,
      gamesPlayed: getGamesPlayed(),
      inIframe,
      // The Steam desktop build has nothing to wishlist, and the Android app
      // must not send the player to another store — fall through to the
      // other promos so the box is never empty.
      canWishlist: !isDesktopShell(),
      rand: this.rand,
      hasLooks: looks.length > 0,
      canSell: !promotionsHidden(this.userSettings),
    });
  }

  innerHtml() {
    return nothing;
  }

  renderYoutubeTutorial() {
    return nothing;
  }

  renderPatternButton() {
    return html`
      <div data-win-promo="patterns" class="rounded-lg bg-white/6 p-3">
        <h3 class="mb-2 text-base font-bold text-white">
          ${translateText("win_modal.support_openfront")}
        </h3>
        ${
          isDesktopShell()
            ? null
            : html`<p class="mb-3 text-sm text-white/70">
                ${translateText("win_modal.territory_pattern")}
              </p>`
        }
        <div
          class="mx-auto w-full overflow-x-auto overflow-y-visible rounded-sm"
        >
          <div
            class="flex min-w-max items-start justify-center gap-4 px-1 py-1"
          >
            ${this.patternContent}
          </div>
        </div>
      </div>
    `;
  }

  // The patterns the post-game offer picked, by name and palette, so a fresh
  // catalog (a price_changed refusal reloads it) redraws the same offer at
  // the prices it now has.
  private offerKeys: string[] = [];

  private onCosmeticsChanged = (e: Event): void => {
    const cosmetics = (e as CustomEvent<Cosmetics>).detail;
    if (!cosmetics) return;
    // The card's items price from cardCatalogue(): replace the retained
    // catalog, or it would keep handing back the old one. Saved looks
    // re-price from it as they render (lookRows).
    this.endCardCosmetics = cosmetics;
    this.requestUpdate();
    // The eliminated-by card's loadout row prices its items from the
    // catalog it was built with: rebuild it from this one.
    if (this.endCardMode === "eliminatedBy" && this.endCardView !== null) {
      void this.loadLoadout(this.endCardView);
    }
    // Before the first offer is picked, loadPatternContent takes the newest
    // catalog itself.
    if (this.offerKeys.length > 0) void this.redrawOffer(cosmetics);
  };

  private async redrawOffer(cosmetics: Cosmetics): Promise<void> {
    const me = await getUserMe();
    const byKey = new Map(
      purchasablePatterns(cosmetics, me).map((r) => [offerKey(r), r]),
    );
    const selected = this.offerKeys.flatMap((key) => {
      const resolved = byKey.get(key);
      return resolved === undefined ? [] : [resolved];
    });
    this.renderOffer(selected);
  }

  async loadPatternContent() {
    const me = await getUserMe();
    const fetched = await fetchCosmetics();
    // A reload can land while this fetch is out (a cohort change, or a
    // price_changed refusal): this one's answer is then older and isn't
    // cached, and the reload's event came before any offer existed to
    // redraw. Take the catalog now in use.
    const cosmetics = getCachedCosmetics() ?? fetched;

    const purchasable = purchasablePatterns(cosmetics, me);

    if (purchasable.length === 0) {
      this.offerKeys = [];
      this.patternContent = html``;
      return;
    }

    // Shuffle the array and take patterns. Will always be 3 wide to allow scrolling
    const shuffled = [...purchasable].sort(() => Math.random() - 0.5);
    const selected = shuffled.slice(0, Math.min(3, shuffled.length));
    this.offerKeys = selected.map(offerKey);
    this.renderOffer(selected);
  }

  private renderOffer(selected: ResolvedCosmetic[]): void {
    if (selected.length === 0) {
      this.patternContent = html``;
      return;
    }
    this.patternContent = html`
      <div class="flex gap-4 flex-nowrap justify-start items-start">
        ${selected.map((resolved) => {
          // Only patterns were selected above.
          const pattern = resolved.cosmetic as Pattern | null;
          // The price the server charges now, as the Store shows it: once a
          // sale has ended, its list price, whatever the catalog in hand
          // (cached up to a minute) says. Shown and sent as the same number.
          const hard = pattern ? currentPrice(pattern, "hard") : undefined;
          const soft = pattern ? currentPrice(pattern, "soft") : undefined;
          return html`
            <div
              data-win-cosmetic-promo
              data-cosmetic-key=${resolved.key}
              class="flex w-40 flex-col gap-2"
            >
              <cosmetic-card
                .resolved=${resolved}
                .interactive=${false}
              ></cosmetic-card>
              <purchase-button
                @click=${{
                  // Capture: the buttons inside stop their clicks bubbling.
                  capture: true,
                  handleEvent: () => this.trackOfferClick(resolved.key),
                }}
                .priceHard=${hard ?? null}
                .priceSoft=${soft ?? null}
                .rarity=${pattern?.rarity ?? "common"}
                .itemName=${cosmeticSelectionLabel(resolved)}
                .onPurchaseHard=${() => purchaseCosmetic(resolved, "hard", { kind: "post_game" }, hard)}
                .onPurchaseSoft=${() => purchaseCosmetic(resolved, "soft", { kind: "post_game" }, soft)}
              ></purchase-button>
            </div>
          `;
        })}
      </div>
    `;
  }

  steamWishlist(): TemplateResult {
    return html`
      <div data-win-promo="steam" class="rounded-lg bg-white/6 p-3">
        <h3 class="mb-2 text-base font-bold text-white">
          ${translateText("steam_wishlist.buy_on_steam")}
        </h3>
        <div class="overflow-hidden rounded-sm">
          <steam-wishlist
            campaign="win_modal"
            .active=${this.isVisible}
          ></steam-wishlist>
        </div>
      </div>
    `;
  }

  discordDisplay(): TemplateResult {
    return html`
      <div
        data-win-promo="discord"
        class="flex flex-wrap items-center gap-3 rounded-lg bg-white/6 p-3"
      >
        <span
          class="grid size-10 shrink-0 place-items-center rounded-xl bg-[#5865F2]"
        >
          <img
            src=${assetUrl("images/DiscordLogo.svg")}
            alt=""
            width="22"
            height="22"
          />
        </span>
        <div class="flex min-w-0 flex-[1_1_14rem] flex-col">
          <h3 class="m-0 text-sm font-bold text-white">
            ${translateText("win_modal.join_discord")}
          </h3>
          <p class="m-0 text-xs text-white/70">
            ${translateText("win_modal.discord_description")}
          </p>
        </div>
        <a
          href="https://discord.com/invite/openfront"
          target="_blank"
          rel="noopener noreferrer"
          class="inline-flex min-h-10 shrink-0 items-center justify-center rounded-lg bg-[#5865F2] px-4 text-sm font-bold uppercase tracking-widest text-white no-underline transition-colors hover:bg-[#4752C4] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-aquarius max-sm:basis-full"
        >
          ${translateText("win_modal.join_server")}
        </a>
      </div>
    `;
  }

  // The game, as the end-screen card choice reads it.
  private cardGame(): EndCardGame {
    return {
      players: () => this.game.playerViews(),
      playerByClientID: (id) => this.game.playerByClientID(id),
      rankedType: () => this.game.config().gameConfig().rankedType,
    };
  }

  // Whether that player owns the card (their entry carries one for us).
  private hasCard = (clientID: ClientID): boolean =>
    this.game.playerCardOf(clientID).card !== undefined;

  private cardViewFor(clientID: ClientID): PlayerCardView | null {
    const player = this.game.playerByClientID(clientID);
    if (player === null) return null;
    const { card } = this.game.playerCardOf(clientID);
    return buildPlayerCardView(
      {
        username: player.name(),
        clanTag: player.clanTag(),
        badge: lobbyLevelBadge(this.game.gameID(), clientID) ?? null,
        card,
      },
      this.cardCatalogue(),
    );
  }

  // The card is a decoration: whatever goes wrong choosing or building it,
  // the end screen shows as it would without one.
  private setEndCard(choose: () => EndScreenCard): void {
    try {
      const card = choose();
      this.lastEndCard = card;
      this.applyEndCard(card);
      // A game joined before the store's catalogue arrived (a direct link, an
      // iframe, a failed fetch) has none cached: fetch it and show the items.
      if (card.kind !== "none" && this.cardCatalogue() === null) {
        void fetchCosmetics()
          .then((fetched) => {
            if (fetched === null || this.lastEndCard !== card) return;
            // As loadPatternContent: a reload (a cohort change) can land
            // while this fetch is out, and this older answer isn't cached.
            // Take the catalog now in use, or a late plain catalog would
            // replace the cohort one onCosmeticsChanged installed.
            this.endCardCosmetics = getCachedCosmetics() ?? fetched;
            this.applyEndCard(card);
          })
          .catch(() => {});
      }
    } catch (error) {
      console.warn("End-screen card left off:", error);
      this.nemesisAbort?.abort();
      this.nemesisAbort = null;
      this.endCardMode = "none";
      this.endCardView = null;
      this.endCardClan = null;
      this.nemesis = null;
      this.loadout = [];
    }
  }

  // The catalogue the card's items resolve through.
  private cardCatalogue(): Cosmetics | null {
    return this.endCardCosmetics ?? getCachedCosmetics();
  }

  private applyEndCard(card: EndScreenCard): void {
    this.nemesisAbort?.abort();
    this.nemesisAbort = null;
    this.nemesis = null;
    this.endCardView = null;
    this.endCardClan = null;
    this.loadout = [];
    this.loadoutPending = false;
    const myID = this.game.myPlayer()?.clientID() ?? null;
    this.canEditCard = myID !== null && this.hasCard(myID);
    if (card.kind === "none") {
      this.endCardMode = "none";
      return;
    }
    if (card.kind === "clan") {
      const members = this.game
        .playerViews()
        .filter((p) => p.team() === card.team && p.clientID() !== null);
      const tiles = members.reduce((n, p) => n + p.numTilesOwned(), 0);
      const land = this.game.numLandTiles();
      this.endCardClan = {
        clanTag: card.clanTag,
        members: members.map((p) => ({
          username: p.name(),
          badge: lobbyLevelBadge(this.game.gameID(), p.clientID()) ?? null,
          alive: p.isAlive(),
        })),
        territoryPct: land > 0 ? (tiles / land) * 100 : 0,
      };
      this.endCardMode = "clan";
      return;
    }
    const view = this.cardViewFor(card.clientID);
    if (view === null) {
      this.endCardMode = "none";
      return;
    }
    this.endCardView = view;
    this.endCardMode = card.kind;
    if (card.kind === "eliminatedBy") {
      void this.loadLoadout(view);
      const publicId = this.game.playerCardOf(card.clientID).card?.publicId;
      if (publicId !== undefined) void this.loadNemesis(publicId);
    }
  }

  private async loadNemesis(publicId: string): Promise<void> {
    const abort = new AbortController();
    this.nemesisAbort = abort;
    const past = await fetchNemesisCount(publicId, abort.signal);
    if (abort.signal.aborted || past === null) return;
    this.nemesis = nemesisLine(past);
  }

  private async loadLoadout(view: PlayerCardView): Promise<void> {
    this.loadoutPending = true;
    try {
      const me = await getUserMe();
      if (this.endCardView !== view) return;
      this.loadout = loadoutItems(
        view,
        this.cardCatalogue(),
        me === false ? [] : (me.player.flares ?? []),
      );
    } finally {
      if (this.endCardView === view) this.loadoutPending = false;
    }
  }

  // The viewer is read once per screen, and only when a look row could show:
  // for a guest the read ends in a session check, and most end screens have
  // nothing to buy.
  private viewerRequested = false;
  protected willUpdate(changed: PropertyValues): void {
    super.willUpdate(changed);
    if (!this.isVisible || this.viewerRequested || this.viewerFlares !== null)
      return;
    // In an iframe the promo slot never shows looks (promo()).
    if (isInIframe()) return;
    let couldShow = false;
    try {
      couldShow = this.lookCandidates()?.couldShow === true;
    } catch (error) {
      // As promo(): the looks are a decoration, never the end screen's end.
      console.warn("Get the look left off the end screen:", error);
    }
    if (!couldShow) return;
    this.viewerRequested = true;
    void this.loadViewerFlares();
  }

  // Called fire-and-forget from willUpdate(): it never rejects.
  private async loadViewerFlares(): Promise<void> {
    // A profile broadcast while this read is out is newer: it decides.
    const call = this.userMeCall;
    let me: UserMeResponse | false = false;
    try {
      me = await getUserMe();
    } catch {
      me = false;
    }
    if (call !== this.userMeCall) return;
    try {
      await this.applyUserMe(me);
    } catch (error) {
      console.warn("End screen: couldn't read the viewer", error);
      // Unknown: don't hold the promo slot empty or say "Sign in to buy" on
      // a guess. A Buy's tap check reads the profile and the session itself.
      if (this.viewerFlares === null) {
        this.viewerFlares = [];
        this.signedIn = true;
      }
    }
  }

  // getUserMe answers false for a failed read (a 5xx, a network error, a
  // body that fails the schema) as well as for no session, and keeps that
  // false cached. So only the session decides "signed out": a failed read
  // leaves a signed-in player signed in with no flares known, and their
  // Buy's tap check re-reads.
  private async applyUserMe(
    me: UserMeResponse | false | undefined,
  ): Promise<void> {
    if (me === undefined) return;
    const call = ++this.userMeCall;
    if (me !== false) {
      this.signedIn = true;
      this.viewerAccount = me.player.publicId ?? null;
      this.viewerFlares = me.player.flares ?? [];
      return;
    }
    // Already settled (boot's refresh got its 401): no refresh, and no
    // logout, to say so again.
    if (knownSignedOut()) {
      this.signedIn = false;
      this.viewerAccount = null;
      this.viewerFlares = [];
      return;
    }
    // With refresh: the token is short-lived and nothing renews it during a
    // game, and a cached false makes getUserMe send no request that would.
    // userAuth(false) would call an expired token signed out even with a
    // valid refresh cookie.
    const session = await userAuth();
    // A newer answer landed meanwhile: it decides.
    if (call !== this.userMeCall) return;
    // A refresh that got no answer (a 5xx, 429, the network) keeps the
    // cookie: that's "couldn't check", not signed out, so real Buy buttons
    // whose tap check re-reads.
    this.signedIn = session !== false || sessionUncertain();
    if (!this.signedIn) this.viewerAccount = null;
    this.viewerFlares = [];
  }
  private userMeCall = 0;

  // The finished game is left for the Inventory's Player card tab.
  private onEditCard = (): void => {
    window.location.href = EDIT_CARD_HREF;
  };

  async show({ stats = true } = {}) {
    void gamePortal.gameplayStop();
    // The onboarding tutorial ends on its own card (OnboardingOverlay).
    if (this.game.config().gameConfig().tutorial === true) return;
    this.requeueMode = requeueModeForRankedType(
      this.game.config().gameConfig().rankedType,
    );
    this.stats = stats ? this.statsNow() : null;
    this.isVisible = true;
    this.beginOfferPageView();
    this.requestUpdate();
    try {
      await this.loadPatternContent();
    } catch (error) {
      console.warn("Failed to load win modal cosmetics", error);
      return;
    }
    this.requestUpdate();
  }

  // The time I played and the place I finished at are mine, and stop at my
  // death. The land in a team game is my team's, which plays on without me.
  private statsNow(): EndScreenStats | null {
    const now = endScreenStats(this.game);
    const death = this.statsAtDeath;
    if (now === null || death === null) return now;
    return {
      ...now,
      seconds: death.seconds,
      rank: death.rank,
      players: death.players,
    };
  }

  hide() {
    this.isVisible = false;
    this.storeTracker?.flush();
    this.requestUpdate();
  }

  // Store analytics for the offer: impressions of its cards and presses of
  // their buy buttons, placed as post_game like its purchases. Made on the
  // first showing and kept; each showing (show()) is a page view of its own,
  // begun before the offer loads so a slow load can't carry the last
  // screen's clicks over.
  private storeTracker: StoreTracker | null = null;

  private beginOfferPageView(): void {
    if (typeof IntersectionObserver === "undefined") return;
    try {
      this.storeTracker ??= new StoreTracker();
      this.storeTracker.beginPageView();
    } catch {
      // Analytics must never break the end screen.
    }
  }

  protected updated(): void {
    // Not once removed: disconnectedCallback disposed the tracker, and a late
    // offer load must not leave a new one behind.
    if (!this.isConnected || !this.isVisible || this.storeTracker === null) {
      return;
    }
    try {
      this.storeTracker.releaseDetached();
      for (const el of this.querySelectorAll<HTMLElement>(
        "[data-win-cosmetic-promo][data-cosmetic-key]",
      )) {
        const key = el.dataset.cosmeticKey;
        if (key) this.storeTracker.observe(el, key, { kind: "post_game" });
      }
    } catch {
      // Analytics must never break the end screen.
    }
  }

  private trackOfferClick(key: string): void {
    try {
      this.storeTracker?.click(key, { kind: "post_game" });
    } catch {
      // Analytics must never break the purchase.
    }
  }

  connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener(COSMETICS_CHANGED, this.onCosmeticsChanged);
    this.unsubscribeLooks ??= onSavedLooksChanged(() => this.requestUpdate());
    document.addEventListener("userMeResponse", this.onUserMe);
  }

  disconnectedCallback(): void {
    document.removeEventListener(COSMETICS_CHANGED, this.onCosmeticsChanged);
    this.unsubscribeLooks?.();
    this.unsubscribeLooks = null;
    document.removeEventListener("userMeResponse", this.onUserMe);
    this.storeTracker?.dispose();
    this.storeTracker = null;
    super.disconnectedCallback();
  }

  private _handleExit() {
    this.hide();
    exitGame();
  }

  private _handleRequeue() {
    if (this.requeueMode === null) return;
    this.hide();
    // Requeue for the same mode; Main owns the mechanism (currently a
    // reload with the requeue param, which reopens the queue after the
    // page teardown).
    document.dispatchEvent(
      new CustomEvent("matchmaking-requeue", {
        detail: { mode: this.requeueMode },
      }),
    );
  }

  private async _handleShare() {
    await shareGame(this.game?.gameID());
  }

  init() {}

  tick() {
    const myPlayer = this.game.myPlayer();
    if (
      !this.hasShownDeathModal &&
      myPlayer &&
      !myPlayer.isAlive() &&
      !this.game.inSpawnPhase() &&
      myPlayer.hasSpawned()
    ) {
      this.hasShownDeathModal = true;
      this.setTitle(translateText("win_modal.died"), true);
      // A player who won and kept playing dies to a plain screen, not a gold one.
      this.isWin = false;
      this.statsAtDeath = endScreenStats(this.game);
      this.setEndCard(() =>
        eliminatedByCard(myPlayer, this.cardGame(), this.hasCard),
      );
      this.eventBus.emit(new PlaySoundEffectEvent("defeat"));
      void this.show();
    }
    const updates = this.game.updatesSinceLastTick();
    const winUpdates = updates?.[GameUpdateType.Win] ?? [];
    // Votes the result to the server. The result voted is what a figure from
    // the end is worked out from: a Win update this client doesn't vote
    // gives none.
    const vote = (winner: Winner, allPlayersStats: AllPlayersStats) => {
      this.eventBus.emit(new SendWinnerEvent(winner, allPlayersStats));
      this.gameEnd ??= { winner, allPlayersStats, tick: this.game.ticks() };
    };
    winUpdates.forEach((wu) => {
      if (wu.winner === undefined) {
        // Match cancelled (e.g. a ranked 2v2 that didn't fill or fully
        // spawn): the game ends with no winner. Still vote the result to the
        // server so the record is archived winnerless (never ranked).
        vote(undefined, wu.allPlayersStats);
        this.setTitle(translateText("win_modal.match_cancelled"), false);
        this.isWin = false;
        this.setEndCard(() => ({ kind: "none" }));
        history.replaceState(null, "", `${window.location.pathname}?replay`);
        // The match was never played: there are no figures to show.
        void this.show({ stats: false });
      } else if (wu.winner[0] === "team") {
        vote(wu.winner, wu.allPlayersStats);
        const teamWinner = wu.winner;
        this.setEndCard(() =>
          winnerCard(teamWinner, this.cardGame(), this.hasCard),
        );
        if (wu.winner[1] === this.game.myPlayer()?.team()) {
          this.setTitle(translateText("win_modal.your_team"), true);
          this.isWin = true;
          void gamePortal.happytime();
        } else {
          this.setTitle(
            translateText("win_modal.other_team", {
              team: getTranslatedPlayerTeamLabel(wu.winner[1]),
            }),
            false,
          );
          this.isWin = false;
        }
        this.playEndOfGameSound();
        history.replaceState(null, "", `${window.location.pathname}?replay`);
        void this.show();
      } else if (wu.winner[0] === "nation") {
        vote(wu.winner, wu.allPlayersStats);
        this.setTitle(
          translateText("win_modal.nation_won", { nation: wu.winner[1] }),
          false,
        );
        this.isWin = false;
        this.setEndCard(() => ({ kind: "none" }));
        this.playEndOfGameSound();
        void this.show();
      } else {
        const winner = this.game.playerByClientID(wu.winner[1]);
        if (!winner?.isPlayer()) return;
        const winnerClient = winner.clientID();
        if (winnerClient !== null) {
          vote(["player", winnerClient], wu.allPlayersStats);
          this.setEndCard(() =>
            winnerCard(["player", winnerClient], this.cardGame(), this.hasCard),
          );
        }
        if (
          winnerClient !== null &&
          winnerClient === this.game.myPlayer()?.clientID()
        ) {
          this.setTitle(translateText("win_modal.you_won"), true);
          this.isWin = true;
          void gamePortal.happytime();
        } else {
          this.setTitle(
            translateText("win_modal.other_won", {
              player: winner.displayName(),
            }),
            false,
          );
          this.isWin = false;
        }
        this.playEndOfGameSound();
        history.replaceState(null, "", `${window.location.pathname}?replay`);
        void this.show();
      }
    });
    // After the vote, so a figure from the end has what was voted.
    if (winUpdates.length > 0) {
      void this.updateFfaRating();
    }
  }

  /**
   * Shows the FFA rating panel when this game can have changed the viewer's
   * rating: a public unranked FFA game they played, and a signed-in account
   * (a linked login or a portal profile) that already carries live rating
   * fields (see viewerHasFfaRating). Trust only gates board listing, so it
   * isn't checked here.
   * Decided once per game; any failure shows nothing.
   */
  private async updateFfaRating(): Promise<void> {
    if (this.ffaRatingChecked) return;
    try {
      const ffaGame = ffaRatingGameOf(
        this.game,
        lobbyPublicGameType(this.game.gameID()),
      );
      if (ffaGame === null) return;
      // Only a human winner ends a rated game: a nation or tribe win, a team
      // win or a cancelled match is never rated.
      if (this.gameEnd?.winner?.[0] !== "player") return;
      this.ffaRatingChecked = true;
      const account = await resolveXpAccount();
      if (account.kind !== "signed_in" || !viewerHasFfaRating(account.me)) {
        return;
      }
      await loadFfaRatingPanel();
      this.ffaRating = ffaGame;
    } catch (err) {
      console.warn("WinModal: no FFA rating panel", err);
    }
  }

  private playEndOfGameSound(): void {
    if (this.isWin) {
      this.eventBus.emit(new PlaySoundEffectEvent("victory"));
    } else if (!this.hasShownDeathModal && this.game.myPlayer()?.hasSpawned()) {
      // Spawned check: spectators and replay viewers shouldn't get a
      // personal defeat sting. The cue also already played if the player
      // died earlier (hasShownDeathModal).
      this.eventBus.emit(new PlaySoundEffectEvent("defeat"));
    }
  }
}
