/**
 * Markdown session export.
 *
 * Renders the current session branch as a readable Markdown document. The HTML
 * and JSONL exporters remain the canonical machine-oriented formats; this one
 * is meant to be pasted into a README or an issue.
 */

import { writeFileSync } from "node:fs";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { resolvePath } from "../utils/paths.ts";
import type { SessionManager } from "./session-manager.ts";

export interface MarkdownExportOptions {
	/** Override the export timestamp (used by tests). */
	now?: Date;
}

/** Pick a fence that no line in `content` can close early. */
function fence(content: string, language = ""): string {
	const runs = content.match(/`+/g) ?? [];
	const longest = runs.reduce((max, run) => Math.max(max, run.length), 0);
	const marker = "`".repeat(Math.max(3, longest + 1));
	const body = content.endsWith("\n") ? content.slice(0, -1) : content;
	return `${marker}${language}\n${body}\n${marker}`;
}

function renderContentBlocks(content: readonly { type: string; text?: string; mimeType?: string }[]): string {
	const parts: string[] = [];
	for (const block of content) {
		if (block.type === "text") {
			parts.push(block.text ?? "");
		} else if (block.type === "image") {
			parts.push(`[image${block.mimeType ? `: ${block.mimeType}` : ""}]`);
		}
	}
	return parts.join("\n\n").trimEnd();
}

function renderUserMessage(message: Extract<AgentMessage, { role: "user" }>): string[] {
	const body = typeof message.content === "string" ? message.content : renderContentBlocks(message.content);
	if (!body.trim()) return [];
	return ["## User", "", body, ""];
}

function renderAssistantMessage(message: Extract<AgentMessage, { role: "assistant" }>): string[] {
	const lines: string[] = ["## Assistant", ""];
	let hasContent = false;
	for (const block of message.content) {
		if (block.type === "text") {
			if (!block.text.trim()) continue;
			hasContent = true;
			lines.push(block.text, "");
		} else if (block.type === "toolCall") {
			hasContent = true;
			lines.push(`### Tool call: \`${block.name}\``, "");
			lines.push(fence(JSON.stringify(block.arguments ?? {}, null, 2), "json"), "");
			if (block.argumentsError) {
				lines.push(`> Invalid arguments: ${block.argumentsError}`, "");
			}
		}
	}
	if (!hasContent) return [];
	return lines;
}

function renderToolResultMessage(message: Extract<AgentMessage, { role: "toolResult" }>): string[] {
	const body = renderContentBlocks(message.content);
	const heading = `### Tool result: \`${message.toolName}\`${message.isError ? " (error)" : ""}`;
	const lines: string[] = [heading, ""];
	if (body) {
		lines.push(fence(body, "text"), "");
	} else {
		lines.push("_(empty)_", "");
	}
	return lines;
}

function renderMessage(message: AgentMessage): string[] {
	switch (message.role) {
		case "system":
			return [];
		case "user":
			return renderUserMessage(message);
		case "assistant":
			return renderAssistantMessage(message);
		case "toolResult":
			return renderToolResultMessage(message);
		case "bashExecution": {
			if (!message.command.trim()) return [];
			const lines = [`### Bash: \`${message.command}\``, ""];
			if (message.output) lines.push(fence(message.output, "text"), "");
			if (message.cancelled) lines.push("_(command cancelled)_", "");
			else if (message.exitCode !== undefined && message.exitCode !== 0) {
				lines.push(`_(exited with code ${message.exitCode})_`, "");
			}
			return lines;
		}
		case "custom": {
			const body = typeof message.content === "string" ? message.content : renderContentBlocks(message.content);
			if (!body.trim()) return [];
			return [`## ${message.customType || "Custom message"}`, "", body, ""];
		}
		case "branchSummary":
			return message.summary.trim() ? ["## Branch summary", "", message.summary, ""] : [];
		case "compactionSummary":
			return message.summary.trim() ? ["## Compaction summary", "", message.summary, ""] : [];
		default:
			return [];
	}
}

/** Serialize the current session branch as a Markdown document. */
export function serializeSessionBranchToMarkdown(
	sessionManager: SessionManager,
	options: MarkdownExportOptions = {},
): string {
	const now = options.now ?? new Date();
	const name = sessionManager.getSessionName();
	const lines: string[] = ["# Pi Session Export", ""];
	lines.push(`- **Session ID:** \`${sessionManager.getSessionId()}\``);
	if (name) lines.push(`- **Name:** ${name}`);
	lines.push(`- **Exported at:** \`${now.toISOString()}\``);
	lines.push(`- **Working directory:** \`${sessionManager.getCwd()}\``);
	lines.push("", "---", "");

	for (const entry of sessionManager.getBranch()) {
		if (entry.type !== "message") continue;
		lines.push(...renderMessage(entry.message));
	}

	// Guarantee a single trailing newline.
	while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
	return `${lines.join("\n")}\n`;
}

/** Write the current session branch as Markdown and return the resolved path. */
export function exportSessionToMarkdown(
	sessionManager: SessionManager,
	outputPath: string,
	options: MarkdownExportOptions = {},
): string {
	const filePath = resolvePath(outputPath, process.cwd());
	const markdown = serializeSessionBranchToMarkdown(sessionManager, options);
	writeFileSync(filePath, markdown, "utf8");
	return filePath;
}
