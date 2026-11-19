import { expect, it } from "bun:test";
import { forkHead } from "../../src/cli/fork-update";

function reply(value: unknown, status = 200): typeof fetch {
	return (async (url: string | URL | Request) => {
		expect(String(url)).toBe("https://api.github.com/repositories/1464000972/git/ref/heads/swarm");
		return Response.json(value, { status });
	}) as typeof fetch;
}

it("resolves the personal fork's exact branch, including when the upstream OMP version is unchanged", async () => {
	const sha = "e".repeat(40);
	await expect(forkHead(reply({ ref: "refs/heads/swarm", object: { type: "commit", sha } }))).resolves.toBe(sha);
	await expect(forkHead(reply({ ref: "refs/heads/main", object: { type: "commit", sha } }))).rejects.toThrow(
		"Invalid",
	);
	await expect(
		forkHead(reply({ ref: "refs/heads/swarm", object: { type: "commit", sha: "latest" } })),
	).rejects.toThrow("Invalid");
	await expect(forkHead(reply({}, 404))).rejects.toThrow("404");
});
