import {
  GameMode,
  GameType,
  HumansVsNations,
} from "@openfront/engine-api/game/GameTypes";
import {
  ALLIANCE_INDEX_LONGEST_HELD,
  ALLIANCE_INDEX_PEAK_CONCURRENT,
  ATTACK_INDEX_MAX_RECV,
  PlayerStatsSchema,
  TILE_INDEX_DRAWDOWN_PEAK,
  TILE_INDEX_DRAWDOWN_TROUGH,
  TILE_INDEX_PEAK,
  type PlayerStats,
} from "@openfront/engine-api/StatsSchemas";
import {
  PlayerProfileSchema,
  PlayerStatsLeafSchema,
  PublicPlayerGamesResponseSchema,
  RankedLeaderboardResponseSchema,
  SavedGameSchema,
  type PlayerProfile,
  type PlayerStatsLeaf,
  type PlayerStatsTree,
  type PublicPlayerGame,
  type SavedGame,
} from "@openfront/shared/ApiSchemas";
import { replacer } from "@openfront/shared/SharedUtil";
import {
  GameRecordSchema,
  type GameRecord,
  type PlayerRecord,
} from "@openfront/shared/WireSchemas";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface LocalAccount {
  id: string;
  publicId: string;
  username: string;
  createdAt: string;
  levelHidden: boolean;
  searchHidden: boolean;
}

type AccountRow = {
  id: string;
  public_id: string;
  username: string;
  created_at: string;
  level_hidden: number;
  search_hidden: number;
};

type Participation = {
  game_id: string;
  account_id: string;
  client_id: string;
  won: number | null;
  stats_json: string;
  username: string;
  clan_tag: string | null;
  record_json: string;
};

type RatingRow = {
  public_id: string;
  mode: string;
  elo: number;
  peak: number;
  games: number;
  wins: number;
};

type SaveRow = {
  id: string;
  account_id: string;
  name: string;
  map: string;
  tick: number;
  public: number;
  created_at: string;
  data: Uint8Array;
};

const accountFromRow = (row: AccountRow): LocalAccount => ({
  id: row.id,
  publicId: row.public_id,
  username: row.username,
  createdAt: row.created_at,
  levelHidden: row.level_hidden === 1,
  searchHidden: row.search_hidden === 1,
});

const stringify = (value: unknown) => JSON.stringify(value, replacer);

/** Profiles own gameplay data; password and OIDC identities only locate profiles. */
export class LocalStore {
  private db: DatabaseSync;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS metadata (
        key TEXT PRIMARY KEY, value TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY,
        public_id TEXT NOT NULL UNIQUE,
        username TEXT NOT NULL,
        username_key TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        level_hidden INTEGER NOT NULL DEFAULT 0,
        search_hidden INTEGER NOT NULL DEFAULT 1
      ) STRICT;
      CREATE TABLE IF NOT EXISTS password_credentials (
        account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
        login_name TEXT NOT NULL,
        login_name_key TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS oidc_identities (
        issuer TEXT COLLATE BINARY NOT NULL,
        subject TEXT COLLATE BINARY NOT NULL,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        PRIMARY KEY(issuer, subject)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS sessions (
        hash TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        expires_at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS games (
        game_id TEXT PRIMARY KEY, start_ms INTEGER NOT NULL, record_json TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS participation (
        game_id TEXT NOT NULL REFERENCES games(game_id) ON DELETE CASCADE,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        client_id TEXT NOT NULL, won INTEGER,
        stats_json TEXT NOT NULL, username TEXT NOT NULL, clan_tag TEXT,
        PRIMARY KEY(game_id, account_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS participation_account ON participation(account_id);
      CREATE TABLE IF NOT EXISTS ratings (
        public_id TEXT NOT NULL REFERENCES accounts(public_id) ON DELETE CASCADE,
        mode TEXT NOT NULL, elo REAL NOT NULL, peak REAL NOT NULL,
        games INTEGER NOT NULL, wins INTEGER NOT NULL,
        PRIMARY KEY(public_id, mode)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS saved_games (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        name TEXT NOT NULL, map TEXT NOT NULL, tick INTEGER NOT NULL,
        public INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, data BLOB NOT NULL
      ) STRICT;
    `);
  }

  close(): void {
    this.db.close();
  }

  metadata(key: string): string | null {
    const row = this.db
      .prepare("SELECT value FROM metadata WHERE key = ?")
      .get(key);
    return row ? String(row.value) : null;
  }

  setMetadata(key: string, value: string): void {
    this.db
      .prepare("INSERT INTO metadata(key, value) VALUES (?, ?)")
      .run(key, value);
  }

  createProfile(username: string): LocalAccount | null {
    const account = {
      id: randomUUID(),
      publicId: randomUUID(),
      username,
      createdAt: new Date().toISOString(),
    };
    const result = this.db
      .prepare(`INSERT INTO accounts(id, public_id, username, username_key, created_at)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT(username_key) DO NOTHING`)
      .run(
        account.id,
        account.publicId,
        username,
        username.toLowerCase(),
        account.createdAt,
      );
    return result.changes === 0 ? null : this.accountById(account.id);
  }

  createPasswordAccount(
    loginName: string,
    passwordHash: string,
  ): LocalAccount | null {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const profile = this.createProfile(loginName);
      const inserted = profile
        ? this.db
            .prepare(`INSERT INTO password_credentials(account_id, login_name, login_name_key, password_hash)
              VALUES (?, ?, ?, ?) ON CONFLICT(login_name_key) DO NOTHING`)
            .run(profile.id, loginName, loginName.toLowerCase(), passwordHash)
        : null;
      if (!inserted?.changes) {
        this.db.exec("ROLLBACK");
        return null;
      }
      this.db.exec("COMMIT");
      return profile;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  passwordIdentity(accountId: string): { username: string } | null {
    const row = this.db
      .prepare(
        "SELECT login_name FROM password_credentials WHERE account_id = ?",
      )
      .get(accountId);
    return row ? { username: String(row.login_name) } : null;
  }

  accountByOidcIdentity(issuer: string, subject: string): LocalAccount | null {
    const row = this.db
      .prepare(
        "SELECT account_id FROM oidc_identities WHERE issuer = ? AND subject = ?",
      )
      .get(issuer, subject);
    return row ? this.accountById(String(row.account_id)) : null;
  }

  findOrCreateOidcProfile(
    issuer: string,
    subject: string,
    username: string,
  ): LocalAccount | null {
    if (!issuer || !subject)
      throw new Error("OIDC issuer and subject are required");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const known = this.accountByOidcIdentity(issuer, subject);
      if (known) {
        this.db.exec("COMMIT");
        return known;
      }
      const profile = this.createProfile(username);
      if (!profile) {
        this.db.exec("ROLLBACK");
        return null;
      }
      if (!this.linkOidcIdentity(profile.id, issuer, subject))
        throw new Error("OIDC identity was assigned to another profile");
      this.db.exec("COMMIT");
      return profile;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  linkOidcIdentity(
    accountId: string,
    issuer: string,
    subject: string,
  ): boolean {
    if (!issuer || !subject)
      throw new Error("OIDC issuer and subject are required");
    if (!this.accountById(accountId)) return false;
    this.db
      .prepare(`INSERT INTO oidc_identities(issuer, subject, account_id) VALUES (?, ?, ?)
        ON CONFLICT(issuer, subject) DO NOTHING`)
      .run(issuer, subject, accountId);
    return this.accountByOidcIdentity(issuer, subject)?.id === accountId;
  }

  accountById(id: string): LocalAccount | null {
    const row = this.db
      .prepare("SELECT * FROM accounts WHERE id = ?")
      .get(id) as AccountRow | undefined;
    return row ? accountFromRow(row) : null;
  }

  accountByPublicId(publicId: string): LocalAccount | null {
    const row = this.db
      .prepare("SELECT * FROM accounts WHERE public_id = ?")
      .get(publicId) as AccountRow | undefined;
    return row ? accountFromRow(row) : null;
  }

  credentials(
    username: string,
  ): { account: LocalAccount; passwordHash: string } | null {
    const row = this.db
      .prepare(`SELECT a.*, p.password_hash FROM password_credentials p
        JOIN accounts a ON a.id = p.account_id WHERE p.login_name_key = ?`)
      .get(username.toLowerCase()) as
      | (AccountRow & { password_hash: string })
      | undefined;
    return row
      ? { account: accountFromRow(row), passwordHash: row.password_hash }
      : null;
  }

  renameAccount(id: string, username: string): LocalAccount | null {
    const conflict = this.db
      .prepare("SELECT id FROM accounts WHERE username_key = ? AND id <> ?")
      .get(username.toLowerCase(), id);
    if (conflict) return null;
    this.db
      .prepare(
        "UPDATE accounts SET username = ?, username_key = ? WHERE id = ?",
      )
      .run(username, username.toLowerCase(), id);
    return this.accountById(id);
  }

  setVisibility(
    id: string,
    setting: "level_hidden" | "search_hidden",
    hidden: boolean,
  ): void {
    const sql =
      setting === "level_hidden"
        ? "UPDATE accounts SET level_hidden = ? WHERE id = ?"
        : "UPDATE accounts SET search_hidden = ? WHERE id = ?";
    this.db.prepare(sql).run(hidden ? 1 : 0, id);
  }

  deleteAccount(id: string): void {
    this.db.prepare("DELETE FROM accounts WHERE id = ?").run(id);
  }

  createSession(hash: string, accountId: string, expiresAt: number): void {
    this.db
      .prepare("DELETE FROM sessions WHERE expires_at <= ?")
      .run(Date.now());
    this.db
      .prepare(
        "INSERT INTO sessions(hash, account_id, expires_at) VALUES (?, ?, ?)",
      )
      .run(hash, accountId, expiresAt);
  }

  sessionAccount(hash: string): LocalAccount | null {
    const row = this.db
      .prepare(
        "SELECT account_id FROM sessions WHERE hash = ? AND expires_at > ?",
      )
      .get(hash, Date.now());
    return row ? this.accountById(String(row.account_id)) : null;
  }

  revokeSession(hash: string): void {
    this.db.prepare("DELETE FROM sessions WHERE hash = ?").run(hash);
  }

  hasSession(hash: string, accountId: string): boolean {
    return this.sessionAccount(hash)?.id === accountId;
  }

  archive(record: GameRecord): boolean {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const inserted = this.db
        .prepare(
          "INSERT INTO games(game_id, start_ms, record_json) VALUES (?, ?, ?) ON CONFLICT(game_id) DO NOTHING",
        )
        .run(record.info.gameID, record.info.start, stringify(record));
      if (inserted.changes === 0) {
        this.db.exec("COMMIT");
        return false;
      }
      const winners = new Set(
        record.info.winner?.slice(record.info.winner[0] === "player" ? 1 : 2),
      );
      const participants: {
        account: LocalAccount;
        player: PlayerRecord;
        won: boolean | null;
      }[] = [];
      for (const player of record.info.players) {
        const account = player.persistentID
          ? this.accountById(player.persistentID)
          : null;
        if (!account || participants.some((p) => p.account.id === account.id))
          continue;
        const agreed =
          record.info.config.gameType === GameType.Singleplayer ||
          record.info.statsAgreed === true;
        const won =
          record.info.winner && agreed ? winners.has(player.clientID) : null;
        this.db
          .prepare(`INSERT INTO participation(game_id, account_id, client_id, won, stats_json, username, clan_tag)
          VALUES (?, ?, ?, ?, ?, ?, ?)`)
          .run(
            record.info.gameID,
            account.id,
            player.clientID,
            won === null ? null : Number(won),
            stringify(player.stats ?? {}),
            player.username,
            player.clanTag,
          );
        participants.push({ account, player, won });
      }
      const mode = record.info.config.rankedType;
      if (
        mode &&
        record.info.statsAgreed === true &&
        participants.some((p) => p.won === true) &&
        participants.some((p) => p.won === false)
      ) {
        this.updateRatings(
          mode,
          participants.map((p) => ({
            publicId: p.account.publicId,
            won: p.won === true,
          })),
        );
      }
      this.db.exec("COMMIT");
      return true;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  game(gameId: string): GameRecord | null {
    const row = this.db
      .prepare("SELECT record_json FROM games WHERE game_id = ?")
      .get(gameId);
    if (!row) return null;
    const record = GameRecordSchema.parse(JSON.parse(String(row.record_json)));
    delete record.info.reports;
    for (const player of record.info.players) {
      player.persistentID = null;
      delete player.friends;
    }
    return record;
  }

  private participation(accountId: string): Participation[] {
    return this.db
      .prepare(`SELECT p.*, g.record_json FROM participation p JOIN games g USING(game_id)
      WHERE p.account_id = ? ORDER BY g.start_ms DESC, g.game_id DESC`)
      .all(accountId) as Participation[];
  }

  profile(account: LocalAccount): PlayerProfile {
    const stats: PlayerStatsTree = {};
    for (const row of this.participation(account.id)) {
      const record = GameRecordSchema.parse(JSON.parse(row.record_json));
      const config = record.info.config;
      if (
        config.gameType !== GameType.Singleplayer &&
        record.info.statsAgreed !== true
      )
        continue;
      const mode = config.rankedType;
      let bucket: Record<string, PlayerStatsLeaf | undefined>;
      if (mode) {
        stats.Ranked ??= {};
        bucket = stats.Ranked;
      } else {
        const type = config.gameType;
        stats[type] ??= {};
        const gameMode =
          config.gameMode === GameMode.Team &&
          config.playerTeams === HumansVsNations
            ? HumansVsNations
            : config.gameMode;
        stats[type]![gameMode] ??= {};
        bucket = stats[type]![gameMode]!;
      }
      const key = mode ?? config.difficulty;
      const leaf = (bucket[key] ??= PlayerStatsLeafSchema.parse({
        wins: "0",
        losses: "0",
        total: "0",
        stats: {},
      }));
      leaf.total++;
      if (row.won === 1) leaf.wins++;
      if (row.won === 0) leaf.losses++;
      leaf.stats = sumStats(
        leaf.stats,
        PlayerStatsSchema.parse(JSON.parse(row.stats_json)),
      );
    }
    return PlayerProfileSchema.parse({
      createdAt: account.createdAt,
      username: account.username,
      stats,
    });
  }

  history(
    account: LocalAccount,
    options: {
      cursor?: string;
      limit?: number;
      mode?: string;
      type?: string;
    } = {},
  ) {
    const limit = options.limit ?? 20;
    const games = this.participation(account.id)
      .map((row): PublicPlayerGame => {
        const record = GameRecordSchema.parse(JSON.parse(row.record_json));
        const config = record.info.config;
        return {
          gameId: record.info.gameID,
          start: new Date(record.info.start).toISOString(),
          durationSeconds: Math.floor(record.info.duration),
          map: config.gameMap,
          mode: config.gameMode,
          type: config.gameType,
          playerTeams:
            config.playerTeams === undefined
              ? null
              : String(config.playerTeams),
          rankedType: config.rankedType ?? "",
          result:
            row.won === null
              ? "incomplete"
              : row.won === 1
                ? "victory"
                : "defeat",
          totalPlayers: record.info.players.length,
          username: row.username,
          clanTag: row.clan_tag,
        };
      })
      .filter(
        (game) =>
          (!options.type || game.type.toLowerCase() === options.type) &&
          (!options.mode || matchesMode(game, options.mode)),
      );
    const after = options.cursor
      ? games.findIndex((game) => game.gameId === options.cursor) + 1
      : 0;
    const results = games.slice(after, after + limit);
    return PublicPlayerGamesResponseSchema.parse({
      results,
      nextCursor:
        after + limit < games.length
          ? results[results.length - 1].gameId
          : null,
    });
  }

  rating(publicId: string, mode: string): number {
    return this.ratingSummary(publicId, mode).elo;
  }

  ratingSummary(
    publicId: string,
    mode: string,
  ): { elo: number; games: number; wins: number } {
    const row = this.db
      .prepare(
        "SELECT elo, games, wins FROM ratings WHERE public_id = ? AND mode = ?",
      )
      .get(publicId, mode);
    return row
      ? {
          elo: Number(row.elo),
          games: Number(row.games),
          wins: Number(row.wins),
        }
      : { elo: 1000, games: 0, wins: 0 };
  }

  leaderboard() {
    const rows = this.db
      .prepare(
        "SELECT r.*, a.username FROM ratings r JOIN accounts a ON a.public_id = r.public_id ORDER BY r.elo DESC, r.public_id",
      )
      .all() as (RatingRow & { username: string })[];
    const result = { "1v1": [], "2v2": [], ffa: [] } as Record<
      string,
      unknown[]
    >;
    for (const row of rows) {
      const board = result[row.mode];
      if (!board) continue;
      board.push({
        rank: board.length + 1,
        elo: Math.round(row.elo),
        peakElo: Math.round(row.peak),
        wins: row.wins,
        losses: row.games - row.wins,
        total: row.games,
        public_id: row.public_id,
        accountUsername: row.username,
      });
    }
    return RankedLeaderboardResponseSchema.parse(result);
  }

  private updateRatings(
    mode: string,
    participants: { publicId: string; won: boolean }[],
  ): void {
    const average = (won: boolean) => {
      const team = participants.filter((p) => p.won === won);
      return (
        team.reduce((sum, p) => sum + this.rating(p.publicId, mode), 0) /
        team.length
      );
    };
    const winningAverage = average(true);
    const losingAverage = average(false);
    const winnerDelta =
      32 * (1 - 1 / (1 + 10 ** ((losingAverage - winningAverage) / 400)));
    for (const player of participants) {
      const before = this.ratingSummary(player.publicId, mode);
      const after = Math.max(
        0,
        before.elo + (player.won ? winnerDelta : -winnerDelta),
      );
      this.db
        .prepare(`INSERT INTO ratings(public_id, mode, elo, peak, games, wins) VALUES (?, ?, ?, ?, 1, ?)
        ON CONFLICT(public_id, mode) DO UPDATE SET elo = excluded.elo, peak = MAX(ratings.peak, excluded.peak), games = ratings.games + 1, wins = ratings.wins + excluded.wins`)
        .run(player.publicId, mode, after, after, Number(player.won));
    }
  }

  saveGame(
    accountId: string,
    data: Uint8Array,
    meta: { name: string; map: string; tick: number },
  ): SavedGame {
    const id = randomUUID();
    this.db
      .prepare(
        "INSERT INTO saved_games(id, account_id, name, map, tick, created_at, data) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        id,
        accountId,
        meta.name,
        meta.map,
        meta.tick,
        new Date().toISOString(),
        data,
      );
    return this.savedGame(id, accountId)!.meta;
  }

  listSavedGames(accountId: string): SavedGame[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM saved_games WHERE account_id = ? ORDER BY created_at DESC, id DESC",
      )
      .all(accountId) as SaveRow[];
    return rows.map(saveMetadata);
  }

  savedGame(
    id: string,
    accountId?: string,
  ): { meta: SavedGame; data: Uint8Array } | null {
    const row = this.db
      .prepare("SELECT * FROM saved_games WHERE id = ?")
      .get(id) as SaveRow | undefined;
    if (
      !row ||
      (accountId === undefined
        ? row.public !== 1
        : row.account_id !== accountId)
    )
      return null;
    return { meta: saveMetadata(row), data: row.data };
  }

  updateSavedGame(
    id: string,
    accountId: string,
    update: { name?: string; public?: boolean },
  ): SavedGame | null {
    const game = this.savedGame(id, accountId);
    if (!game) return null;
    this.db
      .prepare(
        "UPDATE saved_games SET name = ?, public = ? WHERE id = ? AND account_id = ?",
      )
      .run(
        update.name ?? game.meta.name,
        Number(update.public ?? game.meta.public),
        id,
        accountId,
      );
    return this.savedGame(id, accountId)!.meta;
  }

  deleteSavedGame(id: string, accountId: string): boolean {
    return (
      this.db
        .prepare("DELETE FROM saved_games WHERE id = ? AND account_id = ?")
        .run(id, accountId).changes > 0
    );
  }
}

function saveMetadata(row: SaveRow): SavedGame {
  return SavedGameSchema.parse({
    id: row.id,
    name: row.name,
    map: row.map,
    tick: row.tick,
    public: row.public === 1,
    createdAt: row.created_at,
    sizeBytes: row.data.byteLength,
  });
}

function matchesMode(game: PublicPlayerGame, mode: string): boolean {
  if (mode === "ranked") return game.rankedType !== "";
  if (game.rankedType) return false;
  if (mode === "ffa") return game.mode === GameMode.FFA;
  if (mode === "hvn") return game.playerTeams === HumansVsNations;
  return game.mode === GameMode.Team && game.playerTeams !== HumansVsNations;
}

function sumStats(left: PlayerStats, right: PlayerStats): PlayerStats {
  const before = left ?? {};
  const next = right ?? {};
  return {
    attacks: mergeArrays(before.attacks, next.attacks, [ATTACK_INDEX_MAX_RECV]),
    betrayals: sum(before.betrayals, next.betrayals),
    killedAt: sum(before.killedAt, next.killedAt),
    conquests: mergeArrays(before.conquests, next.conquests),
    boats: mergeRecords(before.boats, next.boats),
    bombs: mergeRecords(before.bombs, next.bombs),
    gold: mergeArrays(before.gold, next.gold),
    units: mergeRecords(before.units, next.units),
    tiles: mergeTiles(before.tiles, next.tiles),
    alliances: mergeArrays(before.alliances, next.alliances, [
      ALLIANCE_INDEX_PEAK_CONCURRENT,
      ALLIANCE_INDEX_LONGEST_HELD,
    ]),
    peakTroops: maximum(before.peakTroops, next.peakTroops),
    donations: mergeArrays(before.donations, next.donations),
  };
}

function sum(left?: bigint, right?: bigint): bigint | undefined {
  return left === undefined && right === undefined
    ? undefined
    : (left ?? 0n) + (right ?? 0n);
}

function maximum(left?: bigint, right?: bigint): bigint | undefined {
  if (left === undefined) return right;
  if (right === undefined) return left;
  return left > right ? left : right;
}

function mergeArrays(
  left?: bigint[],
  right?: bigint[],
  maximumIndices: readonly number[] = [],
): bigint[] | undefined {
  if (!left && !right) return undefined;
  return Array.from(
    { length: Math.max(left?.length ?? 0, right?.length ?? 0) },
    (_, index) =>
      (maximumIndices.includes(index) ? maximum : sum)(
        left?.[index],
        right?.[index],
      ) ?? 0n,
  );
}

function mergeRecords<T extends string>(
  left?: Partial<Record<T, bigint[]>>,
  right?: Partial<Record<T, bigint[]>>,
): Partial<Record<T, bigint[]>> | undefined {
  if (!left && !right) return undefined;
  const keys = new Set([
    ...Object.keys(left ?? {}),
    ...Object.keys(right ?? {}),
  ]) as Set<T>;
  return Object.fromEntries(
    [...keys].map((key) => [key, mergeArrays(left?.[key], right?.[key])]),
  ) as Partial<Record<T, bigint[]>>;
}

function mergeTiles(left?: bigint[], right?: bigint[]): bigint[] | undefined {
  if (!left && !right) return undefined;
  const peak = maximum(left?.[TILE_INDEX_PEAK], right?.[TILE_INDEX_PEAK]) ?? 0n;
  let drawdown: bigint[] | undefined;
  for (const candidate of [left, right]) {
    const candidatePeak = candidate?.[TILE_INDEX_DRAWDOWN_PEAK];
    const candidateTrough = candidate?.[TILE_INDEX_DRAWDOWN_TROUGH];
    if (candidatePeak === undefined || candidateTrough === undefined) continue;
    if (
      !drawdown ||
      (candidatePeak > 0n &&
        (drawdown[TILE_INDEX_DRAWDOWN_PEAK] === 0n ||
          candidateTrough * drawdown[TILE_INDEX_DRAWDOWN_PEAK] <
            drawdown[TILE_INDEX_DRAWDOWN_TROUGH] * candidatePeak))
    )
      drawdown = candidate;
  }
  return drawdown
    ? [
        peak,
        drawdown[TILE_INDEX_DRAWDOWN_PEAK],
        drawdown[TILE_INDEX_DRAWDOWN_TROUGH],
      ]
    : [peak];
}
