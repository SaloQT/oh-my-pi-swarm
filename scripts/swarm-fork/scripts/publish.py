"""Publish one locally verified, unsigned UTC commit to the personal fork by immutable repository ID."""
import base64
import json
import subprocess
import sys


REPOSITORY = "repositories/1464000972"
BRANCH = "swarm"


def api(route, body=None, method="POST"):
    args = ["gh", "api", f"{REPOSITORY}/{route}"]
    if body is not None:
        args += ["--method", method, "--input", "-"]
    data = json.dumps(body, ensure_ascii=False).encode() if body is not None else None
    return json.loads(subprocess.check_output(args, input=data))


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
    tree = []
    delta = git("diff-tree", "--no-renames", "--no-abbrev", "-r", "-z", parent, commit).split(b"\0")
    for raw, filename in zip(delta[0::2], delta[1::2]):
        _, mode, _, oid, kind = raw.decode().split()
        entry = {"path": filename.decode(), "mode": mode, "type": "commit" if mode == "160000" else "blob"}
        if kind == "D":
            entry.update(mode=raw.decode().split()[0].lstrip(":"), sha=None)
        elif mode == "160000":
            entry["sha"] = oid
        else:
            content = git("cat-file", "blob", oid)
            try:
                entry["content"] = content.decode("utf-8")
            except UnicodeDecodeError:
                entry["sha"] = api("git/blobs", {"encoding": "base64", "content": base64.b64encode(content).decode()})["sha"]
        tree.append(entry)
    new_tree = api("git/trees", {"base_tree": git("rev-parse", f"{parent}^{{tree}}").decode().strip(), "tree": tree})["sha"]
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
