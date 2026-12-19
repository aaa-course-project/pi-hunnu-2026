// Project plans: the data shapes, progress and reference text shared by the P2 plugin and the CLI extension.
// Browser-safe: no Node imports, so the web bundle and the CLI extension can both use it.

export type TodoTask = {
	id: string;
	title: string;
	done: boolean;
	createdAt: number;
	updatedAt: number;
};

export type TodoPlan = {
	id: string;
	title: string;
	completed: boolean;
	completedAt: number | null;
	createdAt: number;
	updatedAt: number;
	tasks: TodoTask[];
};

export type TodoData = {
	version: number;
	plans: TodoPlan[];
};

export type TodoFilter = "all" | "active" | "done";

export const MAX_TITLE = 120;

/** A title as stored: trimmed, runs of whitespace collapsed, never empty or over MAX_TITLE characters. */
export function normalizeTitle(raw: unknown, field = "标题"): string {
	if (typeof raw !== "string") throw new Error(`${field}不能为空`);
	const title = raw.replace(/\s+/g, " ").trim();
	if (!title) throw new Error(`${field}不能为空`);
	if (title.length > MAX_TITLE) throw new Error(`${field}不能超过 ${MAX_TITLE} 个字符`);
	return title;
}

export function planProgress(plan: TodoPlan): { done: number; total: number } {
	let done = 0;
	for (const task of plan.tasks) if (task.done) done++;
	return { done, total: plan.tasks.length };
}

export function filterPlans(plans: readonly TodoPlan[], filter: TodoFilter): TodoPlan[] {
	if (filter === "active") return plans.filter((plan) => !plan.completed);
	if (filter === "done") return plans.filter((plan) => plan.completed);
	return [...plans];
}

export function filterCounts(plans: readonly TodoPlan[]): { all: number; active: number; done: number } {
	let done = 0;
	for (const plan of plans) if (plan.completed) done++;
	return { all: plans.length, active: plans.length - done, done };
}

/** Text inserted when a whole plan is referenced: title, progress and the subtask list. */
export function formatPlanReference(plan: TodoPlan): string {
	const { done, total } = planProgress(plan);
	const lines = [`项目计划：${plan.title}（${done}/${total}${plan.completed ? "，已完成" : ""}）`];
	if (plan.tasks.length === 0) lines.push("- （暂无子任务）");
	for (const task of plan.tasks) lines.push(`- [${task.done ? "x" : " "}] ${task.title}`);
	return lines.join("\n");
}

/** Text inserted when one subtask is referenced: its plan's name and the task's content. */
export function formatTaskReference(plan: TodoPlan, task: TodoTask): string {
	return `项目计划「${plan.title}」：${task.title}`;
}

/**
 * `@` completion items for plans and subtasks: active plans first, a plan title matches its whole-plan reference and a
 * task title matches its single-task reference; an empty query lists both. At most `limit` items, plans before tasks.
 */
export function planCompletionItems(
	plans: readonly TodoPlan[],
	query: string,
	limit = 12,
): { value: string; label: string; description: string }[] {
	const lower = query.trim().toLowerCase();
	const matches = (text: string) => !lower || text.toLowerCase().includes(lower);
	const ordered = [...plans.filter((plan) => !plan.completed), ...plans.filter((plan) => plan.completed)];
	const items: { value: string; label: string; description: string }[] = [];
	for (const plan of ordered) {
		if (!matches(plan.title)) continue;
		const { done, total } = planProgress(plan);
		items.push({
			value: formatPlanReference(plan),
			label: plan.title,
			description: `项目计划 ${done}/${total}${plan.completed ? "，已完成" : ""}`,
		});
	}
	for (const plan of ordered) {
		for (const task of plan.tasks) {
			if (!matches(task.title)) continue;
			items.push({
				value: formatTaskReference(plan, task),
				label: task.title,
				description: `${plan.title}${task.done ? "，已完成" : ""}`,
			});
		}
	}
	return items.slice(0, limit);
}

/** `/todo list`: every plan in file order, with progress and its subtasks. */
export function formatPlanList(data: TodoData): string {
	if (data.plans.length === 0) return "还没有项目计划，用 /todo add 标题 新建。";
	const counts = filterCounts(data.plans);
	const lines = [`项目计划（全部 ${counts.all}，进行中 ${counts.active}，已完成 ${counts.done}）`];
	for (const [index, plan] of data.plans.entries()) {
		const { done, total } = planProgress(plan);
		lines.push(
			`${index + 1}. ${plan.title}  [${plan.completed ? "已完成" : "进行中"}] ${done}/${total}  (${plan.id})`,
		);
		for (const task of plan.tasks) lines.push(`   ${task.done ? "✓" : "○"} ${task.title}`);
	}
	return lines.join("\n");
}
