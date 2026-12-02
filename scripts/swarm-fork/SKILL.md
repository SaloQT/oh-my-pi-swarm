---
name: omp-update
description: "Update, check, rebuild or roll back the user's Windows Swarm OMP from their own fork. Use for requests such as update OMP, update my swarm fork, bring in Gerry's changes, or preserve my local OMP fixes."
---

# Update the personal Swarm OMP fork

The authoritative source is the `swarm` branch of GitHub repository ID `1464000972`. Gerry’s `gerry/native-swarm` branch in repository `1461329850` is the upstream for integrations. The installed executable is `%LOCALAPPDATA%\omp\omp.exe`.

## Install the fork

Run the installed executable with `--fork-revision`, then `update --check`. For “update OMP”, run `update` and verify `--fork-revision`, `--smoke-test` and `swarm selftest`. The CLI checks the fork branch by repository ID. It builds the requested commit in a separate local checkout, tests it and keeps a dated backup. Existing OMP sessions pick up the new executable when reopened. Rebuilding the same revision uses `update --force`.

Interactive startup uses this same branch when `update.auto` is true in the user’s OMP settings. The branch can advance while OMP’s upstream semantic version stays the same. Compare the full Git commit when checking the installation. If the network, build or tests fail, address that failure and retry.

## Update the fork with Gerry’s changes

When the user wants newer upstream changes brought into their fork, inspect both branch tips and the working tree. Use a separate branch or worktree for the merge. Keep the local fixes and their tests, resolve conflicts, and run the affected suites. Preserve package licenses and the bundled swarm-skill provenance. Publish the verified integration to the personal fork when the request includes updating that fork. The automatic installer consumes commits already published there.

When Gerry's branch is behind upstream, merge `main` of `https://github.com/can1357/oh-my-pi` directly. The development checkout may be shallow (grafted at Gerry's last merge); run `git fetch --unshallow gerry` before merging so Git finds the real merge base. Upstream rewrote the terminal UI as reactive JSX in 19.0, so swarm cards live in `packages/coding-agent/src/ui/tools` and the board in `packages/coding-agent/src/ui/overlays/panels`; prompt templates use `{% if %}` blocks, not Handlebars.

The local development checkout is usually `C:\coding\oh-my-pi-amgerry-swarm`. Locate it from the repository when that path changes. The repository contains the canonical copy of this skill under `scripts/swarm-fork`. Its `scripts/publish.py` publishes a verified Git commit using the numeric GitHub repository endpoint and checks the tree and commit IDs before moving the branch. It accepts an unsigned UTC commit made with the neutral Git identity `OMP Maintainer <omp-maintainer@example.invalid>` and advances the fork by fast-forward. Publish each new first-parent commit in order. For a merge, the script checks that the other parents are already in the fork network, references their files by blob ID instead of uploading them, and sends the tree in batches, so a large upstream merge publishes in a few requests. Keep personal contact information out of source, commit metadata and requests.

## Bootstrap or restore

Use Windows PowerShell 5.1, Git, GitHub CLI for publication, Bun at the repository’s pinned version, Python 3.11+ with psutil, and the repository’s Rust/MSVC toolchain. Set `$env:OMP_SWARM_REVISION` to the clean fork checkout’s full `git rev-parse HEAD` before building the CLI. Build native changes in `packages/natives` before `packages/coding-agent`. The included `scripts/monitor.py` samples RAM for a command and its children. Automatic RAM stops require `HARNESS_ENFORCE_RAM_LIMITS=1`.

For the first installation or a missing installer, run the checkout’s `scripts/swarm-fork/scripts/update.py` with `python -I`, giving it `--revision <full SHA> --checkout <absolute checkout> --candidate <absolute checkout>\packages\coding-agent\dist\omp.exe`. It independently verifies the fork head, built revision, executable hash, swarm, shell and regression checks before replacing the live application.

For a requested rollback, choose a verified `omp.exe.bak-before-*` beside the installation. Stage it on the same volume, keep the current executable as a separate backup, swap it into place, then verify its revision, smoke test and swarm self-test. To stay on that older revision, turn off `update.auto` until the fork has a fixed commit.
