// Project plans (P2): a project's plans and subtasks in `<project>/.pi/todo.json`, shared with the CLI extension.
// Every change carries the file version the caller saw; a mismatch is refused instead of overwriting.
import { arr, bool, int, nul, num, obj, opt, str, union } from "@earendil-works/pi-schema";
import { method, param, remote, serverHost } from "@p2/app/v1";

export type { TodoData, TodoFilter, TodoPlan, TodoTask } from "./model.ts";

export const TodoTaskSchema = obj({
	id: str(),
	title: str(),
	done: bool(),
	createdAt: num(),
	updatedAt: num(),
});

export const TodoPlanSchema = obj({
	id: str(),
	title: str(),
	completed: bool(),
	completedAt: union([num(), nul()]),
	createdAt: num(),
	updatedAt: num(),
	tasks: arr(TodoTaskSchema),
});

const ExpectedVersion = int({ minimum: 0 });

/** One project's plans as the owner sees them, with the file version its next change must name. */
export const Todo = remote("p2.todo", {
	version: 1,
	params: { project: param.str() },
	hostAddress: serverHost,
	variants: {
		owner: {
			state: {
				plans: arr(TodoPlanSchema),
				version: int(),
				root: union([str(), nul()]),
				error: union([str(), nul()]),
			},
			methods: {
				refresh: method(),
				createPlan: method(
					obj({ expectedVersion: ExpectedVersion, title: str(), tasks: opt(arr(str())) }),
					obj({ id: str() }),
				),
				renamePlan: method(obj({ expectedVersion: ExpectedVersion, id: str(), title: str() })),
				deletePlan: method(obj({ expectedVersion: ExpectedVersion, id: str() })),
				setPlanCompleted: method(
					obj({
						expectedVersion: ExpectedVersion,
						id: str(),
						completed: bool(),
						checkRemaining: opt(bool()),
					}),
				),
				addTask: method(obj({ expectedVersion: ExpectedVersion, plan: str(), title: str() }), obj({ id: str() })),
				renameTask: method(obj({ expectedVersion: ExpectedVersion, plan: str(), task: str(), title: str() })),
				setTaskDone: method(obj({ expectedVersion: ExpectedVersion, plan: str(), task: str(), done: bool() })),
				deleteTask: method(obj({ expectedVersion: ExpectedVersion, plan: str(), task: str() })),
			},
		},
	},
});
