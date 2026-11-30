#!/usr/bin/env node
import { intro, outro } from "@clack/prompts";
import { parseArgs } from "node:util";

import { topLevel, defaults, groups } from "./commands";
import { backupReminder } from "./lib/backup-reminder";
import { findCommand } from "./lib/command";
import { header } from "./ui/header";
import { warn } from "./ui/summary";
import { pkg } from "./lib/pkg";

const FLAGS_HELP =
  "flags: --since/--until DD/MM/YYYY, --date DD/MM/YYYY (Pythagora sync), --project <name|id> (commits explore, daily, timesheet, Pythagora)   --json   --force   --path/--folder/--remote (projects add|update)   --text (daily add|update, time)   --out file (timesheet pdf|xlsx|csv)   --month MM/YYYY (daily sync)   --start/--end HH:MM --type regular|overtime (time)   --file <id|path> --yes --local (backup)   --client/--secret/--disconnect (config drive)   -v, --version";

function help() {
  header();
  const top = topLevel.map((c) => `  workbench ${c.name.padEnd(8)} ${c.description}`);
  const lines = Object.entries(groups).flatMap(([group, commands]) => [
    `workbench ${group} <command>`,
    "",
    ...commands.map((c) => `  ${c.name.padEnd(8)} ${c.description}`),
    ""
  ]);
  process.stdout.write(`${[...top, "", ...lines, FLAGS_HELP, ""].join("\n")}\n`);
}

function parse() {
  try {
    return parseArgs({
      options: {
        version: { type: "boolean", short: "v" },
        force: { type: "boolean", short: "f" },
        help: { type: "boolean", short: "h" },
        yes: { type: "boolean", short: "y" },
        disconnect: { type: "boolean" },
        project: { type: "string" },
        folder: { type: "string" },
        remote: { type: "string" },
        local: { type: "boolean" },
        client: { type: "string" },
        secret: { type: "string" },
        start: { type: "string" },
        since: { type: "string" },
        until: { type: "string" },
        json: { type: "boolean" },
        month: { type: "string" },
        date: { type: "string" },
        type: { type: "string" },
        text: { type: "string" },
        path: { type: "string" },
        file: { type: "string" },
        out: { type: "string" },
        end: { type: "string" }
      },
      allowPositionals: true
    });
  } catch (e) {
    console.error(`error: ${(e as Error).message.split(". ")[0]}`);
    process.exit(1);
  }
}

const { positionals, values } = parse();

if (values.version) {
  process.stdout.write(`${pkg.version}\n`);
  process.exit(0);
}

const [group, action, ...rest] = positionals;
const direct = group && !action ? findCommand(topLevel, group) : undefined;
const name = action ?? (group && !direct && process.stdin.isTTY ? defaults[group] : undefined);
const command = direct ?? (group && name ? findCommand(groups[group] ?? [], name) : undefined);

if (values.help || !command) {
  help();
  process.exit(values.help ? 0 : 1);
}

const quiet = Boolean(values.json);

try {
  if (!quiet) {
    header();
    intro(direct ? `workbench ${command.name}` : `workbench ${group} ${command.name}`);
    const reminder = group === "backup" ? undefined : backupReminder();
    if (reminder) warn(reminder);
  }
  await command.run(rest, values);
  if (!quiet) outro("done");
} catch (e) {
  console.error(`error: ${(e as Error).message}`);
  process.exit(1);
}
