import { GameType, RankedType } from "@openfront/engine-api/game/GameTypes";
import type { PlayerStats } from "@openfront/engine-api/StatsSchemas";
import {
  PlayerProfileSchema,
  PublicPlayerGamesResponseSchema,
  RankedLeaderboardResponseSchema,
  UserMeResponseSchema,
} from "@openfront/shared/ApiSchemas";
import { CosmeticsSchema } from "@openfront/shared/CosmeticSchemas";
import {
  createPartialGameRecord,
  replacer,
} from "@openfront/shared/SharedUtil";
import {
  GameRecordSchema,
  type GameRecord,
} from "@openfront/shared/WireSchemas";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLocalApi } from "../../src/local-api/LocalApi";
import { LocalAuth } from "../../src/local-api/LocalAuth";
import { localPublicOrigin } from "../../src/local-api/LocalSchemas";
import { LocalStore, type LocalAccount } from "../../src/local-api/LocalStore";
import { getUserMe, verifyClientToken } from "../../src/server/jwt";
import { MapPlaylist } from "../../src/server/MapPlaylist";
import { ServerEnv } from "../../src/server/ServerEnv";

const origin = "http://games.local:18080";
const issuer = `${origin}/local-api`;
const serverKey = "test-only-local-server-key";
const password = "local-test-password";

function recordFor(
  alice: LocalAccount,
  bob: LocalAccount,
  options: {
    id?: string;
    ranked?: boolean;
    start?: number;
    incomplete?: boolean;
    agreed?: boolean;
  } = {},
): GameRecord {
  const start = options.start ?? 1_800_000_000_000;
  const config = new MapPlaylist().get1v1Config();
  if (options.ranked === false) delete config.rankedType;
  const partial = createPartialGameRecord(
    options.id ?? "aaaaaaaa",
    config,
    [
      {
        clientID: "alice001",
        username: alice.username,
        clanTag: null,
        persistentID: alice.id,
        friends: ["friend01"],
        stats: { attacks: [12n, 4n], boats: { trans: [1n] }, peakTroops: 200n },
      },
      {
        clientID: "bob00001",
        username: bob.username,
        clanTag: null,
        persistentID: bob.id,
        stats: { attacks: [3n], peakTroops: 150n },
      },
    ],
    [{ turnNumber: 0, intents: [], hash: 1 }],
    start,
    start + 30_000,
    options.incomplete ? undefined : ["player", "alice001"],
  );
  partial.info.statsAgreed = options.agreed ?? true;
  return GameRecordSchema.parse({ ...partial, gitCommit: "DEV" });
}

describe("local account and history storage", () => {
  let directory: string;
  let store: LocalStore;
  let auth: LocalAuth;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "openfront-local-"));
    store = new LocalStore(join(directory, "local.sqlite"));
    auth = new LocalAuth({ store, issuer, audience: "localhost" });
  });
  afterEach(() => {
    vi.useRealTimers();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it("authenticates local passwords without storing or exposing the password", async () => {
    const account = (await auth.register("Alice", password))!;
    expect(account).not.toHaveProperty("passwordHash");
    expect(store.credentials("ALICE")?.passwordHash).toMatch(
      /^scrypt:[a-f0-9]{32}:[a-f0-9]{128}$/,
    );
    expect(await auth.login("alice", password)).toEqual(account);
    expect(await auth.login("Alice", "wrong-password")).toBeNull();
    expect(await auth.login("Unknown", password)).toBeNull();
    expect(await auth.register("ALICE", password)).toBeNull();
  });

  it("preserves accounts, sessions and signing keys across an API restart", async () => {
    const account = (await auth.register("Alice", password))!;
    const session = await auth.createSession(account);
    const publicKey = auth.jwks;
    store.close();
    store = new LocalStore(join(directory, "local.sqlite"));
    auth = new LocalAuth({ store, issuer, audience: "localhost" });
    expect(auth.jwks).toEqual(publicKey);
    expect(await auth.authenticate(session.jwt)).toEqual(account);
    expect(await auth.refresh(session.refreshToken)).toMatchObject({
      expiresIn: 3600,
    });
    expect(await auth.login("Alice", password)).toEqual(account);
  });

  it("rejects tampered, expired, wrong-origin and revoked access tokens", async () => {
    const account = (await auth.register("Alice", password))!;
    const session = await auth.createSession(account);
    expect(
      await auth.authenticate(`${session.jwt.slice(0, -8)}tampered`),
    ).toBeNull();
    const wrongOrigin = new LocalAuth({
      store,
      issuer: "http://other.local/local-api",
      audience: "localhost",
    });
    expect(await wrongOrigin.authenticate(session.jwt)).toBeNull();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 3_601_000);
    expect(await auth.authenticate(session.jwt)).toBeNull();
    vi.useRealTimers();
    auth.logout(session.refreshToken);
    expect(await auth.authenticate(session.jwt)).toBeNull();
    expect(await auth.refresh(session.refreshToken)).toBeNull();
  });

  it("expires refresh sessions and revokes every session when an account is deleted", async () => {
    const account = (await auth.register("Alice", password))!;
    const session = await auth.createSession(account);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 31 * 24 * 60 * 60 * 1000);
    expect(await auth.refresh(session.refreshToken)).toBeNull();
    vi.useRealTimers();
    const another = await auth.createSession(account);
    store.deleteAccount(account.id);
    expect(await auth.authenticate(another.jwt)).toBeNull();
  });

  it("archives a match once, counts real statistics and applies local Elo once", async () => {
    const alice = (await auth.register("Alice", password))!;
    const bob = (await auth.register("Bobby", password))!;
    const record = recordFor(alice, bob);
    expect(store.archive(record)).toBe(true);
    expect(store.archive(record)).toBe(false);
    const aliceStats = store.profile(alice).stats.Ranked?.[RankedType.OneVOne];
    expect(aliceStats).toMatchObject({
      wins: 1n,
      losses: 0n,
      total: 1n,
      stats: { attacks: [12n, 4n], boats: { trans: [1n] }, peakTroops: 200n },
    });
    expect(store.profile(bob).stats.Ranked?.[RankedType.OneVOne]).toMatchObject(
      { wins: 0n, losses: 1n, total: 1n },
    );
    expect(store.rating(alice.publicId, "1v1")).toBe(1016);
    expect(store.rating(bob.publicId, "1v1")).toBe(984);
    expect(
      RankedLeaderboardResponseSchema.parse(store.leaderboard())["1v1"][0],
    ).toMatchObject({
      public_id: alice.publicId,
      accountUsername: "Alice",
      elo: 1016,
      total: 1,
    });
  });

  it("aggregates counter arrays without losing prior counters and separates unrated history", async () => {
    const alice = (await auth.register("Alice", password))!;
    const bob = (await auth.register("Bobby", password))!;
    const first = recordFor(alice, bob, { ranked: false });
    store.archive(first);
    const second = recordFor(alice, bob, { id: "aaaaaaab", ranked: false });
    second.info.players[0].stats = {
      attacks: [5n],
      units: { city: [2n] },
      peakTroops: 100n,
    };
    store.archive(second);
    const stats =
      store.profile(alice).stats.Public?.[first.info.config.gameMode]?.[
        first.info.config.difficulty
      ];
    expect(stats).toMatchObject({
      wins: 2n,
      total: 2n,
      stats: {
        attacks: [17n, 4n],
        boats: { trans: [1n] },
        units: { city: [2n] },
        peakTroops: 200n,
      },
    });
    expect(store.ratingSummary(alice.publicId, "1v1").games).toBe(0);
  });

  it("sums displayed lifetime counters and keeps the largest single received attack", async () => {
    const alice = (await auth.register("Alice", password))!;
    const bob = (await auth.register("Bobby", password))!;
    const first = recordFor(alice, bob);
    first.info.players[0].stats = {
      attacks: [12n, 4n, 0n, 80n],
      killedAt: 300n,
    };
    const second = recordFor(alice, bob, { id: "aaaaaaab" });
    second.info.players[0].stats = {
      attacks: [5n, 1n, 0n, 120n],
      killedAt: 400n,
    };
    store.archive(first);
    store.archive(second);
    expect(store.profile(alice).stats.Ranked?.["1v1"]?.stats).toMatchObject({
      attacks: [17n, 5n, 0n, 120n],
      killedAt: 700n,
    });
  });

  it("aggregates lifetime metrics without mixing final standings into the profile", () => {
    const alice = store.createProfile("Alice")!;
    const bob = store.createProfile("Bobby")!;
    const first = recordFor(alice, bob);
    first.info.players[0].stats = {
      betrayals: 2n,
      conquests: [1n, 2n],
      boats: { trans: [1n, 2n] },
      bombs: { abomb: [1n] },
      gold: [1n, 2n],
      units: { city: [1n, 2n], port: [1n] },
      alliances: [1n, 2n, 3n, 4n, 5n, 60n],
      donations: [5n, 2n],
      peakTroops: 200n,
      finalTiles: 35n,
      killedBy: "player01",
      deathPosition: 2,
      kills: [{ victim: "player02", tick: 20n }],
      spawnTile: 100,
    };
    const second = recordFor(alice, bob, { id: "aaaaaaab" });
    second.info.players[0].stats = {
      betrayals: 3n,
      conquests: [3n],
      boats: { trade: [3n], trans: [4n] },
      bombs: { hbomb: [2n] },
      gold: [3n],
      units: { city: [2n], wshp: [1n] },
      alliances: [2n, 1n, 3n, 2n, 4n, 70n],
      donations: [7n],
      peakTroops: 150n,
      finalTiles: 100n,
    };
    store.archive(first);
    store.archive(second);
    const stats = store.profile(alice).stats.Ranked?.["1v1"]?.stats;
    expect(stats).toMatchObject({
      betrayals: 5n,
      conquests: [4n, 2n],
      boats: { trans: [5n, 2n], trade: [3n] },
      bombs: { abomb: [1n], hbomb: [2n] },
      gold: [4n, 2n],
      units: { city: [3n, 2n], port: [1n], wshp: [1n] },
      alliances: [3n, 3n, 6n, 6n, 5n, 70n],
      donations: [12n, 2n],
      peakTroops: 200n,
    });
    for (const field of [
      "finalTiles",
      "killedBy",
      "deathPosition",
      "kills",
      "spawnTile",
    ])
      expect(stats).not.toHaveProperty(field);
    expect(store.game(first.info.gameID)?.info.players[0].stats).toEqual(
      first.info.players[0].stats,
    );
  });

  it.each([
    {
      name: "retains the worse proportional drawdown even when the next peak is larger",
      left: [100n, 100n, 40n],
      right: [200n, 200n, 100n],
      expected: [200n, 100n, 40n],
    },
    {
      name: "takes a worse drawdown as a pair",
      left: [100n, 100n, 40n],
      right: [300n, 80n, 16n],
      expected: [300n, 80n, 16n],
    },
    {
      name: "does not divide by a zero peak",
      left: [0n, 0n, 0n],
      right: [50n, 50n, 25n],
      expected: [50n, 50n, 25n],
    },
    {
      name: "accepts a peak without drawdown measurements",
      left: undefined,
      right: [50n],
      expected: [50n],
    },
    {
      name: "retains measurements when another game has no tiles",
      left: [50n, 40n, 20n],
      right: undefined,
      expected: [50n, 40n, 20n],
    },
  ])("$name", ({ left, right, expected }) => {
    const alice = store.createProfile("Alice")!;
    const bob = store.createProfile("Bobby")!;
    for (const [id, tiles] of [
      ["aaaaaaaa", left],
      ["aaaaaaab", right],
    ] as const) {
      const record = recordFor(alice, bob, { id });
      record.info.players[0].stats = { tiles } satisfies PlayerStats;
      store.archive(record);
    }
    expect(store.profile(alice).stats.Ranked?.["1v1"]?.stats?.tiles).toEqual(
      expected,
    );
  });

  it("stores incomplete and unagreed matches without awarding a rating", async () => {
    const alice = (await auth.register("Alice", password))!;
    const bob = (await auth.register("Bobby", password))!;
    store.archive(recordFor(alice, bob, { incomplete: true }));
    store.archive(recordFor(alice, bob, { id: "aaaaaaab", agreed: false }));
    expect(store.ratingSummary(alice.publicId, "1v1").games).toBe(0);
    expect(store.history(alice).results.map((game) => game.result)).toContain(
      "incomplete",
    );
  });

  it.each([undefined, false])(
    "keeps an unconfirmed multiplayer replay without awarding statistics (%s)",
    async (agreed) => {
      const alice = (await auth.register("Alice", password))!;
      const bob = (await auth.register("Bobby", password))!;
      const record = recordFor(alice, bob);
      record.info.statsAgreed = agreed;
      store.archive(record);
      expect(store.ratingSummary(alice.publicId, "1v1")).toEqual({
        elo: 1000,
        games: 0,
        wins: 0,
      });
      expect(store.ratingSummary(bob.publicId, "1v1").games).toBe(0);
      expect(store.profile(alice).stats).toEqual({});
      expect(store.history(alice).results).toMatchObject([
        { gameId: record.info.gameID, result: "incomplete" },
      ]);
      expect(store.game(record.info.gameID)?.turns).toEqual(record.turns);
    },
  );

  it("returns replay inputs while removing private identifiers, reports and friendships", async () => {
    const alice = (await auth.register("Alice", password))!;
    const bob = (await auth.register("Bobby", password))!;
    const record = recordFor(alice, bob);
    record.info.reports = [];
    store.archive(record);
    const replay = store.game(record.info.gameID)!;
    expect(
      replay.info.players.every((player) => player.persistentID === null),
    ).toBe(true);
    expect(replay.info.players[0]).not.toHaveProperty("friends");
    expect(replay.info).not.toHaveProperty("reports");
    expect(replay.turns).toEqual(record.turns);
    expect(GameRecordSchema.safeParse(replay).success).toBe(true);
    expect(store.profile(alice).stats.Ranked?.["1v1"]?.total).toBe(1n);
  });

  it("paginates and filters each player's game history", async () => {
    const alice = (await auth.register("Alice", password))!;
    const bob = (await auth.register("Bobby", password))!;
    store.archive(
      recordFor(alice, bob, { id: "aaaaaaaa", start: 1_800_000_000_000 }),
    );
    store.archive(
      recordFor(alice, bob, {
        id: "aaaaaaab",
        start: 1_800_000_001_000,
        ranked: false,
      }),
    );
    const first = store.history(alice, { limit: 1 });
    expect(first.results[0].gameId).toBe("aaaaaaab");
    const second = store.history(alice, {
      limit: 1,
      cursor: first.nextCursor!,
    });
    expect(second.results[0].gameId).toBe("aaaaaaaa");
    expect(second.nextCursor).toBeNull();
    expect(store.history(alice, { mode: "ranked" }).results).toHaveLength(1);
    expect(store.history(alice, { type: "singleplayer" }).results).toHaveLength(
      0,
    );
  });
});

describe("local HTTP API", () => {
  let store: LocalStore;
  let auth: LocalAuth;
  let api: ReturnType<typeof createLocalApi>;
  let base: string;

  beforeEach(async () => {
    store = new LocalStore(":memory:");
    auth = new LocalAuth({ store, issuer, audience: "localhost" });
    api = createLocalApi({
      store,
      auth,
      apiKey: serverKey,
      publicOrigin: origin,
    });
    await new Promise<void>((resolve) =>
      api.server.listen(0, "127.0.0.1", resolve),
    );
    const address = api.server.address();
    if (!address || typeof address === "string")
      throw new Error("API did not listen");
    base = `http://127.0.0.1:${address.port}`;
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    api.closeMatchmaking();
    api.server.closeAllConnections();
    await new Promise<void>((resolve) => api.server.close(() => resolve()));
    store.close();
  });

  const request = (
    path: string,
    method = "GET",
    body?: unknown,
    headers: Record<string, string> = {},
  ) => {
    const init: RequestInit = {
      method,
      headers: {
        ...headers,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
    };
    if (body !== undefined) init.body = JSON.stringify(body, replacer);
    return fetch(`${base}${path}`, init);
  };
  async function register(username: string) {
    const response = await request("/auth/register", "POST", {
      username,
      password,
    });
    expect(response.status).toBe(200);
    const { jwt, expiresIn } = await response.json();
    return {
      jwt: jwt as string,
      expiresIn: expiresIn as number,
      cookie: response.headers.get("set-cookie")!.split(";")[0],
      header: response.headers.get("set-cookie")!,
    };
  }

  it("registers, refreshes and logs out a local account", async () => {
    const session = await register("Alice");
    expect(session.expiresIn).toBe(3600);
    expect(session.header).toContain("HttpOnly");
    expect(session.header).toContain("SameSite=Strict");
    expect(session.header).toContain("Path=/local-api");
    const me = await request("/users/@me", "GET", undefined, {
      Authorization: `Bearer ${session.jwt}`,
    });
    expect(UserMeResponseSchema.parse(await me.json())).toMatchObject({
      user: { local: { username: "Alice" } },
      player: { username: "Alice", canCreatePublicLobbies: true },
    });
    const refreshed = await request("/auth/refresh", "POST", undefined, {
      Cookie: session.cookie,
      Origin: origin,
    });
    expect(refreshed.status).toBe(200);
    expect(
      await auth.authenticate((await refreshed.json()).jwt),
    ).not.toBeNull();
    expect(
      (
        await request("/auth/logout", "POST", undefined, {
          Cookie: session.cookie,
        })
      ).status,
    ).toBe(204);
    expect(
      (
        await request("/users/@me", "GET", undefined, {
          Authorization: `Bearer ${session.jwt}`,
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await request("/auth/refresh", "POST", undefined, {
          Cookie: session.cookie,
        })
      ).status,
    ).toBe(401);
  });

  it("admits a local session through the real game server token and account checks", async () => {
    const session = await register("Alice");
    vi.spyOn(ServerEnv, "apiBase").mockReturnValue(base);
    vi.spyOn(ServerEnv, "jwtIssuer").mockReturnValue(issuer);
    vi.spyOn(ServerEnv, "jwtAudience").mockReturnValue("localhost");
    const verified = await verifyClientToken(session.jwt);
    expect(verified.type).toBe("success");
    if (verified.type !== "success") throw new Error(verified.message);
    expect(verified.claims?.provider).toBe("local");
    const profile = await getUserMe(session.jwt);
    expect(profile).toMatchObject({
      type: "success",
      response: { user: { local: { username: "Alice" } } },
    });
    await request("/auth/logout", "POST", undefined, {
      Cookie: session.cookie,
    });
    expect(await getUserMe(session.jwt)).toMatchObject({
      type: "error",
      status: 401,
    });
  });

  it("rejects invalid credentials, duplicate registration and cross-origin writes", async () => {
    await register("Alice");
    expect(
      (await request("/auth/register", "POST", { username: "ALICE", password }))
        .status,
    ).toBe(409);
    expect(
      (
        await request("/auth/register", "POST", {
          username: "x",
          password: "short",
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request("/auth/login", "POST", {
          username: "Alice",
          password: "wrong-password",
        })
      ).status,
    ).toBe(401);
    expect(
      (await request("/auth/login", "POST", { username: "alice", password }))
        .status,
    ).toBe(200);
    expect(
      (
        await request(
          "/auth/register",
          "POST",
          { username: "Charlie", password },
          { Origin: "http://outside.example" },
        )
      ).status,
    ).toBe(403);
    expect((await request("/auth/refresh", "POST")).status).toBe(401);
  });

  it("authorizes server archives, validates records and exposes actual local profiles", async () => {
    const a = await register("Alice");
    const b = await register("Bobby");
    const alice = (await auth.authenticate(a.jwt))!;
    const bob = (await auth.authenticate(b.jwt))!;
    const record = recordFor(alice, bob);
    expect((await request("/game/aaaaaaaa", "POST", record)).status).toBe(401);
    expect(
      (await request("/game/aaaaaaaa", "POST", {}, { "x-api-key": serverKey }))
        .status,
    ).toBe(400);
    expect(
      (
        await request("/game/aaaaaaab", "POST", record, {
          "x-api-key": serverKey,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request("/game/aaaaaaaa", "POST", record, {
          "x-api-key": serverKey,
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await request("/game/aaaaaaaa", "POST", record, {
          "x-api-key": serverKey,
        })
      ).status,
    ).toBe(409);
    const replay = GameRecordSchema.parse(
      await (await request("/game/aaaaaaaa")).json(),
    );
    expect(replay.info.players[0].persistentID).toBeNull();
    const profile = PlayerProfileSchema.parse(
      await (await request(`/public/player/${alice.publicId}`)).json(),
    );
    expect(profile.stats.Ranked?.["1v1"]?.wins).toBe(1n);
    const history = PublicPlayerGamesResponseSchema.parse(
      await (
        await request(`/public/player/${alice.publicId}/games?filter=ranked`)
      ).json(),
    );
    expect(history.results[0]).toMatchObject({
      gameId: "aaaaaaaa",
      result: "victory",
      durationSeconds: 30,
    });
  });

  it("accepts an authenticated compressed singleplayer record only for its owner", async () => {
    const session = await register("Alice");
    const account = (await auth.authenticate(session.jwt))!;
    const record = recordFor(account, account, { ranked: false });
    record.info.players = record.info.players.slice(0, 1);
    record.info.config.gameType = GameType.Singleplayer;
    const send = () =>
      fetch(`${base}/archive_singleplayer_game`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Encoding": "gzip",
          Authorization: `Bearer ${session.jwt}`,
        },
        body: gzipSync(JSON.stringify(record, replacer)),
      });
    expect((await send()).status).toBe(201);
    expect(store.profile(account).stats.Singleplayer).toBeDefined();
    record.info.players[0].persistentID =
      "00000000-0000-4000-8000-000000000000";
    expect((await send()).status).toBe(400);
  });

  it("keeps snapshots private until shared and enforces save ownership", async () => {
    const alice = await register("Alice");
    const bob = await register("Bobby");
    const bytes = gzipSync(Buffer.from("test snapshot bytes"));
    const uploaded = await fetch(
      `${base}/users/@me/saved_games?name=Campaign&map=World&tick=100`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/gzip",
          Authorization: `Bearer ${alice.jwt}`,
        },
        body: bytes,
      },
    );
    expect(uploaded.status).toBe(201);
    const save = await uploaded.json();
    expect((await request(`/public/saved_games/${save.id}`)).status).toBe(404);
    expect(
      (
        await request(
          `/users/@me/saved_games/${save.id}/data`,
          "GET",
          undefined,
          { Authorization: `Bearer ${bob.jwt}` },
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await request(
          `/users/@me/saved_games/${save.id}`,
          "PATCH",
          { public: true },
          { Authorization: `Bearer ${alice.jwt}` },
        )
      ).status,
    ).toBe(200);
    const downloaded = await request(`/public/saved_games/${save.id}/data`);
    expect(
      gunzipSync(Buffer.from(await downloaded.arrayBuffer())).toString(),
    ).toBe("test snapshot bytes");
    expect(
      (
        await request(
          `/users/@me/saved_games/${save.id}`,
          "DELETE",
          undefined,
          { Authorization: `Bearer ${bob.jwt}` },
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await request(
          `/users/@me/saved_games/${save.id}`,
          "DELETE",
          undefined,
          { Authorization: `Bearer ${alice.jwt}` },
        )
      ).status,
    ).toBe(204);
  });

  it("changes local usernames and privacy settings and deletes cookie-authenticated accounts", async () => {
    const alice = await register("Alice");
    await register("Bobby");
    const headers = { Authorization: `Bearer ${alice.jwt}` };
    expect(
      (
        await request(
          "/users/@me/username",
          "PUT",
          { username: "Bobby" },
          headers,
        )
      ).status,
    ).toBe(409);
    const renamed = await request(
      "/users/@me/username",
      "PUT",
      { username: "Alicia" },
      headers,
    );
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toMatchObject({
      username: "Alicia",
      bareClaim: "claimed",
    });
    const me = await request("/users/@me", "GET", undefined, headers);
    expect(await me.json()).toMatchObject({
      user: {
        profile: { displayName: "Alicia" },
        local: { username: "Alice" },
      },
      player: { username: "Alicia" },
    });
    expect(await auth.login("Alice", password)).not.toBeNull();
    expect(await auth.login("Alicia", password)).toBeNull();
    expect(
      (
        await request(
          "/users/@me/level_visibility",
          "PUT",
          { hidden: true },
          headers,
        )
      ).status,
    ).toBe(200);
    expect((await auth.authenticate(alice.jwt))?.levelHidden).toBe(true);
    expect(
      (
        await request("/users/@me", "DELETE", undefined, {
          Cookie: alice.cookie,
        })
      ).status,
    ).toBe(204);
    expect(await auth.authenticate(alice.jwt)).toBeNull();
  });

  it("serves a profile-only local session without inventing a password login identity", async () => {
    const profile = store.createProfile("Alice")!;
    store.linkOidcIdentity(profile.id, "https://identity.local", "Subject-001");
    const session = await auth.createSession(profile);
    const response = await request("/users/@me", "GET", undefined, {
      Authorization: `Bearer ${session.jwt}`,
    });
    const me = UserMeResponseSchema.parse(await response.json());
    expect(response.status).toBe(200);
    expect(me.user.profile).toEqual({ displayName: "Alice" });
    expect(me.user).not.toHaveProperty("local");
    expect(me.player.publicId).toBe(profile.publicId);
  });

  it("serves local startup metadata and rejects unavailable or malformed requests", async () => {
    expect((await request("/health")).status).toBe(200);
    expect(
      CosmeticsSchema.safeParse(await (await request("/cosmetics.json")).json())
        .success,
    ).toBe(true);
    expect((await request("/reserved_clan_tags")).status).toBe(401);
    expect(
      await (
        await request("/reserved_clan_tags", "GET", undefined, {
          "x-api-key": serverKey,
        })
      ).json(),
    ).toEqual([]);
    expect(
      await (
        await request(
          "/custom_tribes",
          "POST",
          { players: [] },
          { "x-api-key": serverKey },
        )
      ).json(),
    ).toEqual({ tribes: [] });
    expect(
      (
        await request(
          "/join_verify",
          "POST",
          { username: "Alice", clanTag: null },
          { "x-api-key": serverKey },
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await request(
          "/join_verify",
          "POST",
          { username: "<bad>", clanTag: null },
          { "x-api-key": serverKey },
        )
      ).status,
    ).toBe(400);
    expect((await request("/payments/checkout", "POST", {})).status).toBe(404);
    const invalid = await fetch(`${base}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{",
    });
    expect(invalid.status).toBe(400);
  });
});

describe("local public origin", () => {
  it("accepts HTTP origins with ports and refuses paths or credentials", () => {
    expect(localPublicOrigin("http://192.168.8.100:18080/")).toBe(
      "http://192.168.8.100:18080",
    );
    expect(() => localPublicOrigin(undefined)).toThrow("PUBLIC_ORIGIN not set");
    for (const invalid of [
      "ftp://server",
      "https://server/path",
      "https://user:password@server",
      "https://server?query=yes",
    ])
      expect(() => localPublicOrigin(invalid)).toThrow();
  });
});
