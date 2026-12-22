// Park local main-conversation shell deletions until this worker receives one owner decision.
import { randomUUID } from "node:crypto";
import {
	defineDoc,
	defineExtension,
	defineSignal,
	hook,
	type TaskId,
	ToolTask,
	wrapTool,
} from "@earendil-works/pi-durable";
import { createBashTool, createPowerShellTool } from "@earendil-works/pi-durable/tools";
import { BACKGROUND_CONTEXT, defineFacet, deriveTyped, forbidden, invalid, isOwner } from "@p2/app/v1";
import { Extensions, HarnessNative, harnessOf, isTopLevel, locateConversation } from "@p2/app/v1/worker";
import { ApprovalStore, Approvals, DecisionSchema, type Request } from "./contract.ts";
import { APPROVAL_TIMEOUT_MS, deletionRisk, denialReason } from "./policy.ts";

const Decision = defineSignal({ name: "command-approval.decision", version: 1, schema: DecisionSchema });

// The session retains decisions only. A restart must never restore a pending action or a grant.
const HistoryDoc = defineDoc<{ records: Request[] }>({
	kind: "p2.command-approval-history",
	version: 1,
	scope: "session",
	initial: () => ({ records: [] }),
	checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 32,
});

export default defineFacet((host) => {
	host.serve(ApprovalStore, (_params, self) => {
		const harness = self.registry(HarnessNative);
		const requests = self.writable<Request[]>([]);
		const pending = new Map<TaskId, { request: Request; until: number; sent: boolean }>();
		const grants = new Map<TaskId, Request>();
		const direct = new Set<TaskId>();
		const epoch = randomUUID();
		async function finish(task: TaskId, status: Exclude<Request["status"], "Pending">, suggestion?: string) {
			const item = pending.get(task);
			if (!item) return;
			pending.delete(task);
			try {
				const parts = harness.value;
				if (!parts) throw new Error("Session unavailable while recording approval.");
				// A cancelled tool still needs its decision recorded, independently of the tool's signal.
				await parts.durable.commit(async (tx) => {
					const { records } = await tx.doc(HistoryDoc);
					records.push({ ...item.request, status, ...(suggestion ? { suggestion } : {}) });
					if (records.length > 50) records.shift();
				}, BACKGROUND_CONTEXT);
			} finally {
				requests.set(requests.value.filter((row) => row.id !== item.request.id));
			}
		}
		const extension = defineExtension({
			name: "command-approval",
			hooks: [
				hook(ToolTask, {
					beforeTool: async (call, api, ctx) => {
						if ((call.name !== "bash" && call.name !== "powershell") || call.parent) return;
						const command = call.arguments.command;
						if (typeof command !== "string") return { block: "Invalid shell command" };
						const shell = call.name;
						const reason = deletionRisk(command, shell);
						if (!reason) {
							direct.add(api.taskId);
							return;
						}
						if (!(await isTopLevel(api, api.conversationId, ctx))) return;
						const { env, cwd } = await locateConversation(harness, api.conversationId, ctx, api);
						if (env !== null) return;
						const task = api.taskId;
						const question = await api.memo(
							"command-approval.request",
							{ epoch, id: randomUUID(), shell, command, cwd, until: api.now() + APPROVAL_TIMEOUT_MS },
							ctx,
						);
						if (
							question.epoch !== epoch ||
							question.shell !== shell ||
							question.command !== command ||
							question.cwd !== cwd
						) {
							await finish(task, "Cancelled");
							return { block: "Approval invalidated. Request the command again." };
						}
						const { id, until } = question;
						const decision = await api.readSignal(Decision, id, ctx);
						if (api.now() >= until || (decision && "expired" in decision)) {
							await finish(task, "Expired");
							return { block: "Command approval expired." };
						}
						if (!decision) {
							if (!pending.has(task)) {
								const request: Request = {
									id,
									conversation: api.conversationId,
									callId: call.id,
									shell,
									command,
									cwd,
									reason,
									status: "Pending",
									requestedAt: until - APPROVAL_TIMEOUT_MS,
								};
								pending.set(task, { request, until, sent: false });
								requests.set([...requests.value, request]);
							}
							return { sleep: { until, signals: [Decision.key(id)] } };
						}
						const current = pending.get(task);
						if (!decision.value.allow || !current?.sent) {
							await finish(task, "Denied", decision.value.suggestion);
							return { block: denialReason(decision.value.suggestion) };
						}
						await finish(task, "Approved");
						grants.set(task, current.request);
					},
					afterTool: async (call, _result, api) => {
						if (call.name === "bash" || call.name === "powershell") {
							grants.delete(api.taskId);
							direct.delete(api.taskId);
							await finish(api.taskId, "Cancelled");
						}
						return undefined;
					},
				}),
			],
			wraps: (["bash", "powershell"] as const).map((shell) =>
				wrapTool(shell === "bash" ? createBashTool() : createPowerShellTool(), (tool) => ({
					...tool,
					execute: async (args, api, ctx) => {
						const grant = grants.get(api.taskId);
						grants.delete(api.taskId);
						if (
							(direct.delete(api.taskId) && deletionRisk(args.command, shell)) ||
							(grant && (shell !== grant.shell || args.command !== grant.command || grant.cwd !== api.env?.cwd))
						)
							return { isError: true, output: [{ type: "text", text: "Command changed after approval." }] };
						return tool.execute(args, api, ctx);
					},
				})),
			),
		});
		self.contribute(Extensions, { [extension.name]: extension });
		return {
			requests: self.derive([requests], ([value]) => value),
			decide: async ({ id, allow, suggestion }, ctx) => {
				const note = suggestion?.trim();
				if (allow && note) throw invalid("args", "Suggestions require denial.");
				const entry = [...pending.entries()].find(([, item]) => item.request.id === id);
				if (!entry || entry[1].sent || Date.now() >= entry[1].until)
					throw invalid("args", "Approval no longer available.");
				const [task, item] = entry;
				const parts = harness.value;
				if (!parts) throw invalid("args", "Session unavailable.");
				item.sent = true;
				const result = await parts.durable.signal(
					task,
					Decision,
					id,
					note ? { allow, suggestion: note } : { allow },
					ctx,
				);
				if (result !== "delivered") throw invalid("args", "Approval no longer available.");
				return null;
			},
		};
	});
	host.serve(Approvals, (_params, principal, self) => {
		if (!isOwner(principal)) throw forbidden("Owner only");
		const store = self.get(ApprovalStore, {});
		const harness = harnessOf(self);
		const history = self.follow(async (observer, ctx) => {
			const { durable } = harness();
			const observed = await durable.observeDoc(HistoryDoc, observer, ctx);
			if (observed) return observed;
			await durable.commit(async (tx) => {
				await tx.doc(HistoryDoc);
			}, ctx);
			return durable.observeDoc(HistoryDoc, observer, ctx);
		});
		const requests = deriveTyped(self, [history, store.requests], ([{ records }, live]) => [
			...records,
			...live.filter((row) => !records.some((record) => record.id === row.id)),
		]);
		return {
			variant: "owner",
			members: { requests, decide: (input, ctx) => store.decide(input, ctx) },
		};
	});
});
