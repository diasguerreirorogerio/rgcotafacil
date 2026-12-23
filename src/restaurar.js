'use strict';
// Volta uma cópia de segurança. Desligue o sistema antes.
// Uso:
//   npm run restaurar                          lista as cópias deste servidor e as de fora
//   npm run restaurar -- ultima                volta a cópia mais nova deste servidor
//   npm run restaurar -- nome-ou-caminho.db    volta uma cópia escolhida (aceita também a cifrada, .cfcopia)
//   npm run restaurar -- --fora ultima         baixa e volta a cópia mais nova de fora do servidor (ou o nome dela)
// Pede para digitar RESTAURAR; com --sim, não pergunta.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline/promises');
const { backupService, backupConfigFromEnv } = require('./manutencao');
const { offsiteConfigFromEnv, offsiteService } = require('./copia-fora');
const { isSealed, openFile } = require('./core/copyfile');
const { inspectCopy, databaseInUse, restore } = require('./restauracao');

const mb = (n) => `${(n / 1048576).toFixed(1).replace('.', ',')} MB`;

async function main() {
  const args = process.argv.slice(2);
  const yes = args.includes('--sim');
  const remote = args.includes('--fora');
  const choice = args.find((a) => !a.startsWith('--'));
  const dbPath = process.env.DATABASE_PATH || 'data/cotafacil.db';
  const { dir, keep } = backupConfigFromEnv(process.env, dbPath);
  const local = backupService(null, { dir, keep }).list();
  const offsite = offsiteService({ config: offsiteConfigFromEnv(process.env), dir });
  if (remote && !offsite) throw new Error('A cópia fora do servidor não está configurada (BACKUP_S3_*).');
  if (remote && offsite.error) throw new Error(offsite.error);

  if (!choice) {
    console.log(`Cópias neste servidor (${dir}):`);
    console.log(local.length ? local.map((c) => `  ${c.name}  ${mb(c.size)}`).join('\n') : '  nenhuma');
    if (offsite && !offsite.error) {
      const list = await offsite.list();
      console.log('Cópias fora do servidor (use --fora):');
      console.log(list.length ? list.slice(0, 40).map((c) => `  ${c.name}  ${mb(c.size)}`).join('\n') : '  nenhuma');
    }
    console.log('\nPara voltar a mais nova: npm run restaurar -- ultima');
    return;
  }
  // Descobre isso antes de baixar ou perguntar qualquer coisa.
  if (databaseInUse(dbPath)) throw new Error('O sistema está ligado. Desligue antes de restaurar (no Docker: docker compose stop).');

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'cotafacil-'));
  try {
    let source; let label;
    if (remote) {
      const list = await offsite.list();
      const pick = choice === 'ultima' ? list[0] : list.find((c) => c.name === choice);
      if (!pick) throw new Error('Não achei essa cópia fora do servidor.');
      label = pick.name;
      source = path.join(work, 'copia.db');
      console.log(`Baixando ${label}...`);
      await offsite.fetch(label, source);
    } else {
      const file = choice === 'ultima' ? (local[0] && path.join(dir, local[0].name))
        : [path.join(dir, path.basename(choice)), choice].find((f) => fs.existsSync(f));
      if (!file) throw new Error('Não achei essa cópia.');
      label = path.basename(file);
      source = file;
      if (isSealed(file)) {
        source = path.join(work, 'copia.db');
        await openFile(file, source, process.env.BACKUP_PASSWORD || '');
      }
    }
    const look = path.join(work, 'conferir.db');
    fs.copyFileSync(source, look);
    const info = inspectCopy(look);
    fs.rmSync(look, { force: true });
    console.log(`Cópia ${label}: ${info.shops} loja(s) e ${info.quotes} cotação(ões).`);
    console.log('Tudo o que foi feito no sistema depois dessa cópia sai do ar. O banco de agora fica guardado na pasta das cópias.');
    if (!yes) {
      if (!process.stdin.isTTY) throw new Error('Sem teclado para confirmar. Use --sim se tiver certeza.');
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      const answer = await rl.question('Digite RESTAURAR para continuar: ');
      rl.close();
      if (answer.trim().toUpperCase() !== 'RESTAURAR') { console.log('Nada foi mudado.'); return; }
    }
    const r = restore({ source, dbPath, dir });
    console.log(`Pronto: a cópia ${label} está no lugar.${r.saved ? ` O banco de antes ficou em ${r.saved}.` : ''} Ligue o sistema de novo.`);
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
}

main().catch((err) => { console.error(`Não restaurei: ${err.message}`); process.exitCode = 1; });
