/**
 * CLI Markdown session export.
 *
 * Reads the current session branch, maps its entries to the normalized export blocks shared with the
 * p2 web plugin, and formats or writes the Markdown document.
 */

import { existsSync, writeFileSync } from "node:fs";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { resolvePath } from "../utils/paths.ts";
import { formatMarkdownExport, type MarkdownExportBlock, type MarkdownFormatOptions } from "./markdown-format.ts";
import { SessionManager } from "./session-manager.ts";

export interface MarkdownExportOptions extends MarkdownFormatOptions {
	/** Override the export timestamp (used by tests). */
	now?: Date;
}

interface ContentPart {
	readonly type: string;
	readonly text?: string;
	readonly mimeType?: string;
}

function contentText(content: string | readonly ContentPart[]): string {
	if (typeof content === "string") return content;
	const parts: string[] = [];
	for (const block of content) {
		if (block.type === "text") {
			parts.push(block.text ?? "");
		} else if (block.type === "image") {
			parts.push(`[图片${block.mimeType ? `: ${block.mimeType}` : ""}]`);
		}
	}
	return parts.join("\n\n").trimEnd();
}

/** Map one stored message to normalized export blocks, in message order. */
function messageBlocks(message: AgentMessage): MarkdownExportBlock[] {
	switch (message.role) {
		case "system":
			return [];
		case "user": {
			const text = contentText(message.content as string | readonly ContentPart[]);
			return text.trim() ? [{ kind: "user", text, timestamp: message.timestamp }] : [];
		}
		case "assistant": {
			const blocks: MarkdownExportBlock[] = [];
			for (const part of message.content) {
				if (part.type === "text") {
					if (part.text.trim()) blocks.push({ kind: "assistant", text: part.text, timestamp: message.timestamp });
				} else if (part.type === "toolCall") {
					blocks.push({
						kind: "toolCall",
						name: part.name,
						arguments: part.arguments,
						timestamp: message.timestamp,
					});
				}
				// Thinking parts are not part of the exported transcript.
			}
			return blocks;
		}
		case "toolResult": {
			return [
				{
					kind: "toolResult",
					name: message.toolName,
					text: contentText(message.content as readonly ContentPart[]),
					isError: message.isError,
					timestamp: message.timestamp,
				},
			];
		}
		case "bashExecution": {
			const blocks: MarkdownExportBlock[] = [
				{ kind: "toolCall", name: "bash", arguments: { command: message.command }, timestamp: message.timestamp },
			];
			if (message.output) {
				blocks.push({
					kind: "toolResult",
					name: "bash",
					text: message.output,
					isError: message.exitCode !== undefined && message.exitCode !== 0,
					timestamp: message.timestamp,
				});
			}
			return blocks;
		}
		case "custom": {
			const text =
				typeof message.content === "string"
					? message.content
					: contentText(message.content as readonly ContentPart[]);
			return text.trim() ? [{ kind: "assistant", text, timestamp: message.timestamp }] : [];
		}
		case "branchSummary":
			return message.summary.trim()
				? [{ kind: "assistant", text: message.summary, timestamp: message.timestamp }]
				: [];
		case "compactionSummary":
			return message.summary.trim()
				? [{ kind: "assistant", text: message.summary, timestamp: message.timestamp }]
				: [];
		default:
			return [];
	}
}

/** Normalized export blocks of the current session branch, in session order. */
export function sessionBranchMarkdownBlocks(sessionManager: SessionManager): MarkdownExportBlock[] {
	const blocks: MarkdownExportBlock[] = [];
	for (const entry of sessionManager.getBranch()) {
		if (entry.type !== "message") continue;
		blocks.push(...messageBlocks(entry.message));
	}
	return blocks;
}

/** Serialize the current session branch as a Markdown document; empty when the session has nothing to export. */
export function serializeSessionBranchToMarkdown(
	sessionManager: SessionManager,
	options: MarkdownExportOptions = {},
): string {
	const blocks = sessionBranchMarkdownBlocks(sessionManager);
	const body = formatMarkdownExport(blocks, options);
	if (!body) return "";

	const now = options.now ?? new Date();
	const name = sessionManager.getSessionName();
	const lines: string[] = ["# Pi 会话导出", ""];
	lines.push(`- **Session ID:** \`${sessionManager.getSessionId()}\``);
	if (name) lines.push(`- **Name:** ${name}`);
	lines.push(`- **Exported at:** \`${now.toISOString()}\``);
	lines.push(`- **Working directory:** \`${sessionManager.getCwd()}\``);
	lines.push("", "---", "");
	return `${lines.join("\n")}\n${body}`;
}

/** Write the current session branch as Markdown and return the resolved path. */
export function exportSessionToMarkdown(
	sessionManager: SessionManager,
	outputPath: string,
	options: MarkdownExportOptions = {},
): string {
	const markdown = serializeSessionBranchToMarkdown(sessionManager, options);
	if (!markdown) throw new Error("Nothing to export yet - start a conversation first");
	const filePath = resolvePath(outputPath, process.cwd());
	writeFileSync(filePath, markdown, "utf8");
	return filePath;
}

/** Export an arbitrary session file (`pi --export session.jsonl report.md`) to Markdown. */
export function exportMarkdownFromFile(
	inputPath: string,
	outputPath: string,
	options: MarkdownExportOptions = {},
): string {
	const resolvedInputPath = resolvePath(inputPath, process.cwd());
	if (!existsSync(resolvedInputPath)) {
		throw new Error(`File not found: ${resolvedInputPath}`);
	}
	const sessionManager = SessionManager.open(resolvedInputPath);
	return exportSessionToMarkdown(sessionManager, outputPath, options);
}
