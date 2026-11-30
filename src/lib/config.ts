import { writeFileSync, readFileSync, renameSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

import { configFile } from "./paths";

export const AGENTS = ["claude", "codex"] as const;

export type Agent = (typeof AGENTS)[number];

export type DriveConfig = { refreshToken: string; clientSecret: string; clientId: string; email?: string };

export type PythagoraSession = { accessToken: string; refreshToken: string };

export type PythagoraConfig = { squadMappings?: Record<string, number>; session?: PythagoraSession; apiUrl?: string };

export type Config = { pythagora?: PythagoraConfig; drive?: DriveConfig; lastBackup?: string; agent?: Agent };

export const isAgent = (value: unknown): value is Agent => AGENTS.includes(value as Agent);

function isDrive(value: unknown): value is DriveConfig {
  if (!value || typeof value !== "object") return false;
  const { refreshToken, clientSecret, clientId, email } = value as Record<string, unknown>;
  return (
    [refreshToken, clientSecret, clientId].every((v) => typeof v === "string" && v.length > 0) &&
    (email === undefined || typeof email === "string")
  );
}

function isPythagora(value: unknown): value is PythagoraConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;

  const { squadMappings, session, apiUrl } = value as Record<string, unknown>;
  if (apiUrl !== undefined && (typeof apiUrl !== "string" || !/^https:\/\//i.test(apiUrl))) return false;
  if (session !== undefined) {
    if (!session || typeof session !== "object" || Array.isArray(session)) return false;
    const tokens = session as Record<string, unknown>;
    if (
      typeof tokens.accessToken !== "string" ||
      !tokens.accessToken ||
      typeof tokens.refreshToken !== "string" ||
      !tokens.refreshToken
    )
      return false;
  }
  if (squadMappings === undefined) return true;
  if (!squadMappings || typeof squadMappings !== "object" || Array.isArray(squadMappings)) return false;

  return Object.values(squadMappings).every((id) => typeof id === "number" && Number.isInteger(id) && id > 0);
}

function invalid(file: string, reason: string): never {
  throw new Error(`invalid configuration in ${file}: ${reason}`);
}

export function readConfig(): Config {
  const file = configFile();
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw e;
  }

  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return invalid(file, "the file is not valid JSON (fix or delete it)");
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return invalid(file, "expected a JSON object");

  const { lastBackup, pythagora, agent, drive } = data as Record<string, unknown>;
  if (agent !== undefined && !isAgent(agent))
    return invalid(file, `unknown agent "${String(agent)}" (use ${AGENTS.join(" or ")})`);
  if (drive !== undefined && !isDrive(drive))
    return invalid(file, "the drive section is incomplete (run workbench config drive)");
  if (pythagora !== undefined && !isPythagora(pythagora)) return invalid(file, "the Pythagora squad mappings are invalid");
  if (lastBackup !== undefined && (typeof lastBackup !== "string" || Number.isNaN(Date.parse(lastBackup))))
    return invalid(file, "lastBackup is not a valid date");
  return {
    ...(pythagora === undefined ? {} : { pythagora }),
    ...(lastBackup === undefined ? {} : { lastBackup }),
    ...(drive === undefined ? {} : { drive }),
    ...(agent === undefined ? {} : { agent })
  };
}

/** Merges the patch into the saved config. Reads first, so an invalid file is never overwritten. */
export function writeConfig(patch: Config): Config {
  const next: Config = { ...readConfig(), ...patch };
  const file = configFile();
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  // the file holds the Drive refresh token, so only the owner may read it
  writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, file);
  return next;
}

/** The agent only comes from the settings; commands that need it stop with the way to set it. */
export function requireAgent(): Agent {
  const agent = readConfig().agent;
  if (!agent) {
    throw new Error(
      "no AI agent configured. Set one with: workbench config agent claude (or codex), or run workbench config to choose"
    );
  }
  return agent;
}

/** Backup commands need a connected Drive account; stop with the way to connect. */
export function requireDrive(): DriveConfig {
  const drive = readConfig().drive;
  if (!drive) throw new Error("Google Drive is not connected. Connect with: workbench config drive");
  return drive;
}
