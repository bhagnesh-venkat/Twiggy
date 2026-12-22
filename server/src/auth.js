import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { query } from './db.js';

function secret() {
  if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET is not set in .env');
  return process.env.JWT_SECRET;
}

// Passwords: we only ever store a one-way hash, never the password itself.
export const hashPassword = (plain) => bcrypt.hash(plain, 10);
export const checkPassword = (plain, hash) => bcrypt.compare(plain, hash);

// A token is a signed note saying "this is user #12". Only our server knows
// the secret, so nobody can forge one.
export const signToken = (userId) =>
  jwt.sign({ uid: userId }, secret(), { expiresIn: '7d' });

// Remove the password hash before sending a user anywhere.
export function publicUser(row) {
  const { password_hash, ...safe } = row;
  return safe;
}

// Turn a token into a user, or null if the token is bad, expired or the user is gone.
export async function userFromToken(token) {
  try {
    const { uid } = jwt.verify(token, secret());
    const { rows } = await query('SELECT * FROM users WHERE id = $1', [uid]);
    return rows[0] ? publicUser(rows[0]) : null;
  } catch {
    return null;
  }
}

// Express "middleware": runs before a route and blocks anyone without a valid token.
export async function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  const user = token ? await userFromToken(token) : null;
  if (!user) return res.status(401).json({ error: 'Missing or invalid token' });
  req.user = user;
  next();
}