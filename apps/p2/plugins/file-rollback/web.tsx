import { BACKGROUND_CONTEXT, contribute, defineFacet, liveIn } from "@p2/app/v1";
import { Slots, useObject, useOwner, useReadable, useRoute } from "@p2/app/v1/web";
import { useCallback, useEffect, useState } from "react";
import { FileRollback } from "./contract.ts";
import type { RollbackDiffResult, RollbackFileView, RollbackSummary } from "./core.ts";

function statusText(file: RollbackFileView): string {
	switch (file.status) {
		case "ready":
			return file.editCount > 1 ? `已修改 ${file.editCount} 次` : "";
		case "conflict":
			return "后续已修改";
		case "undone":
			return "已撤销";
		case "created":
			return "本轮新建（不自动删除）";
	}
}

function FileRollbackBar() {
	const route = useRoute();
	const owner = useOwner();
	const session = route.session;
	const conversation = route.conversation ?? 1;

	const rollbackObj = useObject(
		FileRollback,
		session && owner ? { session, conversation } : undefined,
	);
	const rollback = liveIn(rollbackObj, "owner");
	const version = useReadable(rollback?.version);

	const [summary, setSummary] = useState<RollbackSummary | null>(null);
	const [expandedPath, setExpandedPath] = useState<string | null>(null);
	const [confirmPath, setConfirmPath] = useState<string | null>(null);
	const [diffResult, setDiffResult] = useState<RollbackDiffResult | null>(null);
	const [busyPath, setBusyPath] = useState<string | null>(null);
	const [feedback, setFeedback] = useState<{ kind: "info" | "error"; text: string } | null>(null);

	const refreshSummary = useCallback(async () => {
		if (!rollback) return;
		try {
			const next = await rollback.summary({}, BACKGROUND_CONTEXT);
			setSummary(next);
		} catch {
			// Ignore transient disconnects while worker reconnects.
		}
	}, [rollback]);

	useEffect(() => {
		void refreshSummary();
	}, [refreshSummary, version]);

	const handleInspect = async (path: string) => {
		if (!rollback) return;
		if (expandedPath === path && confirmPath !== path) {
			setExpandedPath(null);
			setDiffResult(null);
			return;
		}
		setBusyPath(path);
		setFeedback(null);
		setConfirmPath(null);
		try {
			const res = await rollback.inspect({ path }, BACKGROUND_CONTEXT);
			setExpandedPath(path);
			setDiffResult(res);
			await refreshSummary();
		} catch (error: unknown) {
			setFeedback({
				kind: "error",
				text: error instanceof Error ? error.message : "读取差异失败",
			});
		} finally {
			setBusyPath(null);
		}
	};

	const handleRequestUndo = async (path: string) => {
		if (!rollback) return;
		setBusyPath(path);
		setFeedback(null);
		try {
			const res = await rollback.inspect({ path }, BACKGROUND_CONTEXT);
			setExpandedPath(path);
			setDiffResult(res);
			await refreshSummary();
			if (!res.ok || !res.canUndo) {
				setConfirmPath(null);
				setFeedback({
					kind: "error",
					text: res.reason ?? "文件已发生变化，无法安全撤销",
				});
				return;
			}
			setConfirmPath(path);
		} catch (error: unknown) {
			setFeedback({
				kind: "error",
				text: error instanceof Error ? error.message : "校验撤销条件失败",
			});
		} finally {
			setBusyPath(null);
		}
	};

	const handleConfirmUndo = async (path: string) => {
		if (!rollback) return;
		setBusyPath(path);
		setFeedback(null);
		try {
			const res = await rollback.undo({ path }, BACKGROUND_CONTEXT);
			setConfirmPath(null);
			if (res.ok) {
				setFeedback({
					kind: "info",
					text: `已撤销 ${res.relativePath}（恢复 ${res.bytesRestored ?? 0} 字节，未修改 Git 暂存区）`,
				});
			} else {
				setFeedback({
					kind: "error",
					text: res.reason ?? "文件已变化，已拒绝撤销",
				});
			}
			await refreshSummary();
			if (expandedPath === path) {
				const latest = await rollback.inspect({ path }, BACKGROUND_CONTEXT);
				setDiffResult(latest);
			}
		} catch (error: unknown) {
			setFeedback({
				kind: "error",
				text: error instanceof Error ? error.message : "执行撤销失败",
			});
		} finally {
			setBusyPath(null);
		}
	};

	if (!session || !owner || !summary || summary.files.length === 0) return null;

	return (
		<div
			className="file-rollback-card"
			style={{
				marginBottom: "8px",
				padding: "10px 12px",
				borderRadius: "10px",
				border: "1px solid var(--border-subtle, rgba(128,128,128,0.28))",
				background: "var(--surface-raised, rgba(128,128,128,0.06))",
				fontSize: "13px",
			}}
		>
			<div
				style={{
					display: "flex",
					alignItems: "center",
					justifyContent: "space-between",
					marginBottom: "6px",
					fontWeight: 600,
				}}
			>
				<span>本轮修改 · {summary.files.length} 个文件</span>
				<button
					type="button"
					onClick={() => void refreshSummary()}
					style={{
						fontSize: "12px",
						padding: "2px 8px",
						borderRadius: "6px",
						border: "1px solid var(--border-subtle, rgba(128,128,128,0.3))",
						background: "transparent",
						cursor: "pointer",
					}}
				>
					刷新状态
				</button>
			</div>

			<div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
				{summary.files.map((file) => {
					const badge = statusText(file);
					const isBusy = busyPath === file.relativePath;
					return (
						<div
							key={file.relativePath}
							style={{
								display: "flex",
								alignItems: "center",
								justifyContent: "space-between",
								gap: "8px",
								flexWrap: "wrap",
							}}
						>
							<div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0 }}>
								<code style={{ fontFamily: "monospace" }}>{file.relativePath}</code>
								{badge && (
									<span
										style={{
											fontSize: "12px",
											opacity: 0.8,
											color: file.status === "conflict" ? "var(--danger, #c93b3b)" : undefined,
										}}
									>
										{badge}
									</span>
								)}
							</div>
							<div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
								<button
									type="button"
									disabled={isBusy}
									onClick={() => void handleInspect(file.relativePath)}
									style={{
										fontSize: "12px",
										padding: "2px 8px",
										borderRadius: "6px",
										border: "1px solid var(--border-subtle, rgba(128,128,128,0.3))",
										background: "transparent",
										cursor: "pointer",
									}}
								>
									{expandedPath === file.relativePath && confirmPath !== file.relativePath
										? "收起差异"
										: "查看差异"}
								</button>
								{file.status === "ready" && (
									<button
										type="button"
										disabled={isBusy}
										onClick={() => void handleRequestUndo(file.relativePath)}
										style={{
											fontSize: "12px",
											padding: "2px 8px",
											borderRadius: "6px",
											border: "1px solid var(--border-strong, rgba(128,128,128,0.45))",
											background: "transparent",
											cursor: "pointer",
											fontWeight: 500,
										}}
									>
										撤销此文件
									</button>
								)}
							</div>
						</div>
					);
				})}
			</div>

			{feedback && (
				<div
					style={{
						marginTop: "8px",
						padding: "6px 8px",
						borderRadius: "6px",
						fontSize: "12px",
						color: feedback.kind === "error" ? "var(--danger, #c93b3b)" : undefined,
						background: "rgba(128,128,128,0.08)",
					}}
				>
					{feedback.text}
				</div>
			)}

			{expandedPath && diffResult && (
				<div
					style={{
						marginTop: "8px",
						padding: "8px",
						borderRadius: "8px",
						border: "1px solid var(--border-subtle, rgba(128,128,128,0.28))",
						background: "var(--surface-sunken, rgba(0,0,0,0.04))",
					}}
				>
					<div style={{ fontSize: "12px", fontWeight: 600, marginBottom: "4px" }}>
						{confirmPath === expandedPath
							? `确认撤销：${expandedPath}（将恢复到本轮前原始字节）`
							: `差异预览：${expandedPath}`}
					</div>
					{diffResult.reason && (
						<div style={{ fontSize: "12px", marginBottom: "6px", opacity: 0.85 }}>
							{diffResult.reason}
						</div>
					)}
					<pre
						style={{
							margin: 0,
							maxHeight: "220px",
							overflow: "auto",
							fontSize: "12px",
							lineHeight: 1.45,
							whiteSpace: "pre-wrap",
							wordBreak: "break-word",
						}}
					>
						{confirmPath === expandedPath
							? (diffResult.undoDiff ?? diffResult.turnDiff ?? "")
							: (diffResult.turnDiff ?? "")}
					</pre>
					{confirmPath === expandedPath && diffResult.canUndo && (
						<div style={{ display: "flex", gap: "8px", marginTop: "8px" }}>
							<button
								type="button"
								disabled={busyPath === expandedPath}
								onClick={() => void handleConfirmUndo(expandedPath)}
								style={{
									fontSize: "12px",
									padding: "4px 10px",
									borderRadius: "6px",
									border: "1px solid var(--border-strong, rgba(128,128,128,0.5))",
									cursor: "pointer",
									fontWeight: 600,
								}}
							>
								确认撤销
							</button>
							<button
								type="button"
								onClick={() => setConfirmPath(null)}
								style={{
									fontSize: "12px",
									padding: "4px 10px",
									borderRadius: "6px",
									border: "1px solid var(--border-subtle, rgba(128,128,128,0.3))",
									background: "transparent",
									cursor: "pointer",
								}}
							>
								取消
							</button>
						</div>
					)}
				</div>
			)}
		</div>
	);
}

export default defineFacet((host) => {
	contribute(host, "p2.web-file-rollback", (self) => {
		self.contribute(Slots, { "composer-file-rollback": FileRollbackBar });
	});
});
