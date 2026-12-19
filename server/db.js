// ログの保存先（Node標準のSQLite）。ファイルは data/trainer.db。

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export function openDb(file) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY,
      started_at TEXT NOT NULL,
      ended_at TEXT,
      current_exercise TEXT,
      exercise_started_at TEXT,
      pending_weight REAL,
      pending_per_hand INTEGER
    );
    CREATE TABLE IF NOT EXISTS sets (
      id INTEGER PRIMARY KEY,
      session_id INTEGER NOT NULL REFERENCES sessions(id),
      exercise TEXT NOT NULL,
      part TEXT NOT NULL,
      set_no INTEGER NOT NULL,
      reps INTEGER,
      weight REAL,
      per_hand INTEGER NOT NULL DEFAULT 0,
      seconds INTEGER,
      raw_text TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sets_session ON sets(session_id);
    CREATE TABLE IF NOT EXISTS utterances (
      id INTEGER PRIMARY KEY,
      session_id INTEGER,
      text TEXT NOT NULL,
      actions TEXT,
      source TEXT NOT NULL,
      reply TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS custom_exercises (
      name TEXT PRIMARY KEY,
      part TEXT NOT NULL DEFAULT 'その他'
    );
    CREATE TABLE IF NOT EXISTS menus (
      date TEXT PRIMARY KEY,
      json TEXT NOT NULL,
      source TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS brain_results (
      id INTEGER PRIMARY KEY,
      game TEXT NOT NULL,
      level INTEGER NOT NULL,
      correct INTEGER NOT NULL,
      total INTEGER NOT NULL,
      ms INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS brain_game ON brain_results(game, id);
    CREATE TABLE IF NOT EXISTS crosswords (
      date TEXT PRIMARY KEY,
      json TEXT NOT NULL,
      filled TEXT NOT NULL,
      solved_at TEXT,
      revealed INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
  `);
  return db;
}
