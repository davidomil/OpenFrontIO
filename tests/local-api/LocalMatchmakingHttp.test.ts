import express from "express";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { attachLocalMatchmaking } from "../../src/local-api/LocalMatchmaking";

describe("local matchmaking transport", () => {
  let server: ReturnType<typeof createServer>;
  let base: string;
  let stop: () => void;
  const clients: WebSocket[] = [];
  const version = "a".repeat(40);
  const apiKey = "private-worker-key";
  const auth = {
    authenticate: vi.fn(async (token: string) =>
      token.startsWith("player-")
        ? {
            id: token,
            publicId: token,
            username: token,
            createdAt: new Date(0).toISOString(),
            levelHidden: false,
            searchHidden: true,
          }
        : null,
    ),
  };

  beforeEach(async () => {
    const app = express();
    app.use(express.json());
    server = createServer(app);
    stop = attachLocalMatchmaking({
      app,
      server,
      auth,
      store: { rating: () => 1000 },
      apiKey,
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    for (const client of clients.splice(0)) client.terminate();
    stop();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    vi.clearAllMocks();
  });

  async function connect(query = `mode=1v1&version=${version}`) {
    const client = new WebSocket(
      `${base.replace("http", "ws")}/matchmaking/join?${query}`,
    );
    clients.push(client);
    await once(client, "open");
    return client;
  }

  async function join(token: string) {
    const client = await connect();
    const message = once(client, "message");
    client.send(JSON.stringify({ type: "join", jwt: token }));
    expect(JSON.parse(String((await message)[0]))).toMatchObject({
      type: "queue-size",
    });
    return client;
  }

  const offer = (body: unknown, key = apiKey) =>
    fetch(`${base}/matchmaking/checkin`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": key },
      body: JSON.stringify(body),
    });

  it("requires the worker key and validates game offers", async () => {
    expect(
      (await offer({ mode: "1v1", gameId: "abc12345" }, "wrong")).status,
    ).toBe(403);
    expect((await offer({ mode: "1v1", gameId: "../invalid" })).status).toBe(
      400,
    );
    expect(
      (await offer({ mode: "1v1", gameId: "abc12345", version: "invalid" }))
        .status,
    ).toBe(400);
    expect(
      await (await offer({ mode: "clanwars", gameId: "abc12345" })).json(),
    ).toEqual({ assignment: null });
  });

  it.each(["mode=clanwars", "mode=1v1&version=invalid", "mode=unknown"])(
    "rejects an invalid queue URL: %s",
    async (query) => {
      const client = new WebSocket(
        `${base.replace("http", "ws")}/matchmaking/join?${query}`,
      );
      clients.push(client);
      const [response] = await once(client, "unexpected-response").then(
        ([, response]) => [response],
      );
      expect(response.statusCode).toBe(400);
      response.resume();
      const failed = once(client, "error");
      client.terminate();
      expect((await failed)[0].message).toContain(
        "before the connection was established",
      );
    },
  );

  it.each([
    ["invalid-json", 4000],
    [JSON.stringify({ type: "join", jwt: "invalid-session" }), 4001],
  ] as const)("rejects invalid authentication: %s", async (message, code) => {
    const client = await connect();
    const closed = once(client, "close");
    client.send(message);
    expect((await closed)[0]).toBe(code);
  });

  it("rejects a second join on the same connection", async () => {
    const client = await join("player-one");
    const closed = once(client, "close");
    client.send(JSON.stringify({ type: "join", jwt: "player-one" }));
    expect((await closed)[0]).toBe(4000);
  });

  it("delivers a worker assignment once to both authenticated players", async () => {
    const first = await join("player-one");
    const second = await join("player-two");
    const assignments = [once(first, "message"), once(second, "message")];
    const body = { mode: "1v1", gameId: "abc12345", version };
    const response = await offer(body);
    expect(await response.json()).toEqual({
      assignment: {
        players: ["player-one", "player-two"],
        teams: [["player-one"], ["player-two"]],
      },
    });
    for (const message of await Promise.all(assignments)) {
      expect(JSON.parse(String(message[0]))).toEqual({
        type: "match-assignment",
        gameId: "abc12345",
      });
    }
    expect(await (await offer(body)).json()).toEqual({ assignment: null });
  });

  it("keeps connected clients alive with queue heartbeats", async () => {
    const client = await join("player-one");
    expect(JSON.parse(String((await once(client, "message"))[0]))).toEqual({
      type: "queue-size",
      count: 1,
    });
  });
});
