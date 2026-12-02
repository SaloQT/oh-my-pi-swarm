"""Publish one locally verified, unsigned UTC commit to the personal fork by immutable repository ID."""
import base64
import json
import subprocess
import sys
import time


REPOSITORY = "repositories/1464000972"
BRANCH = "swarm"
# A large upstream merge is sent as a chain of trees; GitHub times out (HTTP 502) on much larger requests.
TREE_BATCH_BYTES = 1 << 20
TREE_BATCH_ENTRIES = 500
RETRIES = 4


def api(route, body=None, method="POST"):
    args = ["gh", "api", f"{REPOSITORY}/{route}"]
    if body is not None:
        args += ["--method", method, "--input", "-"]
    data = json.dumps(body, ensure_ascii=False).encode() if body is not None else None
    for attempt in range(RETRIES + 1):
        result = subprocess.run(args, input=data, capture_output=True)
        if result.returncode == 0:
            return json.loads(result.stdout)
        error = result.stderr.decode(errors="replace").strip()
        # Creating blobs, trees and commits is idempotent, so a server error is safe to retry.
        if attempt == RETRIES or "(HTTP 5" not in error:
            print(f"gh api {route}: {error}", file=sys.stderr)
            raise subprocess.CalledProcessError(result.returncode, args, result.stdout, result.stderr)
        time.sleep(2**attempt)


def git(*args):
    return subprocess.check_output(["git", *args])


def publish(revision):
    commit = git("rev-parse", "--verify", f"{revision}^{{commit}}").decode().strip()
    parent, *other_parents = git("show", "-s", "--format=%P", commit).decode().split()
    head = api(f"git/ref/heads/{BRANCH}")["object"]["sha"]
    if commit == head:
        print(f"Already published {commit}")
        return
    if head != parent:
        raise ValueError("The fork moved or the first parent is not published. Fetch and integrate before publishing.")
    # A merged parent must already be in the fork network; its blobs are then referenced, not uploaded.
    known = set()
    for other in other_parents:
        if api(f"git/commits/{other}")["sha"] != other:
            raise ValueError(f"Merged parent {other} is not in the fork network")
        listing = git("ls-tree", "-r", "-z", "--full-tree", other).split(b"\0")
        known.update(line.split()[2].decode() for line in listing if line)
    batches, batch, batch_bytes = [], [], 0
    delta = git("diff-tree", "--no-renames", "--no-abbrev", "-r", "-z", parent, commit).split(b"\0")
    for raw, filename in zip(delta[0::2], delta[1::2]):
        _, mode, _, oid, kind = raw.decode().split()
        entry = {"path": filename.decode(), "mode": mode, "type": "commit" if mode == "160000" else "blob"}
        if kind == "D":
            entry.update(mode=raw.decode().split()[0].lstrip(":"), sha=None)
        elif mode == "160000" or oid in known:
            entry["sha"] = oid
        else:
            content = git("cat-file", "blob", oid)
            try:
                entry["content"] = content.decode("utf-8")
                batch_bytes += len(content)
            except UnicodeDecodeError:
                entry["sha"] = api("git/blobs", {"encoding": "base64", "content": base64.b64encode(content).decode()})["sha"]
        batch.append(entry)
        if len(batch) >= TREE_BATCH_ENTRIES or batch_bytes >= TREE_BATCH_BYTES:
            batches.append(batch)
            batch, batch_bytes = [], 0
    if batch or not batches:
        batches.append(batch)
    new_tree = git("rev-parse", f"{parent}^{{tree}}").decode().strip()
    for batch in batches:
        new_tree = api("git/trees", {"base_tree": new_tree, "tree": batch})["sha"]
    if new_tree != git("rev-parse", f"{commit}^{{tree}}").decode().strip():
        raise ValueError("Tree verification failed")
    raw_commit = git("cat-file", "commit", commit).decode()
    header, message = raw_commit.split("\n\n", 1)
    if "gpgsig " in header or "encoding " in header:
        raise ValueError("Publishing requires an unsigned UTF-8 commit")
    body = {"message": message, "parents": [parent, *other_parents], "tree": new_tree}
    for role, fmt in [("author", "%an%x00%ae%x00%aI"), ("committer", "%cn%x00%ce%x00%cI")]:
        name, email, date = git("show", "-s", f"--format={fmt}", commit).decode().strip().split("\0")
        if (name, email) != ("OMP Maintainer", "omp-maintainer@example.invalid") or not date.endswith(("+00:00", "Z")):
            raise ValueError("Use the neutral maintainer identity and a UTC timestamp for fork commits")
        body[role] = {"name": name, "email": email, "date": date}
    published = api("git/commits", body)["sha"]
    if published != commit:
        raise ValueError(f"Commit did not round trip: {published} vs {commit}. Branch not advanced.")
    updated = api(f"git/refs/heads/{BRANCH}", {"sha": commit, "force": False}, "PATCH")["object"]["sha"]
    if updated != commit:
        raise ValueError("Fork verification failed")
    print(f"Published {BRANCH} {commit}")


if __name__ == "__main__":
    publish(sys.argv[1] if len(sys.argv) > 1 else "HEAD")
