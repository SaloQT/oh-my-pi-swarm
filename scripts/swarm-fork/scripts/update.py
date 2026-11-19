"""Build and install the exact commit advertised by the personal swarm fork. Windows only."""
import argparse
import contextlib
import hashlib
import json
import msvcrt
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parent))
from monitor import run

REF = "https://api.github.com/repositories/1464000972/git/ref/heads/swarm"
# GitHub fork networks share Git objects. This endpoint only transports the exact object selected by REF.
OBJECTS = "https://github.com/AMGerry/oh-my-pi.git"
INSTALL = Path(os.environ["LOCALAPPDATA"]) / "omp"
EXE = INSTALL / "omp.exe"
STATE = INSTALL / "fork-update"
CACHE = Path(os.environ["LOCALAPPDATA"]) / "omp-swarm-build"
SKILL = Path.home() / ".omp" / "agent" / "managed-skills" / "omp-update"


def output(*args, cwd=None, timeout=60):
    return subprocess.check_output(args, cwd=cwd, stdin=subprocess.DEVNULL, text=True, timeout=timeout).strip()


def branch_head():
    req = urllib.request.Request(REF, headers={"User-Agent": "omp-fork-updater", "Accept": "application/vnd.github+json"})
    with urllib.request.urlopen(req, timeout=12) as response:
        ref = json.load(response)
    sha = ref["object"]["sha"]
    if ref["ref"] != "refs/heads/swarm" or ref["object"]["type"] != "commit" or not re.fullmatch("[0-9a-f]{40}", sha):
        raise ValueError("Invalid personal fork ref")
    return sha


def sha256(file):
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


@contextlib.contextmanager
def install_lock():
    STATE.mkdir(parents=True, exist_ok=True)
    with (STATE / "install.lock").open("a+b") as lock:
        if lock.tell() == 0:
            lock.write(b"0")
            lock.flush()
        lock.seek(0)
        deadline = time.monotonic() + 30 * 60
        while True:
            try:
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
                break
            except OSError:
                if time.monotonic() >= deadline:
                    raise TimeoutError("Another fork update still owns the installation lock") from None
                time.sleep(1)
        try:
            yield
        finally:
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_UNLCK, 1)


def checkout(revision):
    CACHE.mkdir(exist_ok=True)
    if not (CACHE / ".git").exists():
        if any(CACHE.iterdir()):
            raise ValueError(f"Build directory is already in use: {CACHE}")
        run(["git", "init", "-q", str(CACHE)])
    if output("git", "status", "--porcelain", cwd=CACHE):
        raise ValueError(f"Preserve the local edits in the updater's checkout before updating: {CACHE}")
    run(["git", "fetch", "--no-tags", "--depth=2", OBJECTS, revision], cwd=CACHE)
    if output("git", "rev-parse", "FETCH_HEAD", cwd=CACHE) != revision:
        raise ValueError("Fetched Git object differs from the personal fork")
    run(["git", "-c", "core.longpaths=true", "checkout", "--detach", revision], cwd=CACHE)
    return CACHE


def build(source, revision):
    env = dict(os.environ, OMP_SWARM_REVISION=revision)
    env.setdefault("CARGO_BUILD_JOBS", "3")
    run(["bun", "install", "--frozen-lockfile"], cwd=source, env=env)
    run(["bun", "run", "build"], cwd=source / "packages/natives", env=env)
    run(["bun", "run", "build"], cwd=source / "packages/coding-agent", env=env)
    return source / "packages/coding-agent/dist/omp.exe"


def verify(source, candidate, revision):
    if output(candidate, "--fork-revision") != revision:
        raise ValueError("The executable does not report the selected fork revision")
    run([str(candidate), "--smoke-test"])
    run([str(candidate), "swarm", "selftest"])
    run(["node", str(source / "scripts/swarm-fork/scripts/gate.mjs"), str(candidate)])
    run(["bun", "scripts/fork-shell-check.ts"], cwd=source / "packages/coding-agent")
    run(["bun", "test", "test/swarm/model-picker.test.ts", "test/swarm/swarm.test.ts", "test/cli/fork-update.test.ts", "test/powershell-tool.test.ts"], cwd=source / "packages/coding-agent")


def copy_atomic(source, dest):
    dest.parent.mkdir(parents=True, exist_ok=True)
    staging = dest.with_name(dest.name + "." + uuid.uuid4().hex + ".tmp")
    try:
        shutil.copy2(source, staging)
        os.replace(staging, dest)
    finally:
        staging.unlink(missing_ok=True)


def install(source, candidate, revision):
    package = source / "scripts/swarm-fork"
    helpers = STATE / "versions" / revision
    for name in ("update.py", "monitor.py"):
        copy_atomic(package / "scripts" / name, helpers / name)
    label = time.strftime("%Y%m%d-%H%M%S") + "-" + uuid.uuid4().hex[:8]
    backup = INSTALL / ("omp.exe.bak-before-" + label)
    previous = INSTALL / ("omp.exe.replaced-" + label)
    with tempfile.NamedTemporaryFile(dir=INSTALL, suffix=".exe", delete=False) as handle:
        staged = Path(handle.name)
    try:
        shutil.copy2(candidate, staged)
        digest = sha256(candidate)
        if sha256(staged) != digest:
            raise ValueError("Staged executable hash mismatch")
        if EXE.exists():
            shutil.copy2(EXE, backup)
            os.rename(EXE, previous)
        try:
            os.replace(staged, EXE)
            if output(EXE, "--fork-revision") != revision or sha256(EXE) != digest:
                raise ValueError("Installed executable verification failed")
            run([str(EXE), "--smoke-test"])
            copy_atomic(package / "scripts/publish.py", STATE / "publish.py")
            copy_atomic(package / "scripts/git-remote-omp-fork", INSTALL / "git-remote-omp-fork")
            copy_atomic(package / "scripts/publish.py", SKILL / "scripts/publish.py")
            copy_atomic(package / "SKILL.md", SKILL / "SKILL.md")
        except BaseException:
            if previous.exists():
                os.replace(previous, EXE)
            raise
    finally:
        staged.unlink(missing_ok=True)
    if previous.exists():
        try:
            previous.unlink()
        except PermissionError:
            pass  # Running sessions may still map the previous image.
    print(f"Installed fork {revision} sha256={digest}", flush=True)
    if backup.exists():
        print(f"Backup {backup}", flush=True)


def main():
    # The checkout belongs to the updater even when OMP was launched from a Git hook or worktree.
    for key in ("GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"):
        os.environ.pop(key, None)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--revision", required=True)
    parser.add_argument("--force", action="store_true")
    parser.add_argument("--candidate", type=Path, help="Bootstrap from a verified local fork build")
    parser.add_argument("--checkout", type=Path, help="Clean checkout used to build the bootstrap executable")
    args = parser.parse_args()
    if bool(args.candidate) != bool(args.checkout):
        parser.error("--candidate and --checkout go together")
    with install_lock():
        head = branch_head()
        if args.revision != head:
            raise ValueError("The fork branch moved. Recheck for the new revision.")
        if not args.candidate and EXE.exists() and output(EXE, "--fork-revision") == head and not args.force:
            print(f"Already running fork {head}")
            return
        source = args.checkout.resolve() if args.checkout else checkout(head)
        if output("git", "rev-parse", "HEAD", cwd=source) != head or output("git", "status", "--porcelain", cwd=source):
            raise ValueError("The build needs a clean checkout at the personal fork revision")
        candidate = args.candidate.resolve() if args.candidate else build(source, head)
        verify(source, candidate, head)
        if branch_head() != head:
            raise ValueError("A newer fork commit arrived during the build. Rerun the update.")
        install(source, candidate, head)


if __name__ == "__main__":
    main()
