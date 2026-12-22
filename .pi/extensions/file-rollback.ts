/**
 * Pi CLI Extension: 最近一轮文件变更摘要与安全撤销
 *
 * Commands:
 * - /checkpoints : 查看最近一轮内置 edit/write 修改的文件和当前安全状态
 * - /undo [path] : 选择最近一轮修改的文件，预览差异并确认安全恢复到本轮前原始字节
 *
 * Loading:
 * - Placed under `.pi/extensions/file-rollback.ts`, auto-discovered by pi CLI in this repo,
 *   or explicitly loaded via `pi -e .pi/extensions/file-rollback.ts`.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
	type RollbackFileView,
	TurnFileRollbackTracker,
	isSupportedRollbackTool,
} from "../../apps/p2/plugins/file-rollback/core.ts";
import { createNodeRollbackFsAdapter } from "../../apps/p2/plugins/file-rollback/node-fs.ts";

function formatStatusLabel(file: RollbackFileView): string {
	switch (file.status) {
		case "ready":
			return file.editCount > 1 ? `可撤销（本轮修改 ${file.editCount} 次）` : "可撤销";
		case "conflict":
			return `后续已修改 / 冲突（不可撤销）`;
		case "undone":
			return "已撤销";
		case "created":
			return "本轮新建（仅展示，不自动删除）";
	}
}

function truncateDiffPreview(diff: string, maxLines = 40): string {
	const lines = diff.split("\n");
	if (lines.length <= maxLines) return diff;
	return `${lines.slice(0, maxLines).join("\n")}\n... (省略其余 ${lines.length - maxLines} 行)`;
}

function extractInputPath(input: unknown): string | undefined {
	if (!input || typeof input !== "object") return undefined;
	const raw = (input as Record<string, unknown>).path;
	return typeof raw === "string" ? raw : undefined;
}

export default function fileRollbackExtension(pi: ExtensionAPI) {
	const tracker = new TurnFileRollbackTracker();
	const fs = createNodeRollbackFsAdapter();
	let turnSeq = 0;

	// One user request and its consecutive tool calls = one turn.
	pi.on("before_agent_start", async (event, ctx) => {
		if (event.messageType !== "user") return;
		turnSeq += 1;
		tracker.beginTurn(`cli-turn-${turnSeq}`, ctx.cwd);
	});

	// Clear in-memory snapshots when starting/switching/reloading/quitting a session.
	pi.on("session_shutdown", async () => {
		tracker.clear();
	});

	// Capture original bytes before built-in edit/write executes in the local main session.
	pi.on("tool_call", async (event, ctx) => {
		if (event.parentToolCallId) return;
		if (!isSupportedRollbackTool(event.toolName)) return;
		await tracker.captureBeforeTool(
			{
				callId: event.toolCallId,
				toolName: event.toolName,
				inputPath: extractInputPath(event.input),
				workspaceRoot: ctx.cwd,
			},
			fs,
		);
	});

	// Record post-tool bytes only when the tool call succeeds.
	pi.on("tool_result", async (event) => {
		if (event.parentToolCallId) return;
		if (!isSupportedRollbackTool(event.toolName)) return;
		await tracker.recordAfterTool(
			{
				callId: event.toolCallId,
				succeeded: !event.isError,
			},
			fs,
		);
	});

	pi.registerCommand("checkpoints", {
		description: "查看最近一轮内置 edit/write 修改的文件摘要与恢复状态",
		handler: async (_args, ctx) => {
			const summary = await tracker.getSummary(fs);
			if (summary.files.length === 0) {
				ctx.ui.notify("最近一轮没有记录到内置 edit/write 文件变更（重启后快照不可用）。", "info");
				return;
			}

			const header = `本轮修改 · ${summary.files.length} 个文件`;
			const lines = summary.files.map((file) => {
				const reasonSuffix = file.reason && file.status === "conflict" ? ` - ${file.reason}` : "";
				return `• ${file.relativePath}  [${formatStatusLabel(file)}]${reasonSuffix}`;
			});
			ctx.ui.notify(`${header}\n${lines.join("\n")}`, "info");

			if (!ctx.hasUI) return;
			const options = summary.files.map((file) => `${file.relativePath} — ${formatStatusLabel(file)}`);
			const picked = await ctx.ui.select(`${header}（选择文件查看差异，Esc 关闭）`, options);
			if (!picked) return;

			const relativePath = picked.split(" — ")[0]!;
			const diff = await tracker.inspectFile(relativePath, fs);
			if (!diff.ok) {
				ctx.ui.notify(diff.reason ?? "无法读取该文件差异。", "warning");
				return;
			}
			const statusNote = diff.reason ? `\n状态说明：${diff.reason}` : "";
			ctx.ui.notify(`${relativePath} 本轮差异：${statusNote}\n${truncateDiffPreview(diff.turnDiff ?? "")}`, "info");
		},
	});

	pi.registerCommand("undo", {
		description: "安全撤销最近一轮中单个文件的修改（预览差异并确认）",
		handler: async (args, ctx) => {
			const summary = await tracker.getSummary(fs);
			if (summary.files.length === 0) {
				ctx.ui.notify("最近一轮没有可恢复的文件快照（重启或新会话无快照，已拒绝恢复）。", "warning");
				return;
			}

			let targetPath = args.trim().replace(/\\/g, "/");
			if (!targetPath) {
				if (!ctx.hasUI) {
					ctx.ui.notify("请指定要撤销的文件路径，例如：/undo src/Login.vue", "warning");
					return;
				}
				const options = summary.files.map((file) => `${file.relativePath} — ${formatStatusLabel(file)}`);
				const picked = await ctx.ui.select("选择要撤销的文件（最近一轮）", options);
				if (!picked) {
					ctx.ui.notify("已取消撤销，未修改任何文件。", "info");
					return;
				}
				targetPath = picked.split(" — ")[0]!;
			}

			const inspection = await tracker.inspectFile(targetPath, fs);
			if (!inspection.ok || !inspection.canUndo) {
				ctx.ui.notify(
					`无法撤销 ${targetPath}：${inspection.reason ?? "文件已发生后续变化或不在允许恢复范围内"}`,
					"warning",
				);
				return;
			}

			if (ctx.hasUI) {
				const preview = truncateDiffPreview(inspection.undoDiff ?? inspection.turnDiff ?? "");
				const confirmed = await ctx.ui.confirm(
					`确认撤销 ${targetPath}？`,
					`将把文件恢复到本轮开始前的原始字节（不会修改 Git 暂存区）：\n\n${preview}`,
				);
				if (!confirmed) {
					ctx.ui.notify("已取消撤销，未修改任何文件。", "info");
					return;
				}
			}

			const result = await tracker.undoFile(targetPath, fs);
			if (!result.ok) {
				ctx.ui.notify(`撤销被拒绝（0 次写入）：${result.reason ?? "未知原因"}`, "error");
				return;
			}
			ctx.ui.notify(
				`已撤销 ${result.relativePath}（恢复 ${result.bytesRestored ?? 0} 字节，Git 暂存区未改变）。`,
				"info",
			);
		},
	});
}
