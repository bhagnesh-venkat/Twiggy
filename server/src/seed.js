import fs from 'node:fs';
import { pool } from './db.js';

// Read a JSON file from server/data/
const read = (file) =>
  JSON.parse(fs.readFileSync(new URL(`../data/${file}`, import.meta.url), 'utf8'));

const restaurants = read('restaurants.json');
const dishes = read('dishes.json');

// We send the WHOLE list to Postgres as one JSON text ($1) and let the
// database unpack it into rows. That is one network trip instead of 3,000.
// ON CONFLICT ... DO UPDATE means "if the id already exists, update it",
// so running this script twice never creates duplicates.

await pool.query(
  `INSERT INTO restaurants
     (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
   SELECT id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band
   FROM jsonb_to_recordset($1::jsonb) AS x(
     id text, name text, city text, cuisine text, description text,
     lat double precision, lng double precision, rating numeric,
     open_hours text, is_open boolean, price_band int)
   ON CONFLICT (id) DO UPDATE SET
     name = EXCLUDED.name, city = EXCLUDED.city, cuisine = EXCLUDED.cuisine,
     description = EXCLUDED.description, lat = EXCLUDED.lat, lng = EXCLUDED.lng,
     rating = EXCLUDED.rating, open_hours = EXCLUDED.open_hours,
     is_open = EXCLUDED.is_open, price_band = EXCLUDED.price_band`,
  [JSON.stringify(restaurants)]
);

await pool.query(
  `INSERT INTO dishes
     (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating)
   SELECT id, restaurant_id, name, veg_type, jain_friendly, spice_level,
          ARRAY(SELECT jsonb_array_elements_text(allergens)),
          price, prep_minutes, rating
   FROM jsonb_to_recordset($1::jsonb) AS x(
     id text, restaurant_id text, name text, veg_type text,
     jain_friendly boolean, spice_level int, allergens jsonb,
     price int, prep_minutes int, rating numeric)
   ON CONFLICT (id) DO UPDATE SET
     restaurant_id = EXCLUDED.restaurant_id, name = EXCLUDED.name,
     veg_type = EXCLUDED.veg_type, jain_friendly = EXCLUDED.jain_friendly,
     spice_level = EXCLUDED.spice_level, allergens = EXCLUDED.allergens,
     price = EXCLUDED.price, prep_minutes = EXCLUDED.prep_minutes,
     rating = EXCLUDED.rating`,
  [JSON.stringify(dishes)]
);

const r = await pool.query('SELECT count(*)::int AS n FROM restaurants');
const d = await pool.query('SELECT count(*)::int AS n FROM dishes');
console.log(`Seeded ${r.rows[0].n} restaurants and ${d.rows[0].n} dishes.`);

await pool.end();