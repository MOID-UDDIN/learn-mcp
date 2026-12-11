/**
 * scripts/verify_seed.mjs — Verify seeded data counts on a Neon branch.
 * Run: node scripts/verify_seed.mjs
 * Uses STEP_18_PROD_OWNER_DATABASE_URL from .env.neon.
 */
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const __dir = dirname(fileURLToPath(import.meta.url));
const req = createRequire(import.meta.url);
const { Client } = req('pg');

async function loadVars() {
  const t = await readFile(resolve(__dir, '../.env.neon'), 'utf8').catch(() => '');
  for (const l of t.split(/\r?\n/)) {
    const tr = l.trim(); if (!tr || tr.startsWith('#')) continue;
    const eq = tr.indexOf('='); if (eq < 1) continue;
    const k = tr.slice(0, eq).trim(); let v = tr.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (!(k in process.env)) process.env[k] = v;
  }
}
await loadVars();

const org = process.env.STEP_18_VERIFY_ORG_ID;
if (!org) { console.error('ERROR: STEP_18_VERIFY_ORG_ID not set'); process.exit(1); }

const urlKey = process.env.VERIFY_ENV === 'prod' ? 'STEP_18_PROD_OWNER_DATABASE_URL' : 'STEP_18_TEST_OWNER_DATABASE_URL';
const url = process.env[urlKey];
if (!url) { console.error('ERROR: ' + urlKey + ' not set'); process.exit(1); }

const c = new Client({ connectionString: url, connectionTimeoutMillis: 10000, statement_timeout: 15000 });
c.on('error', () => {});
await c.connect();

const orders = await c.query('SELECT COUNT(*) AS cnt FROM sales.orders WHERE org_id=$1', [org]);
const items  = await c.query('SELECT COUNT(*) AS cnt FROM sales.order_items WHERE org_id=$1', [org]);
const rev    = await c.query(`
  SELECT SUM(oi.unit_price * oi.quantity)::numeric(14,2) AS total
  FROM sales.orders o
  JOIN sales.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
  WHERE o.org_id = $1`, [org]);
const flat   = await c.query('SELECT COUNT(*) AS cnt FROM staging.flat_sales WHERE org_id=$1', [org]);
const dupes  = await c.query(`
  SELECT COUNT(*) AS cnt FROM (
    SELECT order_id, product_id FROM staging.flat_sales
    WHERE org_id=$1 GROUP BY order_id, product_id HAVING COUNT(*) > 1
  ) dup`, [org]);

console.log('orders:           ' + orders.rows[0].cnt);
console.log('order_items:      ' + items.rows[0].cnt);
console.log('total_revenue:    ' + rev.rows[0].total);
console.log('flat_sales_rows:  ' + flat.rows[0].cnt);
console.log('flat_sales_dupes: ' + dupes.rows[0].cnt);

const ordersOk = Number(orders.rows[0].cnt) === 45;
const itemsOk  = Number(items.rows[0].cnt)  === 57;
const revOk    = Math.abs(Number(rev.rows[0].total) - 31451.50) < 0.01;
const dupesOk  = Number(dupes.rows[0].cnt)  === 0;

console.log('');
console.log('orders=45:        ' + (ordersOk ? 'PASS' : 'FAIL'));
console.log('order_items=57:   ' + (itemsOk  ? 'PASS' : 'FAIL'));
console.log('revenue=31451.50: ' + (revOk    ? 'PASS' : 'FAIL'));
console.log('no_flat_dupes:    ' + (dupesOk  ? 'PASS' : 'FAIL'));
console.log('');
console.log('OVERALL: ' + (ordersOk && itemsOk && revOk && dupesOk ? 'PASS' : 'FAIL'));

await c.end();
process.exit(ordersOk && itemsOk && revOk && dupesOk ? 0 : 1);
