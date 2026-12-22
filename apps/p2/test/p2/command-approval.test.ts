// Worker-level approval checks with actual tool tasks and throwaway files.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@p2/app/v1";
import { Chat } from "../../plugins/chat/contract.ts";
import { Approvals } from "../../plugins/command-approval/contract.ts";
import { Sessions } from "../../plugins/sessions/contract.ts";
import { holdIn, startFixture, until } from "./helpers.ts";

test("decisions survive a server restart without restoring permission or crossing sessions", async (t) => {
	const dataDir = mkdtempSync(join(tmpdir(), "p2-approval-data-"));
	const first = await startFixture({ dataDir });
	let active = first;
	t.after(async () => {
		await active.close();
		rmSync(dataDir, { recursive: true, force: true });
	});
	const host = first.browser();
	const sessions = await holdIn(host, Sessions, {}, "owner");
	const { id: session } = await sessions.create({ cwd: dataDir, title: "approval restart" }, ctx);
	const text = 'bash {"command":"rm ./keep.txt"}';
	const file = join(dataDir, "keep.txt");
	writeFileSync(file, "keep");
	const approvals = await holdIn(host, Approvals, { session }, "owner");
	const original = await holdIn(host, Chat, { session, conversation: 1 }, "participant");
	await original.send({ text, requestId: "first" }, ctx);
	const [{ id }] = await until(approvals.requests, (rows) => rows?.[0]?.status === "Pending");
	await approvals.decide({ id, allow: false, suggestion: "Keep it" }, ctx);
	await until(approvals.requests, (rows) => rows?.[0]?.status === "Denied");
	await first.close();
	active = await startFixture({ dataDir });
	const browser = active.browser();
	const restored = await holdIn(browser, Approvals, { session }, "owner");
	const [row] = await until(restored.requests, (rows) => rows?.[0]?.id === id);
	assert.equal(row.status, "Denied");
	assert.equal(row.suggestion, "Keep it");
	await assert.rejects(restored.decide({ id, allow: true }, ctx));
	const chat = await holdIn(browser, Chat, { session, conversation: 1 }, "participant");
	await chat.send({ text, requestId: "again" }, ctx);
	const [, next] = await until(restored.requests, (rows) => rows?.[1]?.status === "Pending");
	assert.notEqual(next.id, id);
	await restored.decide({ id: next.id, allow: false }, ctx);
	await until(restored.requests, (rows) => rows?.[1]?.status === "Denied");
	assert.ok(existsSync(file));
	const other = await (await holdIn(browser, Sessions, {}, "owner")).create({ cwd: dataDir, title: "Other" }, ctx);
	const otherApprovals = await holdIn(browser, Approvals, { session: other.id }, "owner");
	await until(otherApprovals.requests, (rows) => rows?.length === 0);
});

test("same command in distinct sessions: reject stale decisions and cancel independently", async (t) => {
	const fixture = await startFixture();
	t.after(() => fixture.close());
	const host = fixture.browser();
	const sessions = await holdIn(host, Sessions, {}, "owner");
	const create = async (title: string) => {
		const { id: session } = await sessions.create({ cwd: fixture.workspace, title }, ctx);
		const chat = await holdIn(host, Chat, { session, conversation: 1 }, "participant");
		const approvals = await holdIn(host, Approvals, { session }, "owner");
		await chat.send({ text: 'bash {"command":"rm ./preserve.txt"}', requestId: title }, ctx);
		const rows = await until(approvals.requests, (value) => value?.[0]?.status === "Pending");
		const id = rows[0].id;
		return { chat, approvals, id };
	};
	const file = join(fixture.workspace, "preserve.txt");
	writeFileSync(file, "test");
	const a = await create("a");
	const b = await create("b");
	await assert.rejects(b.approvals.decide({ id: a.id, allow: true }, ctx));
	await assert.rejects(a.approvals.decide({ id: a.id, allow: true, suggestion: "Keep it" }, ctx));
	await a.approvals.decide({ id: a.id, allow: false, suggestion: "Keep it" }, ctx);
	await assert.rejects(a.approvals.decide({ id: a.id, allow: true }, ctx));
	await until(a.approvals.requests, (v) => v?.[0]?.status === "Denied");
	await until(
		a.chat.view,
		(view) =>
			view?.entries.some((entry) =>
				entry.model?.some(
					(message) => message.role === "toolResult" && JSON.stringify(message.content).includes("Keep it"),
				),
			) ?? false,
	);
	await b.chat.stop(ctx);
	await until(b.approvals.requests, (v) => v?.[0]?.status === "Cancelled");
	await assert.rejects(b.approvals.decide({ id: b.id, allow: true }, ctx));
	assert.ok(existsSync(file));
	await a.chat.send({ text: 'bash {"command":"pwd"}', requestId: "pwd" }, ctx);
	await until(
		a.chat.view,
		(view) =>
			view?.entries.some((entry) =>
				entry.model?.some(
					(message) =>
						message.role === "toolResult" &&
						message.toolName === "bash" &&
						!message.isError &&
						JSON.stringify(message.content).includes(basename(fixture.workspace)),
				),
			) ?? false,
	);
	if (process.env.APPROVAL_TEST_TIMEOUT) {
		const timed = await create("timeout");
		await until(timed.approvals.requests, (v) => v?.[0]?.status === "Expired", 135000);
		await assert.rejects(timed.approvals.decide({ id: timed.id, allow: true }, ctx));
		assert.ok(existsSync(file));
	}
});
