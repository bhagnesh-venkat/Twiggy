import { query, pool } from './db.js';

const result = await query('SELECT now() AS time');
console.log('Connected! Database time:', result.rows[0].time);

await pool.end(); // close connections so the script can exit