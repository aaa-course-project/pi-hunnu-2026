/**
 * Shared pure business logic for "双端最近一轮文件变更摘要与安全撤销".
 *
 * Design rules:
 * - Zero UI, terminal, React, P2 host, or Node-only imports so both P2 Web worker
 *   and pi CLI extension can share the exact same snapshot merging, conflict
 *   detection, unified diff, and safe-restore rules.
 * - File I/O is injected via `RollbackFsAdapter` by each host runtime.
 */

export type RollbackFileKind = "modified" | "created";

export type RollbackFileStatus = "ready" | "conflict" | "undone" | "created";

export interface RollbackPathInfo {
	/** Normalized POSIX-style path relative to workspace root (e.g. `src/Login.vue`). */
	readonly relativePath: string;
	/** Host-resolved absolute path used for I/O. */
	readonly absolutePath: string;
	/** Whether the resolved path stays inside the workspace root. */
	readonly insideWorkspace: boolean;
	/** Whether the path or any traversed component is a symlink. */
	readonly isSymlink: boolean;
	/** Whether the target currently exists on disk. */
	readonly exists: boolean;
	/** Whether the existing target is a regular file. */
	readonly isRegularFile: boolean;
}

export interface RollbackFsAdapter {
	inspectPath(workspaceRoot: string, inputPath: string): Promise<RollbackPathInfo>;
	readBytes(absolutePath: string): Promise<Uint8Array>;
	writeBytes(absolutePath: string, bytes: Uint8Array): Promise<void>;
}

export interface FileTurnRecord {
	readonly relativePath: string;
	readonly absolutePath: string;
	readonly kind: RollbackFileKind;
	readonly beforeBytes: Uint8Array | null;
	readonly beforeHash: string | null;
	afterBytes: Uint8Array;
	afterHash: string;
	editCount: number;
	midTurnConflict: boolean;
	undone: boolean;
	undoneAt?: number;
	lastToolName: "edit" | "write";
	updatedAt: number;
}

export interface RollbackFileView {
	readonly relativePath: string;
	readonly kind: RollbackFileKind;
	readonly status: RollbackFileStatus;
	readonly canUndo: boolean;
	readonly editCount: number;
	readonly reason?: string;
}

export interface RollbackSummary {
	readonly turnId: string | null;
	readonly workspaceRoot: string | null;
	readonly files: readonly RollbackFileView[];
	readonly updatedAt: number;
}

export interface RollbackDiffResult {
	readonly ok: boolean;
	readonly relativePath: string;
	readonly status?: RollbackFileStatus;
	readonly canUndo: boolean;
	readonly reason?: string;
	/** Unified diff showing changes made in this turn (before -> after). */
	readonly turnDiff?: string;
	/** Unified diff showing what undo will apply (current -> before). */
	readonly undoDiff?: string;
}

export interface RollbackUndoResult {
	readonly ok: boolean;
	readonly relativePath: string;
	readonly status: RollbackFileStatus | "missing";
	readonly reason?: string;
	readonly bytesRestored?: number;
}

interface PendingToolCapture {
	readonly callId: string;
	readonly turnId: string;
	readonly workspaceRoot: string;
	readonly toolName: "edit" | "write";
	readonly pathInfo: RollbackPathInfo;
	readonly beforeBytes: Uint8Array | null;
	readonly beforeHash: string | null;
	readonly eligible: boolean;
}

const SUPPORTED_TOOLS = new Set(["edit", "write"]);
const BINARY_CHECK_LIMIT = 8192;

export function isSupportedRollbackTool(toolName: string): toolName is "edit" | "write" {
	return SUPPORTED_TOOLS.has(toolName);
}

/** Detect binary content by scanning for NUL bytes in the leading 8 KiB. */
export function isLikelyBinary(bytes: Uint8Array): boolean {
	const limit = Math.min(bytes.length, BINARY_CHECK_LIMIT);
	for (let i = 0; i < limit; i++) {
		if (bytes[i] === 0) return true;
	}
	return false;
}

/** Exact byte-for-byte comparison. */
export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
	if (a.byteLength !== b.byteLength) return false;
	for (let i = 0; i < a.byteLength; i++) {
		if (a[i] !== b[i]) return false;
	}
	return true;
}

/** Deterministic 64-bit FNV-1a hex fingerprint + byte length for quick snapshot diagnostics. */
export function hashBytes(bytes: Uint8Array): string {
	let h1 = 0x811c9dc5;
	let h2 = 0x9e3779b1;
	for (let i = 0; i < bytes.length; i++) {
		const b = bytes[i]!;
		h1 ^= b;
		h1 = Math.imul(h1, 0x01000193);
		h2 ^= b;
		h2 = Math.imul(h2, 0x85ebca6b);
	}
	return `${bytes.length}:${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

export function decodeUtf8(bytes: Uint8Array): string {
	return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

/**
 * Pure TypeScript unified diff generator for text files.
 * Uses LCS on lines for accurate hunk output without external runtime dependencies.
 */
export function buildUnifiedDiff(
	relativePath: string,
	fromText: string,
	toText: string,
	options: { fromLabel?: string; toLabel?: string; contextLines?: number } = {},
): string {
	const fromLabel = options.fromLabel ?? `a/${relativePath}`;
	const toLabel = options.toLabel ?? `b/${relativePath}`;
	const contextLines = options.contextLines ?? 3;

	const oldLines = splitLines(fromText);
	const newLines = splitLines(toText);

	const ops = diffLines(oldLines, newLines);
	if (ops.every((op) => op.type === "equal")) {
		return `--- ${fromLabel}\n+++ ${toLabel}\n(无文本差异)`;
	}

	// Group changed operations into hunks with context
	const changeIndices: number[] = [];
	for (let i = 0; i < ops.length; i++) {
		if (ops[i]!.type !== "equal") changeIndices.push(i);
	}

	const hunks: Array<{ start: number; end: number }> = [];
	for (const idx of changeIndices) {
		const start = Math.max(0, idx - contextLines);
		const end = Math.min(ops.length - 1, idx + contextLines);
		const last = hunks[hunks.length - 1];
		if (last && start <= last.end + 1) {
			last.end = Math.max(last.end, end);
		} else {
			hunks.push({ start, end });
		}
	}

	const out: string[] = [`--- ${fromLabel}`, `+++ ${toLabel}`];
	for (const hunk of hunks) {
		let oldStart = 1;
		let newStart = 1;
		for (let i = 0; i < hunk.start; i++) {
			const op = ops[i]!;
			if (op.type !== "insert") oldStart++;
			if (op.type !== "delete") newStart++;
		}
		let oldCount = 0;
		let newCount = 0;
		const body: string[] = [];
		for (let i = hunk.start; i <= hunk.end; i++) {
			const op = ops[i]!;
			if (op.type === "equal") {
				oldCount++;
				newCount++;
				body.push(` ${op.line}`);
			} else if (op.type === "delete") {
				oldCount++;
				body.push(`-${op.line}`);
			} else {
				newCount++;
				body.push(`+${op.line}`);
			}
		}
		out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
		out.push(...body);
	}
	return out.join("\n");
}

function splitLines(text: string): string[] {
	if (text.length === 0) return [];
	const normalized = text.replace(/\r\n/g, "\n");
	const parts = normalized.split("\n");
	if (parts.length > 0 && parts[parts.length - 1] === "") {
		parts.pop();
	}
	return parts;
}

type DiffOp = { type: "equal" | "delete" | "insert"; line: string };

function diffLines(oldLines: readonly string[], newLines: readonly string[]): DiffOp[] {
	// Trim common prefix and suffix to keep DP matrix small
	let prefix = 0;
	while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) {
		prefix++;
	}
	let suffix = 0;
	while (
		suffix < oldLines.length - prefix &&
		suffix < newLines.length - prefix &&
		oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
	) {
		suffix++;
	}

	const ops: DiffOp[] = [];
	for (let i = 0; i < prefix; i++) {
		ops.push({ type: "equal", line: oldLines[i]! });
	}

	const a = oldLines.slice(prefix, oldLines.length - suffix);
	const b = newLines.slice(prefix, newLines.length - suffix);

	if (a.length * b.length > 400_000) {
		// Fallback for very large diffs: delete all old, insert all new
		for (const line of a) ops.push({ type: "delete", line });
		for (const line of b) ops.push({ type: "insert", line });
	} else {
		const m = a.length;
		const n = b.length;
		const dp: Int32Array[] = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
		for (let i = m - 1; i >= 0; i--) {
			const row = dp[i]!;
			const nextRow = dp[i + 1]!;
			for (let j = n - 1; j >= 0; j--) {
				if (a[i] === b[j]) {
					row[j] = nextRow[j + 1]! + 1;
				} else {
					row[j] = Math.max(nextRow[j]!, row[j + 1]!);
				}
			}
		}
		let i = 0;
		let j = 0;
		while (i < m && j < n) {
			if (a[i] === b[j]) {
				ops.push({ type: "equal", line: a[i]! });
				i++;
				j++;
			} else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
				ops.push({ type: "delete", line: a[i]! });
				i++;
			} else {
				ops.push({ type: "insert", line: b[j]! });
				j++;
			}
		}
		while (i < m) {
			ops.push({ type: "delete", line: a[i]! });
			i++;
		}
		while (j < n) {
			ops.push({ type: "insert", line: b[j]! });
			j++;
		}
	}

	for (let i = oldLines.length - suffix; i < oldLines.length; i++) {
		ops.push({ type: "equal", line: oldLines[i]! });
	}
	return ops;
}

/**
 * Per-session in-memory tracker for the most recent turn's file changes.
 * Only keeps snapshots in memory for the active runtime (cleared on restart).
 */
export class TurnFileRollbackTracker {
	private currentTurnId: string | null = null;
	private currentWorkspaceRoot: string | null = null;
	private turnRecords = new Map<string, FileTurnRecord>();
	private pendingByCallId = new Map<string, PendingToolCapture>();
	private lastUpdatedAt = 0;

	/**
	 * Start a new user turn. Replaces the previous turn's snapshots only when
	 * a new turn actually begins.
	 */
	beginTurn(turnId: string, workspaceRoot: string): void {
		if (this.currentTurnId === turnId) return;
		this.currentTurnId = turnId;
		this.currentWorkspaceRoot = workspaceRoot;
		this.turnRecords.clear();
		this.pendingByCallId.clear();
		this.lastUpdatedAt = Date.now();
	}

	/** Reset all in-memory snapshots (e.g., `/new`, session switch, or restart). */
	clear(): void {
		this.currentTurnId = null;
		this.currentWorkspaceRoot = null;
		this.turnRecords.clear();
		this.pendingByCallId.clear();
		this.lastUpdatedAt = Date.now();
	}

	/** Capture pre-tool file bytes before `edit` or `write` executes. */
	async captureBeforeTool(
		params: {
			callId: string;
			toolName: string;
			inputPath: string | undefined;
			workspaceRoot: string;
			turnId?: string;
		},
		fs: RollbackFsAdapter,
	): Promise<void> {
		if (!isSupportedRollbackTool(params.toolName)) return;
		if (!params.inputPath || typeof params.inputPath !== "string") return;

		const turnId = params.turnId ?? this.currentTurnId ?? `turn-${Date.now()}`;
		if (this.currentTurnId !== turnId) {
			this.beginTurn(turnId, params.workspaceRoot);
		} else if (!this.currentWorkspaceRoot) {
			this.currentWorkspaceRoot = params.workspaceRoot;
		}

		let pathInfo: RollbackPathInfo;
		try {
			pathInfo = await fs.inspectPath(params.workspaceRoot, params.inputPath);
		} catch {
			return;
		}

		// Boundary: never track paths outside workspace or symlinks.
		if (!pathInfo.insideWorkspace || pathInfo.isSymlink) {
			return;
		}

		if (pathInfo.exists) {
			if (!pathInfo.isRegularFile) return;
			try {
				const bytes = await fs.readBytes(pathInfo.absolutePath);
				if (isLikelyBinary(bytes)) return;
				this.pendingByCallId.set(params.callId, {
					callId: params.callId,
					turnId,
					workspaceRoot: params.workspaceRoot,
					toolName: params.toolName,
					pathInfo,
					beforeBytes: bytes,
					beforeHash: hashBytes(bytes),
					eligible: true,
				});
			} catch {
				return;
			}
		} else {
			// New file candidate: track for display only (never auto-delete).
			this.pendingByCallId.set(params.callId, {
				callId: params.callId,
				turnId,
				workspaceRoot: params.workspaceRoot,
				toolName: params.toolName,
				pathInfo,
				beforeBytes: null,
				beforeHash: null,
				eligible: true,
			});
		}
	}

	/** Record post-tool file bytes after `edit` or `write` finishes. */
	async recordAfterTool(
		params: {
			callId: string;
			succeeded: boolean;
		},
		fs: RollbackFsAdapter,
	): Promise<boolean> {
		const pending = this.pendingByCallId.get(params.callId);
		this.pendingByCallId.delete(params.callId);
		if (!pending || !pending.eligible || !params.succeeded) return false;
		if (this.currentTurnId !== pending.turnId) return false;

		let postInfo: RollbackPathInfo;
		try {
			postInfo = await fs.inspectPath(pending.workspaceRoot, pending.pathInfo.relativePath);
		} catch {
			return false;
		}
		if (!postInfo.insideWorkspace || postInfo.isSymlink || !postInfo.exists || !postInfo.isRegularFile) {
			return false;
		}

		let afterBytes: Uint8Array;
		try {
			afterBytes = await fs.readBytes(postInfo.absolutePath);
		} catch {
			return false;
		}
		if (isLikelyBinary(afterBytes)) return false;

		const afterHash = hashBytes(afterBytes);
		const now = Date.now();
		const key = pending.pathInfo.relativePath;
		const existing = this.turnRecords.get(key);

		if (!existing) {
			// Skip no-op modification on an existing file.
			if (pending.beforeBytes !== null && bytesEqual(pending.beforeBytes, afterBytes)) {
				return false;
			}
			this.turnRecords.set(key, {
				relativePath: key,
				absolutePath: postInfo.absolutePath,
				kind: pending.beforeBytes === null ? "created" : "modified",
				beforeBytes: pending.beforeBytes,
				beforeHash: pending.beforeHash,
				afterBytes,
				afterHash,
				editCount: 1,
				midTurnConflict: false,
				undone: false,
				lastToolName: pending.toolName,
				updatedAt: now,
			});
			this.lastUpdatedAt = now;
			return true;
		}

		// Same file edited multiple times in the same turn: merge into one entry.
		// Check whether external modification occurred between tool call N and N+1.
		if (pending.beforeBytes === null || !bytesEqual(pending.beforeBytes, existing.afterBytes)) {
			existing.midTurnConflict = true;
		}
		existing.afterBytes = afterBytes;
		existing.afterHash = afterHash;
		existing.editCount += 1;
		existing.lastToolName = pending.toolName;
		existing.updatedAt = now;
		this.lastUpdatedAt = now;
		return true;
	}

	/** Compute live summary for all files modified in the most recent turn. */
	async getSummary(fs: RollbackFsAdapter): Promise<RollbackSummary> {
		const files: RollbackFileView[] = [];
		for (const record of this.turnRecords.values()) {
			files.push(await this.evaluateRecord(record, fs));
		}
		return {
			turnId: this.currentTurnId,
			workspaceRoot: this.currentWorkspaceRoot,
			files,
			updatedAt: this.lastUpdatedAt,
		};
	}

	/** Inspect a single file's current status and diffs (turn diff + undo preview diff). */
	async inspectFile(relativePath: string, fs: RollbackFsAdapter): Promise<RollbackDiffResult> {
		const record = this.turnRecords.get(relativePath);
		if (!record) {
			return {
				ok: false,
				relativePath,
				canUndo: false,
				reason: "最近一轮中没有该文件的快照记录（重启后快照会清空）",
			};
		}

		const view = await this.evaluateRecord(record, fs);
		const afterText = decodeUtf8(record.afterBytes);
		const beforeText = record.beforeBytes ? decodeUtf8(record.beforeBytes) : "";

		const turnDiff = buildUnifiedDiff(relativePath, beforeText, afterText, {
			fromLabel: record.kind === "created" ? "/dev/null" : `本轮前/${relativePath}`,
			toLabel: `本轮后/${relativePath}`,
		});

		let undoDiff: string | undefined;
		if (record.kind === "modified" && record.beforeBytes !== null) {
			undoDiff = buildUnifiedDiff(relativePath, afterText, beforeText, {
				fromLabel: `当前/${relativePath}`,
				toLabel: `恢复到本轮前/${relativePath}`,
			});
		}

		return {
			ok: true,
			relativePath,
			status: view.status,
			canUndo: view.canUndo,
			reason: view.reason,
			turnDiff,
			undoDiff,
		};
	}

	/**
	 * Safely restore a single file to its exact pre-turn bytes.
	 * Re-verifies workspace boundary, symlink status, and exact byte match
	 * immediately before writing. Performs 0 writes on any conflict or error.
	 */
	async undoFile(relativePath: string, fs: RollbackFsAdapter): Promise<RollbackUndoResult> {
		const record = this.turnRecords.get(relativePath);
		if (!record) {
			return {
				ok: false,
				relativePath,
				status: "missing",
				reason: "没有可恢复的最近一轮快照（重启后快照不可用）",
			};
		}

		const view = await this.evaluateRecord(record, fs);
		if (!view.canUndo || record.beforeBytes === null) {
			return {
				ok: false,
				relativePath,
				status: view.status,
				reason: view.reason ?? "当前状态不允许自动恢复",
			};
		}

		// Final re-check right before writing raw bytes.
		await fs.writeBytes(record.absolutePath, record.beforeBytes);
		record.undone = true;
		record.undoneAt = Date.now();
		this.lastUpdatedAt = record.undoneAt;

		return {
			ok: true,
			relativePath,
			status: "undone",
			bytesRestored: record.beforeBytes.byteLength,
		};
	}

	private async evaluateRecord(record: FileTurnRecord, fs: RollbackFsAdapter): Promise<RollbackFileView> {
		if (record.kind === "created") {
			return {
				relativePath: record.relativePath,
				kind: record.kind,
				status: "created",
				canUndo: false,
				editCount: record.editCount,
				reason: "本轮新建文件，仅展示，不自动删除",
			};
		}

		if (record.undone) {
			return {
				relativePath: record.relativePath,
				kind: record.kind,
				status: "undone",
				canUndo: false,
				editCount: record.editCount,
				reason: "已撤销",
			};
		}

		if (record.midTurnConflict) {
			return {
				relativePath: record.relativePath,
				kind: record.kind,
				status: "conflict",
				canUndo: false,
				editCount: record.editCount,
				reason: "本轮两次工具操作之间文件被外部修改，已禁止自动覆盖",
			};
		}

		if (!this.currentWorkspaceRoot) {
			return {
				relativePath: record.relativePath,
				kind: record.kind,
				status: "conflict",
				canUndo: false,
				editCount: record.editCount,
				reason: "无法确认工作区路径，拒绝恢复",
			};
		}

		let currentInfo: RollbackPathInfo;
		try {
			currentInfo = await fs.inspectPath(this.currentWorkspaceRoot, record.relativePath);
		} catch {
			return {
				relativePath: record.relativePath,
				kind: record.kind,
				status: "conflict",
				canUndo: false,
				editCount: record.editCount,
				reason: "无法校验目标路径状态，拒绝恢复",
			};
		}

		if (!currentInfo.insideWorkspace || currentInfo.isSymlink) {
			return {
				relativePath: record.relativePath,
				kind: record.kind,
				status: "conflict",
				canUndo: false,
				editCount: record.editCount,
				reason: "目标路径超出工作区或为符号链接，拒绝恢复",
			};
		}

		if (!currentInfo.exists || !currentInfo.isRegularFile) {
			return {
				relativePath: record.relativePath,
				kind: record.kind,
				status: "conflict",
				canUndo: false,
				editCount: record.editCount,
				reason: "文件已被删除、移动或不再是普通文件",
			};
		}

		let currentBytes: Uint8Array;
		try {
			currentBytes = await fs.readBytes(currentInfo.absolutePath);
		} catch {
			return {
				relativePath: record.relativePath,
				kind: record.kind,
				status: "conflict",
				canUndo: false,
				editCount: record.editCount,
				reason: "读取当前文件内容失败，拒绝恢复",
			};
		}

		if (!bytesEqual(currentBytes, record.afterBytes)) {
			return {
				relativePath: record.relativePath,
				kind: record.kind,
				status: "conflict",
				canUndo: false,
				editCount: record.editCount,
				reason: "后续已修改（磁盘内容与本轮结束时不一致），为防止覆盖已禁用撤销",
			};
		}

		return {
			relativePath: record.relativePath,
			kind: record.kind,
			status: "ready",
			canUndo: true,
			editCount: record.editCount,
		};
	}
}
