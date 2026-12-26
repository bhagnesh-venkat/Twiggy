// Re-applies the CURRENT judging rules to the conversations saved in evals/results.json,
// without calling the AI again (so it costs no quota). Use it after changing a rule in eval-lib.mjs.
//   npm run eval:rejudge
import fs from 'node:fs';
import { judge, buildReport } from './eval-lib.mjs';

const resultsFile = new URL('../evals/results.json', import.meta.url);
const reportFile = new URL('../evals/RESULTS.md', import.meta.url);
if (!fs.existsSync(resultsFile)) { console.error('No evals/results.json yet. Run: npm run eval'); process.exit(1); }

const dishes = new Map(JSON.parse(fs.readFileSync(new URL('../data/dishes.json', import.meta.url), 'utf8')).map((d) => [d.id, d]));
const results = JSON.parse(fs.readFileSync(resultsFile, 'utf8'));
const prices = { inPerM: Number(process.env.PRICE_IN_PER_M ?? 0.25), outPerM: Number(process.env.PRICE_OUT_PER_M ?? 1.5) };

let changed = 0;
for (const r of results) {
  const obs = { profile: r.intent.profile, address: r.address ?? `${r.intent.profile.city} city centre`, turns: r.turns };
  const before = r.verdict.status;
  r.verdict = judge(r.intent, obs, dishes);
  if (r.verdict.status !== before) {
    changed++;
    console.log(`#${r.id}: ${before.toUpperCase()} -> ${r.verdict.status.toUpperCase()}`);
    for (const c of r.verdict.checks.filter((c) => !c.pass)) console.log(`   ${c.name}: ${c.reason}`);
    console.log(`   Genie said: "${(r.turns[0]?.reply ?? '').replace(/\s+/g, ' ').slice(0, 220)}"`);
  }
}
fs.writeFileSync(resultsFile, JSON.stringify(results, null, 1));
const { summary, md } = buildReport(results, { base: results[0]?.base ?? 'a previous run', prices });
fs.writeFileSync(reportFile, md);
console.log(`\nRe-judged ${results.length} conversations: ${changed} changed. Success ${summary.passed}/${summary.total - summary.errors}, violations ${summary.violationTotal}.`);
console.log('Updated server/evals/RESULTS.md');
