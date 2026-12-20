// Owner actions live below the matching tool activity, including after a page reload.
import { BACKGROUND_CONTEXT, contribute, defineFacet } from "@p2/app/v1";
import {
	ActivityExtras,
	AlertIcon,
	Commands,
	closeLayers,
	knownMain,
	ListIcon,
	openLayer,
	openLayerIn,
	Sheet,
	Slots,
	useObject,
	useOwner,
	useReadable,
	useRoute,
	useSheet,
	useStatus,
} from "@p2/app/v1/web";
import { useState } from "react";
import { Approvals, type Request } from "./contract.ts";
import { SUGGESTION_LIMIT } from "./policy.ts";
import "./style.css";

const historyLayer = { kind: "sheet", name: "command-approval-history" } as const;

function HistoryButton() {
	return (
		<button type="button" className="approval-history-link" onClick={() => openLayer(historyLayer)}>
			Approval history
		</button>
	);
}

function History() {
	const { session } = useRoute();
	const sheet = useSheet(historyLayer.name);
	const owner = useOwner();
	return sheet && owner && session ? <HistorySheet key={session} session={session} /> : null;
}

function HistorySheet({ session }: { session: string }) {
	const ref = useObject(Approvals, { session });
	const items = useReadable(ref?.requests);
	const [query, setQuery] = useState("");
	const needle = query.trim().toLowerCase();
	const matches = items
		?.filter(
			(item) =>
				!needle ||
				[item.shell ?? "bash", item.command, item.cwd, item.status, item.reason, item.suggestion].some((field) =>
					field?.toLowerCase().includes(needle),
				),
		)
		.toReversed();
	return (
		<Sheet title="Approval history" onClose={closeLayers}>
			<div className="approval-history">
				<div className="approval-search">
					<input
						type="search"
						className="approval-note"
						placeholder="Search commands, paths, decisions or suggestions"
						aria-label="Search approval history"
						value={query}
						onChange={(event) => setQuery(event.target.value)}
					/>
					{items && (
						<span aria-live="polite">
							{matches?.length} / {items.length}
						</span>
					)}
				</div>
				{!items?.length && <p className="empty-note">{items ? "No approvals in this session." : "Loading…"}</p>}
				{!!items?.length && !matches?.length && <p className="empty-note">No matching approvals.</p>}
				{matches?.map((item) => (
					<article key={item.id}>
						<strong>{item.status}</strong> · {item.shell === "powershell" ? "PowerShell" : "Bash"} ·{" "}
						<time>{new Date(item.requestedAt).toLocaleString()}</time>
						<code>{item.command}</code>
						<div>{item.cwd}</div>
						{item.suggestion && <p>Suggestion · {item.suggestion}</p>}
					</article>
				))}
			</div>
		</Sheet>
	);
}

function ApprovalCard({
	item,
	decide,
	live,
}: {
	item: Request;
	decide: (allow: boolean, suggestion?: string) => Promise<unknown>;
	live: boolean;
}) {
	const [sending, setSending] = useState(false);
	const [error, setError] = useState("");
	const [suggestion, setSuggestion] = useState("");
	if (item.status !== "Pending")
		return (
			<details className="approval-summary">
				<summary>
					{item.status} · <code>{item.command}</code>
				</summary>
				<div>{item.cwd}</div>
				{item.suggestion && <div>Suggestion · {item.suggestion}</div>}
				<HistoryButton />
			</details>
		);
	async function submit(allow: boolean) {
		if (sending || !live) return;
		setSending(true);
		try {
			await decide(allow, allow ? undefined : suggestion.trim());
		} catch {
			setError("Could not confirm this request. Check the session.");
			setSending(false);
		}
	}
	return (
		<section className="command-approval" aria-label="Approval required">
			<strong>
				<AlertIcon />
				Approval required · {item.shell === "powershell" ? "PowerShell" : "Bash"}
			</strong>
			<p>{item.reason}</p>
			<pre>
				<code>{item.command}</code>
			</pre>
			<div className="approval-directory">
				Working directory <code>{item.cwd}</code>
			</div>
			<input
				className="approval-note"
				aria-label="Suggestion on denial"
				placeholder="Suggest an alternative if denying (optional)"
				value={suggestion}
				maxLength={SUGGESTION_LIMIT}
				disabled={!live || sending}
				onChange={(event) => setSuggestion(event.target.value)}
			/>
			{error && <p role="alert">{error}</p>}
			<div className="approval-actions">
				<HistoryButton />
				<button type="button" className="button" disabled={!live || sending} onClick={() => void submit(false)}>
					Deny
				</button>
				<button
					type="button"
					className="button primary"
					disabled={!live || sending || !!suggestion.trim()}
					onClick={() => void submit(true)}
				>
					Allow once
				</button>
			</div>
		</section>
	);
}
function ApprovalRows({ callIds }: { callIds: readonly string[] }) {
	const { session, conversation } = useRoute();
	const owner = useOwner();
	const ref = useObject(Approvals, owner && session ? { session } : undefined);
	const live = useStatus(ref) === "live";
	const items = useReadable(ref?.requests);
	if (!ref || !owner) return null;
	return items
		?.filter((item) => item.conversation === (conversation ?? 1) && callIds.includes(item.callId))
		.map((item) => (
			<ApprovalCard
				key={item.id}
				item={item}
				live={live}
				decide={(allow, suggestion) =>
					ref.decide({ id: item.id, allow, ...(suggestion ? { suggestion } : {}) }, BACKGROUND_CONTEXT)
				}
			/>
		));
}
export default defineFacet((host) =>
	contribute(host, "p2.web-command-approval", (self) => {
		self.contribute(Slots, { "overlay:command-approval": History });
		self.contribute(Commands, {
			"command-approval.history": {
				title: "Show approval history…",
				group: "Session",
				order: 10,
				owner: true,
				target: ["session"],
				icon: ListIcon,
				keywords: ["bash", "powershell", "decisions", "denied", "approved"],
				action: {
					kind: "run",
					run: ({ target, route }) => {
						const session = target?.type === "session" ? target.id : route.session;
						if (session)
							openLayerIn(
								session,
								session === route.session ? route.conversation : knownMain(session),
								historyLayer,
							);
					},
				},
			},
		});
		self.contribute(ActivityExtras, { "command-approval": ApprovalRows });
	}),
);
