import { isValidGameID } from "@openfront/engine-api/Schemas";
import { CloseCode, CloseReason } from "@openfront/shared/CloseCodes";
import { isCommitLike } from "@openfront/shared/ServerList";
import type { Express } from "express";
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";
import type { LocalAuth } from "./LocalAuth";
import type { LocalAccount, LocalStore } from "./LocalStore";

type LocalMode = "1v1" | "2v2";
type QueueMessage =
  | { type: "queue-size"; count: number }
  | { type: "match-assignment"; gameId: string };

export interface LocalQueueClient {
  publicId: string;
  mode: LocalMode;
  version?: string;
  rating: number;
  isOpen(): boolean;
  send(message: QueueMessage): void;
  close(code: number, reason: string): void;
}

/** Connected players wait for a game worker running the same build. */
export class LocalMatchmaker {
  private readonly players = new Map<string, LocalQueueClient>();

  join(client: LocalQueueClient): void {
    if (!client.isOpen()) return;
    const previous = this.players.get(client.publicId);
    if (previous === client) return;
    this.players.delete(client.publicId);
    this.players.set(client.publicId, client);
    previous?.close(CloseCode.Normal, "Replaced by newer connection");
    this.broadcast();
  }

  leave(client: LocalQueueClient): void {
    if (this.players.get(client.publicId) !== client) return;
    this.players.delete(client.publicId);
    this.broadcast();
  }

  size(mode: LocalMode, version?: string): number {
    return this.connected().filter(
      (client) => client.mode === mode && client.version === version,
    ).length;
  }

  assign(mode: LocalMode, version: string | undefined, gameId: string) {
    const required = mode === "1v1" ? 2 : 4;
    const selected = this.connected()
      .filter((client) => client.mode === mode && client.version === version)
      .slice(0, required);
    if (selected.length !== required) return null;

    const players = selected.map((client) => client.publicId);
    const ranked = [...selected].sort((a, b) => b.rating - a.rating);
    const teams =
      mode === "1v1"
        ? players.map((id) => [id])
        : [
            [ranked[0].publicId, ranked[3].publicId],
            [ranked[1].publicId, ranked[2].publicId],
          ];
    for (const client of selected) this.players.delete(client.publicId);
    for (const client of selected) {
      client.send({ type: "match-assignment", gameId });
    }
    this.broadcast();
    return { players, teams };
  }

  broadcast(): void {
    const clients = this.connected();
    const counts = new Map<string, number>();
    for (const client of clients) {
      const key = JSON.stringify([client.mode, client.version]);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    for (const client of clients) {
      const key = JSON.stringify([client.mode, client.version]);
      client.send({ type: "queue-size", count: counts.get(key)! });
    }
  }

  private connected(): LocalQueueClient[] {
    for (const [id, client] of this.players) {
      if (!client.isOpen()) this.players.delete(id);
    }
    return [...this.players.values()];
  }
}

const VersionSchema = z.string().refine(isCommitLike).optional();
const CheckinSchema = z.object({
  mode: z.enum(["1v1", "2v2", "clanwars"]),
  gameId: z.string().refine(isValidGameID),
  version: VersionSchema,
});
const JoinSchema = z.object({
  type: z.literal("join"),
  jwt: z.string().min(1),
});

interface MatchmakingServices {
  app: Express;
  server: Server;
  auth: Pick<LocalAuth, "authenticate">;
  store: Pick<LocalStore, "rating">;
  apiKey: string;
  proxyAccount?: (req: IncomingMessage) => Promise<LocalAccount | null>;
}

export function attachLocalMatchmaking({
  app,
  server,
  auth,
  store,
  apiKey,
  proxyAccount,
}: MatchmakingServices): () => void {
  const queue = new LocalMatchmaker();
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 8192 });

  app.post("/matchmaking/checkin", (req, res) => {
    if (req.get("x-api-key") !== apiKey) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    const parsed = CheckinSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid game offer" });
      return;
    }
    const { mode, version, gameId } = parsed.data;
    res.json({
      assignment:
        mode === "clanwars" ? null : queue.assign(mode, version, gameId),
    });
  });

  const upgrade = async (
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const mode = url.searchParams.get("mode");
    const version = url.searchParams.get("version") ?? undefined;
    if (
      url.pathname !== "/matchmaking/join" ||
      (mode !== "1v1" && mode !== "2v2") ||
      !VersionSchema.safeParse(version).success
    ) {
      socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      return;
    }
    let assertedAccount: LocalAccount | null | undefined;
    if (proxyAccount) {
      try {
        assertedAccount = await proxyAccount(req);
      } catch {
        socket.end(
          "HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n",
        );
        return;
      }
      if (!assertedAccount) {
        socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        return;
      }
    }
    sockets.handleUpgrade(req, socket, head, (connection) => {
      let client: LocalQueueClient | undefined;
      let joining = false;
      const timeout = setTimeout(
        () =>
          connection.close(CloseCode.Unauthorized, CloseReason.InvalidToken),
        10_000,
      );
      connection.on("error", () => connection.terminate());
      connection.on("close", () => {
        clearTimeout(timeout);
        if (client) queue.leave(client);
      });
      connection.on("message", async (raw) => {
        if (joining || client) {
          connection.close(CloseCode.BadRequest, CloseReason.InvalidMessage);
          return;
        }
        joining = true;
        try {
          const parsed = JoinSchema.safeParse(JSON.parse(raw.toString()));
          if (!parsed.success) {
            connection.close(CloseCode.BadRequest, CloseReason.InvalidMessage);
            return;
          }
          const account = await auth.authenticate(parsed.data.jwt);
          if (
            !account ||
            (assertedAccount && assertedAccount.id !== account.id) ||
            connection.readyState !== WebSocket.OPEN
          ) {
            connection.close(CloseCode.Unauthorized, CloseReason.InvalidToken);
            return;
          }
          clearTimeout(timeout);
          client = {
            publicId: account.publicId,
            mode,
            version,
            rating: store.rating(account.publicId, mode),
            isOpen: () => connection.readyState === WebSocket.OPEN,
            close: (code, reason) => connection.close(code, reason),
            send: (message) => {
              if (connection.readyState !== WebSocket.OPEN) return;
              connection.send(JSON.stringify(message), (error) => {
                if (error) connection.terminate();
              });
            },
          };
          queue.join(client);
        } catch {
          connection.close(CloseCode.BadRequest, CloseReason.InvalidMessage);
        }
      });
    });
  };
  server.on("upgrade", upgrade);
  const heartbeat = setInterval(() => queue.broadcast(), 3000);
  heartbeat.unref();
  const close = () => {
    server.off("close", close);
    clearInterval(heartbeat);
    server.off("upgrade", upgrade);
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
  };
  server.on("close", close);
  return close;
}
