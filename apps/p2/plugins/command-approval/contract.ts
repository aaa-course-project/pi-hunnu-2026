// Owner-only projection of command approvals, scoped to one worker.
import { arr, bool, num, obj, opt, type Static, str, union } from "@earendil-works/pi-schema";
import { literal, local, method, param, remote, sessionHost } from "@p2/app/v1";
import { SUGGESTION_LIMIT } from "./policy.ts";

const suggestion = opt(str({ maxLength: SUGGESTION_LIMIT }));
export const DecisionSchema = obj({ allow: bool(), suggestion });

const RequestSchema = obj({
	id: str(),
	conversation: num(),
	callId: str(),
	command: str(),
	shell: opt(union([literal("bash"), literal("powershell")])),
	cwd: str(),
	reason: str(),
	suggestion,
	requestedAt: num(),
	status: union([
		literal("Pending"),
		literal("Approved"),
		literal("Denied"),
		literal("Expired"),
		literal("Cancelled"),
	]),
});
export type Request = Static<typeof RequestSchema>;
const requests = arr(RequestSchema);
const decide = method(obj({ id: str(), allow: bool(), suggestion }));
export const ApprovalStore = local("p2.command-approval-store", {
	version: 1,
	params: {},
	members: { requests, decide },
});
export const Approvals = remote("p2.command-approvals", {
	version: 1,
	params: { session: param.str() },
	hostAddress: sessionHost,
	variants: { owner: { state: { requests }, methods: { decide } } },
});
