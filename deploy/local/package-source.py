#!/usr/bin/env python3
"""Package the actual fork source, including checked-out Git submodules."""

import argparse
import gzip
import hashlib
import io
import json
from pathlib import Path
import subprocess
import tarfile


def git(root, *arguments):
    return subprocess.check_output(["git", "-C", str(root), *arguments])


def source_paths(root, output):
    tracked = git(root, "ls-files", "--cached", "--recurse-submodules", "-z")
    added = git(root, "ls-files", "--others", "--exclude-standard", "-z")
    excluded = {".git", "node_modules", "debug_tooling", ".worktrees", "static", "build", "out", "dist", "coverage", ".claude", ".idea", ".vscode", "__pycache__"}
    for name in sorted(set((tracked + added).decode().split("\0")) - {""}):
        path = Path(name)
        if any(part in excluded or part.startswith(".env") for part in path.parts):
            continue
        if path.name.endswith((".sqlite", ".sqlite-shm", ".sqlite-wal", ".tar.gz", ".log")):
            continue
        absolute = root / path
        if absolute.resolve() == output.resolve() or not absolute.exists() or absolute.is_dir():
            continue
        yield path


def package_source(root, output):
    revision = git(root, "rev-parse", "HEAD").decode().strip()
    dirty = bool(git(root, "status", "--porcelain", "--untracked-files=normal"))
    paths = list(source_paths(root, output))
    submodules = []
    for entry in git(root, "ls-files", "--stage", "-z").decode().split("\0"):
        if entry.startswith("160000 "):
            attributes, name = entry.split("\t", 1)
            submodules.append({"path": name, "revision": attributes.split()[1], "included": (root / name / ".git").exists()})
    output.parent.mkdir(parents=True, exist_ok=True)

    def normalize(info):
        info.uid = info.gid = info.mtime = 0
        info.uname = info.gname = ""
        return info

    with output.open("wb") as raw:
        with gzip.GzipFile(filename="", mode="wb", fileobj=raw, mtime=0, compresslevel=1) as compressed:
            with tarfile.open(mode="w|", fileobj=compressed) as archive:
                for path in paths:
                    archive.add(root / path, arcname=f"openfront-local/{path.as_posix()}", recursive=False, filter=normalize)
                metadata = json.dumps({"baseRevision": revision, "workingTreeChanges": dirty, "submodules": submodules}, indent=2).encode() + b"\n"
                info = normalize(tarfile.TarInfo("openfront-local/SOURCE-REVISION.json"))
                info.size = len(metadata)
                info.mode = 0o644
                archive.addfile(info, io.BytesIO(metadata))

    with output.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    print(json.dumps({"path": str(output), "sha256": digest, "files": len(paths), "bytes": output.stat().st_size, "baseRevision": revision, "workingTreeChanges": dirty}))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[2])
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    package_source(args.root.resolve(), args.output or args.root / "deploy/local/source.tar.gz")
