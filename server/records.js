// Player names and all-time records, stored in one small SQLite file on the edge node.
//
// No accounts and no passwords: a player claims a unique public name and receives a random token in an
// HttpOnly cookie. Only the SHA-256 of the token is stored. Losing the cookie means picking a new name.
// Scores come exclusively from the edge's own simulation, so every record is verified by construction.

import { createHash, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const NAME_MIN = 3;
export const NAME_MAX = 16;
const BOARD_SIZE = 20;

// Names that would impersonate the game/operators, plus a short list of slurs and obvious abuse.
// (Kept deliberately small; moderation can rename or delete players with scripts/players.mjs.)
const RESERVED = ["admin", "administrator", "moderator", "mod", "edge", "edgenode", "system", "server", "root", "official", "support", "staff", "pastelskyline", "anonymous", "guest", "null", "undefined"];
const BLOCKED = ["fuck", "shit", "cunt", "nigg", "fagg", "nazi", "hitler", "whore", "bitch", "retard", "porn"];

/** Comparison key: case-insensitive, separators and common look-alike digits folded. */
export function nameKey(name) {
  return String(name)
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/[\s_.-]/g, "")
    .replace(/0/g, "o")
    .replace(/1/g, "i")
    .replace(/3/g, "e")
    .replace(/4/g, "a")
    .replace(/5/g, "s")
    .replace(/7/g, "t");
}

/** Normalise a requested name; returns {name, key} or {error}. */
export function validateName(raw) {
  if (typeof raw !== "string") return { error: "Enter a name." };
  const name = raw.normalize("NFKC").trim().replace(/\s+/g, " ");
  if (name.length < NAME_MIN || name.length > NAME_MAX) {
    return { error: `Names are ${NAME_MIN}–${NAME_MAX} characters.` };
  }
  if (!/^[\p{L}\p{N}][\p{L}\p{N} _.-]*$/u.test(name)) {
    return { error: "Use letters, digits, spaces, dot, dash or underscore, starting with a letter or digit." };
  }
  const key = nameKey(name);
  if (key.length < 2) return { error: "That name is too short." };
  if (RESERVED.includes(key) || BLOCKED.some((w) => key.includes(w))) {
    return { error: "Please choose a different name." };
  }
  return { name, key };
}

export function hashToken(token) {
  return createHash("sha256").update(token).digest("hex");
}

export class Records {
  constructor(file = ":memory:") {
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS players (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        name_key TEXT NOT NULL UNIQUE,
        token_hash TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        last_seen TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS runs (
        id INTEGER PRIMARY KEY,
        player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
        mode TEXT NOT NULL,
        score INTEGER NOT NULL,
        floors INTEGER NOT NULL,
        perfects INTEGER NOT NULL,
        max_combo INTEGER NOT NULL,
        reason TEXT NOT NULL,
        lag_comp INTEGER NOT NULL,
        net TEXT NOT NULL,
        seed INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS runs_board ON runs(mode, score DESC);
      CREATE INDEX IF NOT EXISTS runs_player ON runs(player_id, mode, score DESC);
    `);
    this.q = {
      insertPlayer: this.db.prepare(
        "INSERT INTO players (name, name_key, token_hash, created_at, last_seen) VALUES (?, ?, ?, ?, ?)",
      ),
      byKey: this.db.prepare("SELECT id FROM players WHERE name_key = ?"),
      byToken: this.db.prepare("SELECT id, name FROM players WHERE token_hash = ?"),
      touch: this.db.prepare("UPDATE players SET last_seen = ? WHERE id = ?"),
      insertRun: this.db.prepare(
        `INSERT INTO runs (player_id, mode, score, floors, perfects, max_combo, reason, lag_comp, net, seed, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ),
      // best run per player (earliest one wins a tie)
      board: this.db.prepare(`
        SELECT p.name AS name, r.score AS score, r.floors AS floors, r.perfects AS perfects, r.created_at AS at
        FROM runs r JOIN players p ON p.id = r.player_id
        WHERE r.mode = ? AND r.id = (
          SELECT r2.id FROM runs r2 WHERE r2.player_id = r.player_id AND r2.mode = r.mode
          ORDER BY r2.score DESC, r2.floors DESC, r2.id ASC LIMIT 1)
        ORDER BY r.score DESC, r.floors DESC, r.id ASC
        LIMIT ?`),
      best: this.db.prepare(
        "SELECT score, floors FROM runs WHERE player_id = ? AND mode = ? ORDER BY score DESC, floors DESC LIMIT 1",
      ),
      better: this.db.prepare(`
        SELECT COUNT(*) AS n FROM (
          SELECT player_id, MAX(score) AS s FROM runs WHERE mode = ? AND player_id != ? GROUP BY player_id
        ) WHERE s > ?`),
      deletePlayer: this.db.prepare("DELETE FROM players WHERE id = ?"),
      renamePlayer: this.db.prepare("UPDATE players SET name = ?, name_key = ? WHERE name_key = ?"),
      deleteByKey: this.db.prepare("DELETE FROM players WHERE name_key = ?"),
      list: this.db.prepare(`
        SELECT p.name, p.created_at, p.last_seen, COUNT(r.id) AS runs, MAX(r.score) AS best
        FROM players p LEFT JOIN runs r ON r.player_id = p.id GROUP BY p.id ORDER BY p.id`),
    };
  }

  /** Claim a name. Returns {player:{id,name}, token} or {error}. */
  register(rawName) {
    const v = validateName(rawName);
    if (v.error) return { error: v.error };
    if (this.q.byKey.get(v.key)) return { error: "That name is taken. Try another one." };
    const token = randomBytes(32).toString("base64url");
    const now = new Date().toISOString();
    try {
      const info = this.q.insertPlayer.run(v.name, v.key, hashToken(token), now, now);
      return { player: { id: Number(info.lastInsertRowid), name: v.name }, token };
    } catch {
      return { error: "That name is taken. Try another one." };
    }
  }

  /** Player for a cookie token, or null. */
  authenticate(token) {
    if (typeof token !== "string" || token.length < 20 || token.length > 100) return null;
    const row = this.q.byToken.get(hashToken(token));
    if (!row) return null;
    this.q.touch.run(new Date().toISOString(), row.id);
    return { id: Number(row.id), name: row.name };
  }

  /** Store a finished, edge-simulated run. Returns the player's standing afterwards. */
  saveRun(playerId, result, meta) {
    if (!result || result.assist || result.floors < 1) return { rank: null, ranked: false };
    const prev = this.q.best.get(playerId, result.mode);
    this._insertRun(playerId, result, meta);
    const best = this.q.best.get(playerId, result.mode);
    const rank = Number(this.q.better.get(result.mode, playerId, best.score).n) + 1;
    return {
      ranked: true,
      rank,
      best: { score: Number(best.score), floors: Number(best.floors) },
      personalBest: !prev || result.score > Number(prev.score),
    };
  }

  _insertRun(playerId, result, meta) {
    this.q.insertRun.run(
      playerId,
      result.mode,
      result.score,
      result.floors,
      result.perfects,
      result.maxCombo,
      result.reason,
      meta.lagComp ? 1 : 0,
      meta.net,
      result.seed,
      new Date().toISOString(),
    );
  }

  board(mode, limit = BOARD_SIZE) {
    return this.q.board.all(mode, limit).map((r) => ({
      name: r.name,
      score: Number(r.score),
      floors: Number(r.floors),
      perfects: Number(r.perfects),
      at: r.at,
    }));
  }

  bestOf(playerId, mode) {
    const b = this.q.best.get(playerId, mode);
    return b ? { score: Number(b.score), floors: Number(b.floors) } : null;
  }

  forget(playerId) {
    this.q.deletePlayer.run(playerId);
  }

  // moderation helpers (scripts/players.mjs)
  list() {
    return this.q.list.all();
  }

  // (the old name is matched by key only, so offensive names can be moderated away)
  rename(oldName, newName) {
    const n = validateName(newName);
    if (n.error) return { error: n.error };
    if (this.q.byKey.get(n.key)) return { error: "new name is taken" };
    const info = this.q.renamePlayer.run(n.name, n.key, nameKey(oldName));
    return info.changes ? { ok: true } : { error: "no such player" };
  }

  remove(name) {
    const info = this.q.deleteByKey.run(nameKey(name));
    return info.changes ? { ok: true } : { error: "no such player" };
  }

  close() {
    this.db.close();
  }
}
