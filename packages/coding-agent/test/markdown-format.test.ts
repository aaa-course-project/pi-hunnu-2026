import { describe, expect, it } from "vitest";
import { formatMarkdownExport, isMarkdownExportPath, type MarkdownExportBlock } from "../src/core/markdown-format.ts";

const blocks: MarkdownExportBlock[] = [
	{ kind: "user", text: "登录为什么失败？", timestamp: 1_700_000_000_000 },
	{ kind: "assistant", text: "先读一下 **Login.vue**。", timestamp: 1_700_000_000_001 },
	{ kind: "toolCall", name: "read", arguments: { path: "Login.vue" }, timestamp: 1_700_000_000_002 },
	{ kind: "toolResult", name: "read", text: "```vue\n<template>Login</template>\n```", timestamp: 1_700_000_000_003 },
	{ kind: "assistant", text: "登录页没有问题。", timestamp: 1_700_000_000_004 },
];

describe("shared Markdown export formatter", () => {
	it("keeps roles, order and code, includes tool calls and hides tool output and timestamps by default", () => {
		const md = formatMarkdownExport(blocks);
		expect(md).toContain("## 用户\n\n登录为什么失败？");
		expect(md).toContain("## Pi\n\n先读一下 **Login.vue**。");
		expect(md).toContain("### 工具调用：`read`");
		expect(md).toContain('"path": "Login.vue"');
		expect(md).toContain("## Pi\n\n登录页没有问题。");
		expect(md).not.toContain("工具结果");
		expect(md).not.toContain("<template>Login</template>");
		expect(md).not.toContain("_时间：");
		expect(md.indexOf("登录为什么失败？")).toBeLessThan(md.indexOf("先读一下"));
		expect(md.indexOf("先读一下")).toBeLessThan(md.indexOf("工具调用"));
		expect(md.indexOf("工具调用")).toBeLessThan(md.indexOf("登录页没有问题"));
		expect(md).not.toContain("<!DOCTYPE html>");
	});

	it("shows tool output only when asked and fences it safely", () => {
		const md = formatMarkdownExport(blocks, { toolOutput: true });
		expect(md).toContain("### 工具结果：`read`");
		expect(md).toContain("````text\n```vue\n<template>Login</template>\n```\n````");
	});

	it("can hide tool calls and can show timestamps", () => {
		const hidden = formatMarkdownExport(blocks, { toolCalls: false });
		expect(hidden).not.toContain("工具调用");
		expect(hidden).not.toContain("工具结果");

		const timed = formatMarkdownExport(blocks, { timestamps: true });
		expect(timed).toContain("_时间：2023-11-14T22:13:20.000Z_");
	});

	it("returns an empty string when there is nothing to export", () => {
		expect(formatMarkdownExport([])).toBe("");
		// Thinking is not part of the normalized blocks, so a transcript with only hidden parts is empty.
		expect(formatMarkdownExport([{ kind: "assistant", text: "   " }])).toBe("");
	});

	it("keeps 120 numbered messages in order with no loss or duplication", () => {
		const numbered: MarkdownExportBlock[] = Array.from({ length: 120 }, (_, index) =>
			index % 2 === 0
				? { kind: "user", text: `编号[${index + 1}]` }
				: { kind: "assistant", text: `回复编号[${index + 1}]` },
		);
		const md = formatMarkdownExport(numbered);
		for (let n = 1; n <= 120; n++) {
			expect(md.split(`编号[${n}]`).length - 1).toBe(1);
		}
		for (let n = 1; n < 120; n++) {
			expect(md.indexOf(`编号[${n}]`)).toBeLessThan(md.indexOf(`编号[${n + 1}]`));
		}
	});

	it("recognizes .md and .markdown paths case-insensitively", () => {
		expect(isMarkdownExportPath("report.md")).toBe(true);
		expect(isMarkdownExportPath("report.MD")).toBe(true);
		expect(isMarkdownExportPath("report.markdown")).toBe(true);
		expect(isMarkdownExportPath("report.MarkDown")).toBe(true);
		expect(isMarkdownExportPath("report.html")).toBe(false);
		expect(isMarkdownExportPath("report.jsonl")).toBe(false);
		expect(isMarkdownExportPath("markdown")).toBe(false);
		expect(isMarkdownExportPath(undefined)).toBe(false);
	});
});
