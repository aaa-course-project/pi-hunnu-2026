import {
	type ConversationId,
	defineExtension,
	GenerationTask,
	hook,
	LiveDoc,
	ToolTask,
} from "@earendil-works/pi-durable";
import {
	canSend,
	contribute,
	defineFacet,
	followNative,
	forbidden,
	local,
	type Subscribable,
} from "@p2/app/v1";
import { durableContext } from "@p2/app/v1/node";
import {
	conversationEnvironment,
	Extensions,
	harnessOf,
	isTopLevel,
	workerOf,
} from "@p2/app/v1/worker";
import { FileRollback } from "./contract.ts";
import { isSupportedRollbackTool, TurnFileRollbackTracker } from "./core.ts";
import { createNodeRollbackFsAdapter } from "./node-fs.ts";

interface ConversationSlot {
	readonly tracker: TurnFileRollbackTracker;
	version: number;
	readonly listeners: Set<(event: null) => void>;
	readonly events: Subscribable<null>;
	notify(): void;
}

function createSlot(): ConversationSlot {
	const listeners = new Set<(event: null) => void>();
	const slot: ConversationSlot = {
		tracker: new TurnFileRollbackTracker(),
		version: 0,
		listeners,
		events: {
			subscribe(fn) {
				listeners.add(fn);
				return () => {
					listeners.delete(fn);
				};
			},
		},
		notify() {
			slot.version += 1;
			for (const fn of listeners) fn(null);
		},
	};
	return slot;
}

function extractToolPath(args: unknown): string | undefined {
	if (!args || typeof args !== "object") return undefined;
	const raw = (args as Record<string, unknown>).path;
	return typeof raw === "string" ? raw : undefined;
}

const RollbackStore = local("p2.file-rollback-store", {
	version: 1,
	params: {},
	members: {},
});

const slotsByHost = new WeakMap<object, Map<ConversationId, ConversationSlot>>();

function getSlotMap(hostKey: object): Map<ConversationId, ConversationSlot> {
	let map = slotsByHost.get(hostKey);
	if (!map) {
		map = new Map();
		slotsByHost.set(hostKey, map);
	}
	return map;
}

function getOrCreateSlot(hostKey: object, conversationId: ConversationId): ConversationSlot {
	const map = getSlotMap(hostKey);
	let slot = map.get(conversationId);
	if (!slot) {
		slot = createSlot();
		map.set(conversationId, slot);
	}
	return slot;
}

export default defineFacet((host) => {
	const fs = createNodeRollbackFsAdapter();

	host.serve(RollbackStore, (_params, self) => {
		const harness = harnessOf(self);

		const extension = defineExtension({
			name: "p2-file-rollback",
			hooks: [
				hook(ToolTask, {
					beforeTool: async (call, api, context) => {
						// Only track top-level local main-session built-in edit/write calls.
						if (call.parent) return undefined;
						if (!isSupportedRollbackTool(call.name)) return undefined;

						const durable = harness().durable;
						if (!(await isTopLevel(durable, api.conversationId, context))) return undefined;

						const { location, env } = await conversationEnvironment(
							harness().environments,
							api.conversationId,
							context,
						);
						// Local sessions only (remote environments have location.env !== null).
						if (location.env !== null) return undefined;

						const live = await durable.snapshot(LiveDoc, api.conversationId, context);
						const turnId = live?.run?.first !== undefined ? `run-${live.run.first}` : undefined;
						const slot = getOrCreateSlot(host, api.conversationId);

						await slot.tracker.captureBeforeTool(
							{
								callId: call.id,
								toolName: call.name,
								inputPath: extractToolPath(call.arguments),
								workspaceRoot: env.cwd,
								turnId,
							},
							fs,
						);
						return undefined;
					},
					afterTool: async (call, result, api) => {
						if (call.parent) return undefined;
						if (!isSupportedRollbackTool(call.name)) return undefined;

						const slot = getOrCreateSlot(host, api.conversationId);
						const changed = await slot.tracker.recordAfterTool(
							{
								callId: call.id,
								succeeded: !result.isError,
							},
							fs,
						);
						if (changed) slot.notify();
						return undefined;
					},
				}),
				hook(GenerationTask, {
					afterRun: async (_run, api) => {
						const slot = getSlotMap(host).get(api.conversationId);
						if (slot) slot.notify();
						return undefined;
					},
				}),
			],
		});

		self.contribute(Extensions, { [extension.name]: extension });
		return {};
	});

	contribute(host, "p2.file-rollback-boot", (self) => {
		// Ensure RollbackStore is instantiated with the worker so its Durable extension registers.
		self.get(RollbackStore, {});
	});

	host.serve(FileRollback, ({ session, conversation }, principal, self) => {
		if (!canSend(principal, session)) throw forbidden("participants only");
		const worker = workerOf(self);
		const slot = getOrCreateSlot(host, conversation as ConversationId);

		return {
			variant: "owner",
			members: {
				version: followNative(
					self,
					(changed) => slot.events.subscribe(changed),
					() => slot.version,
				),
				summary: (_args, ctx) =>
					worker().liveness.call(async () => {
						void durableContext(ctx);
						return slot.tracker.getSummary(fs);
					}),
				inspect: ({ path }, ctx) =>
					worker().liveness.call(async () => {
						void durableContext(ctx);
						return slot.tracker.inspectFile(path, fs);
					}),
				undo: ({ path }, ctx) =>
					worker().liveness.call(async () => {
						void durableContext(ctx);
						const result = await slot.tracker.undoFile(path, fs);
						slot.notify();
						return result;
					}),
			},
		};
	});
});
