import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { getKeybindings, setKeybindings } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { expect, it } from "vitest";
import commandApproval from "../../../../.pi/extensions/command-approval.ts";
import { deletionRisk } from "../../../../apps/p2/plugins/command-approval/policy.ts";
import { KeybindingsManager } from "../../src/core/keybindings.ts";
import { ExtensionSelectorComponent } from "../../src/modes/interactive/components/extension-selector.ts";
import { initTheme } from "../../src/modes/interactive/theme/theme.ts";
import { createHarness, createTestUiContext } from "./harness.ts";

it("native selector defaults to Deny and only explicit Allow once removes the fixture", async () => {
	const h = await createHarness({ extensionFactories: [commandApproval] });
	const old = getKeybindings();
	const file = join(h.tempDir, "old-build.txt");
	const records: string[] = [];
	let approve = false;
	try {
		initTheme("dark");
		setKeybindings(new KeybindingsManager({}));
		writeFileSync(file, "test");
		await h.session.bindExtensions({
			uiContext: createTestUiContext({
				select: async (title, options) => {
					let answer: string | undefined;
					const selector = new ExtensionSelectorComponent(
						title,
						options,
						(value) => {
							answer = value;
						},
						() => {},
					);
					if (approve) selector.handleInput("\x1b[B");
					const screen = selector.render(94).join("\n");
					selector.handleInput("\r");
					selector.dispose();
					if (process.env.APPROVAL_SHOTS)
						writeFileSync(join(process.env.APPROVAL_SHOTS, approve ? "allow.ansi" : "deny.ansi"), screen);
					return answer;
				},
			}),
		});
		for (const allow of [false, true]) {
			approve = allow;
			h.setResponses([
				fauxAssistantMessage(fauxToolCall("bash", { command: "rm ./old-build.txt" }), { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			const before = existsSync(file);
			await h.session.prompt("clean up build output");
			const after = existsSync(file);
			records.push(`${allow ? "Allow once" : "Deny"}   old-build.txt   before: ${before}   after: ${after}`);
			expect(before).toBe(true);
			expect(after).toBe(!allow);
		}
		if (process.env.APPROVAL_SHOTS)
			writeFileSync(join(process.env.APPROVAL_SHOTS, "results.txt"), records.join("\n"));
	} finally {
		setKeybindings(old);
		h.cleanup();
	}
});

it("recognizes only direct deletion commands", () => {
	for (const command of [
		"Remove-Item -Recurse -Force dir",
		"  DEL file",
		"rM file",
		"rd dir",
		"rmdir dir",
		"ri file",
		"erase file",
		"Microsoft.PowerShell.Management\\Remove-Item file",
	])
		expect(deletionRisk(command, "powershell")).toBeTruthy();
	for (const command of ["Get-Location", "Write-Output 'Remove-Item'", "Remove-ItemProperty key", "Remove-ItemX file"])
		expect(deletionRisk(command, "powershell")).toBeUndefined();
	for (const command of ["rm old", " rm -rf ./fixture", "rmdir temp", "/bin/rm -f old"])
		expect(deletionRisk(command)).toBeTruthy();
	for (const command of [
		"pwd",
		"git status",
		"echo rm old",
		"echo 'rm old'",
		"remove foo",
		"rmfile",
		"Remove-Item old",
	])
		expect(deletionRisk(command)).toBeUndefined();
});
it.runIf(process.platform === "win32")(
	"PowerShell checks each deletion and leaves Get-Location alone",
	async () => {
		const h = await createHarness({ extensionFactories: [commandApproval], initialActiveToolNames: ["powershell"] });
		const file = join(h.tempDir, "old-build.txt");
		const prompts: string[] = [];
		try {
			writeFileSync(file, "test");
			await h.session.bindExtensions({
				uiContext: createTestUiContext({
					select: async (title) => {
						prompts.push(title);
						return prompts.length === 1 ? "Deny" : "Allow once";
					},
				}),
			});
			for (const command of ["Get-Location", "del ./old-build.txt", "Remove-Item ./old-build.txt -Force"]) {
				h.setResponses([
					fauxAssistantMessage(fauxToolCall("powershell", { command }), { stopReason: "toolUse" }),
					fauxAssistantMessage("done"),
				]);
				await h.session.prompt(command);
				expect(existsSync(file)).toBe(!command.startsWith("Remove-Item"));
			}
			expect(prompts).toHaveLength(2);
			expect(prompts[0]).toContain("del ./old-build.txt");
			expect(
				h.session.messages.some(
					(m) => m.role === "toolResult" && !m.isError && JSON.stringify(m.content).includes("pi-suite-"),
				),
			).toBe(true);
		} finally {
			h.cleanup();
		}
	},
	15000,
);

it.each(["Deny", "Allow once", "cancel", "headless"])("CLI decision: %s", async (choice) => {
	const calls: string[] = [];
	const prompts: string[] = [];
	const h = await createHarness({
		extensionFactories: [commandApproval],
		tools: [
			{
				name: "bash",
				label: "bash",
				description: "record only",
				parameters: Type.Object({ command: Type.String() }),
				execute: async (_id, args) => {
					calls.push((args as { command: string }).command);
					return { content: [{ type: "text", text: "done" }], details: {} };
				},
			},
		],
	});
	try {
		if (choice !== "headless")
			await h.session.bindExtensions({
				uiContext: createTestUiContext({
					select: async (title, options, opts) => {
						expect(options).toEqual(["Deny", "Allow once", "Deny with suggestion"]);
						expect(opts?.timeout).toBe(120000);
						prompts.push(title);
						return choice === "cancel" ? undefined : choice;
					},
				}),
			});
		h.setResponses(
			["pwd", "rm ./old-build.txt", "rm ./old-build.txt"]
				.map((command) => fauxAssistantMessage(fauxToolCall("bash", { command }), { stopReason: "toolUse" }))
				.concat(fauxAssistantMessage("done")),
		);
		await h.session.prompt("cleanup");
		expect(calls).toEqual(choice === "Allow once" ? ["pwd", "rm ./old-build.txt", "rm ./old-build.txt"] : ["pwd"]);
		expect(prompts).toHaveLength(choice === "headless" ? 0 : 2);
		for (const title of prompts) {
			expect(title).toContain(h.tempDir);
			expect(title).toContain("rm ./old-build.txt");
		}
	} finally {
		h.cleanup();
	}
});

it("sends a denial suggestion to Pi and makes it searchable in the session", async () => {
	const h = await createHarness({ extensionFactories: [commandApproval] });
	const messages: string[] = [];
	try {
		await h.session.bindExtensions({
			uiContext: createTestUiContext({
				select: async () => "Deny with suggestion",
				input: async () => "List the folder instead",
				notify: (message) => {
					messages.push(message);
				},
			}),
		});
		h.setResponses([
			fauxAssistantMessage(fauxToolCall("bash", { command: "rmdir ./temp" }), { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		]);
		await h.session.prompt("clean up");
		expect(
			h.session.messages.some(
				(message) =>
					message.role === "toolResult" && JSON.stringify(message.content).includes("List the folder instead"),
			),
		).toBe(true);
		await h.session.prompt("/approvals denied");
		expect(messages.at(-1)).toContain("Denied · rmdir ./temp");
		expect(messages.at(-1)).toContain("List the folder instead");
		await h.session.prompt("/approvals approved");
		expect(messages.at(-1)).toContain("No matching approvals");
	} finally {
		h.cleanup();
	}
});
