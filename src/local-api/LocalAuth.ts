import { TokenPayloadSchema } from "@openfront/shared/ApiSchemas";
import { uuidToBase64url } from "@openfront/shared/Base64";
import { jwtVerify, SignJWT } from "jose";
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  scrypt,
  timingSafeEqual,
  type KeyObject,
} from "node:crypto";
import { LocalStore, type LocalAccount } from "./LocalStore";

const ACCESS_TOKEN_SECONDS = 60 * 60;
export const SESSION_SECONDS = 30 * 24 * 60 * 60;
export const SESSION_COOKIE = "openfront_local_session";

export type LocalSession = {
  jwt: string;
  expiresIn: number;
  refreshToken: string;
};

export class LocalAuth {
  private privateKey: KeyObject;
  private publicKey: KeyObject;
  readonly jwks: { keys: Record<string, unknown>[] };

  constructor(
    private options: { store: LocalStore; issuer: string; audience: string },
  ) {
    let pem = options.store.metadata("signing-key");
    if (pem === null) {
      const { privateKey } = generateKeyPairSync("ed25519");
      pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
      options.store.setMetadata("signing-key", pem);
    }
    this.privateKey = createPrivateKey(pem);
    this.publicKey = createPublicKey(this.privateKey);
    const jwk = this.publicKey.export({ format: "jwk" });
    this.jwks = { keys: [{ ...jwk, alg: "EdDSA", use: "sig" }] };
  }

  async register(
    username: string,
    password: string,
  ): Promise<LocalAccount | null> {
    const salt = randomBytes(16).toString("hex");
    const derived = await passwordKey(password, salt);
    return this.options.store.createPasswordAccount(
      username,
      `scrypt:${salt}:${derived.toString("hex")}`,
    );
  }

  async login(
    username: string,
    password: string,
  ): Promise<LocalAccount | null> {
    const credentials = this.options.store.credentials(username);
    // Unknown users do the same password work as existing users.
    const [, salt, expected] = credentials?.passwordHash.split(":") ?? [
      "scrypt",
      "0".repeat(32),
      "0".repeat(128),
    ];
    const actual = await passwordKey(password, salt);
    const valid = timingSafeEqual(actual, Buffer.from(expected, "hex"));
    return valid && credentials ? credentials.account : null;
  }

  async createSession(account: LocalAccount): Promise<LocalSession> {
    const refreshToken = randomBytes(32).toString("base64url");
    const hash = sessionHash(refreshToken);
    this.options.store.createSession(
      hash,
      account.id,
      Date.now() + SESSION_SECONDS * 1000,
    );
    return { ...(await this.accessToken(account, hash)), refreshToken };
  }

  async refresh(refreshToken: string): Promise<LocalSession | null> {
    const hash = sessionHash(refreshToken);
    const account = this.options.store.sessionAccount(hash);
    return account
      ? { ...(await this.accessToken(account, hash)), refreshToken }
      : null;
  }

  logout(refreshToken: string): void {
    this.options.store.revokeSession(sessionHash(refreshToken));
  }

  async authenticate(token: string): Promise<LocalAccount | null> {
    try {
      const { payload } = await jwtVerify(token, this.publicKey, {
        algorithms: ["EdDSA"],
        issuer: this.options.issuer,
        audience: this.options.audience,
      });
      const claims = TokenPayloadSchema.parse(payload);
      if (
        claims.provider !== "local" ||
        !this.options.store.hasSession(claims.jti, claims.sub)
      )
        return null;
      return this.options.store.accountById(claims.sub);
    } catch {
      return null;
    }
  }

  private async accessToken(
    account: LocalAccount,
    session: string,
  ): Promise<{ jwt: string; expiresIn: number }> {
    const jwt = await new SignJWT({ provider: "local" })
      .setProtectedHeader({ alg: "EdDSA" })
      .setSubject(uuidToBase64url(account.id))
      .setJti(session)
      .setIssuer(this.options.issuer)
      .setAudience(this.options.audience)
      .setIssuedAt()
      .setExpirationTime(`${ACCESS_TOKEN_SECONDS}s`)
      .sign(this.privateKey);
    return { jwt, expiresIn: ACCESS_TOKEN_SECONDS };
  }
}

function sessionHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function passwordKey(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(
      password,
      salt,
      64,
      { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 },
      (error, key) => {
        if (error) reject(error);
        else resolve(key);
      },
    );
  });
}
