import { jwtVerify } from "jose";
import { timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import type { IncomingHttpHeaders } from "node:http";
import { z } from "zod";

export interface ProxySsoOptions {
  issuer: string;
  audience: string;
  group: string;
  application: string;
  clientSecret: string;
  proxyKey: string;
}

export interface ProxyIdentity {
  issuer: string;
  subject: string;
  username?: string;
}

const claimsSchema = z.object({
  iss: z.string().min(1),
  sub: z.string().min(1),
  iat: z.number(),
  groups: z.array(z.string()),
  preferred_username: z.string().optional(),
});

/** A signed identity and an independent trusted gateway request are both required. */
export class ProxySso {
  private signingKey: Uint8Array;
  private proxyKey: Buffer;

  constructor(private options: ProxySsoOptions) {
    const issuer = new URL(options.issuer);
    if (
      issuer.protocol !== "https:" ||
      issuer.username ||
      issuer.password ||
      issuer.search ||
      issuer.hash ||
      !options.audience ||
      !options.group ||
      !options.application
    )
      throw new Error(
        "Proxy SSO requires an HTTPS issuer, audience, group and application",
      );
    this.signingKey = new TextEncoder().encode(options.clientSecret);
    this.proxyKey = Buffer.from(options.proxyKey);
    if (
      this.signingKey.byteLength < 32 ||
      this.proxyKey.byteLength < 32 ||
      options.clientSecret === options.proxyKey
    )
      throw new Error(
        "Proxy SSO requires two independent secrets of at least 32 bytes",
      );
  }

  static fromEnvironment(environment: NodeJS.ProcessEnv): ProxySso | undefined {
    const enabled = environment.PROXY_SSO_ENABLED;
    if (enabled === undefined || enabled === "false") return undefined;
    if (enabled !== "true")
      throw new Error("PROXY_SSO_ENABLED must be true or false");
    const required = (name: string): string => {
      const value = environment[name];
      if (!value) throw new Error(`${name} not set`);
      return value;
    };
    return new ProxySso({
      issuer: required("PROXY_SSO_ISSUER"),
      audience: required("PROXY_SSO_AUDIENCE"),
      group: required("PROXY_SSO_GROUP"),
      application: required("PROXY_SSO_APPLICATION"),
      clientSecret: readFileSync(
        required("PROXY_SSO_CLIENT_SECRET_FILE"),
        "utf8",
      ).trimEnd(),
      proxyKey: readFileSync(
        required("PROXY_SSO_PROXY_KEY_FILE"),
        "utf8",
      ).trimEnd(),
    });
  }

  async authenticate(
    headers: IncomingHttpHeaders,
  ): Promise<ProxyIdentity | null> {
    const key = headers["x-openfront-proxy-key"];
    const token = headers["x-authentik-jwt"];
    if (
      typeof key !== "string" ||
      typeof token !== "string" ||
      headers["x-authentik-meta-app"] !== this.options.application
    )
      return null;
    const channelKey = Buffer.from(key);
    if (
      channelKey.byteLength !== this.proxyKey.byteLength ||
      !timingSafeEqual(channelKey, this.proxyKey)
    )
      return null;
    try {
      const { payload } = await jwtVerify(token, this.signingKey, {
        algorithms: ["HS256"],
        issuer: this.options.issuer,
        audience: this.options.audience,
        requiredClaims: ["iss", "sub", "aud", "exp", "iat"],
      });
      const claims = claimsSchema.parse(payload);
      if (
        payload.aud !== this.options.audience ||
        !claims.groups.includes(this.options.group) ||
        claims.iat > Date.now() / 1000
      )
        return null;
      return {
        issuer: claims.iss,
        subject: claims.sub,
        username: claims.preferred_username,
      };
    } catch {
      return null;
    }
  }
}
