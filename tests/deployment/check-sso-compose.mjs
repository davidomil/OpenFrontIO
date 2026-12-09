import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));

function fixture(t) {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "openfront-sso-compose-"),
  );
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return {
    envFile: path.join(directory, "settings.env"),
    settings: {
      API_KEY: "test-only-internal-worker-key",
      PUBLIC_ORIGIN: "https://game.example.test",
      BIND_ADDRESS: "192.0.2.90",
      HTTP_PORT: "19090",
      PROXY_SSO_ISSUER:
        "https://identity.example.test/application/o/openfront/",
      PROXY_SSO_AUDIENCE: "test-proxy-client",
      PROXY_SSO_GROUP: "test-openfront-users",
      PROXY_SSO_APPLICATION: "openfront",
      SSO_SECRET_DIRECTORY: path.join(directory, "secrets"),
      SSO_CONFIGURATION_DIRECTORY: path.join(directory, "configuration"),
      SSO_HOST: "game.example.test",
      AUTHENTIK_UPSTREAM: "192.0.2.10:19000",
    },
  };
}

function composeConfig(envFile, settings) {
  fs.writeFileSync(
    envFile,
    Object.entries(settings)
      .map(([name, value]) => `${name}=${value}\n`)
      .join(""),
  );
  const result = spawnSync(
    "docker",
    [
      "compose",
      "-f",
      "deploy/local/compose.yaml",
      "-f",
      "deploy/sso/compose.yaml",
      "--env-file",
      envFile,
      "config",
      "--format",
      "json",
    ],
    {
      cwd: root,
      encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: process.env.HOME },
    },
  );
  assert.equal(result.error, undefined);
  return result;
}

await test("the SSO Compose merge replaces the LAN backend port and preserves storage, secrets and application settings", (t) => {
  const { envFile, settings } = fixture(t);
  const result = composeConfig(envFile, settings);
  assert.equal(result.status, 0, result.stderr);
  const config = JSON.parse(result.stdout);
  const { game, proxy } = config.services;
  assert.deepEqual(
    game.ports.map(({ host_ip, target, published, protocol }) => ({
      host_ip,
      target,
      published,
      protocol,
    })),
    [{ host_ip: "127.0.0.1", target: 80, published: "18082", protocol: "tcp" }],
  );
  const data = game.volumes.find(
    (volume) => volume.target === "/var/lib/openfront",
  );
  assert.equal(data.type, "volume");
  assert.equal(data.source, "data");
  assert.equal(data.read_only ?? false, false);
  assert.equal(config.volumes.data.name, "openfront_data");

  for (const [name, value] of Object.entries({
    API_KEY: settings.API_KEY,
    PUBLIC_ORIGIN: settings.PUBLIC_ORIGIN,
    LOCAL_DATABASE_PATH: "/var/lib/openfront/local.sqlite",
    PROXY_SSO_ENABLED: "true",
    PROXY_SSO_ISSUER: settings.PROXY_SSO_ISSUER,
    PROXY_SSO_AUDIENCE: settings.PROXY_SSO_AUDIENCE,
    PROXY_SSO_GROUP: settings.PROXY_SSO_GROUP,
    PROXY_SSO_APPLICATION: settings.PROXY_SSO_APPLICATION,
    PROXY_SSO_CLIENT_SECRET_FILE: "/run/secrets/openfront-sso/client-secret",
    PROXY_SSO_PROXY_KEY_FILE: "/run/secrets/openfront-sso/proxy-key",
  }))
    assert.equal(game.environment[name], value, name);

  for (const service of [game, proxy]) {
    assert.equal(service.pull_policy, "never");
    const secrets = service.volumes.find(
      (volume) => volume.target === "/run/secrets/openfront-sso",
    );
    assert.equal(secrets.type, "bind");
    assert.equal(secrets.source, settings.SSO_SECRET_DIRECTORY);
    assert.equal(secrets.read_only, true);
    assert.equal(secrets.bind.create_host_path, false);
  }
  for (const name of ["Caddyfile", "start-proxy.sh"]) {
    const configuration = proxy.volumes.find(
      (volume) => volume.target === `/etc/openfront/${name}`,
    );
    assert.equal(configuration.type, "bind");
    assert.equal(
      configuration.source,
      path.join(settings.SSO_CONFIGURATION_DIRECTORY, name),
    );
    assert.equal(configuration.read_only, true);
    assert.equal(configuration.bind.create_host_path, false);
  }
  assert.equal(proxy.network_mode, "host");
  assert.deepEqual(proxy.ports ?? [], []);
  assert.equal(proxy.read_only, true);
  assert.equal(proxy.environment.OPENFRONT_UPSTREAM, "127.0.0.1:18082");
  assert.equal(proxy.environment.OPENFRONT_PROXY_PORT, "18080");
  assert.equal(proxy.environment.OPENFRONT_HOST, settings.SSO_HOST);
  assert.equal(
    proxy.environment.AUTHENTIK_UPSTREAM,
    settings.AUTHENTIK_UPSTREAM,
  );
  assert.equal(proxy.depends_on.game.condition, "service_healthy");
});

await test("the SSO Compose merge rejects each missing required setting", async (t) => {
  const { envFile, settings } = fixture(t);
  for (const name of [
    "API_KEY",
    "PUBLIC_ORIGIN",
    "PROXY_SSO_ISSUER",
    "PROXY_SSO_AUDIENCE",
    "PROXY_SSO_GROUP",
    "PROXY_SSO_APPLICATION",
    "SSO_SECRET_DIRECTORY",
    "SSO_CONFIGURATION_DIRECTORY",
    "SSO_HOST",
    "AUTHENTIK_UPSTREAM",
  ]) {
    await t.test(name, () => {
      const incomplete = { ...settings };
      delete incomplete[name];
      const result = composeConfig(envFile, incomplete);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, new RegExp(name));
    });
  }
});
