import { createPartialGameRecord } from "@openfront/shared/SharedUtil";
import { GameRecordSchema } from "@openfront/shared/WireSchemas";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocalAuth } from "../../src/local-api/LocalAuth";
import { LocalStore } from "../../src/local-api/LocalStore";
import { MapPlaylist } from "../../src/server/MapPlaylist";

const issuer = "https://identity.local";
const subject = "Subject-001";
const password = "local-test-password";

describe("local profiles and authentication identities", () => {
  let directory: string;
  let path: string;
  let store: LocalStore;
  let auth: LocalAuth;
  const createAuth = () =>
    new LocalAuth({
      store,
      issuer: "http://games.local/local-api",
      audience: "localhost",
    });

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "openfront-identities-"));
    path = join(directory, "local.sqlite");
    store = new LocalStore(path);
    auth = createAuth();
  });
  afterEach(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it("creates a profile without password credentials or an invented login identity", async () => {
    const profile = store.createProfile("Alice")!;
    expect(profile.id).not.toBe(profile.publicId);
    expect(store.passwordIdentity(profile.id)).toBeNull();
    expect(store.credentials("Alice")).toBeNull();
    expect(await auth.login("Alice", password)).toBeNull();
    expect(store.accountByOidcIdentity(issuer, subject)).toBeNull();
    const session = await auth.createSession(profile);
    expect(await auth.authenticate(session.jwt)).toEqual(profile);
  });

  it("creates an external identity and profile atomically and retains them after restart", () => {
    const profile = store.findOrCreateOidcProfile(issuer, subject, "Alice")!;
    expect(
      store.findOrCreateOidcProfile(issuer, subject, "Changed upstream"),
    ).toEqual(profile);
    expect(store.passwordIdentity(profile.id)).toBeNull();
    store.close();
    store = new LocalStore(path);
    expect(store.accountByOidcIdentity(issuer, subject)).toEqual(profile);
  });

  it("does not adopt a matching profile or leave an orphan identity on collision", () => {
    const original = store.createProfile("Alice")!;
    expect(store.findOrCreateOidcProfile(issuer, subject, "Alice")).toBeNull();
    expect(store.accountByOidcIdentity(issuer, subject)).toBeNull();
    expect(store.accountById(original.id)).toEqual(original);
    const separate = store.findOrCreateOidcProfile(issuer, subject, "Alicia")!;
    expect(separate.id).not.toBe(original.id);
    expect(
      store.findOrCreateOidcProfile(issuer, "other-subject", "Alicia"),
    ).toBeNull();
    expect(() => store.findOrCreateOidcProfile("", subject, "Bobby")).toThrow();
    expect(store.createProfile("Bobby")).not.toBeNull();
  });

  it("rolls back the new profile when storing its identity fails", () => {
    vi.spyOn(store, "linkOidcIdentity").mockImplementationOnce(() => {
      throw new Error("Identity write failed");
    });
    expect(() =>
      store.findOrCreateOidcProfile(issuer, subject, "Alice"),
    ).toThrow("Identity write failed");
    expect(store.accountByOidcIdentity(issuer, subject)).toBeNull();
    expect(store.createProfile("Alice")).not.toBeNull();
  });

  it("keeps the original password login name independent from the display name", async () => {
    const profile = (await auth.register("Alice", password))!;
    expect(store.passwordIdentity(profile.id)).toEqual({ username: "Alice" });
    const renamed = store.renameAccount(profile.id, "Alicia")!;
    expect(renamed).toMatchObject({
      id: profile.id,
      publicId: profile.publicId,
      username: "Alicia",
    });
    expect(store.passwordIdentity(profile.id)).toEqual({ username: "Alice" });
    expect(await auth.login("ALICE", password)).toEqual(renamed);
    expect(await auth.login("Alicia", password)).toBeNull();
    expect(await auth.register("Alice", password)).toBeNull();
    expect(store.credentials("Alice")?.account.id).toBe(profile.id);
    expect(store.createProfile("Alice")).not.toBeNull();
  });

  it("does not turn a matching profile name into a password account", async () => {
    const profile = store.createProfile("Alice")!;
    expect(await auth.register("Alice", password)).toBeNull();
    expect(store.passwordIdentity(profile.id)).toBeNull();
    expect(store.credentials("Alice")).toBeNull();
  });

  it("links only the explicitly selected profile and rejects reassignment", () => {
    const alice = store.createProfile("Alice")!;
    const bob = store.createProfile("Bobby")!;
    expect(store.linkOidcIdentity(alice.id, issuer, subject)).toBe(true);
    expect(store.linkOidcIdentity(alice.id, issuer, subject)).toBe(true);
    expect(store.linkOidcIdentity(bob.id, issuer, subject)).toBe(false);
    expect(store.accountByOidcIdentity(issuer, subject)).toEqual(alice);
    expect(store.linkOidcIdentity("missing-profile", issuer, "other")).toBe(
      false,
    );
    expect(() => store.linkOidcIdentity(alice.id, "", subject)).toThrow();
    expect(() => store.linkOidcIdentity(alice.id, issuer, "")).toThrow();
  });

  it("compares exact issuer and subject strings without case or URL normalization", () => {
    const identities = [
      [issuer, subject],
      ["https://other.local", subject],
      [issuer, subject.toLowerCase()],
      [`${issuer}/`, subject],
      ["https://Identity.local", subject],
    ];
    const ids = new Set<string>();
    for (const [
      index,
      [identityIssuer, identitySubject],
    ] of identities.entries()) {
      const profile = store.createProfile(`Player${index}`)!;
      expect(
        store.accountByOidcIdentity(identityIssuer, identitySubject),
      ).toBeNull();
      expect(
        store.linkOidcIdentity(profile.id, identityIssuer, identitySubject),
      ).toBe(true);
      ids.add(store.accountByOidcIdentity(identityIssuer, identitySubject)!.id);
    }
    expect(ids.size).toBe(identities.length);
  });

  it("preserves an OIDC-only profile and identity association across restart", async () => {
    const profile = store.createProfile("Alice")!;
    store.linkOidcIdentity(profile.id, issuer, subject);
    const session = await auth.createSession(profile);
    store.close();
    store = new LocalStore(path);
    auth = createAuth();
    expect(store.accountByOidcIdentity(issuer, subject)).toEqual(profile);
    expect(store.passwordIdentity(profile.id)).toBeNull();
    expect(await auth.authenticate(session.jwt)).toEqual(profile);
  });

  it("keeps statistics, history and saves attached to the same profile after linking and renaming", () => {
    const alice = store.createProfile("Alice")!;
    const bob = store.createProfile("Bobby")!;
    const config = new MapPlaylist().get1v1Config();
    const record = GameRecordSchema.parse({
      ...createPartialGameRecord(
        "aaaaaaaa",
        config,
        [alice, bob].map((profile, index) => ({
          clientID: index === 0 ? "alice001" : "bob00001",
          username: profile.username,
          clanTag: null,
          persistentID: profile.id,
          stats: { attacks: [12n] },
        })),
        [],
        1_800_000_000_000,
        1_800_000_030_000,
        ["player", "alice001"],
      ),
      gitCommit: "DEV",
    });
    record.info.statsAgreed = true;
    store.archive(record);
    const save = store.saveGame(alice.id, gzipSync("snapshot"), {
      name: "Campaign",
      map: "World",
      tick: 100,
    });
    const before = {
      stats: store.profile(alice).stats,
      history: store.history(alice),
      rating: store.ratingSummary(alice.publicId, "1v1"),
    };
    store.linkOidcIdentity(alice.id, issuer, subject);
    store.renameAccount(alice.id, "Alicia");
    const resolved = store.accountByOidcIdentity(issuer, subject)!;
    expect(resolved).toMatchObject({
      id: alice.id,
      publicId: alice.publicId,
      username: "Alicia",
    });
    expect(store.profile(resolved).stats).toEqual(before.stats);
    expect(store.history(resolved)).toEqual(before.history);
    expect(store.ratingSummary(resolved.publicId, "1v1")).toEqual(
      before.rating,
    );
    expect(store.savedGame(save.id, resolved.id)?.meta.id).toBe(save.id);
  });

  it("deletes credentials, OIDC links, sessions and saves with the profile", async () => {
    const alice = (await auth.register("Alice", password))!;
    const bob = store.createProfile("Bobby")!;
    store.linkOidcIdentity(alice.id, issuer, subject);
    const session = await auth.createSession(alice);
    const save = store.saveGame(alice.id, gzipSync("snapshot"), {
      name: "Campaign",
      map: "World",
      tick: 1,
    });
    store.deleteAccount(alice.id);
    expect(store.accountById(alice.id)).toBeNull();
    expect(store.credentials("Alice")).toBeNull();
    expect(store.passwordIdentity(alice.id)).toBeNull();
    expect(store.accountByOidcIdentity(issuer, subject)).toBeNull();
    expect(await auth.authenticate(session.jwt)).toBeNull();
    expect(store.savedGame(save.id, alice.id)).toBeNull();
    expect(store.linkOidcIdentity(bob.id, issuer, subject)).toBe(true);
  });
});
