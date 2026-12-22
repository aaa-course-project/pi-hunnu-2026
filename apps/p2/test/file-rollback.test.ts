import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import fileRollbackExtension from "../../../.pi/extensions/file-rollback.ts";
import { type RollbackFsAdapter, TurnFileRollbackTracker } from "../plugins/file-rollback/core.ts";
import { createNodeRollbackFsAdapter } from "../plugins/file-rollback/node-fs.ts";
import { listPlugins } from "../src/hosts/plugins.ts";

function countingFs(inner: RollbackFsAdapter): { fs: RollbackFsAdapter; writeCount: () => number } {
	let writes = 0;
	return {
		fs: {
			inspectPath: (root, p) => inner.inspectPath(root, p),
			readBytes: (abs) => inner.readBytes(abs),
			async writeBytes(abs, bytes) {
				writes += 1;
				await inner.writeBytes(abs, bytes);
			},
		},
		writeCount: () => writes,
	};
}

describe("file-rollback shared core & dual-end acceptance", () => {
	it("merges multiple edits in one turn and restores only the chosen file byte-for-byte", async () => {
		const dir = await mkdtemp(join(tmpdir(), "pi-rollback-normal-"));
		try {
			const loginPath = join(dir, "Login.vue");
			const routerPath = join(dir, "router.ts");

			// Pre-turn uncommitted user comment with CRLF bytes preserved
			const loginOriginal = Buffer.from("// user uncommitted comment\r\n<template>Login v1</template>\r\n");
			const routerOriginal = Buffer.from("export const routes = ['/'];\n");
			await writeFile(loginPath, loginOriginal);
			await writeFile(routerPath, routerOriginal);

			const tracker = new TurnFileRollbackTracker();
			const { fs, writeCount } = countingFs(createNodeRollbackFsAdapter());

			tracker.beginTurn("turn-1", dir);

			// Edit #1 on Login.vue
			await tracker.captureBeforeTool(
				{ callId: "c1", toolName: "edit", inputPath: "Login.vue", workspaceRoot: dir },
				fs,
			);
			await writeFile(loginPath, "// user uncommitted comment\r\n<template>Login v2</template>\r\n");
			await tracker.recordAfterTool({ callId: "c1", succeeded: true }, fs);

			// Edit #2 on Login.vue (same turn)
			await tracker.captureBeforeTool(
				{ callId: "c2", toolName: "edit", inputPath: "Login.vue", workspaceRoot: dir },
				fs,
			);
			await writeFile(loginPath, "// user uncommitted comment\r\n<template>Login v3</template>\r\n");
			await tracker.recordAfterTool({ callId: "c2", succeeded: true }, fs);

			// Edit on router.ts (same turn)
			await tracker.captureBeforeTool(
				{ callId: "c3", toolName: "edit", inputPath: "router.ts", workspaceRoot: dir },
				fs,
			);
			await writeFile(routerPath, "export const routes = ['/', '/login'];\n");
			await tracker.recordAfterTool({ callId: "c3", succeeded: true }, fs);

			const summary = await tracker.getSummary(fs);
			assert.equal(summary.files.length, 2);

			const loginItem = summary.files.find((f) => f.relativePath === "Login.vue");
			const routerItem = summary.files.find((f) => f.relativePath === "router.ts");
			assert.ok(loginItem);
			assert.ok(routerItem);
			assert.equal(loginItem.editCount, 2);
			assert.equal(loginItem.status, "ready");
			assert.equal(loginItem.canUndo, true);

			// Diff inspection before undo
			const diff = await tracker.inspectFile("Login.vue", fs);
			assert.equal(diff.ok, true);
			assert.equal(diff.canUndo, true);
			assert.match(diff.turnDiff ?? "", /-.*Login v1/);
			assert.match(diff.turnDiff ?? "", /\+.*Login v3/);

			// Undo ONLY Login.vue
			const undo = await tracker.undoFile("Login.vue", fs);
			assert.equal(undo.ok, true);
			assert.equal(undo.status, "undone");
			assert.equal(writeCount(), 1);

			// Login.vue restored byte-for-byte (including CRLF & user comment); router.ts untouched
			const loginAfter = await readFile(loginPath);
			assert.equal(Buffer.compare(loginAfter, loginOriginal), 0);
			assert.equal(await readFile(routerPath, "utf-8"), "export const routes = ['/', '/login'];\n");

			// Re-check status: Login.vue is now marked undone, router.ts still ready
			const afterSummary = await tracker.getSummary(fs);
			assert.equal(afterSummary.files.find((f) => f.relativePath === "Login.vue")?.status, "undone");
			assert.equal(afterSummary.files.find((f) => f.relativePath === "router.ts")?.status, "ready");
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("detects external/cross-end modifications and refuses restore with 0 writes", async () => {
		const dir = await mkdtemp(join(tmpdir(), "pi-rollback-conflict-"));
		try {
			const loginPath = join(dir, "Login.vue");
			await writeFile(loginPath, "line1\n");

			// Independent Web & CLI trackers on the same workspace
			const webTracker = new TurnFileRollbackTracker();
			const cliTracker = new TurnFileRollbackTracker();
			const webFs = countingFs(createNodeRollbackFsAdapter());
			const cliFs = countingFs(createNodeRollbackFsAdapter());

			// Web performs 2 edits in one turn
			webTracker.beginTurn("web-1", dir);
			await webTracker.captureBeforeTool(
				{ callId: "w1", toolName: "edit", inputPath: "Login.vue", workspaceRoot: dir },
				webFs.fs,
			);
			await writeFile(loginPath, "line1\nweb-edit-1\n");
			await webTracker.recordAfterTool({ callId: "w1", succeeded: true }, webFs.fs);

			await webTracker.captureBeforeTool(
				{ callId: "w2", toolName: "edit", inputPath: "Login.vue", workspaceRoot: dir },
				webFs.fs,
			);
			await writeFile(loginPath, "line1\nweb-edit-2\n");
			await webTracker.recordAfterTool({ callId: "w2", succeeded: true }, webFs.fs);

			// External / CLI appends a line -> Web must detect conflict and perform 0 writes
			const afterExternal = "line1\nweb-edit-2\nmanual-cli-line\n";
			await writeFile(loginPath, afterExternal);

			const webSummary = await webTracker.getSummary(webFs.fs);
			assert.equal(webSummary.files[0]?.status, "conflict");
			assert.equal(webSummary.files[0]?.canUndo, false);

			const webUndo = await webTracker.undoFile("Login.vue", webFs.fs);
			assert.equal(webUndo.ok, false);
			assert.equal(webUndo.status, "conflict");
			assert.equal(webFs.writeCount(), 0);
			assert.equal(await readFile(loginPath, "utf-8"), afterExternal);

			// Reverse direction: CLI edits, then external modifies -> CLI refuses with 0 writes
			cliTracker.beginTurn("cli-1", dir);
			await cliTracker.captureBeforeTool(
				{ callId: "c1", toolName: "edit", inputPath: "Login.vue", workspaceRoot: dir },
				cliFs.fs,
			);
			await writeFile(loginPath, `${afterExternal}cli-edit\n`);
			await cliTracker.recordAfterTool({ callId: "c1", succeeded: true }, cliFs.fs);

			await writeFile(loginPath, `${afterExternal}cli-edit\nexternal-after-cli\n`);
			const cliUndo = await cliTracker.undoFile("Login.vue", cliFs.fs);
			assert.equal(cliUndo.ok, false);
			assert.equal(cliUndo.status, "conflict");
			assert.equal(cliFs.writeCount(), 0);

			// Restart (fresh tracker with no snapshot) -> refuses restore with 0 writes
			const restartedTracker = new TurnFileRollbackTracker();
			const restartUndo = await restartedTracker.undoFile("Login.vue", cliFs.fs);
			assert.equal(restartUndo.ok, false);
			assert.equal(restartUndo.status, "missing");
			assert.equal(cliFs.writeCount(), 0);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("marks newly created files display-only and skips binary / out-of-workspace files", async () => {
		const dir = await mkdtemp(join(tmpdir(), "pi-rollback-bounds-"));
		try {
			const tracker = new TurnFileRollbackTracker();
			const { fs, writeCount } = countingFs(createNodeRollbackFsAdapter());
			tracker.beginTurn("turn-bounds", dir);

			// Newly created file
			await tracker.captureBeforeTool(
				{ callId: "new-1", toolName: "write", inputPath: "Created.ts", workspaceRoot: dir },
				fs,
			);
			await writeFile(join(dir, "Created.ts"), "export const created = true;\n");
			await tracker.recordAfterTool({ callId: "new-1", succeeded: true }, fs);

			// Binary file (NUL byte)
			await writeFile(join(dir, "img.bin"), Buffer.from([0x89, 0x50, 0x00, 0x01]));
			await tracker.captureBeforeTool(
				{ callId: "bin-1", toolName: "write", inputPath: "img.bin", workspaceRoot: dir },
				fs,
			);
			await writeFile(join(dir, "img.bin"), Buffer.from([0x89, 0x50, 0x00, 0x02]));
			await tracker.recordAfterTool({ callId: "bin-1", succeeded: true }, fs);

			// Out-of-workspace path
			await tracker.captureBeforeTool(
				{ callId: "out-1", toolName: "write", inputPath: "../outside.txt", workspaceRoot: dir },
				fs,
			);
			await tracker.recordAfterTool({ callId: "out-1", succeeded: true }, fs);

			const summary = await tracker.getSummary(fs);
			assert.equal(summary.files.length, 1);
			assert.equal(summary.files[0]?.relativePath, "Created.ts");
			assert.equal(summary.files[0]?.status, "created");
			assert.equal(summary.files[0]?.canUndo, false);

			const undoNew = await tracker.undoFile("Created.ts", fs);
			assert.equal(undoNew.ok, false);
			assert.equal(writeCount(), 0);
			assert.equal(await readFile(join(dir, "Created.ts"), "utf-8"), "export const created = true;\n");
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("wires CLI extension /checkpoints and /undo with cancel regression & conflict protection", async () => {
		const dir = await mkdtemp(join(tmpdir(), "pi-rollback-cli-ext-"));
		try {
			const loginPath = join(dir, "Login.vue");
			const routerPath = join(dir, "router.ts");
			await writeFile(loginPath, "// local comment\nexport const login = 1;\n");
			await writeFile(routerPath, "export const router = 1;\n");

			const handlers = new Map<string, Array<(event: unknown, ctx: unknown) => Promise<void>>>();
			const commands = new Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>();
			const mockPi = {
				on(event: string, fn: (event: unknown, ctx: unknown) => Promise<void>) {
					const list = handlers.get(event) ?? [];
					list.push(fn);
					handlers.set(event, list);
				},
				registerCommand(name: string, def: { handler: (args: string, ctx: unknown) => Promise<void> }) {
					commands.set(name, def);
				},
			};

			fileRollbackExtension(mockPi as never);
			assert.ok(commands.has("checkpoints"));
			assert.ok(commands.has("undo"));

			const notifications: Array<{ msg: string; level: string }> = [];
			let confirmAnswer = false;
			let selectAnswer: string | undefined;
			const ctx = {
				cwd: dir,
				hasUI: true,
				ui: {
					notify(msg: string, level = "info") {
						notifications.push({ msg, level });
					},
					async select(_title: string, options: string[]) {
						return selectAnswer ?? options[0];
					},
					async confirm() {
						return confirmAnswer;
					},
				},
			};

			const emit = async (name: string, event: unknown) => {
				for (const fn of handlers.get(name) ?? []) {
					await fn(event, ctx);
				}
			};

			// Simulate one user turn with 2 edits on Login.vue + 1 edit on router.ts
			await emit("before_agent_start", { messageType: "user" });

			await emit("tool_call", { toolCallId: "t1", toolName: "edit", input: { path: "Login.vue" } });
			await writeFile(loginPath, "// local comment\nexport const login = 2;\n");
			await emit("tool_result", { toolCallId: "t1", toolName: "edit", isError: false });

			await emit("tool_call", { toolCallId: "t2", toolName: "edit", input: { path: "Login.vue" } });
			await writeFile(loginPath, "// local comment\nexport const login = 3;\n");
			await emit("tool_result", { toolCallId: "t2", toolName: "edit", isError: false });

			await emit("tool_call", { toolCallId: "t3", toolName: "edit", input: { path: "router.ts" } });
			await writeFile(routerPath, "export const router = 2;\n");
			await emit("tool_result", { toolCallId: "t3", toolName: "edit", isError: false });

			// /checkpoints shows 2 files
			selectAnswer = undefined;
			await commands.get("checkpoints")!.handler("", ctx);
			assert.match(notifications.at(0)?.msg ?? "", /本轮修改 · 2 个文件/);

			// /undo cancelled -> 0 writes, file unchanged
			confirmAnswer = false;
			await commands.get("undo")!.handler("Login.vue", ctx);
			assert.equal(await readFile(loginPath, "utf-8"), "// local comment\nexport const login = 3;\n");

			// /undo confirmed -> Login.vue restored, router.ts kept
			confirmAnswer = true;
			await commands.get("undo")!.handler("Login.vue", ctx);
			assert.equal(await readFile(loginPath, "utf-8"), "// local comment\nexport const login = 1;\n");
			assert.equal(await readFile(routerPath, "utf-8"), "export const router = 2;\n");

			// External edit on router.ts -> /undo refuses
			await writeFile(routerPath, "export const router = 2;\n// external edit\n");
			notifications.length = 0;
			await commands.get("undo")!.handler("router.ts", ctx);
			assert.match(notifications.at(-1)?.msg ?? "", /无法撤销/);
			assert.equal(await readFile(routerPath, "utf-8"), "export const router = 2;\n// external edit\n");
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("discovers file-rollback as a standalone P2 plugin with worker and web facets", () => {
		const plugins = listPlugins();
		const entry = plugins.get("file-rollback");
		assert.ok(entry, "file-rollback plugin should be auto-discovered in apps/p2/plugins/");
		assert.ok(entry.worker?.endsWith("worker.ts"));
		assert.ok(entry.web?.endsWith("web.tsx"));
	});
});
