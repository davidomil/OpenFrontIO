import { SignJWT } from "jose";
import { once } from "node:events";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { createLocalApi } from "../../src/local-api/LocalApi";
import { LocalAuth } from "../../src/local-api/LocalAuth";
import { LocalStore } from "../../src/local-api/LocalStore";
import { ProxySso } from "../../src/local-api/ProxySso";

const origin = "https://games.example";
const apiKey = "synthetic-internal-worker-key";
const options = {
  issuer: "https://sso.example/application/o/openfront/",
  audience: "openfront-proxy-client",
  group: "openfront-users",
  application: "openfront",
  clientSecret: "synthetic-client-secret-for-proxy-signatures",
  proxyKey: "synthetic-independent-gateway-channel-secret",
};
type Session = { jwt: string; cookie: string };

describe("proxy SSO local API", () => {
  let store: LocalStore;
  let auth: LocalAuth;
  let api: ReturnType<typeof createLocalApi>;
  let base: string;
  const sockets: WebSocket[] = [];

  beforeEach(async () => {
    store = new LocalStore(":memory:");
    auth = new LocalAuth({
      store,
      issuer: `${origin}/local-api`,
      audience: "localhost",
    });
    api = createLocalApi({
      store,
      auth,
      apiKey,
      publicOrigin: origin,
      proxySso: new ProxySso(options),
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
    for (const socket of sockets.splice(0)) socket.terminate();
    api.closeMatchmaking();
    api.server.closeAllConnections();
    await new Promise<void>((resolve) => api.server.close(() => resolve()));
    store.close();
  });

  async function headers(subject = "alice", username?: string) {
    const jwt = await new SignJWT({
      groups: [options.group],
      preferred_username: username,
      email: "same@example.test",
    })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer(options.issuer)
      .setAudience(options.audience)
      .setSubject(subject)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(new TextEncoder().encode(options.clientSecret));
    return {
      "X-OpenFront-Proxy-Key": options.proxyKey,
      "X-Authentik-Jwt": jwt,
      "X-Authentik-Meta-App": options.application,
    };
  }
  function request(
    path: string,
    method = "GET",
    extra: Record<string, string> = {},
    body?: unknown,
  ) {
    return fetch(`${base}${path}`, {
      method,
      headers: {
        ...extra,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
  async function signIn(
    subject = "alice",
    username = "Alice",
    cookie?: string,
  ): Promise<Session> {
    const response = await request("/auth/refresh", "POST", {
      ...(await headers(subject, username)),
      ...(cookie ? { Cookie: cookie } : {}),
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.expiresIn).toBe(3600);
    return {
      jwt: body.jwt,
      cookie: response.headers.get("set-cookie")!.split(";")[0],
    };
  }

  it("creates a separate native profile at first refresh and reuses it", async () => {
    const session = await signIn();
    const profile = store.accountByOidcIdentity(options.issuer, "alice")!;
    expect(profile.username).toBe("Alice");
    expect(store.passwordIdentity(profile.id)).toBeNull();
    const repeat = await signIn("alice", "Renamed upstream", session.cookie);
    expect(repeat.cookie).toBe(session.cookie);
    expect(await auth.authenticate(repeat.jwt)).toEqual(profile);
    const response = await request("/users/@me", "GET", {
      ...(await headers()),
      Authorization: `Bearer ${repeat.jwt}`,
    });
    expect(response.status).toBe(200);
    expect((await response.json()).user).toEqual({
      profile: { displayName: "Alice" },
    });
  });

  it("never adopts an existing profile by matching name or email", async () => {
    const original = store.createProfile("Alice")!;
    const denied = await request(
      "/auth/refresh",
      "POST",
      await headers("alice", "Alice"),
    );
    expect(denied.status).toBe(409);
    expect(await denied.json()).toHaveProperty("error");
    expect(store.accountByOidcIdentity(options.issuer, "alice")).toBeNull();
    expect(store.accountById(original.id)).toEqual(original);
    const bob = await signIn("bob", "Bobby");
    const carol = await signIn("carol", "Carol");
    expect((await auth.authenticate(bob.jwt))?.id).not.toBe(
      (await auth.authenticate(carol.jwt))?.id,
    );
  });

  it("retains a player-chosen local name across SSO refresh", async () => {
    const session = await signIn();
    const renamed = await request(
      "/users/@me/username",
      "PUT",
      {
        ...(await headers()),
        Authorization: `Bearer ${session.jwt}`,
      },
      { username: "Alicia" },
    );
    expect(renamed.status).toBe(200);
    const refreshed = await signIn("alice", "Alice", session.cookie);
    expect((await auth.authenticate(refreshed.jwt))?.username).toBe("Alicia");
  });

  it.each([undefined, "x", "invalid/name"])(
    "rejects an unavailable initial display name %s",
    async (name) => {
      const response = await request(
        "/auth/refresh",
        "POST",
        await headers("alice", name),
      );
      expect(response.status).toBe(409);
      expect(store.accountByOidcIdentity(options.issuer, "alice")).toBeNull();
    },
  );

  it.each(["/auth/login", "/auth/register"])(
    "disables password endpoint %s",
    async (path) => {
      const response = await request(path, "POST", await headers(), {
        username: "Alice",
        password: "valid-password",
      });
      expect(response.status).toBe(404);
      expect(store.credentials("Alice")).toBeNull();
    },
  );

  it("requires current proxy admission despite a local bearer or cookie", async () => {
    const session = await signIn();
    expect(
      (
        await request("/users/@me", "GET", {
          Authorization: `Bearer ${session.jwt}`,
        })
      ).status,
    ).toBe(401);
    expect((await request("/users/@me", "GET", await headers())).status).toBe(
      401,
    );
    expect(
      (await request("/auth/refresh", "POST", { Cookie: session.cookie }))
        .status,
    ).toBe(401);
    expect(
      (await request("/users/@me", "DELETE", { Cookie: session.cookie }))
        .status,
    ).toBe(401);
  });

  it("rejects a local bearer for another asserted profile on reads and writes", async () => {
    const alice = await signIn();
    await signIn("bob", "Bobby");
    const mismatched = {
      ...(await headers("bob", "Bobby")),
      Authorization: `Bearer ${alice.jwt}`,
    };
    for (const [path, method, body] of [
      ["/users/@me", "GET", undefined],
      ["/users/@me/saved_games", "GET", undefined],
      ["/users/@me/username", "PUT", { username: "Impostor" }],
    ] as const) {
      expect((await request(path, method, mismatched, body)).status).toBe(401);
    }
    expect(store.accountByOidcIdentity(options.issuer, "alice")?.username).toBe(
      "Alice",
    );
  });

  it("replaces a cookie from another profile and revokes that local session", async () => {
    const alice = await signIn();
    const bob = await signIn("bob", "Bobby", alice.cookie);
    expect(bob.cookie).not.toBe(alice.cookie);
    expect(await auth.authenticate(alice.jwt)).toBeNull();
    expect((await auth.authenticate(bob.jwt))?.username).toBe("Bobby");
  });

  it("preserves separately keyed internal loopback account lookup", async () => {
    const session = await signIn();
    expect(
      (
        await request("/users/@me", "GET", {
          "x-api-key": apiKey,
          Authorization: `Bearer ${session.jwt}`,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await request("/users/@me", "GET", {
          "x-api-key": "wrong",
          Authorization: `Bearer ${session.jwt}`,
        })
      ).status,
    ).toBe(401);
    expect(
      (await request("/reserved_clan_tags", "GET", { "x-api-key": apiKey }))
        .status,
    ).toBe(200);
  });

  it("revokes the native session on logout", async () => {
    const session = await signIn();
    const response = await request("/auth/logout", "POST", {
      ...(await headers()),
      Cookie: session.cookie,
    });
    expect(response.status).toBe(204);
    expect(response.headers.get("set-cookie")).toContain(
      "Expires=Thu, 01 Jan 1970",
    );
    expect(await auth.authenticate(session.jwt)).toBeNull();
  });

  it.each([true, false])(
    "preserves a managed SSO profile and session when deletion is denied (cookie=%s)",
    async (sendCookie) => {
      const alice = await signIn();
      const profile = (await auth.authenticate(alice.jwt))!;
      const denied = await request("/users/@me", "DELETE", {
        ...(await headers()),
        ...(sendCookie ? { Cookie: alice.cookie } : {}),
      });
      expect(denied.status).toBe(403);
      expect(await denied.json()).toEqual({
        error: "Managed SSO account deletion is unavailable",
      });
      expect(denied.headers.get("set-cookie")).toBeNull();
      expect(store.accountById(profile.id)).toEqual(profile);
      expect(store.accountByOidcIdentity(options.issuer, "alice")).toEqual(
        profile,
      );
      expect(await auth.authenticate(alice.jwt)).toEqual(profile);
      const refreshed = await signIn("alice", "Alice", alice.cookie);
      expect(refreshed.cookie).toBe(alice.cookie);
      expect(await auth.authenticate(refreshed.jwt)).toEqual(profile);
    },
  );

  async function queueConnection(extra: Record<string, string> = {}) {
    const socket = new WebSocket(
      `${base.replace("http", "ws")}/matchmaking/join?mode=1v1`,
      { headers: extra },
    );
    sockets.push(socket);
    socket.on("error", () => {});
    await once(socket, "open");
    return socket;
  }

  it("requires proxy admission before upgrading a matchmaking socket", async () => {
    await expect(queueConnection()).rejects.toThrow(
      "Unexpected server response: 401",
    );
  });

  it("binds the matchmaking bearer to the identity asserted at upgrade", async () => {
    const alice = await signIn();
    const bob = await signIn("bob", "Bobby");
    const mismatch = await queueConnection(await headers("bob"));
    const rejected = once(mismatch, "close");
    mismatch.send(JSON.stringify({ type: "join", jwt: alice.jwt }));
    expect((await rejected)[0]).toBe(4001);
    const accepted = await queueConnection(await headers("bob"));
    const message = once(accepted, "message");
    accepted.send(JSON.stringify({ type: "join", jwt: bob.jwt }));
    expect(JSON.parse(String((await message)[0]))).toEqual({
      type: "queue-size",
      count: 1,
    });
  });
});
