/**
 * Markdown export formatting shared by the CLI exporters and the p2 web export plugin.
 *
 * Pure: takes normalized blocks and formatting options, returns Markdown text. Callers read their own
 * transcript (CLI session entries, P2 durable entries) and map it to blocks first.
 */

export type MarkdownExportBlock =
	| { readonly kind: "user"; readonly text: string; readonly timestamp?: number }
	| { readonly kind: "assistant"; readonly text: string; readonly timestamp?: number }
	| { readonly kind: "toolCall"; readonly name: string; readonly arguments?: unknown; readonly timestamp?: number }
	| {
			readonly kind: "toolResult";
			readonly name: string;
			readonly text: string;
			readonly isError?: boolean;
			readonly timestamp?: number;
	  };

export interface MarkdownFormatOptions {
	/** Include tool-call headings and arguments. Defaults to true. */
	toolCalls?: boolean;
	/** Include raw tool-result output text. Defaults to false. */
	toolOutput?: boolean;
	/** Include per-block timestamps. Defaults to false. */
	timestamps?: boolean;
}

/** True for paths whose suffix asks for Markdown export: `.md` or `.markdown` (case-insensitive). */
export function isMarkdownExportPath(path: string | undefined): boolean {
	if (path === undefined) return false;
	const lower = path.toLowerCase();
	return lower.endsWith(".md") || lower.endsWith(".markdown");
}

/** Pick a fence that no line in `content` can close early. */
export function markdownCodeFence(content: string, language = ""): string {
	const runs = content.match(/`+/g) ?? [];
	const longest = runs.reduce((max, run) => Math.max(max, run.length), 0);
	const marker = "`".repeat(Math.max(3, longest + 1));
	const body = content.endsWith("\n") ? content.slice(0, -1) : content;
	return `${marker}${language}\n${body}\n${marker}`;
}

function timestampLine(timestamp: number, include: boolean): string[] {
	if (!include || !Number.isFinite(timestamp)) return [];
	return [`_时间：${new Date(timestamp).toISOString()}_`, ""];
}

/**
 * Format normalized transcript blocks as Markdown.
 *
 * Defaults: tool calls are kept, raw tool output and timestamps are hidden. The body order follows the
 * block order (the caller's transcript order).
 */
export function formatMarkdownExport(
	blocks: readonly MarkdownExportBlock[],
	options: MarkdownFormatOptions = {},
): string {
	const includeToolCalls = options.toolCalls ?? true;
	const includeToolOutput = options.toolOutput ?? false;
	const includeTimestamps = options.timestamps ?? false;

	const lines: string[] = [];
	const begin = (heading: string): void => {
		if (lines.length > 0) lines.push("");
		lines.push(heading, "");
	};

	for (const block of blocks) {
		switch (block.kind) {
			case "user": {
				if (!block.text.trim()) continue;
				begin("## 用户");
				if (block.timestamp !== undefined) lines.push(...timestampLine(block.timestamp, includeTimestamps));
				lines.push(block.text);
				break;
			}
			case "assistant": {
				if (!block.text.trim()) continue;
				begin("## Pi");
				if (block.timestamp !== undefined) lines.push(...timestampLine(block.timestamp, includeTimestamps));
				lines.push(block.text);
				break;
			}
			case "toolCall": {
				if (!includeToolCalls) continue;
				begin(`### 工具调用：\`${block.name}\``);
				if (block.timestamp !== undefined) lines.push(...timestampLine(block.timestamp, includeTimestamps));
				lines.push(markdownCodeFence(JSON.stringify(block.arguments ?? {}, null, 2), "json"));
				break;
			}
			case "toolResult": {
				if (!includeToolOutput) continue;
				begin(`### 工具结果：\`${block.name}\`${block.isError ? "（错误）" : ""}`);
				if (block.timestamp !== undefined) lines.push(...timestampLine(block.timestamp, includeTimestamps));
				lines.push(markdownCodeFence(block.text, "text"));
				break;
			}
		}
	}

	return lines.length === 0 ? "" : `${lines.join("\n")}\n`;
}
