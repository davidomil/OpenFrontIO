import { describe, expect, it, vi } from "vitest";
import {
  LocalMatchmaker,
  type LocalQueueClient,
} from "../../src/local-api/LocalMatchmaking";

function player(publicId: string, values: Partial<LocalQueueClient> = {}) {
  return {
    publicId,
    mode: "1v1" as const,
    version: "a".repeat(40),
    rating: 1000,
    isOpen: () => true,
    send: vi.fn(),
    close: vi.fn(),
    ...values,
  };
}

describe("local matchmaking", () => {
  it("assigns two duel players to the worker offering their build", () => {
    const queue = new LocalMatchmaker();
    const first = player("first");
    const second = player("second");
    queue.join(first);
    queue.join(second);

    expect(queue.assign("1v1", first.version, "aAbCd12345")).toEqual({
      players: ["first", "second"],
      teams: [["first"], ["second"]],
    });
    for (const client of [first, second]) {
      expect(client.send).toHaveBeenCalledWith({
        type: "match-assignment",
        gameId: "aAbCd12345",
      });
    }
    expect(queue.size("1v1", first.version)).toBe(0);
  });

  it("keeps a lone player queued until an opponent joins", () => {
    const queue = new LocalMatchmaker();
    const first = player("first");
    queue.join(first);
    expect(queue.assign("1v1", first.version, "aAbCd12345")).toBeNull();
    expect(queue.size("1v1", first.version)).toBe(1);
    expect(first.send).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "match-assignment" }),
    );
  });

  it("never pairs clients running different builds", () => {
    const queue = new LocalMatchmaker();
    const old = player("old");
    const current = player("current", { version: "b".repeat(40) });
    queue.join(old);
    queue.join(current);
    expect(queue.assign("1v1", old.version, "aAbCd12345")).toBeNull();
    expect(queue.assign("1v1", current.version, "aAbCd12345")).toBeNull();
    expect(queue.size("1v1", old.version)).toBe(1);
    expect(queue.size("1v1", current.version)).toBe(1);
  });

  it("does not mix an unversioned development client with a built client", () => {
    const queue = new LocalMatchmaker();
    queue.join(player("dev", { version: undefined }));
    queue.join(player("built"));
    expect(queue.assign("1v1", undefined, "aAbCd12345")).toBeNull();
  });

  it("forms balanced teams from the first four waiting team players", () => {
    const queue = new LocalMatchmaker();
    for (const [publicId, rating] of [
      ["first", 1400],
      ["second", 1300],
      ["third", 1200],
      ["fourth", 1100],
      ["later", 1250],
    ] as const) {
      queue.join(player(publicId, { mode: "2v2", rating }));
    }
    expect(queue.assign("2v2", "a".repeat(40), "aAbCd12345")).toEqual({
      players: ["first", "second", "third", "fourth"],
      teams: [
        ["first", "fourth"],
        ["second", "third"],
      ],
    });
    expect(queue.size("2v2", "a".repeat(40))).toBe(1);
  });

  it("keeps duel and team queues separate", () => {
    const queue = new LocalMatchmaker();
    queue.join(player("duel"));
    queue.join(player("team", { mode: "2v2" }));
    expect(queue.assign("1v1", "a".repeat(40), "aAbCd12345")).toBeNull();
    expect(queue.assign("2v2", "a".repeat(40), "aAbCd12345")).toBeNull();
  });

  it("removes disconnected players before forming a match", () => {
    const queue = new LocalMatchmaker();
    const first = player("first");
    queue.join(first);
    queue.join(player("closed", { isOpen: () => false }));
    expect(queue.assign("1v1", first.version, "aAbCd12345")).toBeNull();
    queue.leave(first);
    expect(queue.size("1v1", first.version)).toBe(0);
  });

  it("replaces an older connection without letting its close remove the new one", () => {
    const queue = new LocalMatchmaker();
    const old = player("same");
    const current = player("same");
    queue.join(old);
    queue.join(current);
    queue.leave(old);
    expect(old.close).toHaveBeenCalledWith(
      1000,
      "Replaced by newer connection",
    );
    expect(queue.size("1v1", current.version)).toBe(1);
    queue.join(player("opponent"));
    expect(queue.assign("1v1", current.version, "aAbCd12345")?.players).toEqual(
      ["same", "opponent"],
    );
  });

  it("broadcasts queue size only for each client's mode and build", () => {
    const queue = new LocalMatchmaker();
    const duel = player("duel");
    const teammate = player("teammate", { mode: "2v2" });
    queue.join(duel);
    queue.join(teammate);
    queue.join(player("older", { version: "b".repeat(40) }));
    vi.mocked(duel.send).mockClear();
    vi.mocked(teammate.send).mockClear();
    queue.broadcast();
    expect(duel.send).toHaveBeenCalledWith({ type: "queue-size", count: 1 });
    expect(teammate.send).toHaveBeenCalledWith({
      type: "queue-size",
      count: 1,
    });
  });
});
