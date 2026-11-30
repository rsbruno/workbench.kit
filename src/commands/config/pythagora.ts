import type { Command, Flags } from "../../lib/command";

import { connectFromOAuthResponse, sessionConfigured, getDailyOverview, disconnect, beginLogin } from "../../lib/pythagora";
import { writeConfig, readConfig } from "../../lib/config";
import { defineCommand } from "../../lib/command";
import { listProjects } from "../../db/projects";
import { summary, info } from "../../ui/summary";
import { selectOne } from "../../ui/prompt";
import { withDb } from "../../db";

async function readHidden(message: string): Promise<string> {
  if (!process.stdin.isTTY || !process.stdin.setRawMode) throw new Error("Pythagora login needs an interactive terminal");
  const input = process.stdin;
  const wasRaw = input.isRaw;
  input.setRawMode(true);
  input.resume();
  process.stderr.write(`${message}\n`);

  return new Promise((resolve, reject) => {
    let value = "";
    const finish = (error?: Error) => {
      input.off("data", onData);
      input.setRawMode(Boolean(wasRaw));
      process.stderr.write("\n");
      if (error) reject(error);
      else resolve(value.trim());
    };
    const onData = (buffer: Buffer | string) => {
      for (const char of String(buffer)) {
        if (char === "\u0003") return finish(new Error("login cancelled"));
        if (char === "\r" || char === "\n") {
          if (!value.trim()) continue;
          try {
            JSON.parse(value);
            return finish();
          } catch {
            value += "\n";
            continue;
          }
        }
        if (char === "\u007f" || char === "\b") value = value.slice(0, -1);
        else if (char >= " ") {
          value += char;
          if (char === "}") {
            try {
              JSON.parse(value);
              return finish();
            } catch {
              // Continue until a complete JSON object has been pasted.
            }
          }
        }
      }
    };
    input.on("data", onData);
  });
}

async function login() {
  await beginLogin();
  const raw = await readHidden("After signing in, copy the JSON response from the browser and paste it here (input is hidden):");
  if (!raw) throw new Error("No Pythagora OAuth response was pasted");
  connectFromOAuthResponse(raw);
  try {
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    await getDailyOverview(today);
  } catch (error) {
    disconnect();
    throw error;
  }
  info("Pythagora connected. Session tokens are stored in the owner-only config file.");
}

async function mapProjects() {
  const now = new Date();
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const { pythagora, projects } = await withDb(async (db) => ({
    pythagora: readConfig().pythagora,
    projects: await listProjects(db)
  }));
  if (!projects.length) return info("Add a project first with: workbench projects add");
  const remote = (await getDailyOverview(day)).projects.filter((project) => project.status === "active");
  if (!remote.length) throw new Error("Your Pythagora account has no active squads available for daily reporting");

  const mappings = { ...(pythagora?.squadMappings ?? {}) };
  for (const project of projects) {
    const current = remote.find((squad) => squad.squad_id === mappings[project.id]);
    if (current) {
      mappings[project.id] = await selectOne(`Pythagora squad for "${project.name}"`, [
        { detail: "keep the current mapping", name: `Keep ${current.squad_name}`, value: current.squad_id },
        ...remote
          .filter((squad) => squad.squad_id !== current.squad_id)
          .map((squad) => ({ detail: `squad ${squad.squad_id}`, name: squad.squad_name, value: squad.squad_id }))
      ]);
      continue;
    }
    const matches = remote.filter(
      (squad) => squad.squad_name.trim().toLocaleLowerCase() === project.name.trim().toLocaleLowerCase()
    );
    if (matches.length === 1) {
      mappings[project.id] = matches[0]!.squad_id;
      continue;
    }
    const chosen = await selectOne(
      `Which Pythagora squad matches "${project.name}"?`,
      remote.map((squad) => ({
        detail: `squad ${squad.squad_id}`,
        name: squad.squad_name,
        value: squad.squad_id
      }))
    );
    mappings[project.id] = chosen;
  }
  writeConfig({ pythagora: { ...readConfig().pythagora, squadMappings: mappings } });
  summary(
    "Pythagora project mappings saved",
    projects.map((project) => ({
      detail: remote.find((squad) => squad.squad_id === mappings[project.id])?.squad_name ?? String(mappings[project.id]),
      name: project.name
    }))
  );
}

async function runAction(action: string | undefined, flags: Flags) {
  if (flags.disconnect || action === "disconnect") {
    const removed = disconnect();
    return info(removed ? "Pythagora disconnected" : "Pythagora was already disconnected");
  }
  if (action === "login" || action === "connect") return login();
  if (action === "map") return mapProjects();
  if (action === "status")
    return info(
      sessionConfigured() ? "Pythagora is connected" : "Pythagora is not connected. Run: workbench config pythagora login"
    );
  if (!action) {
    const selected = await selectOne("Configure Pythagora", [
      { detail: "sign in and save the session securely", name: "Connect with Slack", value: "login" },
      { detail: "match Workbench projects to Pythagora squads", name: "Map projects", value: "map" },
      { name: "Connection status", value: "status" },
      { value: "disconnect", name: "Disconnect" }
    ]);
    return runAction(selected, flags);
  }
  throw new Error("Use: workbench config pythagora [login|map|status|disconnect]");
}

export const pythagora: Command = defineCommand({
  description: "connect Workbench to Pythagora and map local projects to squads",
  run: (args, flags) => runAction(args[0], flags),
  name: "pythagora"
});
