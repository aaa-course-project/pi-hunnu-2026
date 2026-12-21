import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai/compat";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
	exportMarkdownFromFile,
	exportSessionToMarkdown,
	serializeSessionBranchToMarkdown,
} from "../src/core/export-markdown.ts";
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

function sessionWithConversation(dir: string): SessionManager {
	const sm = SessionManager.inMemory(dir);
	sm.appendMessage(userMsg("请解释 @hello.py 的功能"));
	sm.appendMessage({
		...assistantMsg(""),
		content: [
			{ type: "text", text: "**hello.py** 打印 5。" },
			{ type: "toolCall", id: "call-1", name: "read", arguments: { path: "hello.py" } },
		],
		stopReason: "toolUse",
	} as AssistantMessage);
	sm.appendMessage(toolResult("def add(a, b):\n    return a + b"));
	sm.appendMessage(assistantMsg("运行输出 5。"));
	return sm;
}

describe("Markdown session export (CLI)", () => {
	it("exports user, assistant and tool calls by default; hides raw tool output and timestamps", () => {
		const dir = makeTempDir();
		const sm = sessionWithConversation(dir);

		const out = join(dir, "notes.md");
		const returned = exportSessionToMarkdown(sm, out, { now: new Date("2026-12-20T00:00:00.000Z") });
		expect(existsSync(returned)).toBe(true);

		const md = readFileSync(out, "utf8");
		expect(md.startsWith("# Pi 会话导出")).toBe(true);
		expect(md).toContain("**Session ID:**");
		expect(md).toContain("2026-12-20T00:00:00.000Z");
		expect(md).toContain("## 用户\n\n请解释 @hello.py 的功能");
		expect(md).toContain("## Pi\n\n**hello.py** 打印 5。");
		expect(md).toContain("### 工具调用：`read`");
		expect(md).toContain('"path": "hello.py"');
		expect(md).toContain("## Pi\n\n运行输出 5。");
		expect(md).not.toContain("工具结果");
		expect(md).not.toContain("def add(a, b):");
		expect(md).not.toContain("_时间：");
	});

	it("includes tool output only when the option asks for it, with a safe fence", () => {
		const dir = makeTempDir();
		const sm = SessionManager.inMemory(dir);
		sm.appendMessage(userMsg("run"));
		sm.appendMessage(toolResult("before\n```js\ncode\n```\nafter"));

		const hidden = serializeSessionBranchToMarkdown(sm);
		expect(hidden).not.toContain("before");

		const shown = serializeSessionBranchToMarkdown(sm, { toolOutput: true });
		expect(shown).toContain("### 工具结果：`read`");
		expect(shown).toContain("````text\nbefore\n```js\ncode\n```\nafter\n````");
	});

	it("can hide tool calls and can include timestamps", () => {
		const dir = makeTempDir();
		const sm = sessionWithConversation(dir);
		const noCalls = serializeSessionBranchToMarkdown(sm, { toolCalls: false });
		expect(noCalls).not.toContain("工具调用");
		expect(noCalls).not.toContain("工具结果");

		const timed = serializeSessionBranchToMarkdown(sm, { timestamps: true });
		expect(timed).toContain("_时间：");
	});

	it("reports no content for an empty session and writes no file", () => {
		const dir = makeTempDir();
		const sm = SessionManager.inMemory(dir);
		const out = join(dir, "empty.md");
		expect(serializeSessionBranchToMarkdown(sm)).toBe("");
		expect(() => exportSessionToMarkdown(sm, out)).toThrow(/Nothing to export/);
		expect(existsSync(out)).toBe(false);
	});

	it("does not create missing output directories", () => {
		const dir = makeTempDir();
		const sm = sessionWithConversation(dir);
		const out = join(dir, "no-such-dir", "notes.md");
		expect(() => exportSessionToMarkdown(sm, out)).toThrow();
		expect(existsSync(out)).toBe(false);
	});

	it("exports an arbitrary session file by its .markdown suffix and reports missing input files", () => {
		const dir = makeTempDir();
		const sm = SessionManager.create(dir, join(dir, "sessions"));
		sm.appendMessage(userMsg("导出这个文件"));
		sm.appendMessage(assistantMsg("好的。"));
		const sessionFile = sm.getSessionFile();
		expect(sessionFile).toBeDefined();

		const out = join(dir, "exported.markdown");
		const result = exportMarkdownFromFile(sessionFile!, out);
		expect(existsSync(result)).toBe(true);
		const md = readFileSync(out, "utf8");
		expect(md).toContain("## 用户\n\n导出这个文件");
		expect(md).toContain("## Pi\n\n好的。");
		expect(md).not.toContain("<!DOCTYPE html>");

		const missingOut = join(dir, "missing.md");
		expect(() => exportMarkdownFromFile(join(dir, "missing.jsonl"), missingOut)).toThrow(/File not found/);
		expect(existsSync(missingOut)).toBe(false);

		const emptyFile = join(dir, "empty-session.jsonl");
		writeFileSync(
			emptyFile,
			`${JSON.stringify({ type: "session", version: 3, id: "empty", timestamp: new Date().toISOString(), cwd: dir })}\n`,
		);
		const emptyOut = join(dir, "empty-file.md");
		expect(() => exportMarkdownFromFile(emptyFile, emptyOut)).toThrow(/Nothing to export/);
		expect(existsSync(emptyOut)).toBe(false);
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

	it("routes .md and .markdown (case-insensitive) to the Markdown exporter", async () => {
		for (const name of ["notes.md", "NOTES.MD", "notes.markdown", "Report.MarkDown"]) {
			const ctx = exportContext();
			await interactiveModePrototype.handleExportCommand.call(ctx, `/export ${name}`);
			expect(ctx.session.exportToMarkdown).toHaveBeenCalledWith(name);
			expect(ctx.session.exportToHtml).not.toHaveBeenCalled();
			expect(ctx.showStatus).toHaveBeenCalledWith(`Session exported to: ${name}`);
			expect(ctx.showError).not.toHaveBeenCalled();
		}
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
