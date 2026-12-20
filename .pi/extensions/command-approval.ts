// Owner confirmation for direct shell deletions in the interactive CLI.

import { stripVTControlCharacters } from "node:util";
import { type ExtensionAPI, isToolCallEventType } from "@earendil-works/pi-coding-agent";
import {
	APPROVAL_TIMEOUT_MS,
	deletionRisk,
	denialReason,
	SUGGESTION_LIMIT,
} from "../../apps/p2/plugins/command-approval/policy.ts";

export default function commandApproval(pi: ExtensionAPI) {
	const recordType = "command-approval";
	pi.registerCommand("approvals", {
		description: "Show recent shell approvals in this session",
		handler: async (args, ctx) => {
			const query = args.trim().toLowerCase();
			const rows = ctx.sessionManager
				.getEntries()
				.flatMap((entry) =>
					entry.type === "custom" && entry.customType === recordType && typeof entry.data === "string"
						? [stripVTControlCharacters(`${entry.timestamp} · ${entry.data}`)]
						: [],
				)
				.slice(-50)
				.reverse()
				.filter((row) => row.toLowerCase().includes(query));
			ctx.ui.notify(rows.join("\n") || "No matching approvals in this session.", "info");
		},
	});
	pi.on("tool_call", async (event, ctx) => {
		if (event.parentToolCallId || !(isToolCallEventType("bash", event) || isToolCallEventType("powershell", event)))
			return;
		const { command } = event.input;
		const reason = deletionRisk(command, event.toolName);
		if (!reason) return;
		if (!ctx.hasUI || ctx.signal?.aborted) return { block: true, reason: "Approval unavailable. Command blocked." };
		const allow = "Allow once";
		const title = [
			"Approval required",
			reason,
			"",
			event.toolName === "powershell" ? "PowerShell command" : "Bash command",
			stripVTControlCharacters(command),
			"",
			"Working directory",
			stripVTControlCharacters(ctx.cwd),
		].join("\n");
		const suggest = "Deny with suggestion";
		const deadline = Date.now() + APPROVAL_TIMEOUT_MS;
		const choice = await ctx.ui.select(title, ["Deny", allow, suggest], {
			signal: ctx.signal,
			timeout: APPROVAL_TIMEOUT_MS,
		});
		let note: string | undefined;
		if (choice === suggest && !ctx.signal?.aborted && deadline > Date.now()) {
			const input = await ctx.ui.input("Suggest an alternative to Pi", "Keep the file and list it instead", {
				signal: ctx.signal,
				timeout: Math.max(1, deadline - Date.now()),
			});
			note = input?.trim().slice(0, SUGGESTION_LIMIT);
		}
		const expired = Date.now() >= deadline;
		const cancelled = ctx.signal?.aborted || !choice || event.input.command !== command;
		const status = expired ? "Expired" : cancelled ? "Cancelled" : choice === allow ? "Approved" : "Denied";
		const suggestion = status === "Denied" ? note : undefined;
		pi.appendEntry(
			recordType,
			`${status} · ${command} · ${event.toolName} · ${ctx.cwd}${suggestion ? ` · Suggestion: ${suggestion}` : ""}`,
		);
		if (status !== "Approved")
			return {
				block: true,
				reason: status === "Denied" ? denialReason(suggestion) : `Command approval ${status.toLowerCase()}.`,
			};
		// Later tool_call listeners receive the same mutable arguments. A rewrite must fail before execution.
		Object.defineProperty(event.input, "command", { writable: false, configurable: false });
	});
}
