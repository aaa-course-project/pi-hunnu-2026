// Public, host-independent policy shared by the CLI extension and P2 worker.
export const APPROVAL_TIMEOUT_MS = 120_000;
export const SUGGESTION_LIMIT = 500;

export function denialReason(suggestion?: string): string {
	return suggestion ? `Command denied. User suggestion: ${suggestion}` : "Command denied.";
}

export type Shell = "bash" | "powershell";

export function deletionRisk(command: string, shell: Shell = "bash"): string | undefined {
	if (shell === "powershell") {
		if (/^\s*(?:(?:Microsoft\.PowerShell\.Management\\)?Remove-Item|del|erase|rd|ri|rm|rmdir)(?=\s|$)/i.test(command))
			return "PowerShell can permanently delete files or directories.";
		return undefined;
	}
	const executable = /^\s*(?:[^\s'"]*\/)?(rm|rmdir)(?=\s|$)/.exec(command)?.[1];
	if (executable === "rmdir") return "This command can remove empty directories.";
	if (executable === "rm") return "This command can permanently delete files or directories.";
	return undefined;
}
