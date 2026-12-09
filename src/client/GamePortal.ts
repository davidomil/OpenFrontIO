/** A signed-in portal account. VIVERSE gives us no avatar. */
export interface PortalUser {
  username: string;
  profilePictureUrl: string | null;
}

export type GamePortalName = "crazygames" | "poki" | "viverse";

// The local fork has no game-portal account, advertisement, or SDK service.
export const gamePortal = {
  name: (): GamePortalName | null => null,
  isOnGamePortal: (): boolean => false,
  maybeInit: async (): Promise<void> => {},
  getUsername: async (): Promise<string | null> => null,
  getUserToken: async (): Promise<string | null> => null,
  getUserProfile: async (): Promise<PortalUser | null> => null,
  showAuthPrompt: async (): Promise<void> => {},
  addAuthListener: async (
    _listener: (user: PortalUser | null) => void,
  ): Promise<void> => {},
  isInstantMultiplayer: async (): Promise<boolean> => false,
  gameplayStart: async (): Promise<void> => {},
  gameplayStop: async (): Promise<void> => {},
  happytime: async (): Promise<void> => {},
  loadingStart: (): void => {},
  loadingStop: (): void => {},
  showInviteButton: (_gameId: string): void => {},
  hideInviteButton: (): void => {},
  createInviteLink: async (_gameId: string): Promise<string | null> => null,
  getInviteGameId: async (): Promise<string | null> => null,
  requestMidgameAd: async (): Promise<void> => {},
};
