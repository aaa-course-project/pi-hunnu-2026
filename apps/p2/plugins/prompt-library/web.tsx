// Prompt library plugin: a chip beside the composer that opens a sheet for managing prompt templates.
// Users can browse, search, favorite, create, edit, delete templates, fill parameters, preview, and insert into the composer.

import { contribute, defineFacet } from "@p2/app/v1";
import { Commands, Sheet, Slots, useComposerState } from "@p2/app/v1/web";
import { useCallback, useEffect, useMemo, useState } from "react";
import { PROMPT_LIBRARY_COMMANDS } from "./commands.tsx";
import "./style.css";

// ── Types ──

type TemplateParam = { index: number; hint: string };

type Template = {
	name: string;
	description: string;
	body: string;
	params: TemplateParam[];
	favorite: boolean;
};

// ── API helpers (call the local Express server) ──

const API_BASE = "http://localhost:3800";

async function fetchTemplates(query?: string): Promise<Template[]> {
	const url = query ? `${API_BASE}/api/templates?q=${encodeURIComponent(query)}` : `${API_BASE}/api/templates`;
	const resp = await fetch(url);
	const data = await resp.json();
	return data.success ? data.templates : [];
}

async function fetchTemplate(name: string): Promise<Template | null> {
	const resp = await fetch(`${API_BASE}/api/templates/${encodeURIComponent(name)}`);
	const data = await resp.json();
	return data.success ? data.template : null;
}

async function saveTemplateApi(name: string, body: string, description: string, overwrite: boolean): Promise<{ ok: boolean; error?: string }> {
	const resp = await fetch(`${API_BASE}/api/templates`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ name, body, description, overwrite }),
	});
	const data = await resp.json();
	return { ok: data.success, error: data.error };
}

async function deleteTemplateApi(name: string): Promise<{ ok: boolean; error?: string }> {
	const resp = await fetch(`${API_BASE}/api/templates/${encodeURIComponent(name)}`, { method: "DELETE" });
	const data = await resp.json();
	return { ok: data.success, error: data.error };
}

async function toggleFavoriteApi(name: string, favorite: boolean): Promise<void> {
	await fetch(`${API_BASE}/api/templates/${encodeURIComponent(name)}/favorite`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ favorite }),
	});
}

async function expandTemplateApi(name: string, args: string[]): Promise<string | null> {
	const resp = await fetch(`${API_BASE}/api/templates/${encodeURIComponent(name)}/expand`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ args }),
	});
	const data = await resp.json();
	return data.success ? data.expanded : null;
}

// ── Components ──

/** The chip beside the composer: opens the template library sheet. */
function PromptLibraryChip() {
	const [open, setOpen] = useState(false);
	return (
		<>
			<button type="button" className="chip prompt-library-chip" title="提示词模板" onClick={() => setOpen(true)}>
				模板
			</button>
			{open && <TemplateLibrarySheet onClose={() => setOpen(false)} />}
		</>
	);
}

/** The main sheet: template list with search, favorites filter, and CRUD actions. */
function TemplateLibrarySheet({ onClose }: { onClose: () => void }) {
	const [templates, setTemplates] = useState<Template[]>([]);
	const [search, setSearch] = useState("");
	const [favOnly, setFavOnly] = useState(false);
	const [loading, setLoading] = useState(true);
	const [selectedTemplate, setSelectedTemplate] = useState<Template | null>(null);
	const [editing, setEditing] = useState<Template | null>(null);
	const [creating, setCreating] = useState(false);

	const loadTemplates = useCallback(async () => {
		setLoading(true);
		try {
			const list = await fetchTemplates(search || undefined);
			setTemplates(favOnly ? list.filter((t) => t.favorite) : list);
		} catch {
			// Server not running yet
		} finally {
			setLoading(false);
		}
	}, [search, favOnly]);

	useEffect(() => { loadTemplates(); }, [loadTemplates]);

	const handleToggleFavorite = async (name: string, currentFav: boolean) => {
		await toggleFavoriteApi(name, !currentFav);
		loadTemplates();
	};

	const handleDelete = async (name: string) => {
		if (!confirm(`确定要删除模板「${name}」吗？`)) return;
		await deleteTemplateApi(name);
		loadTemplates();
	};

	// ── Sub-sheets ──
	if (selectedTemplate) {
		return (
			<ParamSheet
				template={selectedTemplate}
				onBack={() => setSelectedTemplate(null)}
				onClose={onClose}
			/>
		);
	}

	if (editing || creating) {
		return (
			<EditSheet
				template={editing}
				onBack={() => { setEditing(null); setCreating(false); }}
				onClose={onClose}
				onSaved={() => { setEditing(null); setCreating(false); loadTemplates(); }}
			/>
		);
	}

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
					<button type="button" className="button" onClick={() => setCreating(true)}>＋ 新建</button>
				</div>

				{/* Template list */}
				<div className="prompt-library-list">
					{loading && <p className="muted small">加载中…</p>}
					{!loading && templates.length === 0 && <p className="muted small">暂无模板</p>}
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
									<button type="button" className="button button-small" onClick={() => setSelectedTemplate(t)}>
										使用
									</button>
									<button type="button" className="text-action" onClick={() => setEditing(t)}>编辑</button>
									<button type="button" className="text-action danger" onClick={() => handleDelete(t.name)}>删除</button>
								</div>
							</div>
							{t.description && <p className="muted small">{t.description}</p>}
							<pre className="prompt-library-preview">{t.body.slice(0, 120)}{t.body.length > 120 ? "…" : ""}</pre>
							{t.params.length > 0 && (
								<div className="prompt-library-tags">
									{t.params.map((p) => (
										<span key={p.index} className="tag">${p.index} {p.hint}</span>
									))}
								</div>
							)}
						</div>
					))}
				</div>
			</div>
		</Sheet>
	);
}

/** Parameter filling sheet: shows param inputs, preview, and insert button. */
function ParamSheet({
	template,
	onBack,
	onClose,
}: {
	template: Template;
	onBack: () => void;
	onClose: () => void;
}) {
	const [args, setArgs] = useState<string[]>(template.params.map(() => ""));
	const [preview, setPreview] = useState("");
	const [inserted, setInserted] = useState(false);
	const { setDraft, focus } = useComposerState();

	const updatePreview = useCallback((newArgs: string[]) => {
		let result = template.body;
		template.params.forEach((p, i) => {
			const val = newArgs[i] || `[${p.hint}]`;
			const regex = new RegExp(`\\$${p.index}[a-zA-Z_\\u4e00-\\u9fa5]*`, "g");
			result = result.replace(regex, val);
		});
		setPreview(result);
	}, [template]);

	useEffect(() => { updatePreview(args); }, [args, updatePreview]);

	const handleInsert = async () => {
		const emptyParams = template.params.filter((_, i) => !args[i]);
		if (emptyParams.length > 0) return;

		const expanded = await expandTemplateApi(template.name, args);
		if (expanded) {
			setDraft(expanded);
			setInserted(true);
			focus();
		}
	};

	const canInsert = template.params.every((_, i) => args[i]);

	return (
		<Sheet title={`填写参数 - ${template.name}`} onClose={onClose} onBack={onBack}>
			<div className="prompt-library-params">
				{template.params.map((p, i) => (
					<div key={p.index} className="prompt-library-param-row">
						<label className="prompt-library-param-label">${p.index} {p.hint}</label>
						<input
							className="input"
							type="text"
							placeholder={`请输入${p.hint}`}
							value={args[i]}
							onChange={(e) => {
								const next = [...args];
								next[i] = e.target.value;
								setArgs(next);
							}}
						/>
					</div>
				))}

				{preview && (
					<div className="prompt-library-preview-box">
						<h4>预览</h4>
						<pre>{preview}</pre>
					</div>
				)}

				{inserted && (
					<div className="prompt-library-inserted-box">
						<h4>已插入输入框</h4>
						<pre>{preview}</pre>
					</div>
				)}

				<div className="prompt-library-actions">
					<button type="button" className="button" onClick={onClose}>取消</button>
					<button type="button" className="button" onClick={() => updatePreview(args)}>刷新预览</button>
					<button type="button" className="button button-primary" disabled={!canInsert} onClick={handleInsert}>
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
	onSaved: () => void;
}) {
	const [name, setName] = useState(template?.name ?? "");
	const [body, setBody] = useState(template?.body ?? "");
	const [description, setDescription] = useState(template?.description ?? "");
	const [saving, setSaving] = useState(false);

	const handleSave = async () => {
		if (!name.trim() || !body.trim()) return;
		setSaving(true);
		const result = await saveTemplateApi(name.trim(), body.trim(), description.trim(), !!template);
		setSaving(false);
		if (result.ok) {
			onSaved();
		} else if (result.error) {
			alert(result.error);
		}
	};

	return (
		<Sheet title={template ? "编辑模板" : "新建模板"} onClose={onClose} onBack={onBack}>
			<div className="prompt-library-edit">
				<div className="field">
					<label className="label">模板名称</label>
					<input
						className="input"
						type="text"
						placeholder="如：review"
						value={name}
						disabled={!!template}
						onChange={(e) => setName(e.target.value)}
					/>
					<p className="muted small">只允许字母、数字、下划线、连字符、中文</p>
				</div>

				<div className="field">
					<label className="label">模板正文（支持 $1 $2 位置参数）</label>
					<textarea
						className="input prompt-library-textarea"
						placeholder="请审查 $1，重点检查 $2。"
						value={body}
						onChange={(e) => setBody(e.target.value)}
					/>
					<p className="muted small">使用 $1、$2 等作为参数占位符</p>
				</div>

				<div className="field">
					<label className="label">描述（可选）</label>
					<input
						className="input"
						type="text"
						placeholder="简要说明模板用途"
						value={description}
						onChange={(e) => setDescription(e.target.value)}
					/>
				</div>

				<div className="prompt-library-actions">
					<button type="button" className="button" onClick={onClose}>取消</button>
					<button type="button" className="button button-primary" disabled={saving || !name.trim() || !body.trim()} onClick={handleSave}>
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