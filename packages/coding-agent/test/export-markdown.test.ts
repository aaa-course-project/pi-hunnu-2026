import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai/compat";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { exportSessionToMarkdown, serializeSessionBranchToMarkdown } from "../src/core/export-markdown.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { assistantMsg, userMsg } from "./utilities.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "pi-markdown-export-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function toolResult(text: string, overrides: Partial<ToolResultMessage> = {}): ToolResultMessage {
	return {
		role: "toolResult",
		toolCallId: "call-1",
		toolName: "read",
		content: [{ type: "text", text }],
		details: {},
		isError: false,
		timestamp: Date.now(),
		...overrides,
	};
}

describe("Markdown session export", () => {
	it("exports user, assistant, tool call and tool result content", () => {
		const dir = makeTempDir();
		const sm = SessionManager.inMemory(dir);
		sm.appendMessage(userMsg("请解释 @hello.py 的功能"));
		const assistant: AssistantMessage = {
			...assistantMsg(""),
			content: [
				{ type: "text", text: "**hello.py** 打印 5。" },
				{ type: "toolCall", id: "call-1", name: "read", arguments: { path: "hello.py" } },
			],
			stopReason: "toolUse",
		};
		sm.appendMessage(assistant);
		sm.appendMessage(toolResult("def add(a, b):\n    return a + b"));
		sm.appendMessage(assistantMsg("运行输出 5。"));

		const out = join(dir, "notes.md");
		const returned = exportSessionToMarkdown(sm, out, { now: new Date("2026-12-20T00:00:00.000Z") });
		expect(existsSync(returned)).toBe(true);

		const md = readFileSync(out, "utf8");
		expect(md.startsWith("# Pi Session Export")).toBe(true);
		expect(md).toContain("**Session ID:**");
		expect(md).toContain("2026-12-20T00:00:00.000Z");
		expect(md).toContain("## User\n\n请解释 @hello.py 的功能");
		expect(md).toContain("**hello.py** 打印 5。");
		expect(md).toContain("### Tool call: `read`");
		expect(md).toContain('"path": "hello.py"');
		expect(md).toContain("### Tool result: `read`");
		expect(md).toContain("def add(a, b):");
		expect(md).toContain("## Assistant\n\n运行输出 5。");
	});

	it("uses a longer fence when tool output contains backtick fences", () => {
		const dir = makeTempDir();
		const sm = SessionManager.inMemory(dir);
		sm.appendMessage(userMsg("run"));
		sm.appendMessage(toolResult("before\n```js\ncode\n```\nafter"));

		const md = serializeSessionBranchToMarkdown(sm);
		expect(md).toContain("````text\nbefore\n```js\ncode\n```\nafter\n````");
	});

	it("writes a header-only document for an empty session", () => {
		const dir = makeTempDir();
		const sm = SessionManager.inMemory(dir);
		const md = serializeSessionBranchToMarkdown(sm, { now: new Date("2026-12-20T00:00:00.000Z") });
		expect(md).toContain("# Pi Session Export");
		expect(md).toContain("Session ID");
		expect(md).not.toContain("## User");
		expect(md.endsWith("\n")).toBe(true);
	});

	it("does not create missing output directories", () => {
		const dir = makeTempDir();
		const sm = SessionManager.inMemory(dir);
		const out = join(dir, "no-such-dir", "notes.md");
		expect(() => exportSessionToMarkdown(sm, out)).toThrow();
		expect(existsSync(out)).toBe(false);
	});
});

type ExportCommandContext = {
	session: {
		exportToJsonl: (path?: string) => string;
		exportToHtml: (path?: string, options?: unknown) => Promise<string>;
		exportToMarkdown: (path: string) => string;
	};
	showStatus: (message: string) => void;
	showError: (message: string) => void;
	getPathCommandArgument: (text: string, command: "/export" | "/import") => string | undefined;
};

type InteractiveModePrototype = {
	handleExportCommand(this: ExportCommandContext, text: string): Promise<void>;
	getPathCommandArgument(this: unknown, text: string, command: "/export" | "/import"): string | undefined;
};

const interactiveModePrototype = InteractiveMode.prototype as unknown as InteractiveModePrototype;

function exportContext(): ExportCommandContext {
	return {
		session: {
			exportToJsonl: vi.fn((path?: string) => path ?? "out.jsonl"),
			exportToHtml: vi.fn(async (path?: string) => path ?? "out.html"),
			exportToMarkdown: vi.fn((path: string) => path),
		},
		showStatus: vi.fn(),
		showError: vi.fn(),
		getPathCommandArgument: interactiveModePrototype.getPathCommandArgument,
	};
}

describe("InteractiveMode /export routing", () => {
	beforeAll(() => {
		initTheme("dark");
	});

	it("routes .md (case-insensitive) to the Markdown exporter", async () => {
		const ctx = exportContext();
		await interactiveModePrototype.handleExportCommand.call(ctx, "/export notes.md");
		expect(ctx.session.exportToMarkdown).toHaveBeenCalledWith("notes.md");
		expect(ctx.session.exportToHtml).not.toHaveBeenCalled();
		expect(ctx.showStatus).toHaveBeenCalledWith("Session exported to: notes.md");
		expect(ctx.showError).not.toHaveBeenCalled();

		const upper = exportContext();
		await interactiveModePrototype.handleExportCommand.call(upper, "/export NOTES.MD");
		expect(upper.session.exportToMarkdown).toHaveBeenCalledWith("NOTES.MD");
	});

	it("keeps .jsonl, .html and default exports unchanged", async () => {
		const jsonl = exportContext();
		await interactiveModePrototype.handleExportCommand.call(jsonl, "/export notes.jsonl");
		expect(jsonl.session.exportToJsonl).toHaveBeenCalledWith("notes.jsonl");

		const html = exportContext();
		await interactiveModePrototype.handleExportCommand.call(html, "/export notes.html");
		expect(html.session.exportToHtml).toHaveBeenCalledWith("notes.html", expect.anything());

		const plain = exportContext();
		await interactiveModePrototype.handleExportCommand.call(plain, "/export");
		expect(plain.session.exportToHtml).toHaveBeenCalledWith(undefined, expect.anything());
	});

	it("shows a non-fatal error when the Markdown export fails", async () => {
		const ctx = exportContext();
		ctx.session.exportToMarkdown = vi.fn(() => {
			throw new Error("ENOENT: no such file or directory");
		});
		await interactiveModePrototype.handleExportCommand.call(ctx, "/export no-such-dir/notes.md");
		expect(ctx.showError).toHaveBeenCalledWith("Failed to export session: ENOENT: no such file or directory");
		expect(ctx.showStatus).not.toHaveBeenCalled();
	});
});
