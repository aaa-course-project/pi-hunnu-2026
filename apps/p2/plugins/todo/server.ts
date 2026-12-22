// Serves one project's plans to the owner and writes every change through `core.ts` (the same module the CLI
// extension imports). The project's local place in projects.json is the only directory touched.
import { existsSync } from "node:fs";
import { hostname } from "node:os";
import { defineFacet, deriveTyped, followNative, forbidden, isOwner, LOCAL } from "@p2/app/v1";
import { ProjectService, placeOn } from "../projects/contract.ts";
import { Todo } from "./contract.ts";
import * as core from "./core.ts";
import type { TodoPlan, TodoTask } from "./model.ts";

type Snapshot = {
	plans: TodoPlan[];
	version: number;
	root: string | null;
	error: string | null;
};

type PlaceRoot = { root: string | null; error: string | null };

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

class TodoFileStore {
	readonly #rootOf: () => PlaceRoot;
	#snapshot: Snapshot = { plans: [], version: 0, root: null, error: null };
	readonly #listeners = new Set<() => void>();

	constructor(rootOf: () => PlaceRoot) {
		this.#rootOf = rootOf;
	}

	get snapshot(): Snapshot {
		return this.#snapshot;
	}

	subscribe(changed: () => void): () => void {
		this.#listeners.add(changed);
		return () => {
			this.#listeners.delete(changed);
		};
	}

	#emit(): void {
		for (const listener of [...this.#listeners]) listener();
	}

	#root(): string {
		const { root, error } = this.#rootOf();
		if (!root) throw new Error(error ?? "未找到项目在本机的目录");
		return root;
	}

	refresh(): void {
		const { root, error } = this.#rootOf();
		if (!root) {
			this.#snapshot = { plans: [], version: 0, root: null, error };
			this.#emit();
			return;
		}
		try {
			const data = core.readTodoData(root);
			this.#snapshot = { plans: data.plans, version: data.version, root, error: null };
		} catch (failure) {
			const sameRoot = this.#snapshot.root === root;
			this.#snapshot = {
				plans: sameRoot ? this.#snapshot.plans : [],
				version: sameRoot ? this.#snapshot.version : 0,
				root,
				error: message(failure),
			};
		}
		this.#emit();
	}

	#commit<T>(outcome: core.TodoMutation<T>): T {
		this.#snapshot = {
			plans: outcome.data.plans,
			version: outcome.data.version,
			root: this.#snapshot.root,
			error: null,
		};
		this.#emit();
		return outcome.result;
	}

	createPlan(args: { expectedVersion: number; title: string; tasks?: string[] }): TodoPlan {
		return this.#commit(core.createPlan(this.#root(), args.expectedVersion, args.title, args.tasks ?? []));
	}

	renamePlan(args: { expectedVersion: number; id: string; title: string }): TodoPlan {
		return this.#commit(core.renamePlan(this.#root(), args.expectedVersion, args.id, args.title));
	}

	deletePlan(args: { expectedVersion: number; id: string }): TodoPlan {
		return this.#commit(core.deletePlan(this.#root(), args.expectedVersion, args.id));
	}

	setPlanCompleted(args: {
		expectedVersion: number;
		id: string;
		completed: boolean;
		checkRemaining?: boolean;
	}): TodoPlan {
		return this.#commit(
			core.setPlanCompleted(
				this.#root(),
				args.expectedVersion,
				args.id,
				args.completed,
				args.checkRemaining ?? false,
			),
		);
	}

	addTask(args: { expectedVersion: number; plan: string; title: string }): TodoTask {
		return this.#commit(core.addTask(this.#root(), args.expectedVersion, args.plan, args.title));
	}

	renameTask(args: { expectedVersion: number; plan: string; task: string; title: string }): TodoTask {
		return this.#commit(core.renameTask(this.#root(), args.expectedVersion, args.plan, args.task, args.title));
	}

	setTaskDone(args: { expectedVersion: number; plan: string; task: string; done: boolean }): TodoTask {
		return this.#commit(core.setTaskDone(this.#root(), args.expectedVersion, args.plan, args.task, args.done));
	}

	deleteTask(args: { expectedVersion: number; plan: string; task: string }): TodoTask {
		return this.#commit(core.deleteTask(this.#root(), args.expectedVersion, args.plan, args.task));
	}
}

export default defineFacet((host) => {
	host.serve(Todo, (params, principal, self) => {
		if (!isOwner(principal)) throw forbidden("project plans are owner-only");
		const projects = self.get(ProjectService, {});
		const rootOf = (): PlaceRoot => {
			const project = projects.projects.value.find((each) => each.name === params.project);
			if (!project) return { root: null, error: `未找到项目「${params.project}」` };
			const place = placeOn(project, LOCAL, hostname());
			if (!place) return { root: null, error: `项目「${project.name}」在本机没有目录，目前只支持本机项目` };
			const root = core.resolvePlacePath(place.path);
			if (!existsSync(root)) return { root: null, error: `项目目录不存在：${root}` };
			return { root, error: null };
		};
		const store = self.open(
			async () => {
				const opened = new TodoFileStore(rootOf);
				opened.refresh();
				return opened;
			},
			() => {},
		);
		const snapshot = followNative(
			self,
			(changed) => store.value.subscribe(changed),
			() => store.value.snapshot,
		);
		const plans = deriveTyped(self, [snapshot], ([value]) => value.plans);
		const version = deriveTyped(self, [snapshot], ([value]) => value.version);
		const root = deriveTyped(self, [snapshot], ([value]) => value.root);
		const error = deriveTyped(self, [snapshot], ([value]) => value.error);
		return {
			variant: "owner",
			members: {
				plans,
				version,
				root,
				error,
				refresh: async () => {
					store.value.refresh();
					return null;
				},
				createPlan: async (args) => ({ id: store.value.createPlan(args).id }),
				renamePlan: async (args) => {
					store.value.renamePlan(args);
					return null;
				},
				deletePlan: async (args) => {
					store.value.deletePlan(args);
					return null;
				},
				setPlanCompleted: async (args) => {
					store.value.setPlanCompleted(args);
					return null;
				},
				addTask: async (args) => ({ id: store.value.addTask(args).id }),
				renameTask: async (args) => {
					store.value.renameTask(args);
					return null;
				},
				setTaskDone: async (args) => {
					store.value.setTaskDone(args);
					return null;
				},
				deleteTask: async (args) => {
					store.value.deleteTask(args);
					return null;
				},
			},
		};
	});
});
