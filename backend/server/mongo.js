'use strict';
/**
 * MongoDB as the database (used when the MONGO_URI setting is present).
 *
 * The game checks accounts on the spot for every move, purchase and login, so the server works
 * on a copy held in memory and MongoDB is the permanent record: everything is loaded when the
 * server starts, and every change is saved back within a moment. As before, run one server
 * process at a time.
 */
const fs = require('fs');

// what is kept: collection -> the columns that identify a row. (Login codes are short-lived and stay in memory.)
const TABLES = { users: ['id'], devices: ['token_hash'], friends: ['user_id', 'friend_id'] };
const SAVE_AFTER = 300; // ms after a change
const RETRY_AFTER = 5000; // ms after a failed save

async function connectMongo(uri) {
  const { MongoClient } = require('mongodb');
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 15000, appName: 'ludo-katte' });
  await client.connect();
  const named = /^mongodb(\+srv)?:\/\/[^/]+\/[^?]+/.test(uri); // the address says which database
  const db = client.db(named ? undefined : 'ludo');
  await db.command({ ping: 1 });
  return { client, db };
}

class MongoStore {
  /** @param db a MongoDB database (anything with collection(name).find / bulkWrite) */
  constructor(db, { log = console } = {}) {
    this.db = db;
    this.log = log;
    this.accounts = null;
    this.saved = {}; // collection -> Map(_id -> the row as last saved, as JSON)
    this.dirty = new Set(); // collections with changes not saved yet
    this.timer = null;
    this.saving = null;
  }

  key(table, row) {
    return TABLES[table].map((k) => row[k]).join('>');
  }

  snapshot(table) {
    return new Map(this.accounts.all(`SELECT * FROM ${table}`).map((row) => [this.key(table, row), JSON.stringify(row)]));
  }

  /**
   * Fill the working copy from MongoDB and start saving changes to it. If MongoDB has no
   * accounts yet and `importFile` (the database file used before) exists, its accounts are
   * copied over once, so nobody loses anything in the move.
   */
  async load(accounts, { importFile } = {}) {
    this.accounts = accounts;
    for (const table of Object.keys(TABLES)) {
      const columns = accounts.all(`PRAGMA table_info(${table})`).map((c) => c.name);
      for (const doc of await this.db.collection(table).find({}).toArray()) {
        const use = columns.filter((c) => doc[c] !== undefined);
        accounts.run(`INSERT OR REPLACE INTO ${table} (${use.join(', ')}) VALUES (${use.map(() => '?').join(', ')})`, ...use.map((c) => doc[c]));
      }
      this.saved[table] = this.snapshot(table);
    }

    let imported = 0;
    if (this.saved.users.size === 0 && importFile && importFile !== ':memory:' && fs.existsSync(importFile)) {
      try {
        accounts.db.exec(`ATTACH DATABASE '${importFile.replace(/'/g, "''")}' AS old`);
        for (const table of Object.keys(TABLES)) accounts.db.exec(`INSERT OR IGNORE INTO main.${table} SELECT * FROM old.${table}`);
        accounts.db.exec('DETACH DATABASE old');
        imported = accounts.get('SELECT COUNT(*) AS n FROM users').n;
      } catch (err) {
        this.log.error('[mongo] could not copy the old database file:', err.message);
      }
      for (const table of Object.keys(TABLES)) this.dirty.add(table);
      await this.flush();
    }

    accounts.onWrite = (sql) => this.touch(sql);
    return { accounts: accounts.get('SELECT COUNT(*) AS n FROM users').n, imported };
  }

  /** Called after every change to the working copy. */
  touch(sql) {
    const m = /^\s*(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|UPDATE|DELETE\s+FROM)\s+(\w+)/i.exec(sql);
    if (!m || !TABLES[m[1]]) return;
    this.dirty.add(m[1]);
    this.schedule(SAVE_AFTER);
  }

  schedule(ms) {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush().catch((err) => this.log.error('[mongo]', err.message));
    }, ms);
    this.timer.unref();
  }

  /** Save everything that changed. Resolves when MongoDB has it (or the attempt failed and is queued again). */
  async flush() {
    clearTimeout(this.timer);
    this.timer = null;
    while (this.saving) await this.saving;
    if (!this.dirty.size) return;
    this.saving = this.save().finally(() => (this.saving = null));
    await this.saving;
  }

  async save() {
    const tables = [...this.dirty];
    this.dirty.clear();
    for (const table of tables) {
      const now = this.snapshot(table);
      const before = this.saved[table];
      const ops = [];
      for (const [id, json] of now) {
        if (before.get(id) !== json) ops.push({ replaceOne: { filter: { _id: id }, replacement: JSON.parse(json), upsert: true } });
      }
      for (const id of before.keys()) {
        if (!now.has(id)) ops.push({ deleteOne: { filter: { _id: id } } });
      }
      if (!ops.length) continue;
      try {
        await this.db.collection(table).bulkWrite(ops, { ordered: false });
        this.saved[table] = now;
      } catch (err) {
        this.log.error(`[mongo] could not save ${table} — will try again:`, err.message);
        this.dirty.add(table);
        this.schedule(RETRY_AFTER);
      }
    }
  }
}

module.exports = { connectMongo, MongoStore, TABLES };
