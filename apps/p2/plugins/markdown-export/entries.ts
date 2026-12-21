// Durable transcript entries → normalized Markdown export blocks (apps/p2/plugins/markdown-export).

// Pure helpers: the web facet's sheet pages Chat.entries with `collectMarkdownEntries` and feeds the
// result of `normalizeMarkdownEntries` to the shared formatter.

import type { EntryRecord } from "@earendil-works/pi-durable";
import type { MarkdownExportBlock } from "@p2/app/v1/web";

/** The `Chat.entries` query subset the export uses to walk older pages. */
export interface MarkdownEntriesQuery {
	readonly limit: number;
	readonly order: "descending";
	readonly maxEntryId?: number;
}

export interface MarkdownEntriesPage {
	readonly items: readonly EntryRecord[];
	readonly more: boolean;
}

export type FetchMarkdownEntries = (query: MarkdownEntriesQuery) => Promise<MarkdownEntriesPage>;

/** The largest page `Chat.entries` accepts. */
export const MARKDOWN_ENTRIES_PAGE = 200;

/**
 * Read the whole transcript at export start, newest page first.
 *
 * Paging down with `maxEntryId` fixes the end at the newest entry seen on the first page: entries that
 * arrive while later pages load are not included. Entries are deduplicated by ID and returned in
 * session order (ascending ID).
 */
export async function collectMarkdownEntries(
	fetchPage: FetchMarkdownEntries,
	pageSize: number = MARKDOWN_ENTRIES_PAGE,
): Promise<EntryRecord[]> {
	const byId = new Map<number, EntryRecord>();
	let maxEntryId: number | undefined;
	for (;;) {
		const page = await fetchPage({
			limit: pageSize,
			order: "descending",
			...(maxEntryId === undefined ? {} : { maxEntryId }),
		});
		for (const entry of page.items) byId.set(entry.id, entry);
		if (!page.more) break;
		const oldest = page.items[page.items.length - 1];
		if (oldest === undefined) break;
		const next = Number(oldest.id) - 1;
		if (maxEntryId !== undefined && next >= maxEntryId) {
			throw new Error("Markdown export could not page further: entries repeated");
		}
		maxEntryId = next;
	}
	return [...byId.values()].sort((a, b) => Number(a.id) - Number(b.id));
}

interface ContentPart {
	readonly type: string;
	readonly text?: string;
	readonly mimeType?: string;
	readonly name?: string;
	readonly arguments?: unknown;
}

interface MessageLike {
	readonly role?: string;
	readonly content?: unknown;
	readonly timestamp?: number;
	readonly toolName?: string;
	readonly isError?: boolean;
}

function contentText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const part of content as readonly ContentPart[]) {
		if (part.type === "text") {
			parts.push(part.text ?? "");
		} else if (part.type === "image") {
			parts.push(`[图片${part.mimeType ? `: ${part.mimeType}` : ""}]`);
		}
	}
	return parts.join("\n\n").trimEnd();
}

/** A person's message text lives in the entry data (`p2.input`), not in the model message (which carries a sender block). */
function personText(data: unknown): string | undefined {
	if (data === null || typeof data !== "object" || Array.isArray(data)) return undefined;
	const text = (data as { text?: unknown }).text;
	return typeof text === "string" ? text : undefined;
}

/** Map the fetched durable entries (messages in `model`) to normalized export blocks, in session order. */
export function normalizeMarkdownEntries(entries: readonly EntryRecord[]): MarkdownExportBlock[] {
	const blocks: MarkdownExportBlock[] = [];
	for (const entry of entries) {
		const messages = (entry.model ?? []) as readonly MessageLike[];
		const person = personText(entry.data);
		let usedPerson = false;
		for (const message of messages) {
			const timestamp = message.timestamp;
			if (message.role === "user") {
				const text = person !== undefined && !usedPerson ? person : contentText(message.content);
				usedPerson = true;
				if (text.trim()) {
					blocks.push({ kind: "user", text, ...(timestamp === undefined ? {} : { timestamp }) });
				}
			} else if (message.role === "assistant") {
				const parts = Array.isArray(message.content) ? (message.content as readonly ContentPart[]) : [];
				for (const part of parts) {
					if (part.type === "text") {
						const text = part.text ?? "";
						if (text.trim()) {
							blocks.push({ kind: "assistant", text, ...(timestamp === undefined ? {} : { timestamp }) });
						}
					} else if (part.type === "toolCall") {
						blocks.push({
							kind: "toolCall",
							name: part.name ?? "tool",
							arguments: part.arguments,
							...(timestamp === undefined ? {} : { timestamp }),
						});
					}
					// Thinking parts are not part of the exported transcript.
				}
			} else if (message.role === "toolResult") {
				blocks.push({
					kind: "toolResult",
					name: message.toolName ?? "tool",
					text: contentText(message.content),
					isError: message.isError === true,
					...(timestamp === undefined ? {} : { timestamp }),
				});
			}
		}
		// A display-only person message (no model message) is still a visible user record.
		if (messages.length === 0 && person !== undefined && person.trim()) {
			blocks.push({ kind: "user", text: person });
		}
	}
	return blocks;
}
