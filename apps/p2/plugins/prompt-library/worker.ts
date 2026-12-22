// The local session worker owns project template writes. No client-supplied filesystem paths.
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineFacet, forbidden, invalid, isOwner } from "@p2/app/v1";
import { workerOf } from "@p2/app/v1/worker";
import { stringify } from "yaml";
import { parseFrontmatter } from "../prompt/templates.ts";
import { Library } from "./contract.ts";

const valid = /^[\w\u4e00-\u9fff-]{1,100}$/u;

function read(path: string) {
	const stat = lstatSync(path);
	if (!stat.isFile() || stat.size > 262144) throw invalid("args", "仅支持不超过 256 KiB 的普通模板文件");
	const raw = readFileSync(path, "utf8");
	return { ...parseFrontmatter(raw), revision: createHash("sha256").update(raw).digest("hex") };
}

export default defineFacet((host) => {
	host.serve(Library, (_params, principal, self) => {
		if (!isOwner(principal)) throw forbidden("Owner only");
		const worker = workerOf(self);
		function location(expected?: string) {
			const { cwd, env } = worker().location.value;
			if (env !== null) throw invalid("args", "模板库仅支持本地项目");
			if (expected !== undefined && cwd !== expected) throw invalid("args", "项目目录已变化，请重新打开模板库");
			let dir = cwd;
			for (const part of [".pi", "prompts"]) {
				dir = join(dir, part);
				const stat = lstatSync(dir, { throwIfNoEntry: false });
				if (stat && !stat.isDirectory()) throw invalid("args", "模板目录不能是链接或普通文件");
			}
			return { cwd, dir };
		}
		function target(cwd: string, name: string) {
			if (!valid.test(name)) throw invalid("args", "模板名只能包含字母、数字、下划线、连字符和中文");
			const { dir } = location(cwd);
			return { dir, path: join(dir, `${name}.md`) };
		}
		function checked(path: string, revision: string) {
			const current = read(path);
			if (current.revision !== revision) throw invalid("args", "模板已被修改，请重新打开模板库");
			return current.frontmatter;
		}
		return {
			variant: "owner",
			members: {
				list: async () => {
					const { cwd, dir } = location();
					const files = lstatSync(dir, { throwIfNoEntry: false }) ? readdirSync(dir, { withFileTypes: true }) : [];
					const templates = files.flatMap((file) => {
						const name = file.name.slice(0, -3);
						if (!file.isFile() || !file.name.endsWith(".md") || !valid.test(name)) return [];
						const { body, frontmatter, revision } = read(join(dir, file.name));
						return [
							{
								name,
								body,
								revision,
								description: typeof frontmatter.description === "string" ? frontmatter.description : "",
							},
						];
					});
					return { cwd, templates };
				},
				save: async ({ cwd, name, body, description, revision }) => {
					const { dir, path } = target(cwd, name);
					if (!body.trim()) throw invalid("args", "请输入模板正文");
					mkdirSync(dir, { recursive: true });
					if (revision === undefined && lstatSync(path, { throwIfNoEntry: false }))
						throw invalid("args", "模板已存在，请更换名称");
					const meta = revision === undefined ? {} : checked(path, revision);
					if (description) meta.description = description;
					else delete meta.description;
					const data = Object.keys(meta).length ? `---\n${stringify(meta)}---\n\n${body}` : body;
					if (revision === undefined) {
						writeFileSync(path, data, { flag: "wx" });
						return null;
					}
					const temp = join(dir, `${randomUUID()}.tmp`);
					writeFileSync(temp, data, { flag: "wx", mode: 0o600 });
					try {
						checked(path, revision);
						renameSync(temp, path);
					} catch (error) {
						unlinkSync(temp);
						throw error;
					}
					return null;
				},
				remove: async ({ cwd, name, revision }) => {
					const { path } = target(cwd, name);
					checked(path, revision);
					unlinkSync(path);
					return null;
				},
			},
		};
	});
});
