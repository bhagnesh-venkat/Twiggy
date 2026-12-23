import 'dotenv/config';
import pg from 'pg';

export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  // Serverless hosting can start many copies of the app, and each copy holds its own
  // connections. Keep the pool small so the database is never overwhelmed.
  max: Number(process.env.DB_POOL_MAX) || 5,
});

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
