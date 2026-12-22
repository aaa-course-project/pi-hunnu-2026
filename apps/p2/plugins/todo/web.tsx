// Project plans in the page: the owner's "项目计划" row under "New session" opens the plans panel beside the chat, and
// `@` in the composer offers the current project's plans and subtasks under the "计划" group. The panel works on the
// project of the open session (`Projects.sessions`); every change goes through the server's `Todo` object, which
// writes `<project>/.pi/todo.json` through the same core the CLI extension uses.
import {
	type AtCompletionSource,
	AtCompletionSources,
	BACKGROUND_CONTEXT,
	contribute,
	defineFacet,
	keptIn,
	liveIn,
	withHeld,
} from "@p2/app/v1";
import {
	ChevronIcon,
	closePanel,
	errorText,
	ListIcon,
	Menu,
	MoreIcon,
	openPanel,
	SideNavigation,
	SidePanel,
	Slots,
	useObject,
	useOwner,
	useReadable,
	useRoute,
	useSidePanelShown,
	useStatus,
} from "@p2/app/v1/web";
import { type FormEvent, useId, useState } from "react";
import { Projects } from "../projects/contract.ts";
import { NavRow } from "../sessions/contract.web.tsx";
import { Todo } from "./contract.ts";
import {
	filterCounts,
	filterPlans,
	MAX_TITLE,
	planCompletionItems,
	planProgress,
	type TodoFilter,
	type TodoPlan,
} from "./model.ts";
import "./style.css";

const PANEL = "todo";
const FILTERS: readonly (readonly [TodoFilter, string])[] = [
	["all", "全部"],
	["active", "进行中"],
	["done", "已完成"],
];

/** Every change the panel can ask of the server; each resolves true when it was saved, false after showing its error. */
type PlanActions = {
	createPlan(title: string, tasks: string[]): Promise<boolean>;
	renamePlan(id: string, title: string): Promise<boolean>;
	deletePlan(id: string): Promise<boolean>;
	setPlanCompleted(id: string, completed: boolean, checkRemaining?: boolean): Promise<boolean>;
	addTask(plan: string, title: string): Promise<boolean>;
	renameTask(plan: string, task: string, title: string): Promise<boolean>;
	setTaskDone(plan: string, task: string, done: boolean): Promise<boolean>;
	deleteTask(plan: string, planTask: string): Promise<boolean>;
};

/** The open session's project, from `Projects.sessions` (undefined until the session belongs to a project). */
function useProjectOfSession(session: string | undefined): string | undefined {
	const owner = useOwner();
	const projects = useObject(Projects, owner ? {} : undefined);
	const memberships = useReadable(keptIn(projects, "owner")?.sessions);
	return session ? memberships?.[session] : undefined;
}

/** The sidebar's row and, while the route names this panel and it may show, the panel beside the chat. */
function TodoEntry() {
	const route = useRoute();
	const shown = useSidePanelShown();
	const project = useProjectOfSession(route.session);
	const open = route.panel === PANEL;
	return (
		<>
			<SideNavigation.Item>
				<NavRow
					selected={open}
					className="group-row"
					linkClassName="todo-entry"
					onActivate={() => (open ? closePanel() : openPanel(PANEL))}
					marker={<ListIcon size={16} />}
					label={<span className="session-title">项目计划</span>}
				/>
			</SideNavigation.Item>
			{open && shown && <TodoPanel project={project} />}
		</>
	);
}

/** The plans panel: one project's plans, their subtasks, the filters and every edit of them. */
function TodoPanel({ project }: { project: string | undefined }) {
	const held = useObject(Todo, project ? { project } : undefined);
	const live = liveIn(held, "owner");
	type Live = NonNullable<typeof live>;
	const plans = useReadable(live?.plans);
	const loadError = useReadable(live?.error);
	const status = useStatus(held);
	const [filter, setFilter] = useState<TodoFilter>("all");
	const [actionError, setActionError] = useState<string>();
	const [creating, setCreating] = useState(false);
	const [newTitle, setNewTitle] = useState("");
	const blankTitle = newTitle.length > 0 && !newTitle.trim();
	const [newTasks, setNewTasks] = useState("");

	const versionOf = (current: Live): number => {
		try {
			return current.version.value;
		} catch {
			throw new Error("连接已断开，请刷新后重试");
		}
	};
	const change = async (call: (current: Live) => Promise<unknown>): Promise<boolean> => {
		setActionError(undefined);
		if (!live) {
			setActionError("尚未连接，修改没有保存");
			return false;
		}
		try {
			await call(live);
			return true;
		} catch (reason) {
			setActionError(errorText(reason));
			return false;
		}
	};
	const refresh = () => {
		setActionError(undefined);
		if (!live) {
			setActionError("尚未连接，无法刷新");
			return;
		}
		void live.refresh(BACKGROUND_CONTEXT).catch((reason) => setActionError(errorText(reason)));
	};
	const actions: PlanActions = {
		createPlan: (title, tasks) =>
			change((current) =>
				current.createPlan({ expectedVersion: versionOf(current), title, tasks }, BACKGROUND_CONTEXT),
			),
		renamePlan: (id, title) =>
			change((current) =>
				current.renamePlan({ expectedVersion: versionOf(current), id, title }, BACKGROUND_CONTEXT),
			),
		deletePlan: (id) =>
			change((current) => current.deletePlan({ expectedVersion: versionOf(current), id }, BACKGROUND_CONTEXT)),
		setPlanCompleted: (id, completed, checkRemaining) =>
			change((current) =>
				current.setPlanCompleted(
					{
						expectedVersion: versionOf(current),
						id,
						completed,
						...(checkRemaining === undefined ? {} : { checkRemaining }),
					},
					BACKGROUND_CONTEXT,
				),
			),
		addTask: (plan, title) =>
			change((current) => current.addTask({ expectedVersion: versionOf(current), plan, title }, BACKGROUND_CONTEXT)),
		renameTask: (plan, task, title) =>
			change((current) =>
				current.renameTask({ expectedVersion: versionOf(current), plan, task, title }, BACKGROUND_CONTEXT),
			),
		setTaskDone: (plan, task, done) =>
			change((current) =>
				current.setTaskDone({ expectedVersion: versionOf(current), plan, task, done }, BACKGROUND_CONTEXT),
			),
		deleteTask: (plan, task) =>
			change((current) =>
				current.deleteTask({ expectedVersion: versionOf(current), plan, task }, BACKGROUND_CONTEXT),
			),
	};

	const all = plans ?? [];
	const counts = filterCounts(all);
	const visible = filterPlans(all, filter);
	const emptyText =
		filter === "active"
			? "没有进行中的计划。"
			: filter === "done"
				? "没有已完成的计划。"
				: "还没有项目计划。点击「＋ 新建计划」创建第一份。";
	const submitCreate = (event: FormEvent) => {
		event.preventDefault();
		if (!newTitle.trim()) return;
		const tasks = newTasks
			.split(/\r?\n/)
			.map((line) => line.trim())
			.filter(Boolean);
		void actions.createPlan(newTitle, tasks).then((saved) => {
			if (!saved) return;
			setCreating(false);
			setNewTitle("");
			setNewTasks("");
			setFilter("all");
		});
	};

	return (
		<SidePanel title="项目计划" meta={project} onClose={closePanel} testId="todo-panel">
			{project === undefined ? (
				<p className="muted small todo-hint">
					项目计划按项目保存在项目根目录的 .pi/todo.json 中。请先打开一个属于项目的会话，再查看并管理该项目的计划。
				</p>
			) : (
				<>
					<div className="todo-bar">
						<fieldset className="segments" aria-label="筛选计划">
							{FILTERS.map(([key, label]) => (
								<button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}>
									{label} {counts[key]}
								</button>
							))}
						</fieldset>
						<span className="todo-bar-actions">
							<button type="button" className="text-action" onClick={refresh}>
								刷新
							</button>
							<button
								type="button"
								className="text-action"
								onClick={() => {
									setActionError(undefined);
									setCreating(true);
								}}
							>
								＋ 新建计划
							</button>
						</span>
					</div>
					{(actionError || loadError) && (
						<div className="todo-error" role="alert">
							<span className="notice error">{actionError ?? loadError}</span>
							<button type="button" className="text-action" onClick={refresh}>
								刷新
							</button>
						</div>
					)}
					{creating && (
						<form className="todo-create" onSubmit={submitCreate}>
							<input
								className="input"
								value={newTitle}
								aria-invalid={blankTitle}
								onChange={(event) => setNewTitle(event.target.value)}
								placeholder="计划标题"
								aria-label="计划标题"
								maxLength={MAX_TITLE}
								required
								// biome-ignore lint/a11y/noAutofocus: the new-plan form opens for typing its title.
								autoFocus
							/>
							{blankTitle && (
								<span className="notice error" role="alert">
									计划标题不能只包含空格，请输入标题。
								</span>
							)}
							<textarea
								className="input todo-new-tasks"
								value={newTasks}
								onChange={(event) => setNewTasks(event.target.value)}
								placeholder="子任务（可选，每行一个）"
								aria-label="子任务（可选，每行一个）"
								rows={3}
							/>
							<div className="inline-form">
								<button type="submit" className="button primary" disabled={!newTitle.trim()}>
									创建
								</button>
								<button
									type="button"
									className="text-action"
									onClick={() => {
										setCreating(false);
										setNewTitle("");
										setNewTasks("");
									}}
								>
									取消
								</button>
							</div>
						</form>
					)}
					{plans === undefined ? (
						<p className="empty-note">
							{status === "failed" || status === "ended"
								? "读取项目计划失败，请稍后重试。"
								: "正在读取项目计划…"}
						</p>
					) : (
						<ul className="todo-list">
							{visible.map((plan) => (
								<PlanItem key={plan.id} plan={plan} actions={actions} />
							))}
							{visible.length === 0 && !loadError && <li className="empty-note">{emptyText}</li>}
						</ul>
					)}
				</>
			)}
		</SidePanel>
	);
}

/** One plan: its row (fold, title, progress, options), its subtasks and its own forms (rename, add, confirm). */
function PlanItem({ plan, actions }: { plan: TodoPlan; actions: PlanActions }) {
	const [expanded, setExpanded] = useState(true);
	const [renaming, setRenaming] = useState<string>();
	const [renamingTask, setRenamingTask] = useState<{ id: string; title: string }>();
	const [adding, setAdding] = useState<string>();
	const [deleting, setDeleting] = useState(false);
	const [checking, setChecking] = useState(false);
	const listId = useId();
	const { done, total } = planProgress(plan);
	const remaining = total - done;
	const editable = !plan.completed;

	const submitRename = (event: FormEvent) => {
		event.preventDefault();
		if (renaming === undefined || !renaming.trim()) return;
		void actions.renamePlan(plan.id, renaming).then((saved) => {
			if (saved) setRenaming(undefined);
		});
	};
	const submitTaskRename = (event: FormEvent) => {
		event.preventDefault();
		if (!renamingTask || !renamingTask.title.trim()) return;
		void actions.renameTask(plan.id, renamingTask.id, renamingTask.title).then((saved) => {
			if (saved) setRenamingTask(undefined);
		});
	};
	const submitAdd = (event: FormEvent) => {
		event.preventDefault();
		if (adding === undefined || !adding.trim()) return;
		void actions.addTask(plan.id, adding).then((saved) => {
			if (saved) setAdding(undefined);
		});
	};
	const complete = (checkRemaining: boolean) => {
		void actions.setPlanCompleted(plan.id, true, checkRemaining).then((saved) => {
			if (saved) setChecking(false);
		});
	};

	return (
		<li className={`todo-plan ${plan.completed ? "completed" : ""}`}>
			{renaming !== undefined ? (
				<form className="inline-form todo-rename" onSubmit={submitRename}>
					<input
						className="input"
						value={renaming}
						onChange={(event) => setRenaming(event.target.value)}
						maxLength={MAX_TITLE}
						aria-label="计划标题"
						// biome-ignore lint/a11y/noAutofocus: the rename form opens for typing the new title.
						autoFocus
					/>
					<button type="submit" className="button primary" disabled={!renaming.trim()}>
						保存
					</button>
					<button type="button" className="text-action" onClick={() => setRenaming(undefined)}>
						取消
					</button>
				</form>
			) : (
				<div className="todo-plan-row">
					<button
						type="button"
						className="icon-button todo-toggle"
						aria-expanded={expanded}
						aria-controls={listId}
						aria-label={expanded ? `收起「${plan.title}」` : `展开「${plan.title}」`}
						onClick={() => setExpanded((open) => !open)}
					>
						<ChevronIcon size={16} />
					</button>
					<span className="todo-plan-title" title={plan.title}>
						{plan.title}
					</span>
					<span className="todo-progress" title={`已完成 ${done} 项，共 ${total} 项`}>
						{done}/{total}
					</span>
					<Menu.Root modal={false}>
						<Menu.Trigger
							className="icon-button todo-more"
							aria-label={`「${plan.title}」的操作`}
							title="更多操作"
						>
							<MoreIcon />
						</Menu.Trigger>
						<Menu.Portal>
							<Menu.Positioner side="bottom" align="end" sideOffset={4} className="todo-menu">
								<Menu.Popup className="todo-menu-popup">
									<Menu.Item
										onClick={() => {
											setDeleting(false);
											setChecking(false);
											setRenaming(plan.title);
										}}
									>
										改名
									</Menu.Item>
									<Menu.Item
										onClick={() => {
											setChecking(false);
											setExpanded(true);
											setDeleting(true);
										}}
									>
										删除计划
									</Menu.Item>
								</Menu.Popup>
							</Menu.Positioner>
						</Menu.Portal>
					</Menu.Root>
				</div>
			)}
			{expanded && (
				<>
					{deleting && (
						<div className="todo-confirm" role="alert">
							<span>
								删除计划「{plan.title}」{total > 0 ? `及其 ${total} 个子任务` : ""}？删除后无法恢复。
							</span>
							<span className="inline-form">
								<button
									type="button"
									className="text-action danger"
									onClick={() => {
										void actions.deletePlan(plan.id).then((saved) => {
											if (saved) setDeleting(false);
										});
									}}
								>
									确认删除
								</button>
								<button type="button" className="text-action" onClick={() => setDeleting(false)}>
									取消
								</button>
							</span>
						</div>
					)}
					{checking && remaining > 0 && (
						<div className="todo-confirm" role="alert">
							<span>还有 {remaining} 个子任务未勾选。完成计划时一并勾选吗？</span>
							<span className="inline-form">
								<button type="button" className="text-action" onClick={() => complete(true)}>
									全部勾选并完成
								</button>
								<button type="button" className="text-action" onClick={() => complete(false)}>
									不勾选，直接完成
								</button>
								<button type="button" className="text-action" onClick={() => setChecking(false)}>
									取消
								</button>
							</span>
						</div>
					)}
					<ul className="todo-tasks" id={listId}>
						{plan.tasks.map((task) => (
							<li key={task.id} className={`todo-task ${task.done ? "done" : ""}`}>
								{renamingTask?.id === task.id ? (
									<form className="inline-form todo-rename" onSubmit={submitTaskRename}>
										<input
											className="input"
											value={renamingTask.title}
											onChange={(event) => setRenamingTask({ id: task.id, title: event.target.value })}
											maxLength={MAX_TITLE}
											aria-label="子任务标题"
											// biome-ignore lint/a11y/noAutofocus: the rename form opens for typing the new title.
											autoFocus
										/>
										<button type="submit" className="button primary" disabled={!renamingTask.title.trim()}>
											保存
										</button>
										<button type="button" className="text-action" onClick={() => setRenamingTask(undefined)}>
											取消
										</button>
									</form>
								) : (
									<>
										<input
											type="checkbox"
											className="todo-check"
											checked={task.done}
											disabled={!editable}
											aria-label={
												task.done ? `将「${task.title}」标为未完成` : `将「${task.title}」标为已完成`
											}
											onChange={(event) => void actions.setTaskDone(plan.id, task.id, event.target.checked)}
										/>
										<span className="todo-task-title" title={task.title}>
											{task.title}
										</span>
										{editable && (
											<Menu.Root modal={false}>
												<Menu.Trigger
													className="icon-button todo-more"
													aria-label={`「${task.title}」的操作`}
													title="更多操作"
												>
													<MoreIcon />
												</Menu.Trigger>
												<Menu.Portal>
													<Menu.Positioner side="bottom" align="end" sideOffset={4} className="todo-menu">
														<Menu.Popup className="todo-menu-popup">
															<Menu.Item
																onClick={() => {
																	setAdding(undefined);
																	setRenamingTask({ id: task.id, title: task.title });
																}}
															>
																改名
															</Menu.Item>
															<Menu.Item onClick={() => void actions.deleteTask(plan.id, task.id)}>
																删除
															</Menu.Item>
														</Menu.Popup>
													</Menu.Positioner>
												</Menu.Portal>
											</Menu.Root>
										)}
									</>
								)}
							</li>
						))}
					</ul>
					{editable &&
						(adding !== undefined ? (
							<form className="inline-form todo-add-task" onSubmit={submitAdd}>
								<input
									className="input"
									value={adding}
									onChange={(event) => setAdding(event.target.value)}
									placeholder="子任务标题"
									maxLength={MAX_TITLE}
									aria-label="子任务标题"
									// biome-ignore lint/a11y/noAutofocus: the add-subtask form opens for typing its title.
									autoFocus
								/>
								<button type="submit" className="button primary" disabled={!adding.trim()}>
									添加
								</button>
								<button type="button" className="text-action" onClick={() => setAdding(undefined)}>
									取消
								</button>
							</form>
						) : (
							<button type="button" className="text-action todo-add" onClick={() => setAdding("")}>
								＋ 添加子任务
							</button>
						))}
					{plan.completed && (
						<p className="muted small todo-completed-note">计划已完成，重新打开后可修改子任务。</p>
					)}
					<div className="todo-plan-actions">
						{plan.completed ? (
							<button
								type="button"
								className="button"
								onClick={() => void actions.setPlanCompleted(plan.id, false)}
							>
								重新打开
							</button>
						) : (
							<button
								type="button"
								className="button"
								onClick={() => (remaining > 0 ? setChecking(true) : complete(false))}
							>
								完成计划
							</button>
						)}
					</div>
				</>
			)}
		</li>
	);
}

/** Resolves `work`'s value, or `fallback` when it fails or takes longer than `ms` (the popover never waits on a source). */
async function withTimeout<T>(work: Promise<T>, fallback: T, ms: number): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<T>((resolve) => {
		timer = setTimeout(() => resolve(fallback), ms);
	});
	try {
		return await Promise.race([work, timeout]);
	} catch {
		return fallback;
	} finally {
		clearTimeout(timer);
	}
}

/** `@` completion: the open session's project plans (whole-plan references) and subtasks, under the "计划" group. */
function planCompletionSource(): AtCompletionSource {
	return {
		group: "计划",
		order: 10,
		items: (host, scope, query) => {
			const work = (async () => {
				const project = await withHeld(
					host.hold(Projects, {}, BACKGROUND_CONTEXT),
					"owner",
					async (projects) => projects.sessions.value[scope.session],
				);
				if (!project) return [];
				const plans = await withHeld(host.hold(Todo, { project }, BACKGROUND_CONTEXT), "owner", async (todo) => {
					return todo.plans.value;
				});
				return planCompletionItems(plans, query);
			})();
			return withTimeout(work, [], 600);
		},
	};
}

export default defineFacet((host) => {
	contribute(host, "p2.web-todo", (self) => {
		self.contribute(Slots, { "sidebar-after-new:todo": TodoEntry });
		self.contribute(AtCompletionSources, { todo: planCompletionSource() });
	});
});
