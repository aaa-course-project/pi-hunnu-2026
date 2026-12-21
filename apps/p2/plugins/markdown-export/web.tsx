// Markdown export in the P2 web UI:
//  - the session menu (⋯ → session sheet) gets an "导出 Markdown" row (`session-rows:markdown-export`)
//  - the sheet (opened at the top of the layer stack) reads the whole transcript via Chat.entries,
//    shows a live preview for the chosen options, and downloads the same text as a Markdown file.

import { BACKGROUND_CONTEXT, contribute, defineFacet } from "@p2/app/v1";
import {
	ChevronIcon,
	closeLayers,
	errorText,
	formatMarkdownExport,
	isMarkdownExportPath,
	type MarkdownExportBlock,
	openLayer,
	Sheet,
	Slots,
	useObject,
	useRoute,
	useSheet,
} from "@p2/app/v1/web";
import { useEffect, useMemo, useState } from "react";
import { Chat } from "../chat/contract.ts";
import { collectMarkdownEntries, normalizeMarkdownEntries } from "./entries.ts";

const SHEET = "markdown-export";

function ExportRow() {
	const route = useRoute();
	if (route.session === undefined) return null;
	return (
		<button type="button" className="row-button" onClick={() => openLayer({ kind: "sheet", name: SHEET })}>
			<span>导出 Markdown</span>
			<ChevronIcon />
		</button>
	);
}

/** A chosen file name with a Markdown suffix (`report` → `report.md`). */
function exportFileName(raw: string): string {
	const name = raw.trim() || "会话导出";
	return isMarkdownExportPath(name) ? name : `${name}.md`;
}

function downloadText(fileName: string, text: string): void {
	const blob = new Blob([text], { type: "text/markdown;charset=utf-8" });
	const url = URL.createObjectURL(blob);
	const anchor = document.createElement("a");
	anchor.href = url;
	anchor.download = fileName;
	anchor.click();
	setTimeout(() => URL.revokeObjectURL(url), 0);
}

function ExportSheet({ session, conversation }: { session: string; conversation: number }) {
	const chat = useObject(Chat, { session, conversation });
	const [blocks, setBlocks] = useState<readonly MarkdownExportBlock[] | undefined>();
	const [failure, setFailure] = useState<string | undefined>();
	const [fileName, setFileName] = useState("会话导出.md");
	const [toolCalls, setToolCalls] = useState(true);
	const [toolOutput, setToolOutput] = useState(false);
	const [timestamps, setTimestamps] = useState(false);

	useEffect(() => {
		let alive = true;
		setBlocks(undefined);
		setFailure(undefined);
		if (chat === undefined) return;
		void (async () => {
			try {
				const entries = await collectMarkdownEntries((query) => chat.entries(query, BACKGROUND_CONTEXT));
				if (alive) setBlocks(normalizeMarkdownEntries(entries));
			} catch (reason: unknown) {
				if (alive) setFailure(errorText(reason));
			}
		})();
		return () => {
			alive = false;
		};
	}, [chat]);

	const markdown = useMemo(
		() => (blocks === undefined ? "" : formatMarkdownExport(blocks, { toolCalls, toolOutput, timestamps })),
		[blocks, toolCalls, toolOutput, timestamps],
	);
	const loading = blocks === undefined && failure === undefined;
	const empty = blocks !== undefined && markdown === "";
	const targetName = exportFileName(fileName);
	const disabled = loading || empty || failure !== undefined;

	return (
		<Sheet title="导出会话" onClose={closeLayers}>
			<div className="list">
				<label className="inline-form">
					<span>文件名</span>
					<input
						className="input"
						aria-label="文件名"
						value={fileName}
						onChange={(event) => setFileName(event.target.value)}
					/>
				</label>
				<label>
					<input type="checkbox" checked={toolCalls} onChange={(event) => setToolCalls(event.target.checked)} />{" "}
					工具调用
				</label>
				<label>
					<input type="checkbox" checked={toolOutput} onChange={(event) => setToolOutput(event.target.checked)} />{" "}
					命令输出
				</label>
				<label>
					<input type="checkbox" checked={timestamps} onChange={(event) => setTimestamps(event.target.checked)} />{" "}
					时间
				</label>
			</div>
			{(toolCalls || toolOutput) && <p className="muted small">导出工具内容前请检查是否包含敏感信息。</p>}
			{loading && <p className="muted small">正在读取会话…</p>}
			{failure !== undefined && (
				<p className="notice error" role="alert">
					{failure}
				</p>
			)}
			{empty && <p className="notice">当前会话没有可导出的内容。</p>}
			{!loading && !empty && failure === undefined && (
				<>
					<p className="muted small">预览</p>
					<pre style={{ maxHeight: 260, overflow: "auto", whiteSpace: "pre-wrap", margin: "8px 0" }}>
						{markdown}
					</pre>
				</>
			)}
			<div className="inline-form">
				<button type="button" className="text-action" onClick={closeLayers}>
					取消
				</button>
				<button
					type="button"
					className="button"
					disabled={disabled}
					onClick={() => downloadText(targetName, markdown)}
				>
					下载 Markdown
				</button>
			</div>
		</Sheet>
	);
}

/** Mounted in the top bar's actions slot; renders the sheet only while it is the top layer. */
function MarkdownExportSheet() {
	const route = useRoute();
	const open = useSheet(SHEET) !== undefined;
	if (!open || route.session === undefined) return null;
	return <ExportSheet session={route.session} conversation={route.conversation} />;
}

export default defineFacet((host) => {
	contribute(host, "p2.markdown-export-web", (self) => {
		self.contribute(Slots, {
			"session-rows:markdown-export": ExportRow,
			"session-actions": MarkdownExportSheet,
		});
	});
});
