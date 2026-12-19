/**
 * Project plans in the CLI: `/todo` opens a menu of the project's plans and subtasks (add, rename, complete, reopen,
 * delete and insert a reference into the editor), `/todo list` prints them and `/todo add <title>` creates a plan.
 *
 * Plans live in `<project root>/.pi/todo.json`; reads and writes go through the same core the P2 plugin's server uses
 * (apps/p2/plugins/todo/core.ts), so both ends see each other's changes. Every write names the version it read: if the
 * other end changed the file meanwhile the write is refused with a message to refresh, and the menu reads it again.
 *
 * Usage:
 *   /todo
 *   /todo list
 *   /todo add 登录开发
 */

import { resolve } from "node:path";
import type { ExtensionCommandContext, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
	addTask,
	createPlan,
	deletePlan,
	deleteTask,
	findProjectRoot,
	readTodoData,
	renamePlan,
	renameTask,
	setPlanCompleted,
	setTaskDone,
} from "../../apps/p2/plugins/todo/core.ts";
import {
	type TodoFilter,
	filterCounts,
	filterPlans,
	formatPlanList,
	formatPlanReference,
	formatTaskReference,
	planProgress,
} from "../../apps/p2/plugins/todo/model.ts";

const FILTER_LABEL: Record<TodoFilter, string> = { all: "全部", active: "进行中", done: "已完成" };

type Choice<T> = { label: string; value: T };
type MainChoice = { kind: "plan"; id: string } | { kind: "filter" } | { kind: "create" } | { kind: "exit" };
type PlanChoice =
	| { kind: "task"; id: string }
	| { kind: "reference" }
	| { kind: "add-task" }
	| { kind: "complete" }
	| { kind: "reopen" }
	| { kind: "rename" }
	| { kind: "delete" }
	| { kind: "back" };
type TaskChoice = { kind: "reference" } | { kind: "toggle" } | { kind: "rename" } | { kind: "delete" } | { kind: "back" };

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** Options are numbered so the chosen label maps back to its choice even when two titles read the same. */
async function pick<T>(ctx: ExtensionCommandContext, title: string, choices: Choice<T>[]): Promise<T | undefined> {
	const labels = choices.map((choice, index) => `${index + 1}. ${choice.label}`);
	const picked = await ctx.ui.select(title, labels);
	const at = picked === undefined ? -1 : labels.indexOf(picked);
	return at === -1 ? undefined : choices[at]?.value;
}

/** Puts `text` into the editor, keeping what was drafted there: after a blank line when the draft is not empty. */
function insertReference(ctx: ExtensionCommandContext, text: string): void {
	const draft = ctx.ui.getEditorText().replace(/\s+$/, "");
	ctx.ui.setEditorText(draft ? `${draft}\n\n${text}` : text);
	ctx.ui.notify("已引用到输入框，可继续修改，确认后再发送。", "info");
}

/** The menu of one plan: its subtasks and the plan's own actions; returns when the user goes back. */
async function planMenu(ctx: ExtensionCommandContext, root: string, planId: string): Promise<void> {
	for (;;) {
		let data: ReturnType<typeof readTodoData>;
		try {
			data = readTodoData(root);
		} catch (error) {
			ctx.ui.notify(errorText(error), "error");
			return;
		}
		const plan = data.plans.find((each) => each.id === planId);
		if (!plan) {
			ctx.ui.notify("该计划已不存在，可能已在另一端删除。", "warning");
			return;
		}
		const { done, total } = planProgress(plan);
		const choices: Choice<PlanChoice>[] = [
			...plan.tasks.map(
				(task): Choice<PlanChoice> => ({
					label: `${task.done ? "☑" : "□"} ${task.title}${task.done ? "（已完成）" : ""}`,
					value: { kind: "task", id: task.id },
				}),
			),
			{ label: "引用整份计划到输入框", value: { kind: "reference" } },
			...(plan.completed
				? [{ label: "重新打开计划", value: { kind: "reopen" } } as Choice<PlanChoice>]
				: [
						{ label: "添加子任务", value: { kind: "add-task" } } as Choice<PlanChoice>,
						{ label: "完成计划", value: { kind: "complete" } } as Choice<PlanChoice>,
					]),
			{ label: "计划改名", value: { kind: "rename" } },
			{ label: "删除计划", value: { kind: "delete" } },
			{ label: "返回", value: { kind: "back" } },
		];
		const heading = `计划「${plan.title}」 ${done}/${total}${plan.completed ? "，已完成" : ""}`;
		const choice = await pick(ctx, heading, choices);
		if (!choice || choice.kind === "back") return;

		try {
			switch (choice.kind) {
				case "task": {
					await taskMenu(ctx, root, plan.id, choice.id);
					break;
				}
				case "reference": {
					insertReference(ctx, formatPlanReference(plan));
					return;
				}
				case "add-task": {
					const title = await ctx.ui.input("子任务标题");
					if (title === undefined || !title.trim()) break;
					const outcome = addTask(root, data.version, plan.id, title);
					ctx.ui.notify(`已添加子任务「${outcome.result.title}」`, "info");
					break;
				}
				case "complete": {
					const remaining = total - done;
					let checkRemaining = false;
					if (remaining > 0) {
						const how = await pick(ctx, `完成计划「${plan.title}」`, [
							{ label: `还有 ${remaining} 个子任务未勾选，全部勾选并完成`, value: "check" },
							{ label: "不勾选，直接完成", value: "plain" },
							{ label: "取消", value: "cancel" },
						]);
						if (how !== "check" && how !== "plain") break;
						checkRemaining = how === "check";
					}
					const outcome = setPlanCompleted(root, data.version, plan.id, true, checkRemaining);
					ctx.ui.notify(`计划「${outcome.result.title}」已完成`, "info");
					break;
				}
				case "reopen": {
					setPlanCompleted(root, data.version, plan.id, false);
					ctx.ui.notify(`计划「${plan.title}」已重新打开`, "info");
					break;
				}
				case "rename": {
					const title = await ctx.ui.input("计划标题", plan.title);
					if (title === undefined || !title.trim()) break;
					const outcome = renamePlan(root, data.version, plan.id, title);
					ctx.ui.notify(`计划已改名为「${outcome.result.title}」`, "info");
					break;
				}
				case "delete": {
					const detail = total > 0 ? `及其 ${total} 个子任务` : "";
					if (!(await ctx.ui.confirm("删除计划", `删除计划「${plan.title}」${detail}？删除后无法恢复。`))) break;
					deletePlan(root, data.version, plan.id);
					ctx.ui.notify(`已删除计划「${plan.title}」`, "info");
					return;
				}
			}
		} catch (error) {
			// A stale version or a refused title: say why; the loop reads the file again on refresh.
			ctx.ui.notify(errorText(error), "error");
		}
	}
}

/** The menu of one subtask: complete or reopen, rename, delete, or insert its reference into the editor. */
async function taskMenu(ctx: ExtensionCommandContext, root: string, planId: string, taskId: string): Promise<void> {
	for (;;) {
		let data: ReturnType<typeof readTodoData>;
		try {
			data = readTodoData(root);
		} catch (error) {
			ctx.ui.notify(errorText(error), "error");
			return;
		}
		const plan = data.plans.find((each) => each.id === planId);
		const task = plan?.tasks.find((each) => each.id === taskId);
		if (!plan || !task) {
			ctx.ui.notify("该子任务已不存在，可能已在另一端删除。", "warning");
			return;
		}
		const editable = !plan.completed;
		const choices: Choice<TaskChoice>[] = [
			{ label: "引用到输入框", value: { kind: "reference" } },
			...(editable
				? ([
						{ label: task.done ? "标为未完成" : "标为已完成", value: { kind: "toggle" } },
						{ label: "改名", value: { kind: "rename" } },
						{ label: "删除子任务", value: { kind: "delete" } },
					] as Choice<TaskChoice>[])
				: []),
			{ label: "返回", value: { kind: "back" } },
		];
		const choice = await pick(ctx, `${task.done ? "☑" : "□"} ${task.title}（${plan.title}）`, choices);
		if (!choice || choice.kind === "back") return;

		try {
			switch (choice.kind) {
				case "reference": {
					insertReference(ctx, formatTaskReference(plan, task));
					return;
				}
				case "toggle": {
					setTaskDone(root, data.version, plan.id, task.id, !task.done);
					ctx.ui.notify(`「${task.title}」已${task.done ? "标为未完成" : "标为已完成"}`, "info");
					break;
				}
				case "rename": {
					const title = await ctx.ui.input("子任务标题", task.title);
					if (title === undefined || !title.trim()) break;
					const outcome = renameTask(root, data.version, plan.id, task.id, title);
					ctx.ui.notify(`子任务已改名为「${outcome.result.title}」`, "info");
					break;
				}
				case "delete": {
					deleteTask(root, data.version, plan.id, task.id);
					ctx.ui.notify(`已删除子任务「${task.title}」`, "info");
					return;
				}
			}
		} catch (error) {
			ctx.ui.notify(errorText(error), "error");
		}
	}
}

/** `/todo` with no arguments: the plan list with filtering, creating, and each plan's own menu. */
async function todoMenu(ctx: ExtensionCommandContext, root: string): Promise<void> {
	let filter: TodoFilter = "all";
	for (;;) {
		let data: ReturnType<typeof readTodoData>;
		try {
			data = readTodoData(root);
		} catch (error) {
			ctx.ui.notify(errorText(error), "error");
			return;
		}
		const counts = filterCounts(data.plans);
		const shown = filterPlans(data.plans, filter);
		const choices: Choice<MainChoice>[] = [
			...shown.map((plan): Choice<MainChoice> => {
				const { done, total } = planProgress(plan);
				return {
					label: `${plan.title}  [${plan.completed ? "已完成" : "进行中"}] ${done}/${total}`,
					value: { kind: "plan", id: plan.id },
				};
			}),
			{ label: `切换筛选（当前：${FILTER_LABEL[filter]}）`, value: { kind: "filter" } },
			{ label: "新建计划", value: { kind: "create" } },
			{ label: "退出", value: { kind: "exit" } },
		];
		const heading = shown.length ? `项目计划（${FILTER_LABEL[filter]}）` : `项目计划（${FILTER_LABEL[filter]}）：暂无`;
		const choice = await pick(ctx, heading, choices);
		if (!choice || choice.kind === "exit") return;

		if (choice.kind === "filter") {
			const next = await pick<TodoFilter>(ctx, "筛选计划", [
				{ label: `全部（${counts.all}）`, value: "all" },
				{ label: `进行中（${counts.active}）`, value: "active" },
				{ label: `已完成（${counts.done}）`, value: "done" },
			]);
			if (next) filter = next;
			continue;
		}
		if (choice.kind === "create") {
			const title = await ctx.ui.input("计划标题");
			if (title === undefined || !title.trim()) continue;
			try {
				const outcome = createPlan(root, data.version, title, []);
				ctx.ui.notify(`已创建计划「${outcome.result.title}」（编号 ${outcome.result.id}）`, "info");
			} catch (error) {
				ctx.ui.notify(errorText(error), "error");
			}
			continue;
		}
		await planMenu(ctx, root, choice.id);
	}
}

export default function todoExtension(pi: ExtensionAPI) {
	pi.registerCommand("todo", {
		description: "项目计划：/todo 打开菜单，/todo list 查看，/todo add 标题 新建",
		handler: async (args, ctx) => {
			const root = findProjectRoot(resolve(ctx.cwd));
			const text = args.trim();
			if (!text) {
				if (!ctx.hasUI) {
					ctx.ui.notify("当前模式没有交互界面，请使用 /todo list 或 /todo add 标题。", "warning");
					return;
				}
				await todoMenu(ctx, root);
				return;
			}
			const [sub] = text.split(/\s+/, 1);
			try {
				if (sub === "list") {
					ctx.ui.notify(formatPlanList(readTodoData(root)), "info");
					return;
				}
				if (sub === "add") {
					const title = text.slice("add".length).trim();
					if (!title) {
						ctx.ui.notify("用法：/todo add 计划标题", "warning");
						return;
					}
					const data = readTodoData(root);
					const outcome = createPlan(root, data.version, title, []);
					ctx.ui.notify(`已创建计划「${outcome.result.title}」（编号 ${outcome.result.id}）`, "info");
					return;
				}
				ctx.ui.notify("未知子命令。用法：/todo、/todo list、/todo add 计划标题", "warning");
			} catch (error) {
				ctx.ui.notify(errorText(error), "error");
			}
		},
	});
}
