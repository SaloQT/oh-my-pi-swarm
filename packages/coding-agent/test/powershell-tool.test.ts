import { describe, expect, it } from "bun:test";
import { POWERSHELL_ARGS, resolvePowerShellHost } from "@oh-my-pi/pi-coding-agent/exec/powershell";
import type { ToolSession } from "@oh-my-pi/pi-coding-agent/tools";
import { PowerShellTool } from "@oh-my-pi/pi-coding-agent/tools/powershell";

const WIN = { env: { ProgramFiles: "C:\\Program Files", SystemRoot: "C:\\Windows" }, exists: () => false };

function textOf(result: { content: Array<{ type: string; text?: string }> }): string {
	return result.content
		.filter(part => part.type === "text")
		.map(part => part.text ?? "")
		.join("\n");
}

describe("resolvePowerShellHost", () => {
	it("prefers pwsh on PATH, then the PowerShell 7 install directory", () => {
		expect(resolvePowerShellHost({ ...WIN, which: name => (name === "pwsh.exe" ? "C:\\pwsh.exe" : null) })).toBe(
			"C:\\pwsh.exe",
		);
		expect(
			resolvePowerShellHost({
				...WIN,
				which: () => null,
				exists: target => target.endsWith("PowerShell\\7\\pwsh.exe"),
			}),
		).toBe("C:\\Program Files\\PowerShell\\7\\pwsh.exe");
	});

	it("falls back to Windows PowerShell in System32, and reports absence", () => {
		expect(
			resolvePowerShellHost({
				...WIN,
				which: () => null,
				exists: target => target.endsWith("System32\\WindowsPowerShell\\v1.0\\powershell.exe"),
			}),
		).toBe("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
		expect(resolvePowerShellHost({ ...WIN, which: () => null })).toBeUndefined();
	});
});

describe("powershell tool", () => {
	const session = { cwd: process.cwd() } as unknown as ToolSession;

	it.skipIf(process.platform !== "win32")("is offered on Windows and runs argv, not a shell", async () => {
		const tool = PowerShellTool.createIf(session);
		expect(tool).not.toBeNull();
		// The host is invoked with these flags and the script as ONE argument, so
		// nothing can expand `$` on the way (the bash tool's failure mode).
		expect([...POWERSHELL_ARGS]).toEqual(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command"]);

		const result = await tool!.execute("powershell-test", {
			command:
				"Write-Output 'héllo €'; $env:OMP_PROBE='passed'; for($i=0;$i -lt 2;$i++){ \"n=$i probe=$env:OMP_PROBE\" }",
		});
		const output = textOf(result);
		expect(output).toContain("héllo €");
		expect(output).toContain("n=0 probe=passed");
		expect(output).toContain("n=1 probe=passed");
		expect(result.details?.exitCode).toBe(0);
	});

	it.skipIf(process.platform !== "win32")("reports a nonzero exit without throwing", async () => {
		const tool = PowerShellTool.createIf(session)!;
		const result = await tool.execute("powershell-test", { command: "exit 3" });
		expect(result.details?.exitCode).toBe(3);
		expect(result.isError).toBe(true);
	});

	it.skipIf(process.platform !== "win32")("rejects a missing working directory", async () => {
		const tool = PowerShellTool.createIf(session)!;
		await expect(tool.execute("powershell-test", { command: "1", cwd: "no-such-directory-xyz" })).rejects.toThrow(
			/Working directory does not exist/,
		);
	});
});
