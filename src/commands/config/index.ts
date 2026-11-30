import type { Command } from "../../lib/command";

import { pythagora } from "./pythagora";
import { drive } from "./drive";
import { menu } from "./menu";
import { agent } from "./agent";
import { show } from "./show";

export const configCommands: Command[] = [menu, agent, drive, pythagora, show];
