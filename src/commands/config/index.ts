import type { Command } from "../../lib/command";

import { pythagora } from "./pythagora";
import { drive } from "./drive";
import { agent } from "./agent";
import { menu } from "./menu";
import { show } from "./show";

export const configCommands: Command[] = [menu, agent, drive, pythagora, show];
