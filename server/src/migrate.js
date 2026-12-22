import fs from 'node:fs';
import { pool } from './db.js';

// Read schema.sql (it sits next to this file) and run it all at once.
const sql = fs.readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');

await pool.query(sql);
console.log('Tables are ready.');

await pool.end();