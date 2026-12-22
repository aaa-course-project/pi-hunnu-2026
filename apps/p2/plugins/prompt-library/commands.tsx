// The prompt library's commands for the command menu.
import { type Command, CommentIcon, openLayer } from "@p2/app/v1/web";

export const PROMPT_LIBRARY_COMMANDS: Readonly<Record<string, Command>> = {
	"prompt-library.open": {
		title: "提示词模板",
		group: "Ask Pi",
		order: 80,
		icon: CommentIcon,
		keywords: ["template", "prompt", "模板", "提示词"],
		target: ["session", "conversation"],
		action: { kind: "run", run: () => openLayer({ kind: "sheet", name: "prompt-library" }) },
	},
};
