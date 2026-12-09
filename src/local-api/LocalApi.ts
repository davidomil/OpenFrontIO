import { GameType } from "@openfront/engine-api/game/GameTypes";
import { GAME_ID_REGEX, UsernameSchema } from "@openfront/engine-api/Schemas";
import {
  PutUsernameResponseSchema,
  SavedGamesListResponseSchema,
  UserMeResponseSchema,
} from "@openfront/shared/ApiSchemas";
import { CosmeticsSchema } from "@openfront/shared/CosmeticSchemas";
import { replacer } from "@openfront/shared/SharedUtil";
import { GameRecordSchema } from "@openfront/shared/WireSchemas";
import express, {
  type Request,
  type RequestHandler,
  type Response,
} from "express";
import rateLimit from "express-rate-limit";
import { createHash } from "node:crypto";
import http from "node:http";
import { gunzipSync } from "node:zlib";
import { z } from "zod";
import {
  LocalAuth,
  SESSION_COOKIE,
  SESSION_SECONDS,
  type LocalSession,
} from "./LocalAuth";
import { attachLocalMatchmaking } from "./LocalMatchmaking";
import { LocalCredentialsSchema, LocalUsernameSchema } from "./LocalSchemas";
import { LocalStore, type LocalAccount } from "./LocalStore";
import type { ProxyIdentity, ProxySso } from "./ProxySso";

export interface LocalApiOptions {
  store: LocalStore;
  auth: LocalAuth;
  apiKey: string;
  publicOrigin: string;
  proxySso?: ProxySso;
}

const catalog = CosmeticsSchema.parse({ patterns: {}, flags: {} });
const saveUpdate = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    public: z.boolean().optional(),
  })
  .strict();
const saveMetadata = z.object({
  name: z.string().trim().min(1).max(80),
  map: z.string().min(1).max(100),
  tick: z.coerce.number().int().nonnegative(),
});

export function createLocalApi(options: LocalApiOptions) {
  const { store, auth, apiKey, publicOrigin, proxySso } = options;
  if (!apiKey) throw new Error("API_KEY not set");
  const app = express();
  const server = http.createServer(app);
  app.disable("x-powered-by");
  app.set("trust proxy", "loopback");
  app.set("json replacer", replacer);
  app.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    next();
  });
  app.use((req, res, next) => {
    if (
      !["GET", "HEAD", "OPTIONS"].includes(req.method) &&
      req.get("Origin") &&
      req.get("Origin") !== publicOrigin
    ) {
      res.status(403).json({ error: "Request origin is not allowed" });
      return;
    }
    next();
  });
  app.use(express.json({ limit: "64mb" }));

  const internalRequest = (req: Request): boolean =>
    ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(
      req.socket.remoteAddress ?? "",
    ) && req.get("x-api-key") === apiKey;
  const internal: RequestHandler = (req, res, next) => {
    if (!internalRequest(req)) {
      res.status(401).json({ error: "Invalid server key" });
      return;
    }
    next();
  };
  const matchesProxyIdentity = (
    req: Request,
    res: Response,
    account: LocalAccount,
  ): boolean => {
    if (!proxySso || internalRequest(req)) return true;
    const identity: ProxyIdentity | undefined = res.locals.proxyIdentity;
    return (
      identity !== undefined &&
      store.accountByOidcIdentity(identity.issuer, identity.subject)?.id ===
        account.id
    );
  };
  const signedIn: RequestHandler = async (req, res, next) => {
    const token = req.get("Authorization")?.replace(/^Bearer /, "") ?? "";
    const account = await auth.authenticate(token);
    if (!account || !matchesProxyIdentity(req, res, account)) {
      res.status(401).json({ error: "Sign in required" });
      return;
    }
    res.locals.account = account;
    next();
  };
  const currentAccount = (res: Response): LocalAccount => res.locals.account;
  const cookieOptions = {
    httpOnly: true,
    sameSite: "strict" as const,
    secure: publicOrigin.startsWith("https:"),
    path: "/local-api",
    maxAge: SESSION_SECONDS * 1000,
  };
  const respondSession = (res: Response, session: LocalSession) => {
    res.cookie(SESSION_COOKIE, session.refreshToken, cookieOptions);
    res.json({ jwt: session.jwt, expiresIn: session.expiresIn });
  };
  const clearSession = (res: Response) =>
    res.clearCookie(SESSION_COOKIE, { ...cookieOptions, maxAge: undefined });

  app.get("/health", (_req, res) => res.json({ status: "ok" }));
  app.get("/.well-known/jwks.json", (_req, res) => res.json(auth.jwks));
  app.use(["/auth/register", "/auth/login"], (_req, res, next) => {
    if (proxySso)
      return res.status(404).json({ error: "Password sign-in is disabled" });
    next();
  });
  app.use(async (req, res, next) => {
    if (!proxySso || internalRequest(req)) return next();
    const identity = await proxySso.authenticate(req.headers);
    if (!identity)
      return res.status(401).json({ error: "SSO sign-in required" });
    res.locals.proxyIdentity = identity;
    next();
  });
  app.use(
    ["/auth/register", "/auth/login"],
    rateLimit({
      windowMs: 60_000,
      limit: 30,
      standardHeaders: true,
      legacyHeaders: false,
    }),
  );
  app.post("/auth/register", async (req, res) => {
    const result = LocalCredentialsSchema.safeParse(req.body);
    if (!result.success)
      return res.status(400).json({
        error:
          "Use a username of 3–20 letters, numbers, spaces, underscores or hyphens and a password of 8–128 characters",
      });
    const account = await auth.register(
      result.data.username,
      result.data.password,
    );
    if (!account)
      return res.status(409).json({ error: "Username is already taken" });
    respondSession(res, await auth.createSession(account));
  });
  app.post("/auth/login", async (req, res) => {
    const result = LocalCredentialsSchema.safeParse(req.body);
    if (!result.success)
      return res
        .status(400)
        .json({ error: "Enter a valid username and password" });
    const account = await auth.login(
      result.data.username,
      result.data.password,
    );
    if (!account)
      return res.status(401).json({ error: "Invalid username or password" });
    respondSession(res, await auth.createSession(account));
  });
  app.post("/auth/refresh", async (req, res) => {
    const token = sessionCookie(req);
    let session = token ? await auth.refresh(token) : null;
    if (proxySso) {
      const identity: ProxyIdentity | undefined = res.locals.proxyIdentity;
      if (!identity)
        return res.status(401).json({ error: "SSO sign-in required" });
      let account = store.accountByOidcIdentity(
        identity.issuer,
        identity.subject,
      );
      if (!account) {
        const username = LocalUsernameSchema.safeParse(identity.username);
        account = username.success
          ? store.findOrCreateOidcProfile(
              identity.issuer,
              identity.subject,
              username.data,
            )
          : null;
        if (!account)
          return res.status(409).json({
            error: "SSO profile requires a valid, available display name",
          });
      }
      const previous = session ? await auth.authenticate(session.jwt) : null;
      if (previous?.id !== account.id) {
        if (token) auth.logout(token);
        session = await auth.createSession(account);
      }
    }
    if (!session) {
      clearSession(res);
      return res.status(401).json({ error: "Session expired" });
    }
    respondSession(res, session);
  });
  app.post("/auth/logout", (req, res) => {
    const token = sessionCookie(req);
    if (token) auth.logout(token);
    clearSession(res);
    res.status(204).end();
  });
  app.get("/users/@me", signedIn, (_req, res) => {
    const account = currentAccount(res);
    const local = store.passwordIdentity(account.id);
    res.json(
      UserMeResponseSchema.parse({
        user: {
          profile: { displayName: account.username },
          ...(local ? { local } : {}),
        },
        player: {
          publicId: account.publicId,
          username: account.username,
          usernameBase: account.username,
          usernameDiscriminator: "0000",
          usernameStatus: "indefinite",
          nextUsernameChangeAt: null,
          adfree: true,
          canCreatePublicLobbies: true,
          trustTier: "trusted",
          scenarioEditor: false,
          flares: [],
          achievements: { singleplayerMap: [], player: [] },
          friends: [],
          subscription: null,
          levelHidden: account.levelHidden,
          searchHidden: account.searchHidden,
          leaderboard: {
            oneVone: store.ratingSummary(account.publicId, "1v1"),
            twoVtwo: store.ratingSummary(account.publicId, "2v2"),
          },
        },
      }),
    );
  });
  app.delete("/users/@me", (req, res) => {
    if (proxySso)
      return res.status(403).json({
        error: "Managed SSO account deletion is unavailable",
      });
    const account = store.sessionAccount(
      sessionCookie(req) ? sessionTokenHash(sessionCookie(req)!) : "",
    );
    if (!account) return res.status(401).json({ error: "Sign in required" });
    store.deleteAccount(account.id);
    clearSession(res);
    res.status(204).end();
  });
  app.put("/users/@me/username", signedIn, (req, res) => {
    const input = LocalUsernameSchema.safeParse(req.body?.username);
    if (!input.success)
      return res.status(400).json({ code: "invalid_username" });
    const account = store.renameAccount(currentAccount(res).id, input.data);
    if (!account) return res.status(409).json({ code: "username_taken" });
    res.json(
      PutUsernameResponseSchema.parse({
        username: account.username,
        base: account.username,
        discriminator: "0000",
        usernameStatus: "indefinite",
        nextUsernameChangeAt: null,
        bareClaim: "claimed",
      }),
    );
  });
  for (const [path, column] of [
    ["level_visibility", "level_hidden"],
    ["search_visibility", "search_hidden"],
  ] as const) {
    app.put(`/users/@me/${path}`, signedIn, (req, res) => {
      const input = z.object({ hidden: z.boolean() }).safeParse(req.body);
      if (!input.success)
        return res.status(400).json({ error: "hidden must be a boolean" });
      store.setVisibility(currentAccount(res).id, column, input.data.hidden);
      res.json({ hidden: input.data.hidden });
    });
  }
  app.post(
    ["/users/@me/notices", "/users/@me/messages/seen"],
    signedIn,
    (_req, res) => res.status(204).end(),
  );
  app.get("/cosmetics.json", (_req, res) => res.json(catalog));
  app.get("/reserved_clan_tags", internal, (_req, res) => res.json([]));
  app.get("/map_weights", internal, (_req, res) => res.json({ maps: {} }));
  app.post("/custom_tribes", internal, (_req, res) => res.json({ tribes: [] }));
  app.post("/join_verify", internal, (req, res) => {
    const input = z
      .object({ username: UsernameSchema, clanTag: z.string().nullable() })
      .safeParse(req.body);
    if (!input.success)
      return res.status(400).json({ error: "Invalid player identity" });
    res.json({ status: "approved", ...input.data });
  });
  app.post("/cluster/checkin", internal, (_req, res) =>
    res.json({ state: "open" }),
  );
  app.get("/news.json", (_req, res) => res.json([]));
  app.get("/experiments", (_req, res) =>
    res.json({ assignments: [], catalogCohort: null }),
  );

  app.post("/game/:id", internal, (req, res) => {
    const parsed = GameRecordSchema.safeParse(req.body);
    if (
      !parsed.success ||
      !GAME_ID_REGEX.test(String(req.params.id)) ||
      parsed.data.info.gameID !== req.params.id
    )
      return res.status(400).json({ error: "Invalid game record" });
    res
      .status(store.archive(parsed.data) ? 201 : 409)
      .json({ gameId: parsed.data.info.gameID });
  });
  app.post("/archive_singleplayer_game", signedIn, (req, res) => {
    const parsed = GameRecordSchema.safeParse(req.body);
    const account = currentAccount(res);
    if (
      !parsed.success ||
      parsed.data.info.config.gameType !== GameType.Singleplayer ||
      parsed.data.info.players.length !== 1 ||
      parsed.data.info.players[0].persistentID !== account.id
    )
      return res.status(400).json({ error: "Invalid singleplayer record" });
    res
      .status(store.archive(parsed.data) ? 201 : 409)
      .json({ gameId: parsed.data.info.gameID });
  });
  app.get("/game/:id", (req, res) => {
    if (!GAME_ID_REGEX.test(String(req.params.id)))
      return res.status(400).json({ error: "Invalid game ID" });
    const record = store.game(String(req.params.id));
    if (!record) return res.status(404).json({ error: "Game not found" });
    res.json(record);
  });
  app.get(["/player/:id", "/public/player/:id"], (req, res) => {
    const account = store.accountByPublicId(String(req.params.id));
    if (!account) return res.status(404).json({ error: "Player not found" });
    res.json(store.profile(account));
  });
  app.get("/public/player/:id/games", (req, res) => {
    const account = store.accountByPublicId(String(req.params.id));
    if (!account) return res.status(404).json({ error: "Player not found" });
    const input = z
      .object({
        cursor: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
        filter: z.enum(["ffa", "team", "hvn", "ranked"]).optional(),
        type: z.enum(["public", "private", "singleplayer"]).optional(),
      })
      .safeParse(req.query);
    if (!input.success)
      return res.status(400).json({ error: "Invalid history filter" });
    res.json(
      store.history(account, { ...input.data, mode: input.data.filter }),
    );
  });
  app.get("/leaderboard/ranked", (_req, res) => res.json(store.leaderboard()));
  app.get(
    ["/leaderboard/ranked/ffa/all", "/leaderboard/ranked/ffa/:rank"],
    (_req, res) => res.json({ players: store.leaderboard().ffa }),
  );

  app.get("/users/@me/saved_games", signedIn, (_req, res) =>
    res.json(
      SavedGamesListResponseSchema.parse({
        savedGames: store.listSavedGames(currentAccount(res).id),
      }),
    ),
  );
  app.post(
    "/users/@me/saved_games",
    signedIn,
    express.raw({ type: "application/gzip", limit: "16mb", inflate: false }),
    (req, res) => {
      const input = saveMetadata.safeParse(req.query);
      if (!input.success || !Buffer.isBuffer(req.body))
        return res.status(400).json({ error: "Invalid save" });
      try {
        gunzipSync(req.body, { maxOutputLength: 64 * 1024 * 1024 });
      } catch {
        return res
          .status(400)
          .json({ error: "Invalid or oversized gzip snapshot" });
      }
      const account = currentAccount(res);
      if (store.listSavedGames(account.id).length >= 20)
        return res.status(409).json({ error: "Save limit reached" });
      res.status(201).json(store.saveGame(account.id, req.body, input.data));
    },
  );
  app.patch("/users/@me/saved_games/:id", signedIn, (req, res) => {
    const input = saveUpdate.safeParse(req.body);
    if (!input.success)
      return res.status(400).json({ error: "Invalid save update" });
    const save = store.updateSavedGame(
      String(req.params.id),
      currentAccount(res).id,
      input.data,
    );
    if (!save) return res.status(404).json({ error: "Save not found" });
    res.json(save);
  });
  app.delete("/users/@me/saved_games/:id", signedIn, (req, res) => {
    if (!store.deleteSavedGame(String(req.params.id), currentAccount(res).id))
      return res.status(404).json({ error: "Save not found" });
    res.status(204).end();
  });
  for (const isPublic of [false, true]) {
    const prefix = isPublic
      ? "/public/saved_games/:id"
      : "/users/@me/saved_games/:id";
    const check: RequestHandler[] = isPublic ? [] : [signedIn];
    for (const data of [false, true]) {
      app.get(`${prefix}${data ? "/data" : ""}`, ...check, (req, res) => {
        const save = store.savedGame(
          String(req.params.id),
          isPublic ? undefined : currentAccount(res).id,
        );
        if (!save) return res.status(404).json({ error: "Save not found" });
        if (data) res.type("application/gzip").send(Buffer.from(save.data));
        else res.json(save.meta);
      });
    }
  }

  const closeMatchmaking = attachLocalMatchmaking({
    app,
    server,
    auth,
    store,
    apiKey,
    proxyAccount: proxySso
      ? async (req) => {
          const identity = await proxySso.authenticate(req.headers);
          return identity
            ? store.accountByOidcIdentity(identity.issuer, identity.subject)
            : null;
        }
      : undefined,
  });
  app.use((_req, res) =>
    res
      .status(404)
      .json({ error: "Endpoint not available on this local server" }),
  );
  app.use(
    (
      error: unknown,
      _req: Request,
      res: Response,
      _next: express.NextFunction,
    ) => {
      if (
        error instanceof SyntaxError ||
        (error as { type?: string }).type === "entity.parse.failed"
      )
        return res.status(400).json({ error: "Invalid JSON" });
      if ((error as { status?: number }).status === 413)
        return res.status(413).json({ error: "Request is too large" });
      console.error(
        "Local API request failed",
        error instanceof Error ? error.message : "Unknown error",
      );
      res.status(500).json({ error: "Local request failed" });
    },
  );
  return { app, server, closeMatchmaking };
}

function sessionCookie(req: Request): string | null {
  const cookie = req
    .get("Cookie")
    ?.split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${SESSION_COOKIE}=`));
  const token = cookie?.slice(SESSION_COOKIE.length + 1);
  return token && /^[a-zA-Z0-9_-]{43}$/.test(token) ? token : null;
}

function sessionTokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
