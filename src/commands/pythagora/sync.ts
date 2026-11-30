import type { TimeEntry, Project, Daily } from "../../db/schema";

import {
  PythagoraApiError,
  getDailyOverview,
  getTimesForDay,
  submitDaily,
  submitTime,
  requestId,
  getDaily
} from "../../lib/pythagora";
import { defineCommand, type Flags } from "../../lib/command";
import { writeConfig, readConfig } from "../../lib/config";
import { askConfirm, selectOne } from "../../ui/prompt";
import { parsePtBrDate } from "../../lib/repo/dates";
import { resolveProject } from "../daily/shared";
import { summary, info } from "../../ui/summary";
import { TimeKind } from "../../lib/repo/clock";
import { listDailies } from "../../db/dailies";
import { listTimes } from "../../db/times";
import { withDb } from "../../db";

type DailySource = { project: Project; daily?: Daily; entries: TimeEntry[] };

function localToday() {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

function dateFromArg(value: string | undefined): Date {
  if (!value) return localToday();
  const iso = parsePtBrDate(value);
  if (!iso) throw new Error(`invalid date "${value}"; use DD/MM/YYYY`);
  const [year, month, day] = iso.split("-").map(Number);
  return new Date(year!, month! - 1, day!);
}

function isoDay(value: Date) {
  return [value.getFullYear(), String(value.getMonth() + 1).padStart(2, "0"), String(value.getDate()).padStart(2, "0")].join("-");
}

function brDate(value: Date) {
  return `${String(value.getDate()).padStart(2, "0")}/${String(value.getMonth() + 1).padStart(2, "0")}/${value.getFullYear()}`;
}

function previousDayText(day: Date) {
  const previous = new Date(day.getFullYear(), day.getMonth(), day.getDate() - 1);
  return previous.getDay() === 0 || previous.getDay() === 6 ? "Foi final de semana." : "Já reportado.";
}

function offsetOf(date: Date) {
  const minutes = -date.getTimezoneOffset();
  const sign = minutes >= 0 ? "+" : "-";
  const abs = Math.abs(minutes);
  return `${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
}

function stamp(day: Date, minute: number) {
  const date = new Date(day.getFullYear(), day.getMonth(), day.getDate(), Math.floor(minute / 60), minute % 60);
  return `${isoDay(date)}T${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}:00${offsetOf(date)}`;
}

function sameRemoteTime(
  entry: { start: string; end: string | null; squad_id: number | null; work_type: string },
  day: Date,
  time: TimeEntry,
  squadId: number
) {
  return (
    entry.squad_id === squadId &&
    entry.work_type === (time.kind === TimeKind.OVERTIME ? "extra" : "regular") &&
    Date.parse(entry.start) === Date.parse(stamp(day, time.startMinute)) &&
    entry.end !== null &&
    Date.parse(entry.end) === Date.parse(stamp(day, time.endMinute))
  );
}

function overlapsRemoteTime(day: Date, time: TimeEntry, remote: { start: string; end: string | null }) {
  const start = Date.parse(stamp(day, time.startMinute));
  const end = Date.parse(stamp(day, time.endMinute));
  const remoteStart = Date.parse(remote.start);
  const remoteEnd = remote.end === null ? Number.POSITIVE_INFINITY : Date.parse(remote.end);
  return start < remoteEnd && end > remoteStart;
}

async function resolveSquad(project: Project, day: string, flags: Flags): Promise<number> {
  const config = readConfig().pythagora;
  const squads = (await getDailyOverview(day)).projects.filter((squad) => squad.status === "active");
  const existing = config?.squadMappings?.[project.id];
  if (existing && squads.some((squad) => squad.squad_id === existing)) return existing;

  const match = squads.filter((squad) => squad.squad_name.trim().toLocaleLowerCase() === project.name.trim().toLocaleLowerCase());
  let squadId: number;
  if (match.length === 1) squadId = match[0]!.squad_id;
  else if (flags.json || !process.stdin.isTTY) {
    throw new Error(`No Pythagora squad is mapped to "${project.name}". Run: workbench config pythagora map`);
  } else {
    squadId = await selectOne(
      `Choose the Pythagora squad for "${project.name}"`,
      squads.map((squad) => ({
        detail: `squad ${squad.squad_id}`,
        name: squad.squad_name,
        value: squad.squad_id
      }))
    );
  }
  writeConfig({
    pythagora: {
      ...readConfig().pythagora,
      squadMappings: { ...(readConfig().pythagora?.squadMappings ?? {}), [project.id]: squadId }
    }
  });
  return squadId;
}

async function loadSource(flags: Flags, date: Date): Promise<DailySource> {
  return withDb(async (db) => {
    const project = await resolveProject(db, flags);
    const day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const daily = (await listDailies(db, project.id)).find((item) => item.day.getTime() === day.getTime());
    return { entries: daily ? await listTimes(db, [daily.id]) : [], project, daily };
  });
}

async function sync(args: string[], flags: Flags) {
  if (!readConfig().pythagora?.session) throw new Error("Pythagora is not connected. Run: workbench config pythagora login");
  const day = dateFromArg(flags.date ?? args[0]);
  const target = isoDay(day);
  const { entries, project, daily } = await loadSource(flags, day);
  if (!daily)
    throw new Error(
      `No Workbench daily exists for ${target} in "${project.name}". Create it with: workbench daily add ${brDate(day)} --project "${project.name}"`
    );
  const squadId = await resolveSquad(project, target, flags);
  const yesterday = previousDayText(day);
  const remoteDay = await getDaily(squadId, target).catch((error: unknown) => {
    if (error instanceof PythagoraApiError && error.status === 404) return { entry: null };
    throw error;
  });
  const alreadySubmittedDaily = Boolean(remoteDay.entry);
  const remoteTimes = await getTimesForDay(target);
  const pendingTimes = entries.filter((entry) => !remoteTimes.some((remote) => sameRemoteTime(remote, day, entry, squadId)));
  const futureEntry = pendingTimes.find((entry) => Date.parse(stamp(day, entry.endMinute)) > Date.now());
  if (futureEntry)
    throw new Error(
      `The ${brDate(day)} hours ending at ${Math.floor(futureEntry.endMinute / 60)}:${String(futureEntry.endMinute % 60).padStart(2, "0")} are in the future; correct the Workbench entry before syncing`
    );
  const overlappingEntry = pendingTimes.find((entry) => remoteTimes.some((remote) => overlapsRemoteTime(day, entry, remote)));
  if (overlappingEntry)
    throw new Error(
      `A Workbench interval overlaps an existing Pythagora timesheet entry on ${brDate(day)}; resolve the overlap before syncing`
    );

  summary(`Pythagora sync · ${target}`, [
    { detail: project.name, name: "project" },
    { detail: String(squadId), name: "squad" },
    { detail: alreadySubmittedDaily ? "already submitted; will skip" : "will submit", name: "daily" },
    { name: "yesterday field", detail: yesterday },
    { detail: daily.content, name: "today field" },
    { detail: `${pendingTimes.length} new of ${entries.length} local entries`, name: "hours" }
  ]);
  if (!flags.force) {
    if (!process.stdin.isTTY)
      throw new Error("This command sends records to Pythagora; use --force to confirm a non-interactive run");
    if (!(await askConfirm("Enviar esta daily e estes lançamentos para o Pythagora?", true))) return info("cancelled");
  }

  if (!alreadySubmittedDaily) {
    await submitDaily({ today: daily.content, squad_id: squadId, need_help: false, blockers: "", day: target, yesterday });
    info("Daily submitted");
  }
  let sent = 0;
  const alreadySubmittedHours = entries.length - pendingTimes.length;
  for (const entry of pendingTimes) {
    await submitTime({
      description: entry.description || `Lançado pelo Workbench · ${project.name}`,
      tz: Intl.DateTimeFormat().resolvedOptions().timeZone || "America/Sao_Paulo",
      work_type: entry.kind === TimeKind.OVERTIME ? "extra" : "regular",
      start: stamp(day, entry.startMinute),
      end: stamp(day, entry.endMinute),
      request_id: requestId(entry.id),
      squad_id: squadId
    });
    sent++;
  }
  summary("Pythagora sync complete", [
    { detail: alreadySubmittedDaily ? "already existed" : "sent", name: "daily" },
    { detail: `${sent} sent`, name: "hours" },
    ...(alreadySubmittedHours > 0 ? [{ detail: String(alreadySubmittedHours), name: "hours already present" }] : [])
  ]);
}

export const syncCommand = defineCommand({
  description: "send today's saved daily and hour entries to Pythagora: sync [DD/MM/YYYY] [--project]",
  name: "sync",
  run: sync
});
