// Project templates live in the session worker. The owner's favorites stay in this browser.
import { BACKGROUND_CONTEXT, contribute, defineFacet, liveIn } from "@p2/app/v1";
import {
	Commands,
	closeLayers,
	errorText,
	getNavigation,
	openLayer,
	Sheet,
	Slots,
	useComposerState,
	useObject,
	useOwner,
	useRoute,
	useSheet,
} from "@p2/app/v1/web";
import { useEffect, useState } from "react";
import { substituteArgs } from "../prompt/substitute-args.ts";
import { PROMPT_LIBRARY_COMMANDS } from "./commands.tsx";
import { Library, type Template } from "./contract.ts";
import "./style.css";

const sheet = "prompt-library";
function back() {
	void getNavigation().close((route) => ({ ...route, layers: route.layers.slice(0, -1) }));
}
function PromptLibraryChip() {
	const { session } = useRoute();
	const owner = useOwner();
	const layer = useSheet(sheet);
	if (!owner || !session) return null;
	return (
		<>
			<button
				type="button"
				className="chip prompt-library-chip"
				title="提示词模板"
				onClick={() => openLayer({ kind: "sheet", name: sheet })}
			>
				模板
			</button>
			{layer && (
				<TemplateLibrarySheet key={session} session={session} page={layer.locator ?? ""} onClose={closeLayers} />
			)}
		</>
	);
}

function TemplateLibrarySheet({ session, page, onClose }: { session: string; page: string; onClose: () => void }) {
	const library = liveIn(useObject(Library, { session }), "owner");
	const [search, setSearch] = useState("");
	const [favOnly, setFavOnly] = useState(false);
	const [error, setError] = useState("");
	const [reload, setReload] = useState(0);
	const [data, setData] = useState<{ cwd: string; templates: Template[] }>();
	useEffect(() => {
		if (!library) return;
		// A completed write or explicit retry requests a fresh directory listing.
		void reload;
		let active = true;
		library.list({}, BACKGROUND_CONTEXT).then(
			(value) => {
				if (active) setData(value);
			},
			(reason) => {
				if (active) setError(errorText(reason));
			},
		);
		return () => {
			active = false;
		};
	}, [library, reload]);
	const retry = () => {
		setError("");
		setReload((n) => n + 1);
	};
	const favoriteKey = (name: string) => JSON.stringify(["p2.prompt-library", data?.cwd, name]);
	const templates = (data?.templates ?? [])
		.map((t) => ({ ...t, favorite: localStorage.getItem(favoriteKey(t.name)) === "1" }))
		.filter(
			(t) =>
				(!favOnly || t.favorite) &&
				[t.name, t.body, t.description].some((value) => value.toLowerCase().includes(search.toLowerCase())),
		);
	const handleToggleFavorite = (name: string, current: boolean) => {
		try {
			localStorage.setItem(favoriteKey(name), current ? "0" : "1");
			retry();
		} catch (reason) {
			setError(errorText(reason));
		}
	};
	const handleDelete = async (t: Template) => {
		if (!data || !library || !confirm(`确定要删除模板「${t.name}」吗？`)) return;
		try {
			await library.remove({ cwd: data.cwd, name: t.name, revision: t.revision }, BACKGROUND_CONTEXT);
			retry();
		} catch (reason) {
			setError(errorText(reason));
		}
	};
	const show = (locator: string) => openLayer({ kind: "sheet", name: sheet, locator });
	const selected = data?.templates.find((t) => page === `use/${t.name}`);
	const editing = data?.templates.find((t) => page === `edit/${t.name}`);
	if (selected) return <ParamSheet template={selected} onBack={back} onClose={onClose} />;
	if (data && (editing || page === "new"))
		return (
			<EditSheet
				template={editing ?? null}
				onBack={back}
				onClose={onClose}
				onSaved={async (name, body, description) => {
					if (!library) throw new Error("连接已断开，请重试");
					await library.save(
						{ cwd: data.cwd, name, body, description, ...(editing ? { revision: editing.revision } : {}) },
						BACKGROUND_CONTEXT,
					);
					retry();
					back();
				}}
			/>
		);
	const loading = !data && !error;
	// ── Main list ──
	return (
		<Sheet title="提示词模板" onClose={onClose}>
			<div className="prompt-library">
				{/* Search & filters */}
				<div className="prompt-library-toolbar">
					<input
						className="input prompt-library-search"
						type="text"
						placeholder="搜索模板……"
						value={search}
						onChange={(e) => setSearch(e.target.value)}
					/>
					<label className="prompt-library-fav-toggle">
						<input type="checkbox" checked={favOnly} onChange={(e) => setFavOnly(e.target.checked)} />
						<span>☆ 仅看收藏</span>
					</label>
					<button type="button" className="button" disabled={!data || !library} onClick={() => show("new")}>
						＋ 新建
					</button>
				</div>

				{error && (
					<div role="alert" className="notice error">
						{error}
						<button type="button" className="text-action" onClick={retry}>
							重试
						</button>
					</div>
				)}
				<div className="prompt-library-list">
					{loading && <p className="muted small">加载中…</p>}
					{!loading && !error && templates.length === 0 && <p className="muted small">暂无模板</p>}
					{templates.map((t) => (
						<div key={t.name} className="prompt-library-card">
							<div className="prompt-library-card-header">
								<div className="prompt-library-card-info">
									<span className="prompt-library-card-name">{t.name}</span>
									<span className="prompt-library-card-cmd">/{t.name}</span>
								</div>
								<div className="prompt-library-card-actions">
									<button
										type="button"
										className={`star-btn ${t.favorite ? "active" : ""}`}
										onClick={() => handleToggleFavorite(t.name, t.favorite)}
										title={t.favorite ? "取消收藏" : "收藏"}
									>
										{t.favorite ? "★" : "☆"}
									</button>
									<button type="button" className="button button-small" onClick={() => show(`use/${t.name}`)}>
										使用
									</button>
									<button type="button" className="text-action" onClick={() => show(`edit/${t.name}`)}>
										编辑
									</button>
									<button type="button" className="text-action danger" onClick={() => handleDelete(t)}>
										删除
									</button>
								</div>
							</div>
							{t.description && <p className="muted small">{t.description}</p>}
							<pre className="prompt-library-preview">
								{t.body.slice(0, 120)}
								{t.body.length > 120 ? "…" : ""}
							</pre>
						</div>
					))}
				</div>
			</div>
		</Sheet>
	);
}

/** Parameter filling sheet: shows param inputs, preview, and insert button. */
function ParamSheet({ template, onBack, onClose }: { template: Template; onBack: () => void; onClose: () => void }) {
	const indexes = [
		...new Set(Array.from(template.body.matchAll(/\$([1-9]\d*)/g), (m) => Number(m[1])).filter((n) => n <= 100)),
	].sort((a, b) => a - b);
	const [args, setArgs] = useState<string[]>([]);
	const { setDraft, focus } = useComposerState();
	const canInsert = indexes.every((i) => args[i - 1]?.trim());
	const preview = substituteArgs(template.body, args);
	return (
		<Sheet title={`填写参数 - ${template.name}`} onClose={onClose} onBack={onBack}>
			<div className="prompt-library-params">
				{indexes.map((index) => (
					<label key={index} className="field">
						参数 {index}
						<input
							className="input"
							placeholder={`请输入参数${index}`}
							required
							value={args[index - 1] ?? ""}
							onChange={(e) => {
								const next = args.slice();
								next[index - 1] = e.target.value;
								setArgs(next);
							}}
						/>
						{!args[index - 1]?.trim() && <span className="muted small">请填写参数 {index}</span>}
					</label>
				))}
				<div className="prompt-library-preview-box">
					<h4>预览</h4>
					<pre>{preview}</pre>
				</div>
				<div className="prompt-library-actions">
					<button type="button" className="text-action" onClick={onClose}>
						取消
					</button>
					<button
						type="button"
						className="button primary"
						disabled={!canInsert}
						onClick={() => {
							setDraft(preview);
							onClose();
							focus();
						}}
					>
						插入输入框
					</button>
				</div>
			</div>
		</Sheet>
	);
}

/** Create/edit sheet */
function EditSheet({
	template,
	onBack,
	onClose,
	onSaved,
}: {
	template: Template | null;
	onBack: () => void;
	onClose: () => void;
	onSaved: (name: string, body: string, description: string) => Promise<void>;
}) {
	const [name, setName] = useState(template?.name ?? "");
	const [body, setBody] = useState(template?.body ?? "");
	const [description, setDescription] = useState(template?.description ?? "");
	const [error, setError] = useState("");
	const [saving, setSaving] = useState(false);

	const handleSave = async () => {
		if (!name.trim() || !body.trim()) return;
		setSaving(true);
		try {
			await onSaved(name.trim(), body.trim(), description.trim());
		} catch (reason) {
			setError(errorText(reason));
		} finally {
			setSaving(false);
		}
	};

	return (
		<Sheet title={template ? "编辑模板" : "新建模板"} onClose={onClose} onBack={onBack}>
			<div className="prompt-library-edit">
				{error && (
					<p role="alert" className="notice error">
						{error}
					</p>
				)}
				<label className="field">
					<span className="label">模板名称</span>
					<input
						className="input"
						type="text"
						placeholder="如：review"
						value={name}
						disabled={!!template}
						onChange={(e) => setName(e.target.value)}
					/>
					<p className="muted small">只允许字母、数字、下划线、连字符、中文</p>
				</label>

				<label className="field">
					<span className="label">模板正文（支持 $1 $2 位置参数）</span>
					<textarea
						className="input prompt-library-textarea"
						placeholder="请审查 $1，重点检查 $2。"
						value={body}
						onChange={(e) => setBody(e.target.value)}
					/>
					<p className="muted small">使用 $1、$2 等作为参数占位符</p>
				</label>

				<label className="field">
					<span className="label">描述（可选）</span>
					<input
						className="input"
						type="text"
						placeholder="简要说明模板用途"
						value={description}
						onChange={(e) => setDescription(e.target.value)}
					/>
				</label>

				<div className="prompt-library-actions">
					<button type="button" className="button" onClick={onClose}>
						取消
					</button>
					<button
						type="button"
						className="button button-primary"
						disabled={saving || !name.trim() || !body.trim()}
						onClick={handleSave}
					>
						{saving ? "保存中…" : "保存"}
					</button>
				</div>
			</div>
		</Sheet>
	);
}

// ── Plugin registration ──

export default defineFacet((host) => {
	contribute(host, "p2.web-prompt-library", (self) => {
		self.contribute(Slots, { "composer:prompt-library": PromptLibraryChip });
		self.contribute(Commands, PROMPT_LIBRARY_COMMANDS);
	});
});
