// Project plans on disk: `<project>/.pi/todo.json`. Only this module reads or writes the file: one lock file, a
// version check against the caller's expected version, then an atomic replace. A changed file makes the write fail
// with a message that asks the caller to refresh instead of overwriting.
import { randomBytes } from "node:crypto";
import {
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { normalizeTitle, type TodoData, type TodoPlan, type TodoTask } from "./model.ts";

export const TODO_DIR = ".pi";
export const TODO_FILE = "todo.json";
const LOCK_WAIT_MS = 3000;
const STALE_LOCK_MS = 10_000;

export class TodoConflictError extends Error {
	readonly expected: number;
	readonly actual: number;

	constructor(expected: number, actual: number) {
		super(`项目计划文件已被另一端修改（本地版本 ${expected}，当前版本 ${actual}），请刷新后重试`);
		this.name = "TodoConflictError";
		this.expected = expected;
		this.actual = actual;
	}
}

export class TodoFormatError extends Error {
	constructor(detail: string) {
		super(`项目计划文件格式错误：${detail}`);
		this.name = "TodoFormatError";
	}
}

export function todoFilePath(root: string): string {
	return join(root, TODO_DIR, TODO_FILE);
}

/** The project root for a directory inside a project: the nearest ancestor with `.git` or `.pi`, else `start`. */
export function findProjectRoot(start: string): string {
	const first = resolve(start);
	let current = first;
	for (;;) {
		if (existsSync(join(current, ".git")) || existsSync(join(current, ".pi"))) return current;
		const parent = dirname(current);
		if (parent === current) return first;
		current = parent;
	}
}

/** `~` or a path as written in projects.json, resolved on this device. */
export function resolvePlacePath(path: string): string {
	if (path === "~") return homedir();
	if (path.startsWith("~/") || path.startsWith("~\\")) return resolve(homedir(), path.slice(2));
	return resolve(path);
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseTask(raw: unknown, planId: string): TodoTask {
	if (!isObject(raw)) throw new TodoFormatError(`计划 ${planId} 的子任务不是对象`);
	const { id, title, done, createdAt, updatedAt } = raw;
	if (typeof id !== "string" || !id) throw new TodoFormatError("子任务缺少 id");
	if (typeof title !== "string" || !title.trim()) throw new TodoFormatError(`子任务 ${id} 缺少标题`);
	if (typeof done !== "boolean") throw new TodoFormatError(`子任务 ${id} 的 done 不是布尔值`);
	if (typeof createdAt !== "number" || typeof updatedAt !== "number")
		throw new TodoFormatError(`子任务 ${id} 缺少时间戳`);
	return { id, title, done, createdAt, updatedAt };
}

function parsePlan(raw: unknown): TodoPlan {
	if (!isObject(raw)) throw new TodoFormatError("计划不是对象");
	const { id, title, completed, completedAt, createdAt, updatedAt, tasks } = raw;
	if (typeof id !== "string" || !id) throw new TodoFormatError("计划缺少 id");
	if (typeof title !== "string" || !title.trim()) throw new TodoFormatError(`计划 ${id} 缺少标题`);
	if (typeof completed !== "boolean") throw new TodoFormatError(`计划 ${id} 的 completed 不是布尔值`);
	if (completedAt !== null && completedAt !== undefined && typeof completedAt !== "number")
		throw new TodoFormatError(`计划 ${id} 的 completedAt 不是数字`);
	if (typeof createdAt !== "number" || typeof updatedAt !== "number")
		throw new TodoFormatError(`计划 ${id} 缺少时间戳`);
	if (!Array.isArray(tasks)) throw new TodoFormatError(`计划 ${id} 的 tasks 不是数组`);
	return {
		id,
		title,
		completed,
		completedAt: typeof completedAt === "number" ? completedAt : null,
		createdAt,
		updatedAt,
		tasks: tasks.map((task) => parseTask(task, id)),
	};
}

export function parseTodoData(text: string): TodoData {
	if (!text.trim()) return { version: 0, plans: [] };
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		throw new TodoFormatError("不是合法的 JSON");
	}
	if (!isObject(raw)) throw new TodoFormatError("顶层不是对象");
	const { version, plans } = raw;
	if (typeof version !== "number" || !Number.isInteger(version) || version < 0)
		throw new TodoFormatError("version 不是非负整数");
	if (!Array.isArray(plans)) throw new TodoFormatError("plans 不是数组");
	return { version, plans: plans.map(parsePlan) };
}

function readText(file: string): string | undefined {
	try {
		return readFileSync(file, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
}

export function readTodoData(root: string): TodoData {
	const text = readText(todoFilePath(root));
	return text === undefined ? { version: 0, plans: [] } : parseTodoData(text);
}

function writeTodoData(root: string, data: TodoData): void {
	const file = todoFilePath(root);
	mkdirSync(dirname(file), { recursive: true });
	const temp = `${file}.${process.pid}.${randomBytes(3).toString("hex")}.tmp`;
	writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`, "utf8");
	try {
		renameSync(temp, file);
	} catch (error) {
		rmSync(temp, { force: true });
		throw error;
	}
}

function sleep(ms: number): void {
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function acquireLock(file: string): number {
	const lock = `${file}.lock`;
	mkdirSync(dirname(file), { recursive: true });
	const started = Date.now();
	for (;;) {
		try {
			return openSync(lock, "wx");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
			try {
				const age = Date.now() - statSync(lock).mtimeMs;
				if (age > STALE_LOCK_MS) {
					unlinkSync(lock);
					continue;
				}
			} catch {
				// The holder released it between the open and the stat: try again.
				continue;
			}
			if (Date.now() - started > LOCK_WAIT_MS) throw new Error("项目计划文件正被占用，请稍后重试");
			sleep(25);
		}
	}
}

function releaseLock(file: string, fd: number): void {
	try {
		closeSync(fd);
	} finally {
		try {
			unlinkSync(`${file}.lock`);
		} catch {
			// Already gone.
		}
	}
}

export type TodoMutation<T> = { data: TodoData; result: T };

/** Reads under the lock, checks `expectedVersion`, applies `mutate` and replaces the file. */
export function mutateTodo<T>(root: string, expectedVersion: number, mutate: (draft: TodoData) => T): TodoMutation<T> {
	if (!Number.isInteger(expectedVersion) || expectedVersion < 0) throw new Error("版本号无效，请刷新后重试");
	const file = todoFilePath(root);
	const fd = acquireLock(file);
	try {
		const current = readTodoData(root);
		if (current.version !== expectedVersion) throw new TodoConflictError(expectedVersion, current.version);
		const draft = structuredClone(current);
		const result = mutate(draft);
		draft.version = current.version + 1;
		writeTodoData(root, draft);
		return { data: draft, result };
	} finally {
		releaseLock(file, fd);
	}
}

function newId(prefix: string, taken: Iterable<string>): string {
	const used = new Set(taken);
	for (;;) {
		const id = `${prefix}_${randomBytes(4).toString("hex")}`;
		if (!used.has(id)) return id;
	}
}

function planOf(data: TodoData, planId: string): TodoPlan {
	const plan = data.plans.find((each) => each.id === planId);
	if (!plan) throw new Error("找不到该项目计划，请刷新后重试");
	return plan;
}

function taskOf(plan: TodoPlan, taskId: string): TodoTask {
	const task = plan.tasks.find((each) => each.id === taskId);
	if (!task) throw new Error("找不到该子任务，请刷新后重试");
	return task;
}

function assertEditable(plan: TodoPlan): void {
	if (plan.completed) throw new Error(`计划「${plan.title}」已完成，请先重新打开再修改子任务`);
}

export function createPlan(
	root: string,
	expectedVersion: number,
	title: string,
	taskTitles: readonly string[] = [],
): TodoMutation<TodoPlan> {
	const cleanTitle = normalizeTitle(title, "计划标题");
	const titles: string[] = [];
	for (const raw of taskTitles) {
		if (typeof raw !== "string" || !raw.trim()) continue;
		titles.push(normalizeTitle(raw, "子任务标题"));
	}
	return mutateTodo(root, expectedVersion, (draft) => {
		const now = Date.now();
		const plan: TodoPlan = {
			id: newId(
				"p",
				draft.plans.map((each) => each.id),
			),
			title: cleanTitle,
			completed: false,
			completedAt: null,
			createdAt: now,
			updatedAt: now,
			tasks: titles.map((text) => ({
				id: newId(
					"t",
					draft.plans.flatMap((each) => each.tasks.map((task) => task.id)),
				),
				title: text,
				done: false,
				createdAt: now,
				updatedAt: now,
			})),
		};
		draft.plans.push(plan);
		return plan;
	});
}

export function renamePlan(
	root: string,
	expectedVersion: number,
	planId: string,
	title: string,
): TodoMutation<TodoPlan> {
	const cleanTitle = normalizeTitle(title, "计划标题");
	return mutateTodo(root, expectedVersion, (draft) => {
		const plan = planOf(draft, planId);
		plan.title = cleanTitle;
		plan.updatedAt = Date.now();
		return plan;
	});
}

export function deletePlan(root: string, expectedVersion: number, planId: string): TodoMutation<TodoPlan> {
	return mutateTodo(root, expectedVersion, (draft) => {
		const index = draft.plans.findIndex((each) => each.id === planId);
		if (index === -1) throw new Error("找不到该项目计划，请刷新后重试");
		const [removed] = draft.plans.splice(index, 1);
		return removed!;
	});
}

/** Completes a plan, optionally checking every remaining task; reopens it when `completed` is false. */
export function setPlanCompleted(
	root: string,
	expectedVersion: number,
	planId: string,
	completed: boolean,
	checkRemaining = false,
): TodoMutation<TodoPlan> {
	return mutateTodo(root, expectedVersion, (draft) => {
		const plan = planOf(draft, planId);
		const now = Date.now();
		if (completed) {
			if (checkRemaining)
				for (const task of plan.tasks) {
					if (task.done) continue;
					task.done = true;
					task.updatedAt = now;
				}
			plan.completed = true;
			plan.completedAt = now;
		} else {
			plan.completed = false;
			plan.completedAt = null;
		}
		plan.updatedAt = now;
		return plan;
	});
}

export function addTask(root: string, expectedVersion: number, planId: string, title: string): TodoMutation<TodoTask> {
	const cleanTitle = normalizeTitle(title, "子任务标题");
	return mutateTodo(root, expectedVersion, (draft) => {
		const plan = planOf(draft, planId);
		assertEditable(plan);
		const now = Date.now();
		const task: TodoTask = {
			id: newId(
				"t",
				draft.plans.flatMap((each) => each.tasks.map((item) => item.id)),
			),
			title: cleanTitle,
			done: false,
			createdAt: now,
			updatedAt: now,
		};
		plan.tasks.push(task);
		plan.updatedAt = now;
		return task;
	});
}

export function renameTask(
	root: string,
	expectedVersion: number,
	planId: string,
	taskId: string,
	title: string,
): TodoMutation<TodoTask> {
	const cleanTitle = normalizeTitle(title, "子任务标题");
	return mutateTodo(root, expectedVersion, (draft) => {
		const plan = planOf(draft, planId);
		assertEditable(plan);
		const task = taskOf(plan, taskId);
		const now = Date.now();
		task.title = cleanTitle;
		task.updatedAt = now;
		plan.updatedAt = now;
		return task;
	});
}

export function setTaskDone(
	root: string,
	expectedVersion: number,
	planId: string,
	taskId: string,
	done: boolean,
): TodoMutation<TodoTask> {
	return mutateTodo(root, expectedVersion, (draft) => {
		const plan = planOf(draft, planId);
		assertEditable(plan);
		const task = taskOf(plan, taskId);
		const now = Date.now();
		task.done = done;
		task.updatedAt = now;
		plan.updatedAt = now;
		return task;
	});
}

export function deleteTask(
	root: string,
	expectedVersion: number,
	planId: string,
	taskId: string,
): TodoMutation<TodoTask> {
	return mutateTodo(root, expectedVersion, (draft) => {
		const plan = planOf(draft, planId);
		assertEditable(plan);
		const index = plan.tasks.findIndex((each) => each.id === taskId);
		if (index === -1) throw new Error("找不到该子任务，请刷新后重试");
		const [removed] = plan.tasks.splice(index, 1);
		plan.updatedAt = Date.now();
		return removed!;
	});
}
