import express from 'express';
import { z } from 'zod';
import { query } from '../db.js';
import { requireAuth } from '../auth.js';
import { CommerceError } from '../errors.js';
import { loadSession, runTurn } from './agent.js';
import { toTranscript } from './history.js';
import { getLlm } from './provider.js';

const chatSchema = z.object({
  session_id: z.string().trim().min(1).optional(),
  message: z.string().trim().min(1).max(1000),
});

export function createGenieRouter() {
  const router = express.Router();

  // POST /api/genie/chat  ->  a stream of server-sent events (text, tool calls, cart, ...)
  router.post('/chat', requireAuth, async (req, res) => {
    const body = chatSchema.safeParse(req.body);
    if (!body.success) {
      return res.status(400).json({ error: 'Invalid input', details: body.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`) });
    }
    const llm = getLlm();
    if (!llm) return res.status(503).json({ error: 'Genie is not configured on this server (GEMINI_API_KEY is missing).' });

    const session = await loadSession(req.user, body.data.session_id); // 404 if it is not yours

    res.status(200).set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    const emit = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

    try {
      await runTurn({ user: req.user, session, text: body.data.message, llm, emit });
    } catch (err) {
      console.error(err);
      emit('error', { message: err instanceof CommerceError ? err.message : 'Something went wrong.' });
    }
    emit('done', {});
    res.end();
  });

  // The most recent conversation, so a page reload can continue where it left off.
  router.get('/sessions/latest', requireAuth, async (req, res) => {
    const { rows } = await query(
      'SELECT id, contents FROM genie_sessions WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 1',
      [req.user.id]
    );
    if (!rows[0]) return res.json({ session_id: null, messages: [] });
    res.json({ session_id: rows[0].id, messages: toTranscript(rows[0].contents) });
  });

  router.get('/sessions/:id', requireAuth, async (req, res) => {
    const { rows } = await query('SELECT id, contents FROM genie_sessions WHERE id = $1 AND user_id = $2', [req.params.id, req.user.id]);
    if (!rows[0]) throw new CommerceError('SESSION_NOT_FOUND', 'Conversation not found.', 404);
    res.json({ session_id: rows[0].id, messages: toTranscript(rows[0].contents) });
  });

  return router;
}
