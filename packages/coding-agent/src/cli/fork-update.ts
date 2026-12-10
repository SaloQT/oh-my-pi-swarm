import * as path from "node:path";
import { isRecord } from "@oh-my-pi/pi-utils";
import type { UpdateOptions, UpdateOutcome } from "./update-cli";

/** Only the fork's source-build workflow stamps this value into a standalone Windows executable. */
export const FORK_REVISION = process.env.PI_COMPILED === "true" ? process.env.OMP_SWARM_REVISION : undefined;
const forkRef = "https://api.github.com/repositories/1464000972/git/ref/heads/swarm";

export async function forkHead(fetchImpl: typeof fetch = fetch): Promise<string> {
	const response = await fetchImpl(forkRef, {
		headers: { Accept: "application/vnd.github+json", "User-Agent": "omp-fork-updater" },
		signal: AbortSignal.timeout(8_000),
	});
	if (!response.ok) throw new Error(`Could not check the swarm fork (HTTP ${response.status})`);
	const ref: unknown = await response.json();
	if (
		!isRecord(ref) ||
		ref.ref !== "refs/heads/swarm" ||
		!isRecord(ref.object) ||
		ref.object.type !== "commit" ||
		typeof ref.object.sha !== "string" ||
		!/^[0-9a-f]{40}$/.test(ref.object.sha)
	)
		throw new Error("Invalid swarm fork branch response");
	return ref.object.sha;
}

export async function updateFork(opts: UpdateOptions): Promise<UpdateOutcome> {
	if (opts.channel === "canary") throw new Error("This installation tracks the swarm branch of your fork.");
	const revision = await forkHead();
	console.log(`Swarm fork · installed ${FORK_REVISION?.slice(0, 12)} · branch ${revision.slice(0, 12)}`);
	if (revision === FORK_REVISION && !opts.force) {
		console.log("Your swarm fork is up to date.");
		return { kind: "current" };
	}
	if (opts.check) {
		console.log("A fork build is available to install.");
		return { kind: "available", version: revision };
	}
	const script = path.join(path.dirname(process.execPath), "fork-update", "versions", FORK_REVISION!, "update.py");
	if (!(await Bun.file(script).exists()))
		throw new Error("The fork installer is missing. Use the omp-update skill to restore it.");
	opts.onProgress?.({ phase: "installing", version: revision });
	// The detached auto-update worker has no console, so without windowsHide Windows opens an empty one for python.
	const proc = Bun.spawn(["python", "-I", script, "--revision", revision, ...(opts.force ? ["--force"] : [])], {
		stdin: "ignore",
		stdout: "inherit",
		stderr: "inherit",
		windowsHide: true,
	});
	if ((await proc.exited) !== 0)
		throw new Error("Swarm fork update failed. See the build or verification error above.");
	return { kind: "installed", version: revision };
}
