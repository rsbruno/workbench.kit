import type { Command } from "../../lib/command";

import { syncCommand } from "./sync";

export const pythagoraCommands: Command[] = [syncCommand];
