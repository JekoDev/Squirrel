import { createHmac, randomBytes } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { Client } from 'pg';
import { openTotp, sealTotp, totpKey } from './totp.ts';

type Row = { tenant_id: string; id: string; totp_secret: string; totp_step: number | string };
type Store = {
  identity: string;
  rows: () => AsyncGenerator<Row>;
  update: (row: Row, next: string) => Promise<void>;
};

async function rotate(store: Store, previous: Buffer, next: Buffer, confirmation?: string) {
  const plan = createHmac('sha256', previous).update('squirrel:rotate:v1').update(next).update(store.identity);
  const checkKey = randomBytes(32);
  async function verify(key: Buffer, preview: boolean) {
    const check = createHmac('sha256', checkKey);
    let count = 0;
    for await (const row of store.rows()) {
      if (!row.totp_secret || row.totp_step == null || !Number.isSafeInteger(Number(row.totp_step)) || Number(row.totp_step) < 0)
        throw new Error('Invalid factor state');
      const secret = openTotp(key, row.totp_secret, { tenantId: row.tenant_id, id: row.id });
      const metadata = JSON.stringify([row.tenant_id, row.id, String(row.totp_step)]);
      check.update(metadata).update(secret);
      secret.fill(0);
      if (preview) plan.update(metadata).update(row.totp_secret);
      count++;
    }
    return { count, digest: check.digest('hex') };
  }
  const before = await verify(previous, true);
  const fingerprint = plan.digest('hex');
  if (confirmation === undefined) return { status: 'preview', count: before.count, fingerprint };
  if (confirmation !== fingerprint) throw new Error('Preview changed');
  for await (const row of store.rows()) {
    const subject = { tenantId: row.tenant_id, id: row.id };
    const secret = openTotp(previous, row.totp_secret, subject);
    const sealed = sealTotp(next, secret, subject);
    secret.fill(0);
    await store.update(row, sealed);
  }
  const after = await verify(next, false);
  if (after.count !== before.count || after.digest !== before.digest) throw new Error('Verification failed');
  return { status: 'rotated', count: after.count };
}

const columns = 'tenant_id, id, totp_secret, totp_step';
const enrolled = '(totp_secret IS NOT NULL OR totp_step IS NOT NULL)';
const order = 'ORDER BY tenant_id, id LIMIT 256';

async function sqlite(path: string, work: (store: Store) => ReturnType<typeof rotate>, apply: boolean) {
  const file = realpathSync(path);
  const db = new DatabaseSync(file, { readOnly: !apply });
  try {
    db.exec(apply ? 'BEGIN IMMEDIATE' : 'BEGIN');
    const page = db.prepare(`SELECT ${columns} FROM user_accounts WHERE ${enrolled}
      AND (? IS NULL OR (tenant_id, id) > (?, ?)) ${order}`);
    const result = await work({
      identity: 'sqlite:' + file,
      async *rows() {
        let last: Row | undefined;
        for (;;) {
          const batch = page.all(last?.tenant_id ?? null, last?.tenant_id ?? null, last?.id ?? null) as Row[];
          if (!batch.length) return;
          yield* batch;
          last = batch.at(-1);
        }
      },
      async update(row, next) {
        const updated = db.prepare('UPDATE user_accounts SET totp_secret = ? WHERE tenant_id = ? AND id = ? AND totp_secret = ?')
          .run(next, row.tenant_id, row.id, row.totp_secret);
        if (updated.changes !== 1) throw new Error('Concurrent change');
      },
    });
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* No open transaction. */ }
    throw error;
  } finally { db.close(); }
}

async function postgres(url: string, work: (store: Store) => ReturnType<typeof rotate>, apply: boolean) {
  const target = new URL(url);
  const db = new Client({ connectionString: url, connectionTimeoutMillis: 5000 });
  await db.connect();
  try {
    await db.query(apply ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    // Refuse a filtered result, even if the calling role can see one tenant.
    await db.query('SET LOCAL row_security = off');
    await db.query("SET LOCAL lock_timeout = '5s'");
    if (apply) await db.query('LOCK TABLE public.user_accounts IN SHARE ROW EXCLUSIVE MODE');
    const result = await work({
      identity: 'postgres:' + target.host + target.pathname,
      async *rows() {
        let last: Row | undefined;
        for (;;) {
          const batch: Row[] = (await db.query<Row>(`SELECT ${columns} FROM public.user_accounts WHERE ${enrolled}
            AND ($1::text IS NULL OR (tenant_id, id) > ($1, $2)) ${order}`,
          [last?.tenant_id ?? null, last?.id ?? null])).rows;
          if (!batch.length) return;
          yield* batch;
          last = batch.at(-1);
        }
      },
      async update(row, next) {
        const changed = await db.query(`UPDATE public.user_accounts SET totp_secret=$1
          WHERE tenant_id=$2 AND id=$3 AND totp_secret=$4`, [next, row.tenant_id, row.id, row.totp_secret]);
        if (changed.rowCount !== 1) throw new Error('Concurrent change');
      },
    });
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally { await db.end(); }
}

export async function rotateAuthenticatorKey(env: NodeJS.ProcessEnv, args: string[]) {
  if (args.length && (args.length !== 2 || args[0] !== '--apply' || !/^[a-f0-9]{64}$/.test(args[1] ?? '')))
    throw new Error('Expected no arguments or --apply fingerprint');
  const previous = totpKey(env.SQUIRREL_TOTP_KEY);
  const next = totpKey(env.SQUIRREL_NEXT_TOTP_KEY);
  if (!previous || !next || previous.equals(next)) throw new Error('Two different keys required');
  const work = (store: Store) => rotate(store, previous, next, args[1]);
  if (env.SQUIRREL_RUNTIME_DATABASE_URL) throw new Error('Use a separate maintenance environment');
  const path = env.SQUIRREL_DB_PATH;
  const url = env.SQUIRREL_MIGRATOR_DATABASE_URL;
  if (env.SQUIRREL_DB_DRIVER === 'sqlite' && path && !url) return sqlite(path, work, !!args.length);
  if (env.SQUIRREL_DB_DRIVER === 'postgres' && url && !path) return postgres(url, work, !!args.length);
  throw new Error('Specify one database');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  rotateAuthenticatorKey(process.env, process.argv.slice(2)).then(
    result => console.info(JSON.stringify(result)),
    () => {
      console.error('Rotation failed. Check maintenance credentials, keys, database and preview fingerprint. Verify key state before restart.');
      process.exitCode = 1;
    },
  );
}
