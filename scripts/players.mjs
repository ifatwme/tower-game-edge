#!/usr/bin/env node
// Moderation of player names in the records database.
//
//   node scripts/players.mjs list
//   node scripts/players.mjs rename "<old name>" "<new name>"
//   node scripts/players.mjs remove "<name>"          (deletes the player and all their records)
//
// DATA_DIR selects the database (same variable as the server; default ./data).

import { join } from "node:path";

import { Records } from "../server/records.js";

const [cmd, a, b] = process.argv.slice(2);
const db = new Records(join(process.env.DATA_DIR || "data", "records.sqlite"));
let code = 0;
switch (cmd) {
  case "list":
    console.table(db.list());
    break;
  case "rename": {
    const r = db.rename(a ?? "", b ?? "");
    console.log(r.ok ? `renamed "${a}" -> "${b}"` : `error: ${r.error}`);
    code = r.ok ? 0 : 1;
    break;
  }
  case "remove": {
    const r = db.remove(a ?? "");
    console.log(r.ok ? `removed "${a}"` : `error: ${r.error}`);
    code = r.ok ? 0 : 1;
    break;
  }
  default:
    console.log("usage: players.mjs list | rename <old> <new> | remove <name>");
    code = 2;
}
db.close();
process.exit(code);
