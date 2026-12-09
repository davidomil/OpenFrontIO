import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const image =
  "caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0";
const host = "game.example.test";
const proxyKey = "a".repeat(64);

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}

await test(
  "the whole application requires SSO, preserves authorized HTTP/WebSockets, and rejects forged identity headers",
  { timeout: 30000 },
  async (t) => {
    let backendCalls = 0;
    let authFailure = false;
    const backend = http.createServer(async (req, res) => {
      backendCalls++;
      res.setHeader("Cache-Control", "public, max-age=31536000");
      assert.equal(req.headers["x-authentik-jwt"], "verified-assertion");
      assert.equal(req.headers["x-authentik-meta-app"], "openfront");
      assert.equal(req.headers["x-openfront-proxy-key"], proxyKey);
      assert.equal(req.headers["x-api-key"], undefined);
      let body = "";
      for await (const chunk of req) body += chunk;
      res.end(JSON.stringify({ path: req.url, method: req.method, body }));
    });
    backend.on("upgrade", (req, socket) => {
      backendCalls++;
      assert.equal(req.headers["x-authentik-jwt"], "verified-assertion");
      assert.equal(req.headers["x-openfront-proxy-key"], proxyKey);
      const accept = createHash("sha1")
        .update(
          req.headers["sec-websocket-key"] +
            "258EAFA5-E914-47DA-95CA-C5AB0DC85B11",
        )
        .digest("base64");
      socket.end(
        `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
      );
    });
    const auth = http.createServer((req, res) => {
      assert.equal(req.headers.host, host);
      assert.equal(req.headers["x-forwarded-host"], host);
      assert.equal(req.headers["x-forwarded-proto"], "https");
      if (req.url.startsWith("/outpost.goauthentik.io/sign_out"))
        return res.end("outpost");
      assert.equal(
        new URL(req.url, "http://outpost.example.test").pathname,
        "/outpost.goauthentik.io/auth/caddy",
      );
      assert(req.headers["x-original-url"].startsWith(`https://${host}/`));
      assert.equal(req.headers["x-authentik-jwt"], undefined);
      assert.equal(req.headers["x-openfront-proxy-key"], undefined);
      if (authFailure) return res.writeHead(503).end();
      if (req.headers.cookie !== "sso=allowed")
        return res
          .writeHead(302, { Location: "https://identity.example.test/login" })
          .end();
      res
        .writeHead(200, {
          "X-Authentik-Jwt": "verified-assertion",
          "X-Authentik-Meta-App": "openfront",
        })
        .end();
    });
    const backendPort = await listen(backend);
    const authPort = await listen(auth);
    const reserved = http.createServer();
    const proxyPort = await listen(reserved);
    await new Promise((resolve) => reserved.close(resolve));
    t.after(() => {
      backend.closeAllConnections();
      backend.close();
      auth.closeAllConnections();
      auth.close();
    });

    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "openfront-sso-"));
    fs.writeFileSync(path.join(directory, "proxy-key"), proxyKey, {
      mode: 0o600,
    });
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const name = `openfront-sso-test-${randomUUID()}`;
    const child = spawn(
      "docker",
      [
        "run",
        "--rm",
        "--name",
        name,
        "--network",
        "host",
        "--user",
        `${process.getuid()}:${process.getgid()}`,
        "--read-only",
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges:true",
        "--tmpfs",
        `/config:uid=${process.getuid()},gid=${process.getgid()},mode=0700`,
        "--tmpfs",
        `/data:uid=${process.getuid()},gid=${process.getgid()},mode=0700`,
        "--mount",
        `type=bind,src=${path.join(root, "deploy/sso")},dst=/etc/openfront,readonly`,
        "--mount",
        `type=bind,src=${directory},dst=/run/secrets/openfront-sso,readonly`,
        "--env",
        `OPENFRONT_PROXY_PORT=${proxyPort}`,
        "--env",
        `OPENFRONT_HOST=${host}`,
        "--env",
        `OPENFRONT_UPSTREAM=127.0.0.1:${backendPort}`,
        "--env",
        `AUTHENTIK_UPSTREAM=127.0.0.1:${authPort}`,
        "--entrypoint",
        "/bin/sh",
        image,
        "/etc/openfront/start-proxy.sh",
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    t.after(() => {
      if (child.exitCode === null)
        spawnSync("docker", ["rm", "-f", name], { stdio: "ignore" });
    });
    await new Promise((resolve, reject) => {
      let output = "";
      const receive = (data) => {
        output += data;
        if (output.includes('"msg":"server running"')) resolve();
      };
      child.stdout.on("data", receive);
      child.stderr.on("data", receive);
      child.once("error", reject);
      child.once("exit", (code) =>
        reject(new Error(`Proxy exited ${code}: ${output}`)),
      );
    });
    const request = (url, options = {}) =>
      new Promise((resolve, reject) => {
        const req = http.request(
          {
            host: "127.0.0.1",
            port: proxyPort,
            path: url,
            method: options.method ?? "GET",
            headers: { Host: host, ...options.headers },
          },
          (res) => {
            const chunks = [];
            res.on("data", (chunk) => chunks.push(chunk));
            res.on("end", () =>
              resolve({
                status: res.statusCode,
                headers: new Headers(res.headers),
                json: async () => JSON.parse(Buffer.concat(chunks).toString()),
              }),
            );
          },
        );
        req.on("error", reject);
        req.end(options.body);
      });
    for (const url of [
      "/",
      "/assets/client.js",
      "/source.tar.gz",
      "/local-api/auth/refresh",
      "/api/create_game",
      "/w0",
    ]) {
      const result = await request(url, {
        headers: {
          "X-Authentik-Jwt": "forged",
          "X-Authentik-Meta-App": "openfront",
          "X-OpenFront-Proxy-Key": proxyKey,
          "X-Forwarded-Proto": "https",
        },
      });
      assert.equal(result.status, 302, url);
      assert.equal(result.headers.get("cache-control"), "private, no-store");
      assert.equal(
        result.headers.get("location"),
        "https://identity.example.test/login",
      );
    }
    assert.equal(backendCalls, 0);
    const signed = await request("/local-api/saved?tick=42", {
      method: "POST",
      headers: {
        Cookie: "sso=allowed",
        "X-Authentik-Jwt": "forged",
        "X-Api-Key": "forged",
      },
      body: "save bytes",
    });
    assert.equal(signed.status, 200);
    assert.equal(signed.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(await signed.json(), {
      path: "/local-api/saved?tick=42",
      method: "POST",
      body: "save bytes",
    });
    assert.equal(
      (
        await request("/", {
          headers: { Host: "other.example.test", Cookie: "sso=allowed" },
        })
      ).status,
      421,
    );
    assert.equal(
      (await request("/outpost.goauthentik.io/sign_out")).status,
      200,
    );
    authFailure = true;
    assert.equal(
      (await request("/", { headers: { Cookie: "sso=allowed" } })).status,
      503,
    );
    assert.equal(backendCalls, 1);
    authFailure = false;
    for (const cookie of [undefined, "sso=allowed"]) {
      const status = await new Promise((resolve, reject) => {
        const req = http.request({
          host: "127.0.0.1",
          port: proxyPort,
          path: "/w0",
          headers: {
            Host: host,
            Connection: "Upgrade",
            Upgrade: "websocket",
            "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
            "Sec-WebSocket-Version": "13",
            ...(cookie ? { Cookie: cookie } : {}),
          },
        });
        req.once("response", (res) => {
          res.resume();
          resolve(res.statusCode);
        });
        req.once("upgrade", (res, socket) => {
          socket.destroy();
          resolve(res.statusCode);
        });
        req.once("error", reject);
        req.end();
      });
      assert.equal(status, cookie ? 101 : 302);
    }
    assert.equal(backendCalls, 2);
  },
);
