import 'dotenv/config';
import pg from 'pg';

export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  // Serverless hosting can start many copies of the app, and each copy holds its own
  // connections. Keep the pool small so the database is never overwhelmed.
  max: Number(process.env.DB_POOL_MAX) || 5,
  // Neon closes idle connections. Drop ours first, never wait forever for a dead one, and
  // keep live ones alive. Without these a single query can silently hang for minutes.
  idleTimeoutMillis: 20000,
  connectionTimeoutMillis: 10000,
  query_timeout: 20000,
  keepAlive: true,
});

// An idle connection that the server closed raises an 'error' event. Unhandled, that would crash the app.
pool.on('error', (err) => console.error('Idle database connection error:', err.message));

export const query = (text, params) => pool.query(text, params);

// Run several queries as ONE all-or-nothing unit. If anything throws, every change
// made inside is undone (ROLLBACK). Inside, always use the `db` we hand you.
export async function withTransaction(work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
