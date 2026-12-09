import { SignJWT } from "jose";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { ProxySso } from "../../src/local-api/ProxySso";

const options = {
  issuer: "https://sso.example/application/o/openfront/",
  audience: "openfront-proxy-client",
  group: "openfront-users",
  application: "openfront",
  clientSecret: "synthetic-client-secret-for-proxy-signatures",
  proxyKey: "synthetic-independent-gateway-channel-secret",
};

async function assertion(
  claims: Record<string, unknown> = {},
  secret = options.clientSecret,
  algorithm = "HS256",
): Promise<IncomingHttpHeaders> {
  const token = await new SignJWT({
    iss: options.issuer,
    aud: options.audience,
    sub: "Subject-001",
    exp: Math.floor(Date.now() / 1000) + 300,
    iat: Math.floor(Date.now() / 1000),
    groups: [options.group],
    preferred_username: "Alice",
    ...claims,
  })
    .setProtectedHeader({ alg: algorithm })
    .sign(new TextEncoder().encode(secret));
  return {
    "x-authentik-jwt": token,
    "x-authentik-meta-app": options.application,
    "x-openfront-proxy-key": options.proxyKey,
  };
}

describe("proxy SSO assertions", () => {
  const sso = new ProxySso(options);

  it("uses the exact signed issuer and subject without a UID header", async () => {
    expect(await sso.authenticate(await assertion())).toEqual({
      issuer: options.issuer,
      subject: "Subject-001",
      username: "Alice",
    });
  });

  it.each([
    ["missing issuer", { iss: undefined }],
    ["different issuer", { iss: `${options.issuer}/` }],
    ["different audience", { aud: "another-client" }],
    ["multiple audiences", { aud: [options.audience, "another-client"] }],
    ["missing subject", { sub: undefined }],
    ["empty subject", { sub: "" }],
    ["missing expiry", { exp: undefined }],
    ["expired token", { exp: 1 }],
    ["missing issuance time", { iat: undefined }],
    ["future issuance time", { iat: Math.floor(Date.now() / 1000) + 60 }],
    ["missing groups", { groups: undefined }],
    ["group substring", { groups: [`${options.group}-other`] }],
    ["string groups", { groups: options.group }],
  ])("rejects %s", async (_name, claims) => {
    expect(await sso.authenticate(await assertion(claims))).toBeNull();
  });

  it.each(["x-openfront-proxy-key", "x-authentik-meta-app", "x-authentik-jwt"])(
    "requires the single trusted %s header",
    async (name) => {
      const headers = await assertion();
      for (const value of [undefined, "wrong-value", [String(headers[name])]]) {
        expect(
          await sso.authenticate({ ...headers, [name]: value }),
        ).toBeNull();
      }
    },
  );

  it("rejects another signature or algorithm", async () => {
    expect(
      await sso.authenticate(await assertion({}, "wrong-secret")),
    ).toBeNull();
    expect(
      await sso.authenticate(
        await assertion({}, options.clientSecret, "HS384"),
      ),
    ).toBeNull();
  });

  it("allows an existing identity without a profile-name assertion", async () => {
    expect(
      await sso.authenticate(
        await assertion({ preferred_username: undefined }),
      ),
    ).toMatchObject({ issuer: options.issuer, subject: "Subject-001" });
  });
});

describe("explicit proxy SSO configuration", () => {
  const directory = mkdtempSync(join(tmpdir(), "openfront-proxy-sso-"));
  const clientSecretPath = join(directory, "client-secret");
  const proxyKeyPath = join(directory, "proxy-key");
  writeFileSync(clientSecretPath, options.clientSecret);
  writeFileSync(proxyKeyPath, options.proxyKey);
  const environment = {
    PROXY_SSO_ENABLED: "true",
    PROXY_SSO_ISSUER: options.issuer,
    PROXY_SSO_AUDIENCE: options.audience,
    PROXY_SSO_GROUP: options.group,
    PROXY_SSO_APPLICATION: options.application,
    PROXY_SSO_CLIENT_SECRET_FILE: clientSecretPath,
    PROXY_SSO_PROXY_KEY_FILE: proxyKeyPath,
  };
  afterEach(() => {
    writeFileSync(clientSecretPath, options.clientSecret);
    writeFileSync(proxyKeyPath, options.proxyKey);
  });
  afterAll(() => rmSync(directory, { recursive: true, force: true }));

  it("does not enable proxy SSO implicitly", () => {
    expect(ProxySso.fromEnvironment({})).toBeUndefined();
    expect(
      ProxySso.fromEnvironment({ ...environment, PROXY_SSO_ENABLED: "false" }),
    ).toBeUndefined();
  });

  it("reads the explicitly enabled secrets from files", async () => {
    writeFileSync(clientSecretPath, `${options.clientSecret}\n`);
    writeFileSync(proxyKeyPath, `${options.proxyKey}\n`);
    const sso = ProxySso.fromEnvironment(environment)!;
    expect(await sso.authenticate(await assertion())).not.toBeNull();
  });

  it.each(
    Object.keys(environment).filter((key) => key !== "PROXY_SSO_ENABLED"),
  )("refuses enabled mode without %s", (key) => {
    expect(() =>
      ProxySso.fromEnvironment({ ...environment, [key]: undefined }),
    ).toThrow(key);
  });

  it("rejects invalid mode, issuer, missing files and insufficient secrets", () => {
    expect(() =>
      ProxySso.fromEnvironment({ ...environment, PROXY_SSO_ENABLED: "yes" }),
    ).toThrow("PROXY_SSO_ENABLED");
    expect(
      () => new ProxySso({ ...options, issuer: "http://sso.example/" }),
    ).toThrow();
    expect(() =>
      ProxySso.fromEnvironment({
        ...environment,
        PROXY_SSO_PROXY_KEY_FILE: join(directory, "missing"),
      }),
    ).toThrow();
    writeFileSync(proxyKeyPath, "short");
    expect(() => ProxySso.fromEnvironment(environment)).toThrow();
  });

  it("requires independent signing and channel secrets", () => {
    expect(
      () => new ProxySso({ ...options, proxyKey: options.clientSecret }),
    ).toThrow();
  });
});
