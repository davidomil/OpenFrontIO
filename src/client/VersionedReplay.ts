import type { GameID } from "@openfront/engine-api/Schemas";

// Replays stay on this installation. Other builds need a local archive of
// their matching client; the fork never probes the upstream replay service.
export function versionedReplayUrl(_audience: string, _gameID: GameID): null {
  return null;
}

export function isReplayShellHost(hostname: string): boolean {
  return hostname.startsWith("replay.");
}

export async function findVersionedShell(
  _audience: string,
  _gameID: GameID,
  _hostname: string,
  _fetchFn: typeof fetch = fetch,
): Promise<null> {
  return null;
}
