// Exercise command approval through a real browser with a disposable workspace and the faux provider.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT } from "@p2/app/v1";
import { Chat } from "../../plugins/chat/contract.ts";
import { Sessions } from "../../plugins/sessions/contract.ts";
import { Browser, browserTests } from "./browser.ts";
import { holdIn, poll, startFixture } from "./helpers.ts";

for (const shell of ["bash", "powershell"]) {
	test(
		`${shell}: the owner can deny and then approve a separate deletion`,
		{ skip: !browserTests || (shell === "powershell" && process.platform !== "win32") },
		async (t) => {
			const fixture = await startFixture({ web: true });
			t.after(() => fixture.close());
			const browser = await Browser.start(["--disable-extensions", "--no-first-run"]);
			t.after(() => browser.close());
			const session = await holdIn(fixture.browser(), Sessions, {}, "owner");
			const { id } = await session.create(
				{ cwd: fixture.workspace, title: "Clean up build output" },
				BACKGROUND_CONTEXT,
			);
			const chat = await holdIn(fixture.browser(), Chat, { session: id, conversation: 1 }, "participant");
			const file = join(fixture.workspace, "old-build.txt");
			writeFileSync(file, "test");
			await browser.signIn(fixture.owner);
			await browser.metrics(1440, 1050);
			await browser.open(`http://127.0.0.1:${fixture.server.port}/s/${id}`);
			const capture = async (name: string) => {
				const dir = process.env.APPROVAL_SHOTS;
				if (!dir) return;
				mkdirSync(dir, { recursive: true });
				await delay(950);
				const shot = (await browser.call("Page.captureScreenshot", { format: "png" })) as { data: string };
				writeFileSync(join(dir, `${shell}-${name}.png`), Buffer.from(shot.data, "base64"));
			};
			const text =
				shell === "bash"
					? 'bash {"command":"rm ./old-build.txt"}'
					: 'powershell {"command":"Remove-Item -LiteralPath ./old-build.txt -Force"}';
			await chat.send({ text, requestId: "deny-test" }, BACKGROUND_CONTEXT);
			await browser.wait("document.querySelector('.command-approval')");
			await browser.open(`http://127.0.0.1:${fixture.server.port}/s/${id}`);
			await browser.wait("document.querySelector('.command-approval')");
			assert.ok(existsSync(file));
			await capture("pending");
			await browser.call("Emulation.setEmulatedMedia", {
				features: [{ name: "prefers-color-scheme", value: "dark" }],
			});
			await capture("dark");
			await browser.metrics(390, 844);
			await capture("phone");
			await browser.metrics(1440, 1050);
			await browser.call("Emulation.setEmulatedMedia", {
				features: [{ name: "prefers-color-scheme", value: "light" }],
			});
			await browser.wait("window.innerWidth===1440");
			await delay(500);
			await browser.click(".approval-note");
			await browser.call("Input.insertText", { text: "List the folder instead" });
			await browser.wait("document.querySelector('.approval-actions .primary')?.disabled");
			await browser.click(".approval-actions .button:not(.primary)");
			await browser.wait("document.querySelector('.approval-summary')?.textContent.includes('Denied')");
			assert.ok(existsSync(file));
			await capture("denied");
			await chat.send({ text, requestId: "allow-test" }, BACKGROUND_CONTEXT);
			await browser.wait("document.querySelector('.command-approval')");
			await delay(500);
			await browser.click(".approval-actions .primary");
			await browser.wait("document.body.innerText.includes('Approved')");
			await poll(() => !existsSync(file), 10000, "file deleted");
			await browser.wait("!document.querySelector('button[aria-label=Stop]')");
			await capture("approved");
			await browser.click(".approval-summary summary");
			await browser.click(".approval-summary[open] .approval-history-link");
			await browser.wait("document.querySelectorAll('.approval-history article').length === 2");
			await browser.wait(
				"document.querySelector('.approval-history').textContent.includes('List the folder instead')",
			);
			await capture("history");
			await browser.click(".approval-search input");
			await browser.call("Input.insertText", { text: "FOLDER" });
			await browser.wait(
				"document.querySelectorAll('.approval-history article').length===1 && document.querySelector('.approval-history strong').textContent==='Denied'",
			);
			await capture("filtered");
			await browser.call("Input.insertText", { text: "xyz" });
			await browser.wait(
				"document.querySelector('.approval-history .empty-note')?.textContent==='No matching approvals.'",
			);
			await browser.evaluate("history.back()");
			await browser.wait("!document.querySelector('.approval-history')");
			await browser.call("Input.dispatchKeyEvent", {
				type: "keyDown",
				key: "k",
				code: "KeyK",
				windowsVirtualKeyCode: 75,
				modifiers: 2,
			});
			await browser.wait("document.activeElement?.matches('.command-menu input')");
			await browser.call("Input.insertText", { text: "approval history" });
			await browser.wait(
				"document.querySelector('.command-menu [aria-selected=true] .command-title')?.textContent==='Show approval history…'",
			);
			await browser.call("Input.dispatchKeyEvent", {
				type: "keyDown",
				key: "Enter",
				code: "Enter",
				windowsVirtualKeyCode: 13,
			});
			await browser.wait("document.querySelectorAll('.approval-history article').length===2");
			await browser.click(".approval-search input");
			await browser.call("Input.insertText", { text: shell });
			await browser.wait("document.querySelectorAll('.approval-history article').length===2");
		},
	);
}
