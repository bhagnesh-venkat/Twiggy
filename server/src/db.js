import 'dotenv/config';
import pg from 'pg';

// A "pool" keeps a few database connections open and reuses them,
// which is faster than opening a new one for every request.
export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
});

// A small helper so other files can write: await query('SELECT ...', [values])
export const query = (text, params) => pool.query(text, params);