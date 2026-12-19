// The Todo object over a real server: the project's folder comes from projects.json, changes land in the project's
// .pi/todo.json through the same core the CLI extension uses, a stale expectedVersion is refused, and a completed
// plan's subtasks stay read-only until it is reopened.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { BACKGROUND_CONTEXT } from "@p2/app/v1";
import { Projects } from "../../plugins/projects/contract.ts";
import { Todo } from "../../plugins/todo/contract.ts";
import * as core from "../../plugins/todo/core.ts";
import { type Fixture, holdIn, startFixture, until } from "./helpers.ts";

describe("project plans on the server", () => {
	let fixture: Fixture;
	before(async () => {
		fixture = await startFixture();
	});
	after(async () => {
		await fixture?.close();
	});

	it("reads and writes the project's file, refuses stale versions and keeps completed plans read-only", async () => {
		await writeFile(join(fixture.dataDir, "projects.json"), JSON.stringify({ demo: [{ path: fixture.workspace }] }));
		const projects = await holdIn(fixture.browser(), Projects, {}, "owner");
		await until(projects.projects, (list) => list?.some((project) => project.name === "demo"));
		const todo = await holdIn(fixture.browser(), Todo, { project: "demo" }, "owner");
		await until(todo.plans, (plans) => plans !== undefined);
		assert.equal(todo.plans.value.length, 0);
		assert.equal(todo.version.value, 0);
		assert.equal(todo.root.value, fixture.workspace);
		assert.equal(todo.error.value, null);

		const created = await todo.createPlan(
			{ expectedVersion: 0, title: "登录开发", tasks: ["设计数据表"] },
			BACKGROUND_CONTEXT,
		);
		assert.match(created.id, /^p_/);
		await until(todo.plans, (plans) => plans?.[0]?.title === "登录开发");
		assert.equal(todo.version.value, 1);
		const plan = todo.plans.value[0]!;
		const task = await todo.addTask({ expectedVersion: 1, plan: plan.id, title: "编写登录接口" }, BACKGROUND_CONTEXT);
		assert.match(task.id, /^t_/);
		await until(todo.plans, (plans) => plans?.[0]?.tasks.length === 2);

		// Another writer bumped the file: this version is refused and the live state keeps the other end's title.
		await assert.rejects(
			todo.renamePlan({ expectedVersion: 1, id: plan.id, title: "过期的改名" }, BACKGROUND_CONTEXT),
			/已被另一端修改/,
		);
		await todo.renamePlan({ expectedVersion: 2, id: plan.id, title: "登录开发 v2" }, BACKGROUND_CONTEXT);
		await until(todo.plans, (plans) => plans?.[0]?.title === "登录开发 v2");

		await todo.setTaskDone({ expectedVersion: 3, plan: plan.id, task: task.id, done: true }, BACKGROUND_CONTEXT);
		await until(todo.plans, (plans) => plans?.[0]?.tasks[1]?.done === true);
		await todo.setPlanCompleted(
			{ expectedVersion: 4, id: plan.id, completed: true, checkRemaining: false },
			BACKGROUND_CONTEXT,
		);
		await until(todo.plans, (plans) => plans?.[0]?.completed === true);
		await assert.rejects(
			todo.addTask({ expectedVersion: 5, plan: plan.id, title: "完成后添加" }, BACKGROUND_CONTEXT),
			/重新打开/,
		);
		// The CLI extension reads the same file.
		const data = core.readTodoData(fixture.workspace);
		assert.equal(data.version, 5);
		assert.equal(data.plans[0]?.title, "登录开发 v2");
	});

	it("reports a project that projects.json does not name", async () => {
		const missing = await holdIn(fixture.browser(), Todo, { project: "nope" }, "owner");
		await until(missing.error, (error) => error !== null);
		assert.match(missing.error.value ?? "", /未找到项目/);
	});
});
