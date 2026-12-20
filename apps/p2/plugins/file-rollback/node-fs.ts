import { lstat, readFile, realpath, writeFile } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { RollbackFsAdapter, RollbackPathInfo } from "./core.ts";

function toPosixRelative(rel: string): string {
	return rel.split(sep).join("/");
}

/**
 * Check whether any path segment from `rootAbs` down to `targetAbs` (that currently exists)
 * is a symbolic link.
 */
async function hasSymlinkInChain(rootAbs: string, targetAbs: string): Promise<boolean> {
	const rel = relative(rootAbs, targetAbs);
	if (!rel || rel.startsWith("..") || isAbsolute(rel)) return false;
	const parts = rel.split(sep).filter(Boolean);
	let current = rootAbs;
	for (const part of parts) {
		current = resolve(current, part);
		try {
			const st = await lstat(current);
			if (st.isSymbolicLink()) return true;
		} catch (error: unknown) {
			if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
				return false;
			}
			throw error;
		}
	}
	return false;
}

/**
 * Node.js filesystem adapter for local workspace sessions (shared by CLI extension and P2 local worker).
 * Preserves raw file bytes and never touches Git index / staging area.
 */
export function createNodeRollbackFsAdapter(): RollbackFsAdapter {
	return {
		async inspectPath(workspaceRoot: string, inputPath: string): Promise<RollbackPathInfo> {
			const cleaned = inputPath.startsWith("@") ? inputPath.slice(1) : inputPath;
			const rootReal = await realpath(resolve(workspaceRoot)).catch(() => resolve(workspaceRoot));
			const candidateAbs = isAbsolute(cleaned) ? resolve(cleaned) : resolve(rootReal, cleaned);

			const rel = relative(rootReal, candidateAbs);
			const insideWorkspace = rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
			const relativePath = toPosixRelative(rel);

			if (!insideWorkspace) {
				return {
					relativePath,
					absolutePath: candidateAbs,
					insideWorkspace: false,
					isSymlink: false,
					exists: false,
					isRegularFile: false,
				};
			}

			const symlinkInChain = await hasSymlinkInChain(rootReal, candidateAbs);
			if (symlinkInChain) {
				return {
					relativePath,
					absolutePath: candidateAbs,
					insideWorkspace: true,
					isSymlink: true,
					exists: true,
					isRegularFile: false,
				};
			}

			try {
				const st = await lstat(candidateAbs);
				if (st.isSymbolicLink()) {
					return {
						relativePath,
						absolutePath: candidateAbs,
						insideWorkspace: true,
						isSymlink: true,
						exists: true,
						isRegularFile: false,
					};
				}
				return {
					relativePath,
					absolutePath: candidateAbs,
					insideWorkspace: true,
					isSymlink: false,
					exists: true,
					isRegularFile: st.isFile(),
				};
			} catch (error: unknown) {
				if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
					return {
						relativePath,
						absolutePath: candidateAbs,
						insideWorkspace: true,
						isSymlink: false,
						exists: false,
						isRegularFile: false,
					};
				}
				throw error;
			}
		},

		async readBytes(absolutePath: string): Promise<Uint8Array> {
			const buf = await readFile(absolutePath);
			return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
		},

		async writeBytes(absolutePath: string, bytes: Uint8Array): Promise<void> {
			await writeFile(absolutePath, bytes);
		},
	};
}
