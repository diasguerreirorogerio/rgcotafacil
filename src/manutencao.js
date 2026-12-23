'use strict';

// Cuidados com o banco: cópia de segurança diária e limpeza do que já venceu.

const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

const DAY = 24 * 60 * 60 * 1000;
const NAME = /^cotafacil-\d{4}-\d{2}-\d{2}-\d{6}\.db$/;

const stamp = (d) => d.toISOString().slice(0, 19).replace('T', '-').replace(/:/g, '');

/**
 * dir: pasta das cópias. keep: quantas guardar (0 desliga).
 * A cópia é feita pelo próprio SQLite, com o sistema no ar: copiar o arquivo na mão pode perder o que ainda está no -wal.
 */
function backupService(db, { dir, keep = 7, now = () => new Date() } = {}) {
  let running = null;
  let error = null;

  const list = () => {
    let names = [];
    try { names = fs.readdirSync(dir); } catch { return []; }
    return names.filter((n) => NAME.test(n)).sort().reverse().map((name) => {
      const st = fs.statSync(path.join(dir, name));
      return { name, size: st.size, at: new Date(st.mtimeMs) };
    });
  };

  async function make() {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, `cotafacil-${stamp(now())}.db`);
    const tmp = `${file}.tmp`;
    fs.rmSync(tmp, { force: true });
    try {
      await db.backup(tmp);
      fs.chmodSync(tmp, 0o600);
      // Confere a cópia antes de contar com ela, e deixa tudo num arquivo só.
      const copy = new Database(tmp);
      try {
        copy.pragma('journal_mode = DELETE');
        const check = copy.pragma('quick_check', { simple: true });
        if (check !== 'ok') throw new Error(`A cópia saiu com defeito: ${check}`);
      } finally { copy.close(); }
      fs.renameSync(tmp, file);
    } catch (err) {
      fs.rmSync(tmp, { force: true });
      throw err;
    }
    // Só apaga as cópias antigas depois que a nova está pronta.
    for (const old of list().slice(Math.max(keep, 1))) fs.rmSync(path.join(dir, old.name), { force: true });
    return file;
  }

  /** Faz uma cópia agora. Duas chamadas juntas fazem uma cópia só. */
  function run() {
    if (!running) {
      running = make()
        .then((file) => { error = null; return file; }, (err) => { error = err.message; throw err; })
        .finally(() => { running = null; });
    }
    return running;
  }

  return {
    run, list,
    /** Caminho da cópia mais nova, ou null. */
    latest: () => { const f = list()[0]; return f ? path.join(dir, f.name) : null; },
    /** Faz a cópia se a última tem mais de um dia. Devolve o arquivo, ou null se não era hora. */
    async runIfDue() {
      if (!keep) return null;
      const last = list()[0];
      if (last && now().getTime() - last.at.getTime() < DAY) return null;
      return run();
    },
    status() {
      const files = list();
      return {
        enabled: keep > 0, dir, keep, count: files.length, last: files[0] || null, error,
        late: keep > 0 && !!files[0] && now().getTime() - files[0].at.getTime() > 2 * DAY,
      };
    },
  };
}

/** Apaga logins, códigos e links vencidos e atualiza as estatísticas que o SQLite usa para escolher os índices. */
function cleanup(db, now = Date.now()) {
  const removed = db.transaction(() => ['sessions', 'login_codes', 'login_challenges', 'email_tokens', 'email_changes']
    .reduce((n, table) => n + db.prepare(`DELETE FROM ${table} WHERE expires_at <= ?`).run(now).changes, 0))();
  db.pragma('optimize');
  return removed;
}

/** Pasta e quantidade de cópias, pelas variáveis de ambiente. */
function backupConfigFromEnv(env, dbPath) {
  const n = Number(env.BACKUP_KEEP);
  const keep = env.BACKUP_KEEP === undefined || env.BACKUP_KEEP === '' || !Number.isInteger(n) || n < 0 ? 7 : n;
  return { dir: path.resolve(env.BACKUP_DIR || path.join(path.dirname(path.resolve(dbPath)), 'backups')), keep };
}

module.exports = { backupService, cleanup, backupConfigFromEnv };
