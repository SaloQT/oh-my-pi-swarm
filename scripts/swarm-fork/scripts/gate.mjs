import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import assert from "node:assert/strict";

const executable = path.resolve(process.argv[2]);
const home = os.homedir();
const root = fs.mkdtempSync(path.join(home, "omp-fork-gate-"));
const name = path.basename(root);
const msys = value => "/" + value[0].toLowerCase() + value.slice(2).replaceAll("\\", "/");
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
function check(label, command, expected) {
	const run = spawnSync(executable, ["bash", "-c", command], { encoding: "utf8", timeout: 60_000 });
	assert.equal(run.status, 0, label);
	assert.equal(run.stdout.replaceAll("\r", "").trim(), expected, label);
	console.log("PASS", label);
}
try {
	check("MSYS path", "cd " + quote(msys(root)) + " && pwd", root);
	check("drive path", "cd " + quote(root.replaceAll("\\", "/")) + " && pwd", root);
	check("quoted backslashes", "cd " + quote(root) + " && pwd", root);
	check("home path", "cd ~/" + name + " && pwd", root);
	check(
		"relative parent and previous directory",
		"cd ~ && cd " + name + " && cd .. && cd - && pwd",
		root + "\n" + root,
	);
	const file = path.join(root, "probe.txt");
	check("MSYS redirection", "echo hi > " + quote(msys(file)) + " && cat " + quote(file), "hi");
	const temp = "/tmp/omp-fork-" + process.pid;
	check("temp redirection", "echo hi > " + temp + " && cat " + temp + " && rm " + temp, "hi");
	const cmd = msys(path.join(process.env.SystemRoot || "C:\\Windows", "System32", "cmd.exe"));
	check("MSYS executable", quote(cmd) + " /d /c echo ok", "ok");
	check("MSYS cwd", "cd /tmp && " + quote(cmd) + " /d /c cd", os.tmpdir());
} finally {
	fs.rmSync(root, { recursive: true, force: true });
}
