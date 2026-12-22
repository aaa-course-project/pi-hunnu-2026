import { num, obj, str, unknown } from "@earendil-works/pi-schema";
import { method, param, remote, sessionHost, unsafe } from "@p2/app/v1";
import type { RollbackDiffResult, RollbackSummary, RollbackUndoResult } from "./core.ts";

const PathSchema = str({ minLength: 1, maxLength: 4096 });
const SummarySchema = unsafe<RollbackSummary>(unknown());
const DiffSchema = unsafe<RollbackDiffResult>(unknown());
const UndoSchema = unsafe<RollbackUndoResult>(unknown());

/**
 * Per-conversation recent-turn file rollback service hosted in the session worker.
 * Each session/conversation keeps its own in-memory snapshots (not shared with CLI).
 */
export const FileRollback = remote("p2.file-rollback", {
	version: 1,
	params: {
		session: param.str(),
		conversation: param.int({ min: 1 }),
	},
	hostAddress: sessionHost,
	variants: {
		owner: {
			state: {
				version: num(),
			},
			methods: {
				summary: method(obj({}), SummarySchema),
				inspect: method(obj({ path: PathSchema }), DiffSchema),
				undo: method(obj({ path: PathSchema }), UndoSchema),
			},
		},
	},
});
