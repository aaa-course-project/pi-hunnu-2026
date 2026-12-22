import { BACKGROUND_CONTEXT, contribute, defineFacet, liveIn } from "@p2/app/v1";
import {
	closeLayers,
	openLayer,
	Sheet,
	Slots,
	useObject,
	useOwner,
	useReadable,
	useRoute,
	useSheet,
} from "@p2/app/v1/web";
import { useCallback, useEffect, useState } from "react";
import { FileRollback } from "./contract.ts";
import type { RollbackDiffResult, RollbackFileView, RollbackSummary } from "./core.ts";

import "./style.css";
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
	const open = useSheet("file-rollback");
	const owner = useOwner();
	const session = route.session;
	const conversation = route.conversation ?? 1;

	const rollbackObj = useObject(FileRollback, session && owner ? { session, conversation } : undefined);
	const rollback = liveIn(rollbackObj, "owner");
	const version = useReadable(rollback?.version);

	const [summary, setSummary] = useState<RollbackSummary | null>(null);
	const [expandedPath, setExpandedPath] = useState<string | null>(null);
	const [confirmPath, setConfirmPath] = useState<string | null>(null);
	const [diffResult, setDiffResult] = useState<RollbackDiffResult | null>(null);
	const [busyPath, setBusyPath] = useState<string | null>(null);
	const [feedback, setFeedback] = useState<{ kind: "info" | "error"; text: string } | null>(null);

	const refreshSummary = useCallback(async () => {
		if (!rollback || version === undefined) return;
		try {
			const next = await rollback.summary({}, BACKGROUND_CONTEXT);
			setSummary(next);
		} catch {
			// Ignore transient disconnects while worker reconnects.
		}
	}, [rollback, version]);

	useEffect(() => {
		void refreshSummary();
	}, [refreshSummary]);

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
		<>
			<button
				className="chip rollback-chip"
				type="button"
				onClick={() => openLayer({ kind: "sheet", name: "file-rollback" })}
			>
				本轮修改 ({summary.files.length})
			</button>
			{open && (
				<Sheet title="文件审查与回滚" onClose={closeLayers}>
					<div className="file-rollback-card">
						<div>
							<span>本轮修改 · {summary.files.length} 个文件</span>
							<button className="text-action" type="button" onClick={() => void refreshSummary()}>
								刷新状态
							</button>
						</div>

						<div>
							{summary.files.map((file) => {
								const badge = statusText(file);
								const isBusy = busyPath === file.relativePath;
								return (
									<div key={file.relativePath}>
										<div>
											<code>{file.relativePath}</code>
											{badge && <span>{badge}</span>}
										</div>
										<div>
											<button
												className="text-action"
												type="button"
												disabled={isBusy}
												onClick={() => void handleInspect(file.relativePath)}
											>
												{expandedPath === file.relativePath && confirmPath !== file.relativePath
													? "收起差异"
													: "查看差异"}
											</button>
											{file.status === "ready" && (
												<button
													className="text-action"
													type="button"
													disabled={isBusy}
													onClick={() => void handleRequestUndo(file.relativePath)}
												>
													撤销此文件
												</button>
											)}
										</div>
									</div>
								);
							})}
						</div>

						{feedback && <div>{feedback.text}</div>}

						{expandedPath && diffResult && (
							<div>
								<div>
									{confirmPath === expandedPath
										? `确认撤销：${expandedPath}（将恢复到本轮前原始字节）`
										: `差异预览：${expandedPath}`}
								</div>
								{diffResult.reason && <div>{diffResult.reason}</div>}
								<pre>
									{confirmPath === expandedPath
										? (diffResult.undoDiff ?? diffResult.turnDiff ?? "")
										: (diffResult.turnDiff ?? "")}
								</pre>
								{confirmPath === expandedPath && diffResult.canUndo && (
									<div>
										<button
											className="text-action"
											type="button"
											disabled={busyPath === expandedPath}
											onClick={() => void handleConfirmUndo(expandedPath)}
										>
											确认撤销
										</button>
										<button className="text-action" type="button" onClick={() => setConfirmPath(null)}>
											取消
										</button>
									</div>
								)}
							</div>
						)}
					</div>
				</Sheet>
			)}
		</>
	);
}

function RollbackEntry() {
	const { session, conversation } = useRoute();
	return session ? <FileRollbackBar key={`${session}:${conversation}`} /> : null;
}
export default defineFacet((host) => {
	contribute(host, "p2.web-file-rollback", (self) => {
		self.contribute(Slots, { "composer:file-rollback": RollbackEntry });
	});
});
