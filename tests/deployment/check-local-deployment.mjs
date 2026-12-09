import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));

function temporaryDirectory(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "openfront-deploy-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

await test("the source download includes local changes and submodule code, and excludes local secrets and generated files", (t) => {
  const directory = temporaryDirectory(t);
  const git = (...args) => execFileSync("git", ["-C", directory, ...args]);
  git("init", "-q");
  fs.writeFileSync(path.join(directory, "game.ts"), "original\n");
  git("add", "game.ts");
  git(
    "-c",
    "user.name=Deployment Test",
    "-c",
    "user.email=test@localhost",
    "commit",
    "-qm",
    "TEST: initial source",
  );
  fs.writeFileSync(path.join(directory, "game.ts"), "local behavior\n");
  fs.writeFileSync(path.join(directory, "local-api.ts"), "local accounts\n");
  for (const name of [
    ".env",
    "debug_tooling/secrets.txt",
    "static/built.js",
    "node_modules/vendor.js",
    "local.sqlite",
    "deploy/local/source.tar.gz",
  ]) {
    const target = path.join(directory, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, "must not be distributed");
  }
  const submodule = temporaryDirectory(t);
  execFileSync("git", ["-C", submodule, "init", "-q"]);
  fs.writeFileSync(path.join(submodule, "engine.ts"), "engine source\n");
  execFileSync("git", ["-C", submodule, "add", "engine.ts"]);
  execFileSync("git", [
    "-C",
    submodule,
    "-c",
    "user.name=Deployment Test",
    "-c",
    "user.email=test@localhost",
    "commit",
    "-qm",
    "TEST: engine source",
  ]);
  git(
    "-c",
    "protocol.file.allow=always",
    "submodule",
    "add",
    "-q",
    submodule,
    "engine",
  );
  const engineRevision = execFileSync(
    "git",
    ["-C", submodule, "rev-parse", "HEAD"],
    { encoding: "utf8" },
  ).trim();
  git(
    "update-index",
    "--add",
    "--cacheinfo",
    `160000,${engineRevision},optional-gatekeeper`,
  );
  const archive = path.join(directory, "deploy/local/source.tar.gz");
  const report = JSON.parse(
    execFileSync(
      "python3",
      [
        path.join(root, "deploy/local/package-source.py"),
        "--root",
        directory,
        "--output",
        archive,
      ],
      { encoding: "utf8" },
    ),
  );
  const contents = execFileSync("tar", ["-tzf", archive], { encoding: "utf8" })
    .trim()
    .split("\n");
  assert.deepEqual(
    contents.sort(),
    [
      "openfront-local/.gitmodules",
      "openfront-local/SOURCE-REVISION.json",
      "openfront-local/engine/engine.ts",
      "openfront-local/game.ts",
      "openfront-local/local-api.ts",
    ].sort(),
  );
  assert.equal(
    execFileSync("tar", ["-xOzf", archive, "openfront-local/game.ts"], {
      encoding: "utf8",
    }),
    "local behavior\n",
  );
  assert.equal(report.workingTreeChanges, true);
  const metadata = JSON.parse(
    execFileSync(
      "tar",
      ["-xOzf", archive, "openfront-local/SOURCE-REVISION.json"],
      { encoding: "utf8" },
    ),
  );
  assert.deepEqual(metadata.submodules, [
    { path: "engine", revision: engineRevision, included: true },
    { path: "optional-gatekeeper", revision: engineRevision, included: false },
  ]);
});

await test("startup fails when either IPv4 or IPv6 egress protection cannot be installed", (t) => {
  const directory = temporaryDirectory(t);
  const captured = path.join(directory, "captured");
  fs.mkdirSync(captured);
  for (const command of ["iptables-restore", "ip6tables-restore"]) {
    fs.writeFileSync(
      path.join(directory, command),
      '#!/bin/sh\ncat > "$CAPTURE/' +
        command +
        '"\n[ "$FAIL_COMMAND" != "' +
        command +
        '" ]\n',
      { mode: 0o755 },
    );
  }
  for (const failure of ["iptables-restore", "ip6tables-restore"]) {
    const result = spawnSync(
      "sh",
      [path.join(root, "deploy/local/block-egress.sh")],
      {
        env: {
          ...process.env,
          PATH: `${directory}:${process.env.PATH}`,
          CAPTURE: captured,
          FAIL_COMMAND: failure,
        },
      },
    );
    assert.notEqual(result.status, 0);
  }
  const ipv4 = fs.readFileSync(path.join(captured, "iptables-restore"), "utf8");
  assert(
    ipv4.indexOf("-d 127.0.0.11/32 -j REJECT") <
      ipv4.indexOf("-o lo -j ACCEPT"),
  );
  assert.match(ipv4, /:OUTPUT DROP/);
  assert.match(
    fs.readFileSync(path.join(captured, "ip6tables-restore"), "utf8"),
    /:OUTPUT DROP/,
  );
});
