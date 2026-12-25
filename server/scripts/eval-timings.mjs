// Prints where the time went in every turn of the last eval run (reads evals/results.json).
//   npm run eval:timings
import fs from 'node:fs';

const file = new URL('../evals/results.json', import.meta.url);
if (!fs.existsSync(file)) {
  console.error('No evals/results.json yet. Run: npm run eval');
  process.exit(1);
}
const results = JSON.parse(fs.readFileSync(file, 'utf8'));
const s = (ms) => `${((ms ?? 0) / 1000).toFixed(1)}s`.padStart(7);

console.log('intent  turn   total      AI   tools      db  model-calls  note');
const rows = [];
for (const r of results) {
  r.turns.forEach((t, i) => {
    const x = t.timing ?? {};
    const other = (x.total_ms ?? 0) - (x.llm_ms ?? 0) - (x.tool_ms ?? 0) - (x.db_ms ?? 0);
    rows.push({ total: x.total_ms ?? 0 });
    const note = t.error ? `ERROR: ${t.error.slice(0, 50)}` : (x.total_ms ?? 0) > 20000 ? `SLOW (unaccounted ${s(other).trim()})` : '';
    console.log(`#${String(r.id).padEnd(5)} ${String(i + 1).padEnd(4)} ${s(x.total_ms)} ${s(x.llm_ms)} ${s(x.tool_ms)} ${s(x.db_ms)}  ${String(x.llm_calls ?? '-').padStart(10)}  ${note}`);
  });
}
const slow = rows.filter((r) => r.total > 20000).length;
console.log(`\n${rows.length} turns, ${slow} slower than 20 s. Columns: AI = model calls, tools = tool calls (they use the database), db = loading and saving the conversation.`);
