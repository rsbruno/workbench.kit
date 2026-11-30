import type { Command } from "../../lib/command";

import { defineCommand } from "../../lib/command";
import { selectOne } from "../../ui/prompt";
import { agent } from "./agent";
import { pythagora } from "./pythagora";
import { drive } from "./drive";
import { show } from "./show";

const options: { command: Command; detail: string; name: string }[] = [
  { detail: "claude or codex", command: agent, name: "AI agent" },
  { detail: "account that stores the backups", command: drive, name: "Google Drive" },
  { detail: "daily and timesheet reporting", command: pythagora, name: "Pythagora" },
  { detail: "current values and the file", command: show, name: "Show settings" }
];

export const menu = defineCommand({
  run: async (_args, flags) => {
    const picked = await selectOne(
      "What do you want to configure?",
      options.map(({ detail, name }, value) => ({ detail, value, name }))
    );
    await options[picked]!.command.run([], flags);
  },
  description: "open the settings menu (what `workbench config` does with no action)",
  name: "menu"
});
