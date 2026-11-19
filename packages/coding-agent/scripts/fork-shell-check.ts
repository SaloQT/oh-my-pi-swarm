// Drive-path quoting check through the same engine entry point the agent's bash tool uses.
// Run with the checkout as cwd so @oh-my-pi/pi-natives resolves to the freshly built addon:
//   cd <checkout>/packages/coding-agent && bun <this file>
import { executeShell } from "@oh-my-pi/pi-natives";

async function run(command: string): Promise<string> {
	let out = "";
	await executeShell({ command, cwd: "C:/" }, (error, chunk) => {
		if (!error && chunk) out += chunk;
	});
	return out.replace(/\r/g, "").trim();
}

// MSYS spelling of the temp directory (`/c/Users/.../Temp`) and a per-run file name in it.
const temp = (process.env.TEMP ?? "C:\\Windows\\Temp").replace(/\\/g, "/");
const msysTemp = `/${temp[0].toLowerCase()}${temp.slice(2)}`;
const file = `omp-exec-check-${process.pid}.txt`;

const cases: [string, string, string][] = [
	["rg end anchor with only matching", String.raw`printf 'foo.rs\nbar.py\n' | rg -o '\.[a-z]+$' -`, ".rs\n.py"],
	["rg end anchor with replacement", String.raw`printf 'foo.rs\nbar.py\n' | rg -r X '[a-z]+$' -`, "foo.X\nbar.X"],
	["rg end anchor with count", String.raw`printf 'foo.rs\nbar.py\n' | rg --count-matches 's$' -`, "1"],
	[
		"redirect to an MSYS drive path",
		`echo hi > ${msysTemp}/${file}; cat '${temp}/${file}'; rm '${temp}/${file}'`,
		"hi",
	],
	["redirect to /tmp reads back", `echo hi > /tmp/${file}; cat /tmp/${file}; rm /tmp/${file}`, "hi"],
	["grep -o anchors $ at line end", String.raw`printf 'foo.rs\nbar.py\n' | grep -o '\.[a-z]*$'`, ".rs\n.py"],
	["grep -z anchors $ per record", String.raw`printf 'ab\0cb\0xa\0' | grep -z 'b$' | tr '\0' ,`, "ab,cb,"],
	["program run by MSYS path", "/c/Windows/System32/cmd.exe /d /c echo ok", "ok"],
	["program run with cwd /tmp", "cd /tmp && /c/Windows/System32/cmd.exe /d /c cd", temp.replace(/\//g, "\\")],
	[
		"unquoted drive path survives",
		String.raw`python -c "import sys;print(sys.argv[1])" C:\Windows\win.ini`,
		String.raw`C:\Windows\win.ini`,
	],
	[
		"unquoted assignment survives",
		String.raw`CARGO_TARGET_DIR=C:\gh\kuna\work; echo $CARGO_TARGET_DIR`,
		String.raw`C:\gh\kuna\work`,
	],
	["cd to a quoted-backslash path", `cd '${temp.replaceAll("/", "\\")}' && pwd`, temp.replaceAll("/", "\\")],
	["cd to an MSYS drive path", `cd '${msysTemp}' && pwd`, temp.replaceAll("/", "\\")],
];
let failed = 0;
for (const [name, cmd, want] of cases) {
	const got = await run(cmd);
	const ok = got === want;
	if (!ok) failed++;
	console.log(
		`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `\n  want: ${JSON.stringify(want)}\n  got:  ${JSON.stringify(got)}`}`,
	);
}
process.exit(failed ? 1 : 0);
