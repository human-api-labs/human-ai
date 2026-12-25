import pg from 'pg';
import { z } from 'zod';
import { fail } from './domain.js';

export const pool = process.env.DATABASE_URL ? new pg.Pool({ connectionString: process.env.DATABASE_URL }) : null;
const ready = pool ? pool.query('CREATE TABLE IF NOT EXISTS human_tasks (id uuid PRIMARY KEY, payload jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())').then(() => true).catch(() => false) : Promise.resolve(false);
export async function requireDb() { if (!pool || !(await ready)) fail(503, 'database_unavailable'); }
export async function healthy() { try { await requireDb(); await pool.query('SELECT 1'); return true; } catch { return false; } }
export async function insert(task) {
  await requireDb();
  await pool.query('INSERT INTO human_tasks(id,payload) VALUES($1,$2)', [task.id, JSON.stringify(task)]);
}
export async function find(id) {
  if (!z.string().uuid().safeParse(id).success) return null;
  await requireDb();
  return (await pool.query('SELECT payload FROM human_tasks WHERE id=$1', [id])).rows[0]?.payload || null;
}
export async function list() {
  await requireDb();
  return (await pool.query('SELECT payload FROM human_tasks ORDER BY updated_at DESC LIMIT 200')).rows.map(row => row.payload);
}
export async function metricRows() {
  await requireDb();
  // Select only measurement fields: no full task text, credentials or notes.
  return (await pool.query(`SELECT jsonb_build_object(
    'task', left(payload->>'task',6), 'created_at',payload->'created_at',
    'discovery_source',payload->'discovery_source', 'budget',payload->'budget',
    'operator_review',jsonb_build_object('kind',payload->'operator_review'->'kind','qualification',payload->'operator_review'->'qualification'),
    'offer',jsonb_build_object('id',payload->'offer'->'id','amount_minor',payload->'offer'->'amount_minor','currency',payload->'offer'->'currency'),
    'offer_acceptance',payload->'offer_acceptance',
    'customer_feedback',jsonb_build_object('assessment',payload->'customer_feedback'->'assessment','offer_id',payload->'customer_feedback'->'offer_id'),
    'payment',jsonb_build_object('status',payload->'payment'->'status','environment',payload->'payment'->'environment')
  ) AS payload FROM human_tasks`)).rows.map(row => ({ ...row.payload, offer: row.payload.offer?.id ? row.payload.offer : null }));
}
export async function update(id, action) {
  if (!z.string().uuid().safeParse(id).success) fail(404, 'task_not_found');
  await requireDb();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL statement_timeout = '35000'");
    const task = (await client.query('SELECT payload FROM human_tasks WHERE id=$1 FOR UPDATE', [id])).rows[0]?.payload;
    if (!task) fail(404, 'task_not_found');
    const result = await action(task);
    await client.query('UPDATE human_tasks SET payload=$2,updated_at=now() WHERE id=$1', [id, JSON.stringify(task)]);
    await client.query('COMMIT');
    return result;
  } catch (error) { await client.query('ROLLBACK'); throw error; }
  finally { client.release(); }
}
export async function findPayment(orderId, captureId) {
  await requireDb();
  return (await pool.query("SELECT id FROM human_tasks WHERE ($1::text IS NOT NULL AND payload->'payment'->>'order_id'=$1) OR ($2::text IS NOT NULL AND payload->'payment'->>'capture_id'=$2) LIMIT 1", [orderId || null, captureId || null])).rows[0]?.id;
}
