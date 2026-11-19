/**
 * PowerShell host discovery for the `powershell` tool.
 *
 * The `bash` tool always runs the embedded POSIX (brush) shell, so PowerShell
 * syntax must never be handed to it: a cmdlet is an unknown command, `@{…}` is a
 * parse error, and `$var`/backticks inside a double-quoted `pwsh -Command`
 * payload are expanded by the POSIX shell before pwsh ever sees them. The
 * `powershell` tool therefore spawns a PowerShell host directly with argv — no
 * shell parses the script, so nothing can rewrite it on the way.
 */
import * as fs from "node:fs";
import * as path from "node:path";

/** Process-scoped flags for a non-interactive, policy-bypassed PowerShell run. */
export const POWERSHELL_ARGS = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command"] as const;

export interface PowerShellHostProbe {
	which?: (name: string) => string | null | undefined;
	exists?: (target: string) => boolean;
	env?: Record<string, string | undefined>;
}

/**
 * Host discovery in the documented order: `pwsh` on PATH, the PowerShell 7
 * install directory, then Windows PowerShell on PATH and in `System32`.
 */
export function resolvePowerShellHost(probe: PowerShellHostProbe = {}): string | undefined {
	const which = probe.which ?? ((name: string) => Bun.which(name));
	const exists = probe.exists ?? ((target: string) => fs.existsSync(target));
	const env = probe.env ?? Bun.env;

	for (const name of ["pwsh.exe", "pwsh"]) {
		const hit = which(name);
		if (hit) return hit;
	}
	const programFiles = env.ProgramFiles ?? env.PROGRAMFILES;
	if (programFiles) {
		const candidate = path.join(programFiles, "PowerShell", "7", "pwsh.exe");
		if (exists(candidate)) return candidate;
	}
	for (const name of ["powershell.exe", "powershell"]) {
		const hit = which(name);
		if (hit) return hit;
	}
	const systemRoot = env.SystemRoot ?? env.SYSTEMROOT;
	if (systemRoot) {
		const candidate = path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
		if (exists(candidate)) return candidate;
	}
	return undefined;
}
