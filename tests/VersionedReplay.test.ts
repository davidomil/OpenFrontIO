import {
  findVersionedShell,
  isReplayShellHost,
  versionedReplayUrl,
} from "../src/client/VersionedReplay";

describe("local replay routing", () => {
  test.each(["openfront.io", "openfront.dev", "localhost", ""])(
    "never derives an upstream replay service from %s",
    async (audience) => {
      const fetch = vi.fn();
      expect(versionedReplayUrl(audience, "abcd1234")).toBeNull();
      expect(
        await findVersionedShell(
          audience,
          "abcd1234",
          "games.home.arpa",
          fetch,
        ),
      ).toBeNull();
      expect(fetch).not.toHaveBeenCalled();
    },
  );
  test("recognizes an already opened replay shell", () => {
    expect(isReplayShellHost("replay.games.home.arpa")).toBe(true);
    expect(isReplayShellHost("games.home.arpa")).toBe(false);
  });
});
