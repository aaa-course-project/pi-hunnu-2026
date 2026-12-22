// Browser: the "项目计划" row under "New session" and its side panel (filters, creating, renaming, checking subtasks,
// completing with a confirmation for unchecked ones, reopening, deleting with a confirmation, a stale-version error
// and refresh), and `@` in the composer offering the open project's plans under the "计划" group. Fake provider,
// disposable data.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { BACKGROUND_CONTEXT } from "@p2/app/v1";
import { Models } from "../../plugins/models/contract.ts";
import { Projects } from "../../plugins/projects/contract.ts";
import { Sessions } from "../../plugins/sessions/contract.ts";
import { Todo } from "../../plugins/todo/contract.ts";
import { Browser, browserTests, COMPOSER, composerText, setComposer } from "./browser.ts";
import { type Fixture, holdIn, poll, startFixture, until } from "./helpers.ts";

const PANEL = "[data-testid=todo-panel]";

const setInput = (selector: string, value: string) =>
	`(() => { const input=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(input.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(value)});input.dispatchEvent(new Event('input',{bubbles:true})); })()`;

/** Clicks the first element matching `selector` whose trimmed text is `text`. */
const clickText = (selector: string, text: string) =>
	`(() => { const e=[...document.querySelectorAll(${JSON.stringify(selector)})].find(e=>e.textContent.trim()===${JSON.stringify(text)}); if(!e) throw new Error('no '+${JSON.stringify(text)}); e.click(); })()`;

const enter = async (browser: Browser): Promise<void> => {
	await browser.call("Input.dispatchKeyEvent", {
		type: "keyDown",
		key: "Enter",
		code: "Enter",
		windowsVirtualKeyCode: 13,
		text: "\r",
	});
	await browser.call("Input.dispatchKeyEvent", {
		type: "keyUp",
		key: "Enter",
		code: "Enter",
		windowsVirtualKeyCode: 13,
	});
};

describe("project plans in the web sidebar", { skip: !browserTests }, () => {
	let fixture: Fixture;
	let browser: Browser;
	let place: string;
	let sessionId: string;
	const todoFile = () => JSON.parse(readFileSync(join(place, ".pi", "todo.json"), "utf8"));

	before(async () => {
		fixture = await startFixture({ web: true });
		place = join(fixture.workspace, "place");
		mkdirSync(place, { recursive: true });
		writeFileSync(join(fixture.dataDir, "projects.json"), JSON.stringify({ zebra: [{ path: place }] }));
		const owner = fixture.browser();
		await owner
			.hold(Models, {}, BACKGROUND_CONTEXT)
			.setDefault({ provider: "faux", modelId: "faux-1", thinkingLevel: "off" }, BACKGROUND_CONTEXT);
		const projects = await holdIn(fixture.browser(), Projects, {}, "owner");
		await until(projects.projects, (list) => list?.some((project) => project.name === "zebra"));
		const sessions = await holdIn(fixture.browser(), Sessions, {}, "owner");
		sessionId = (await sessions.create({ cwd: place, title: "登录开发" }, BACKGROUND_CONTEXT)).id;
		await projects.assign({ session: sessionId, project: "zebra" }, BACKGROUND_CONTEXT);
		browser = await Browser.start();
		await browser.signIn(fixture.owner);
		await browser.metrics(1280, 900);
		await browser.open(`http://127.0.0.1:${fixture.server.port}/s/${sessionId}`);
		await browser.wait(`document.querySelector('.sidebar-nav .todo-entry') && !document.querySelector('.offline')`);
	});
	after(async () => {
		await browser?.close();
		await fixture?.close();
	});

	it("opens the panel from the sidebar row and closes it from the row again", async () => {
		assert.equal(
			await browser.evaluate<string>(`document.querySelector('.sidebar-nav .todo-entry').textContent.trim()`),
			"项目计划",
		);
		await browser.click(".sidebar-nav .todo-entry");
		await browser.wait(`document.querySelector('${PANEL}')`);
		assert.equal(await browser.evaluate<string>(`document.querySelector('${PANEL} h2').textContent`), "项目计划");
		assert.equal(
			await browser.evaluate<string>(`document.querySelector('${PANEL} .side-panel-meta').textContent`),
			"zebra",
		);
		assert.equal(
			await browser.evaluate<boolean>(
				`Boolean(document.querySelector('.sidebar-nav .nav-row.selected .todo-entry'))`,
			),
			true,
		);
		await browser.wait(`document.querySelector('.todo-list .empty-note')?.textContent.startsWith('还没有项目计划')`);
		assert.deepEqual(
			await browser.evaluate<string[]>(
				`[...document.querySelectorAll('.todo-bar .segments button')].map(b=>b.textContent.trim())`,
			),
			["全部 0", "进行中 0", "已完成 0"],
		);
		await browser.click(".sidebar-nav .todo-entry");
		await browser.wait(`!document.querySelector('${PANEL}')`);
		await browser.click(".sidebar-nav .todo-entry");
		await browser.wait(`document.querySelector('${PANEL}')`);
	});

	it("creates, edits, completes, filters, reopens and deletes plans", async () => {
		await browser.evaluate(clickText(".todo-bar-actions button", "＋ 新建计划"));
		await browser.wait(`document.querySelector('.todo-create input[aria-label=计划标题]')`);
		await browser.evaluate(setInput(".todo-create input[aria-label=计划标题]", "登录开发"));
		await browser.evaluate(setInput(".todo-create textarea", "设计数据表\n编写登录接口"));
		await browser.evaluate(`document.querySelector('.todo-create').requestSubmit()`);
		await browser.wait(`document.querySelector('.todo-plan-title')?.textContent === '登录开发'`);
		assert.equal(await browser.evaluate<string>(`document.querySelector('.todo-progress').textContent`), "0/2");
		assert.deepEqual(
			await browser.evaluate<string[]>(`[...document.querySelectorAll('.todo-task-title')].map(e=>e.textContent)`),
			["设计数据表", "编写登录接口"],
		);
		assert.equal(todoFile().plans[0].tasks.length, 2);

		// Checking a subtask moves the progress.
		await browser.evaluate(`document.querySelectorAll('.todo-tasks .todo-check')[0].click()`);
		await browser.wait(`document.querySelector('.todo-progress').textContent === '1/2'`);
		await poll(() => todoFile().plans[0]?.tasks[0]?.done === true, 20_000, "the checked subtask on disk");

		// Folding hides the subtasks.
		await browser.click(".todo-toggle");
		await browser.wait(`!document.querySelector('.todo-tasks')`);
		assert.equal(
			await browser.evaluate<string>(`document.querySelector('.todo-toggle').getAttribute('aria-expanded')`),
			"false",
		);
		await browser.click(".todo-toggle");
		await browser.wait(`document.querySelector('.todo-tasks')`);

		// Adding and renaming a subtask.
		await browser.evaluate(clickText(".todo-add", "＋ 添加子任务"));
		await browser.wait(`document.querySelector('.todo-add-task input')`);
		await browser.evaluate(setInput(".todo-add-task input", "联调测试"));
		await browser.evaluate(`document.querySelector('.todo-add-task').requestSubmit()`);
		await browser.wait(`document.querySelectorAll('.todo-tasks .todo-task').length === 3`);
		await browser.wait(`document.querySelector('.todo-progress').textContent === '1/3'`);
		await browser.click('[aria-label="「联调测试」的操作"]');
		await browser.wait(`[...document.querySelectorAll('[role=menuitem]')].some(e=>e.textContent.trim()==='改名')`);
		await browser.evaluate(clickText("[role=menuitem]", "改名"));
		await browser.wait(`document.querySelector('.todo-task .todo-rename input')`);
		await browser.evaluate(setInput(".todo-task .todo-rename input", "联调"));
		await browser.evaluate(`document.querySelector('.todo-task .todo-rename').requestSubmit()`);
		await browser.wait(`[...document.querySelectorAll('.todo-task-title')].some(e=>e.textContent==='联调')`);

		// Deleting a subtask needs no confirmation.
		await browser.click('[aria-label="「联调」的操作"]');
		await browser.wait(`[...document.querySelectorAll('[role=menuitem]')].some(e=>e.textContent.trim()==='删除')`);
		await browser.evaluate(clickText("[role=menuitem]", "删除"));
		await browser.wait(`document.querySelectorAll('.todo-tasks .todo-task').length === 2`);
		await browser.wait(`document.querySelector('.todo-progress').textContent === '1/2'`);

		// Renaming the plan.
		await browser.click('[aria-label="「登录开发」的操作"]');
		await browser.wait(`[...document.querySelectorAll('[role=menuitem]')].some(e=>e.textContent.trim()==='改名')`);
		await browser.evaluate(clickText("[role=menuitem]", "改名"));
		await browser.wait(`document.querySelector('.todo-plan > .todo-rename input')`);
		await browser.evaluate(setInput(".todo-plan > .todo-rename input", "登录功能"));
		await browser.evaluate(`document.querySelector('.todo-plan > .todo-rename').requestSubmit()`);
		await browser.wait(`document.querySelector('.todo-plan-title')?.textContent === '登录功能'`);

		// Completing with an unchecked subtask asks first; "全部勾选并完成" checks it.
		await browser.evaluate(clickText(".todo-plan-actions button", "完成计划"));
		await browser.wait(
			`[...document.querySelectorAll('.todo-confirm')].some(e=>e.textContent.includes('还有 1 个子任务未勾选'))`,
		);
		await browser.evaluate(clickText(".todo-confirm button", "全部勾选并完成"));
		await browser.wait(
			`document.querySelector('.todo-plan.completed')?.querySelector('.todo-progress')?.textContent === '2/2'`,
		);
		assert.equal(
			await browser.evaluate<boolean>(
				`[...document.querySelectorAll('.todo-tasks .todo-check')].every(c=>c.checked&&c.disabled)`,
			),
			true,
		);
		assert.equal(
			await browser.evaluate<string>(`document.querySelector('.todo-completed-note')?.textContent`),
			"计划已完成，重新打开后可修改子任务。",
		);
		assert.equal(
			await browser.evaluate<number>(`document.querySelectorAll('.todo-tasks .todo-more, .todo-add').length`),
			0,
		);
		assert.deepEqual(
			await browser.evaluate<string[]>(
				`[...document.querySelectorAll('.todo-bar .segments button')].map(b=>b.textContent.trim())`,
			),
			["全部 1", "进行中 0", "已完成 1"],
		);

		// Filters.
		await browser.evaluate(clickText(".todo-bar .segments button", "进行中 0"));
		await browser.wait(`document.querySelector('.todo-list .empty-note')?.textContent === '没有进行中的计划。'`);
		await browser.evaluate(clickText(".todo-bar .segments button", "已完成 1"));
		await browser.wait(`document.querySelector('.todo-plan.completed .todo-plan-title')?.textContent === '登录功能'`);
		await browser.evaluate(clickText(".todo-bar .segments button", "全部 1"));
		await browser.wait(`document.querySelector('.todo-plan.completed .todo-plan-title')?.textContent === '登录功能'`);

		// Reopening allows editing the subtasks again.
		await browser.evaluate(clickText(".todo-plan-actions button", "重新打开"));
		await browser.wait(
			`!document.querySelector('.todo-plan.completed') && [...document.querySelectorAll('.todo-tasks .todo-check')].every(c=>!c.disabled)`,
		);

		// An empty plan completes at once, with no confirmation.
		await browser.evaluate(clickText(".todo-bar-actions button", "＋ 新建计划"));
		await browser.wait(`document.querySelector('.todo-create input[aria-label=计划标题]')`);
		await browser.evaluate(setInput(".todo-create input[aria-label=计划标题]", "周报模板"));
		await browser.evaluate(`document.querySelector('.todo-create').requestSubmit()`);
		await browser.wait(`document.querySelectorAll('.todo-plan').length === 2`);
		await browser.evaluate(
			`[...document.querySelectorAll('.todo-plan')].find(p=>p.querySelector('.todo-plan-title')?.textContent==='周报模板').querySelector('.todo-plan-actions button').click()`,
		);
		await browser.wait(
			`[...document.querySelectorAll('.todo-plan.completed .todo-plan-title')].some(e=>e.textContent==='周报模板') && document.querySelectorAll('.todo-confirm').length===0`,
		);
	});

	it("shows a stale-version error, refreshes, and deletes after confirmation", async () => {
		// The CLI (or another tab) changes the file while the panel still holds the old version.
		const data = todoFile();
		data.version += 1;
		data.plans[0].title = "登录功能（外部）";
		writeFileSync(join(place, ".pi", "todo.json"), `${JSON.stringify(data, null, 2)}\n`);

		await browser.click('[aria-label="「登录功能」的操作"]');
		await browser.wait(`[...document.querySelectorAll('[role=menuitem]')].some(e=>e.textContent.trim()==='改名')`);
		await browser.evaluate(clickText("[role=menuitem]", "改名"));
		await browser.wait(`document.querySelector('.todo-plan > .todo-rename input')`);
		await browser.evaluate(setInput(".todo-plan > .todo-rename input", "本地改名"));
		await browser.evaluate(`document.querySelector('.todo-plan > .todo-rename').requestSubmit()`);
		await browser.wait(`document.querySelector('.todo-error .notice.error')?.textContent.includes('已被另一端修改')`);
		assert.match(
			await browser.evaluate<string>(`document.querySelector('.todo-error .notice.error').textContent`),
			/本地版本 \d+，当前版本 \d+/,
		);
		assert.equal(
			await browser.evaluate<string>(`document.querySelector('.todo-plan > .todo-rename input').value`),
			"本地改名",
			"the rename form stays open while the error shows",
		);

		// Refreshing clears the error and shows the other end's title.
		await browser.evaluate(clickText(".todo-error button", "刷新"));
		await browser.wait(`!document.querySelector('.todo-error')`);
		await browser.evaluate(clickText(".todo-plan > .todo-rename button", "取消"));
		await browser.wait(`document.querySelector('.todo-plan-title')?.textContent === '登录功能（外部）'`);

		// Deleting asks first: 取消 keeps the plan, 确认删除 removes it.
		await browser.click('[aria-label="「登录功能（外部）」的操作"]');
		await browser.wait(
			`[...document.querySelectorAll('[role=menuitem]')].some(e=>e.textContent.trim()==='删除计划')`,
		);
		await browser.evaluate(clickText("[role=menuitem]", "删除计划"));
		await browser.wait(
			`[...document.querySelectorAll('.todo-confirm')].some(e=>e.textContent.includes('删除计划「登录功能（外部）」及其 2 个子任务？删除后无法恢复。'))`,
		);
		await browser.evaluate(clickText(".todo-confirm button", "取消"));
		await browser.wait(`!document.querySelector('.todo-confirm')`);
		assert.equal(await browser.evaluate<number>(`document.querySelectorAll('.todo-plan').length`), 2);

		await browser.click('[aria-label="「登录功能（外部）」的操作"]');
		await browser.wait(
			`[...document.querySelectorAll('[role=menuitem]')].some(e=>e.textContent.trim()==='删除计划')`,
		);
		await browser.evaluate(clickText("[role=menuitem]", "删除计划"));
		await browser.wait(`document.querySelector('.todo-confirm')`);
		await browser.evaluate(clickText(".todo-confirm button", "确认删除"));
		await browser.wait(`document.querySelectorAll('.todo-plan').length === 1`);
		assert.equal(todoFile().plans.length, 1);
		assert.equal(todoFile().plans[0].title, "周报模板");
	});

	it("offers the project's plans in @ completion and inserts a whole-plan reference", async () => {
		const todo = await holdIn(fixture.browser(), Todo, { project: "zebra" }, "owner");
		await todo.createPlan(
			{ expectedVersion: todo.version.value, title: "发布准备", tasks: ["编写文档"] },
			BACKGROUND_CONTEXT,
		);
		await until(todo.plans, (plans) => plans?.some((plan) => plan.title === "发布准备"));

		await browser.evaluate(setComposer(""));
		await browser.click(COMPOSER);
		await browser.call("Input.insertText", { text: "@" });
		await browser.wait(`document.querySelector('.file-completion-group')?.textContent === '计划'`);
		const popover = await browser.evaluate<string>(`document.querySelector('.file-completion').textContent`);
		assert.ok(popover.includes("发布准备"), popover);
		assert.ok(popover.includes("项目计划 0/1"), popover);
		assert.ok(popover.includes("编写文档"), popover);
		await browser.wait(
			`document.querySelector('.file-completion [role=option][aria-selected=true] .file-completion-label')?.textContent === '发布准备'`,
		);
		await enter(browser);
		await browser.wait(`${composerText} === ${JSON.stringify("项目计划：发布准备（0/1）\n- [ ] 编写文档")}`);
		assert.equal(await browser.evaluate<string>(`document.querySelector('.file-completion')?.textContent ?? ''`), "");
		assert.equal(
			await browser.evaluate<number>(`document.querySelectorAll('.messages .user').length`),
			0,
			"Enter applied the reference, it did not send",
		);
	});
});
