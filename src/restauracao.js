'use strict';

// Volta uma cópia de segurança para o lugar do banco, com as conferências que evitam piorar uma emergência.

const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { MIGRATIONS } = require('./db');

/** Confere se o arquivo é um banco inteiro do Cota Fácil que esta versão sabe abrir. Devolve um resumo do que tem dentro. */
function inspectCopy(file) {
  let db;
  try {
    db = new Database(file, { fileMustExist: true });
    db.pragma('journal_mode = DELETE');
    if (db.pragma('integrity_check', { simple: true }) !== 'ok') throw new Error('estragada');
  } catch {
    if (db) db.close();
    throw new Error('Esta cópia está estragada ou não é um banco. Escolha outra.');
  }
  try {
    const has = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
    if (!has('users') || !has('quotes')) throw new Error('Este arquivo é um banco, mas não é do Cota Fácil.');
    const version = db.pragma('user_version', { simple: true });
    if (version > MIGRATIONS.length) throw new Error('Esta cópia é de uma versão mais nova do sistema. Atualize o sistema antes de restaurar.');
    return {
      version,
      shops: version >= 2 && db.pragma('table_info(users)').some((c) => c.name === 'owner_id')
        ? db.prepare('SELECT COUNT(*) AS c FROM users WHERE owner_id IS NULL').get().c : db.prepare('SELECT COUNT(*) AS c FROM users').get().c,
      quotes: db.prepare('SELECT COUNT(*) AS c FROM quotes').get().c,
    };
  } finally { db.close(); }
}

/** O sistema está ligado usando este banco? Aproveita para juntar no arquivo o que estava no -wal. */
function databaseInUse(dbPath) {
  if (!fs.existsSync(dbPath)) return false;
  let db;
  try {
    db = new Database(dbPath, { timeout: 500 });
    // Sair do modo WAL só dá certo quando ninguém mais está com o banco aberto.
    return db.pragma('journal_mode = DELETE', { simple: true }) !== 'delete';
  } catch (err) {
    if (/BUSY|LOCKED/.test(String(err.code))) return true;
    return false; // banco estragado: é um bom motivo para restaurar
  } finally { if (db) db.close(); }
}

const stamp = (d) => d.toISOString().slice(0, 19).replace('T', '-').replace(/:/g, '');

/**
 * Põe a cópia no lugar do banco. O banco atual não é apagado: vai para a pasta das cópias, como antes-de-restaurar-<data>.db.
 * Devolve { saved, info }.
 */
function restore({ source, dbPath, dir, now = new Date() }) {
  const target = path.resolve(dbPath);
  if (path.resolve(source) === target) throw new Error('Este é o banco em uso, não uma cópia.');
  if (databaseInUse(target)) throw new Error('O sistema está ligado. Desligue antes de restaurar (no Docker: docker compose stop).');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const fresh = `${target}.restaurando`;
  for (const f of ['', '-wal', '-shm', '-journal']) fs.rmSync(fresh + f, { force: true });
  try {
    // Trabalha numa cópia da cópia: o arquivo original nunca é mexido.
    fs.copyFileSync(source, fresh);
    fs.chmodSync(fresh, 0o600);
    const info = inspectCopy(fresh);
    let saved = null;
    if (fs.existsSync(target)) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      saved = path.join(dir, `antes-de-restaurar-${stamp(now)}.db`);
      for (const f of ['', '-wal', '-shm']) if (fs.existsSync(target + f)) fs.copyFileSync(target + f, saved + f);
      fs.chmodSync(saved, 0o600);
    }
    // O -wal do banco antigo não pode ficar ao lado do novo.
    for (const f of ['-wal', '-shm']) fs.rmSync(target + f, { force: true });
    fs.renameSync(fresh, target);
    return { saved, info };
  } catch (err) {
    for (const f of ['', '-wal', '-shm', '-journal']) fs.rmSync(fresh + f, { force: true });
    throw err;
  }
}

module.exports = { inspectCopy, databaseInUse, restore };
