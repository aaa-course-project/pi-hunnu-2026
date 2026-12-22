// Project plans' shared core and model (plugins/todo/core.ts, model.ts): versioned writes under one lock, the
// complete/reopen rules, reference text and the `@` completion items.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import * as core from "../../plugins/todo/core.ts";
import {
	filterCounts,
	filterPlans,
	formatPlanList,
	formatPlanReference,
	formatTaskReference,
	planCompletionItems,
	planProgress,
} from "../../plugins/todo/model.ts";

describe("project plans (todo core)", () => {
	let root: string;
	const roots: string[] = [];
	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "p2-todo-"));
		roots.push(root);
	});
	after(() => {
		for (const dir of roots) rmSync(dir, { recursive: true, force: true });
	});

	it("creates a plan with subtasks, normalizing titles, and stores it in .pi/todo.json", () => {
		const outcome = core.createPlan(root, 0, "  登录   功能开发 ", [
			"设计数据表",
			"  编写登录接口  ",
			"",
			"验证错误密码",
		]);
		const plan = outcome.result;
		assert.equal(plan.title, "登录 功能开发");
		assert.equal(plan.completed, false);
		assert.equal(plan.completedAt, null);
		assert.deepEqual(
			plan.tasks.map((task) => task.title),
			["设计数据表", "编写登录接口", "验证错误密码"],
		);
		assert.equal(outcome.data.version, 1);
		const file = core.todoFilePath(root);
		assert.ok(existsSync(file));
		const stored = JSON.parse(readFileSync(file, "utf8"));
		assert.equal(stored.version, 1);
		assert.equal(stored.plans[0].id, plan.id);
		assert.equal(core.readTodoData(root).plans.length, 1);
	});

	it("refuses empty and overlong titles, and unknown plans or tasks", () => {
		assert.throws(() => core.createPlan(root, 0, "   "), /计划标题不能为空/);
		assert.throws(() => core.createPlan(root, 0, "x".repeat(121)), /计划标题不能超过 120 个字符/);
		const { data, result } = core.createPlan(root, 0, "计划", []);
		assert.throws(() => core.addTask(root, data.version, result.id, " "), /子任务标题不能为空/);
		assert.throws(() => core.renamePlan(root, data.version, "p_missing", "新名字"), /找不到该项目计划/);
		assert.throws(() => core.deletePlan(root, data.version, "p_missing"), /找不到该项目计划/);
	});

	it("refuses a stale expected version instead of overwriting the file", () => {
		const created = core.createPlan(root, 0, "计划", []);
		const renamed = core.renamePlan(root, 1, created.result.id, "改名后");
		assert.equal(renamed.data.version, 2);
		// The other end still holds version 1: its write is refused and the file keeps version 2.
		assert.throws(
			() => core.addTask(root, 1, created.result.id, "子任务"),
			(error: unknown) => error instanceof core.TodoConflictError && /请刷新后重试/.test(error.message),
		);
		const stored = core.readTodoData(root);
		assert.equal(stored.version, 2);
		assert.equal(stored.plans[0]?.title, "改名后");
		assert.equal(stored.plans[0]?.tasks.length, 0);
	});

	it("tracks progress through subtask check-offs and renames", () => {
		const plan = core.createPlan(root, 0, "登录功能开发", ["设计数据表", "编写登录接口", "验证错误密码"]).result;
		const first = plan.tasks[0]!;
		const second = plan.tasks[1]!;
		const afterFirst = core.setTaskDone(root, 1, plan.id, first.id, true);
		assert.equal(planProgress(afterFirst.data.plans[0]!).done, 1);
		assert.equal(planProgress(afterFirst.data.plans[0]!).total, 3);
		const renamed = core.renameTask(root, 2, plan.id, second.id, "编写登录接口（含验证码）");
		assert.equal(renamed.result.title, "编写登录接口（含验证码）");
		const removed = core.deleteTask(root, 3, plan.id, second.id);
		assert.equal(removed.data.plans[0]!.tasks.length, 2);
		// Unchecking returns the count.
		const undone = core.setTaskDone(root, 4, plan.id, first.id, false);
		assert.equal(planProgress(undone.data.plans[0]!).done, 0);
	});

	it("completes a plan with or without checking the remaining tasks, reopens it, and guards its tasks", () => {
		const plan = core.createPlan(root, 0, "计划", ["一", "二", "三"]).result;
		const [first, second] = plan.tasks;
		let data = core.setTaskDone(root, 1, plan.id, first!.id, true).data;
		// Early completion without checking: the two remaining tasks stay unchecked.
		data = core.setPlanCompleted(root, data.version, plan.id, true, false).data;
		assert.equal(data.plans[0]!.completed, true);
		assert.deepEqual(
			data.plans[0]!.tasks.map((task) => task.done),
			[true, false, false],
		);
		assert.equal(typeof data.plans[0]!.completedAt, "number");
		// A completed plan's subtasks are read-only until it is reopened.
		assert.throws(() => core.addTask(root, data.version, plan.id, "四"), /已完成，请先重新打开/);
		assert.throws(() => core.setTaskDone(root, data.version, plan.id, second!.id, true), /已完成，请先重新打开/);
		// Reopen, then complete checking every remaining task.
		data = core.setPlanCompleted(root, data.version, plan.id, false).data;
		assert.equal(data.plans[0]!.completed, false);
		assert.equal(data.plans[0]!.completedAt, null);
		data = core.setPlanCompleted(root, data.version, plan.id, true, true).data;
		assert.equal(planProgress(data.plans[0]!).done, 3);
	});

	it("lets an empty plan be completed by hand", () => {
		const plan = core.createPlan(root, 0, "空计划", []).result;
		const done = core.setPlanCompleted(root, 1, plan.id, true).data;
		assert.equal(done.plans[0]!.completed, true);
		assert.equal(planProgress(done.plans[0]!).total, 0);
	});

	it("deletes a plan and its tasks by id", () => {
		const a = core.createPlan(root, 0, "A", ["一"]).result;
		const b = core.createPlan(root, 1, "B", []).result;
		const deleted = core.deletePlan(root, 2, a.id);
		assert.equal(deleted.result.id, a.id);
		assert.deepEqual(
			deleted.data.plans.map((plan) => plan.id),
			[b.id],
		);
		assert.equal(core.readTodoData(root).plans.length, 1);
	});

	it("formats references: a whole plan with progress and list, a single task with its plan's name", () => {
		const plan = core.createPlan(root, 0, "登录功能开发", ["设计数据表", "编写登录接口", "验证错误密码"]).result;
		const data = core.setTaskDone(root, 1, plan.id, plan.tasks[0]!.id, true).data;
		const current = data.plans[0]!;
		assert.equal(
			formatPlanReference(current),
			["项目计划：登录功能开发（1/3）", "- [x] 设计数据表", "- [ ] 编写登录接口", "- [ ] 验证错误密码"].join("\n"),
		);
		assert.equal(formatTaskReference(current, current.tasks[1]!), "项目计划「登录功能开发」：编写登录接口");
		const doneData = core.setPlanCompleted(root, data.version, plan.id, true, true).data;
		assert.match(formatPlanReference(doneData.plans[0]!), /^项目计划：登录功能开发（3\/3，已完成）\n/);
		assert.match(formatPlanList(data), /全部 1，进行中 1，已完成 0/);
	});

	it("filters plans and counts each filter", () => {
		const a = core.createPlan(root, 0, "A", []).result;
		core.createPlan(root, 1, "B", []);
		let data = core.setPlanCompleted(root, 2, a.id, true).data;
		data = core.createPlan(root, data.version, "C", []).data;
		assert.deepEqual(filterCounts(data.plans), { all: 3, active: 2, done: 1 });
		assert.deepEqual(
			filterPlans(data.plans, "done").map((plan) => plan.title),
			["A"],
		);
		assert.deepEqual(
			filterPlans(data.plans, "active").map((plan) => plan.title),
			["B", "C"],
		);
		assert.equal(filterPlans(data.plans, "all").length, 3);
	});

	it("builds @ completion items: active plans first, title matches, both kinds, capped", () => {
		const plan = core.createPlan(root, 0, "登录功能开发", ["设计数据表", "编写登录接口", "验证错误密码"]).result;
		const data = core.setTaskDone(root, 1, plan.id, plan.tasks[0]!.id, true).data;
		const items = planCompletionItems(data.plans, "");
		assert.equal(items.length, 4);
		assert.equal(items[0]!.label, "登录功能开发");
		assert.equal(items[0]!.value, formatPlanReference(data.plans[0]!));
		assert.ok(items[0]!.description.includes("1/3"));
		assert.equal(items[1]!.value, "项目计划「登录功能开发」：设计数据表");
		assert.equal(items[1]!.label, "设计数据表");
		const matched = planCompletionItems(data.plans, "登录接口");
		assert.deepEqual(
			matched.map((item) => item.label),
			["编写登录接口"],
		);
		const planMatch = planCompletionItems(data.plans, "登录功能");
		assert.deepEqual(
			planMatch.map((item) => item.label),
			["登录功能开发"],
		);
		assert.equal(planCompletionItems(data.plans, "不存在的关键词").length, 0);
		assert.equal(planCompletionItems(data.plans, "", 2).length, 2);
	});

	it("finds a project root from a directory inside it, and reads an empty file as no plans", () => {
		mkdirSync(join(root, ".git"));
		const nested = join(root, "src", "deep");
		mkdirSync(nested, { recursive: true });
		assert.equal(core.findProjectRoot(nested), root);
		const empty = mkdtempSync(join(tmpdir(), "p2-todo-empty-"));
		try {
			assert.deepEqual(core.readTodoData(empty), { version: 0, plans: [] });
		} finally {
			rmSync(empty, { recursive: true, force: true });
		}
	});

	it("refuses a malformed file with a readable error and keeps it untouched", () => {
		const file = core.todoFilePath(root);
		mkdirSync(join(root, ".pi"), { recursive: true });
		writeFileSync(file, "{ not json", "utf8");
		assert.throws(() => core.readTodoData(root), /项目计划文件格式错误/);
		assert.equal(readFileSync(file, "utf8"), "{ not json");
		writeFileSync(file, JSON.stringify({ version: 1, plans: [{ id: "p_1" }] }), "utf8");
		assert.throws(() => core.readTodoData(root), /缺少标题|不是布尔值|缺少时间戳/);
	});
});
