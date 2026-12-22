// The Markdown export's p2 side: paging Chat.entries (dedupe by entry ID, session order) and mapping
// durable entries to the normalized blocks shared with the CLI formatter.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { EntryRecord } from "@earendil-works/pi-durable";
import {
	collectMarkdownEntries,
	type FetchMarkdownEntries,
	type MarkdownEntriesPage,
	type MarkdownEntriesQuery,
	normalizeMarkdownEntries,
} from "../plugins/markdown-export/entries.ts";

function entry(id: number, extra: Record<string, unknown> = {}): EntryRecord {
	return { id, conversationId: 1, kind: "test", ...extra } as unknown as EntryRecord;
}

describe("markdown-export p2 entries", () => {
	it("pages to the start of the transcript, de-duplicates and returns session order", async () => {
		const all = Array.from({ length: 450 }, (_, index) => entry(index + 1));
		const calls: MarkdownEntriesQuery[] = [];
		const fetchPage: FetchMarkdownEntries = async (query): Promise<MarkdownEntriesPage> => {
			calls.push(query);
			const upper = query.maxEntryId ?? all.length;
			const matching = all.filter((item) => Number(item.id) <= upper).sort((a, b) => Number(b.id) - Number(a.id));
			const items = matching.slice(0, query.limit);
			return { items, more: items.length < matching.length };
		};

		const entries = await collectMarkdownEntries(fetchPage, 100);
		assert.deepEqual(
			entries.map((item) => Number(item.id)),
			Array.from({ length: 450 }, (_, index) => index + 1),
		);
		assert.equal(calls.length, 5);
		assert.equal(calls[0].maxEntryId, undefined);
		assert.deepEqual(
			calls.map((call) => call.maxEntryId),
			[undefined, 350, 250, 150, 50],
		);
	});

	it("does not include entries that arrive after the export started", async () => {
		let items = [entry(1), entry(2), entry(3)];
		let calls = 0;
		const fetchPage: FetchMarkdownEntries = async (query): Promise<MarkdownEntriesPage> => {
			const upper = query.maxEntryId ?? Number.MAX_SAFE_INTEGER;
			const matching = items.filter((item) => Number(item.id) <= upper).sort((a, b) => Number(b.id) - Number(a.id));
			const page = matching.slice(0, query.limit);
			calls++;
			// A new entry arrives after the first page was read; later pages stay bounded by the first maxEntryId.
			if (calls === 1) items = [...items, entry(4)];
			return { items: page, more: page.length < matching.length };
		};

		const entries = await collectMarkdownEntries(fetchPage, 2);
		assert.deepEqual(
			entries.map((item) => Number(item.id)),
			[1, 2, 3],
		);
	});

	it("de-duplicates pages that repeat an entry ID", async () => {
		const pages: MarkdownEntriesPage[] = [
			{ items: [entry(5), entry(4), entry(3)], more: true },
			{ items: [entry(3), entry(2), entry(1)], more: false },
		];
		const entries = await collectMarkdownEntries(async () => pages.shift()!, 3);
		assert.deepEqual(
			entries.map((item) => Number(item.id)),
			[1, 2, 3, 4, 5],
		);
	});

	it("maps durable entries to blocks: person text from data, no thinking, tool calls and results", () => {
		const time = 1_700_000_000_000;
		const entries: EntryRecord[] = [
			entry(1, {
				kind: "p2.input",
				data: { author: { kind: "owner", id: "owner", name: "Owner" }, text: "登录为什么失败？", attachments: [] },
				model: [
					{
						role: "user",
						content: [{ type: "text", text: '<sender kind="owner" name="Owner"/>登录为什么失败？' }],
						timestamp: time,
					},
				],
			}),
			entry(2, {
				kind: "pi.assistant",
				model: [
					{
						role: "assistant",
						content: [
							{ type: "thinking", thinking: "SECRET-THINKING" },
							{ type: "text", text: "先读一下 Login.vue。" },
							{ type: "toolCall", id: "call-1", name: "read", arguments: { path: "Login.vue" } },
						],
						timestamp: time + 1,
					},
				],
			}),
			entry(3, {
				kind: "pi.tool-result",
				model: [
					{
						role: "toolResult",
						toolCallId: "call-1",
						toolName: "read",
						content: [{ type: "text", text: "RAW-OUTPUT" }],
						isError: false,
						timestamp: time + 2,
					},
				],
			}),
			entry(4, {
				kind: "chat.message",
				data: { author: { kind: "owner", id: "owner", name: "Owner" }, text: "仅显示消息", attachments: [] },
			}),
		];

		const blocks = normalizeMarkdownEntries(entries);
		assert.deepEqual(
			blocks.map((block) => block.kind),
			["user", "assistant", "toolCall", "toolResult", "user"],
		);
		assert.equal(blocks[0].kind === "user" && blocks[0].text, "登录为什么失败？");
		assert.equal(blocks[1].kind === "assistant" && blocks[1].text, "先读一下 Login.vue。");
		assert.equal(blocks[2].kind === "toolCall" && blocks[2].name, "read");
		assert.equal(blocks[3].kind === "toolResult" && blocks[3].text, "RAW-OUTPUT");
		assert.equal(blocks[4].kind === "user" && blocks[4].text, "仅显示消息");
		assert.ok(!JSON.stringify(blocks).includes("SECRET-THINKING"));
	});

	it("keeps 120 numbered durable messages in order", () => {
		const entries = Array.from({ length: 120 }, (_, index) =>
			entry(index + 1, {
				kind: index % 2 === 0 ? "p2.input" : "pi.assistant",
				...(index % 2 === 0
					? {
							data: {
								author: { kind: "owner", id: "owner", name: "Owner" },
								text: `编号[${index + 1}]`,
								attachments: [],
							},
						}
					: {}),
				model: [
					index % 2 === 0
						? { role: "user", content: [{ type: "text", text: `编号[${index + 1}]` }], timestamp: index + 1 }
						: {
								role: "assistant",
								content: [{ type: "text", text: `编号[${index + 1}]` }],
								timestamp: index + 1,
							},
				],
			}),
		);
		const blocks = normalizeMarkdownEntries(entries);
		assert.equal(blocks.length, 120);
		const text = blocks
			.map((block) => (block.kind === "user" || block.kind === "assistant" ? block.text : ""))
			.join("\n");
		for (let n = 1; n <= 120; n++) {
			assert.equal(text.split(`编号[${n}]`).length - 1, 1);
		}
	});
});
