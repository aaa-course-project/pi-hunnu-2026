// Browser regressions for #4, #7 and #8 on the same session, with real local files.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@p2/app/v1";
import { Chat } from "../../plugins/chat/contract.ts";
import { Projects } from "../../plugins/projects/contract.ts";
import { Library } from "../../plugins/prompt-library/contract.ts";
import { Sessions } from "../../plugins/sessions/contract.ts";
import { Browser, browserTests, composerText } from "./browser.ts";
import { holdIn, startFixture, until } from "./helpers.ts";

test("project templates reject stale writes and paths outside the project", async (t) => {
	const f = await startFixture();
	t.after(() => f.close());
	const sessions = await holdIn(f.browser(), Sessions, {}, "owner");
	const cwd = f.workspace;
	const { id } = await sessions.create({ cwd, title: "Templates" }, ctx);
	const lib = await holdIn(f.browser(), Library, { session: id }, "owner");
	const input = { cwd, name: "review", body: "Review $1", description: "Review: file" };
	await assert.rejects(lib.save({ ...input, name: "../other" }, ctx));
	await lib.save(input, ctx);
	const [entry] = (await lib.list({}, ctx)).templates;
	assert.equal(entry.description, input.description);
	await lib.save({ ...entry, cwd, body: "Changed" }, ctx);
	await assert.rejects(lib.remove({ cwd, name: entry.name, revision: entry.revision }, ctx));
	const [updated] = (await lib.list({}, ctx)).templates;
	assert.equal(updated.body, "Changed");
	await lib.remove({ cwd, name: entry.name, revision: updated.revision }, ctx);
	assert.deepEqual((await lib.list({}, ctx)).templates, []);
});

test(
	"owner corrects a blank plan, undoes an edit and inserts a project template",
	{ skip: !browserTests },
	async (t) => {
		const f = await startFixture({ web: true });
		t.after(() => f.close());
		const b = await Browser.start(["--disable-extensions", "--no-first-run"]);
		t.after(() => b.close());
		const cwd = f.workspace;
		const file = join(cwd, "Login.vue");
		const original = "<!-- student -->\n<template>Login</template>\n";
		writeFileSync(file, original);
		writeFileSync(join(f.dataDir, "projects.json"), JSON.stringify({ demo: [{ path: cwd }] }));
		const projects = await holdIn(f.browser(), Projects, {}, "owner");
		await until(projects.projects, (items) => items?.some((item) => item.name === "demo"));
		const sessions = await holdIn(f.browser(), Sessions, {}, "owner");
		const { id } = await sessions.create({ cwd, title: "登录开发" }, ctx);
		await projects.assign({ session: id, project: "demo" }, ctx);
		const chat = await holdIn(f.browser(), Chat, { session: id, conversation: 1 }, "participant");
		await b.signIn(f.owner);
		await b.metrics(1360, 900);
		await b.open(`http://127.0.0.1:${f.server.port}/s/${id}`);
		const type = async (selector: string, text: string) => {
			await b.click(selector);
			await b.call("Input.insertText", { text });
		};
		const shot = async (name: string) => {
			if (!process.env.P2_FIX_SHOTS) return;
			const result = (await b.call("Page.captureScreenshot", { format: "png" })) as { data: string };
			writeFileSync(join(process.env.P2_FIX_SHOTS, `${name}.png`), Buffer.from(result.data, "base64"));
		};
		await b.wait("document.body.innerText.includes('demo') && !document.querySelector('.offline')");
		await b.click(".todo-entry");
		await b.click(".todo-bar-actions .text-action:last-child");
		await type(".todo-create input", "   ");
		await b.wait(
			"document.querySelector('.todo-create [role=alert]') && document.querySelector('.todo-create button[type=submit]').disabled",
		);
		await shot("title");
		await b.call("Input.insertText", { text: "登录开发" });
		await b.wait("!document.querySelector('.todo-create [role=alert]')");
		await b.click(".todo-entry");
		const text = 'edit {"path":"Login.vue","edits":[{"oldText":"Login","newText":"Sign in"}]}';
		await chat.send({ text, requestId: "edit1" }, ctx);
		await b.click(".rollback-chip");
		await b.wait("document.querySelector('.file-rollback-card')?.textContent.includes('Login.vue')");
		const action = async (label: string) => {
			const expr = `[...document.querySelectorAll('.file-rollback-card button')].find(el=>el.textContent.trim()===${JSON.stringify(label)}&&!el.disabled)`;
			await b.wait(expr);
			await b.evaluate(`${expr}.click()`);
		};
		await action("撤销此文件");
		await b.wait("document.querySelector('.file-rollback-card pre')?.textContent.includes('Sign in')");
		await shot("undo");
		await action("确认撤销");
		await b.wait("document.body.innerText.includes('已撤销 Login.vue')");
		assert.equal(readFileSync(file, "utf8"), original);
		await b.evaluate("history.back()");
		await b.wait("!document.querySelector('.file-rollback-card')");
		await chat.send({ text, requestId: "edit2" }, ctx);
		await b.wait("!document.querySelector('button[aria-label=Stop]') && document.querySelector('.rollback-chip')");
		await b.click(".rollback-chip");
		await action("撤销此文件");
		await b.wait("document.body.innerText.includes('确认撤销')");
		const changed = `${readFileSync(file, "utf8")}<!-- manual -->`;
		writeFileSync(file, changed);
		await action("确认撤销");
		await b.wait("document.body.innerText.includes('后续已修改')");
		assert.equal(readFileSync(file, "utf8"), changed);
		await shot("conflict");
		await b.evaluate("history.back()");
		await b.wait("!document.querySelector('.file-rollback-card')");
		await b.click(".prompt-library-chip");
		const create = async (body: string) => {
			await b.click(".prompt-library-toolbar button");
			await type("input[placeholder='如：review']", "review");
			await type(".prompt-library-textarea", body);
			await b.click(".prompt-library-edit .button-primary");
		};
		await create("Review $1 for $2");
		await b.click(".prompt-library-card-actions .button");
		await type("input[placeholder='请输入参数1']", "Login.vue");
		await b.wait(
			"document.querySelector('.prompt-library-actions .primary').disabled && document.body.innerText.includes('请填写参数 2')",
		);
		await shot("missing");
		await type("input[placeholder='请输入参数2']", "performance");
		const expected = "Review Login.vue for performance";
		await b.wait(
			`document.querySelector('.prompt-library-preview-box pre').textContent===${JSON.stringify(expected)}`,
		);
		await shot("preview");
		await b.click(".prompt-library-actions .primary");
		await b.wait(`${composerText}===${JSON.stringify(expected)}`);
		await b.click(".prompt-library-chip");
		await create("Replacement");
		await b.wait("document.querySelector('.prompt-library-edit [role=alert]')?.textContent.includes('已存在')");
		await shot("duplicate");
		assert.equal(readFileSync(join(cwd, ".pi/prompts/review.md"), "utf8"), "Review $1 for $2");
	},
);
