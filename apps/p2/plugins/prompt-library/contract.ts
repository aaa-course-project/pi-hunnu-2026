// Only the session owner can manage files in the current local project.
import { arr, obj, opt, type Static, str } from "@earendil-works/pi-schema";
import { method, param, remote, sessionHost } from "@p2/app/v1";

const name = str({ minLength: 1, maxLength: 100 });
const entry = obj({ name, body: str(), description: str(), revision: str() });
export type Template = Static<typeof entry>;
export const Library = remote("p2.prompt-library", {
	version: 1,
	params: { session: param.str() },
	hostAddress: sessionHost,
	variants: {
		owner: {
			methods: {
				list: method(obj({}), obj({ cwd: str(), templates: arr(entry) })),
				save: method(
					obj({
						cwd: str(),
						name,
						body: str({ maxLength: 65536 }),
						description: str({ maxLength: 512 }),
						revision: opt(str()),
					}),
				),
				remove: method(obj({ cwd: str(), name, revision: str() })),
			},
		},
	},
});
