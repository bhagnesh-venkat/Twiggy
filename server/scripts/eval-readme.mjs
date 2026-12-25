// Copies the latest evaluation summary into the main README (between the EVAL markers).
//   npm run eval:readme
import fs from 'node:fs';

const resultsFile = new URL('../evals/RESULTS.md', import.meta.url);
const readmeFile = new URL('../../README.md', import.meta.url);
if (!fs.existsSync(resultsFile)) { console.error('No evals/RESULTS.md yet. Run: npm run eval'); process.exit(1); }

const results = fs.readFileSync(resultsFile, 'utf8');
// Keep everything from the "Run:" line down to the end of the metrics table and the safeguards note.
const start = results.indexOf('- Run:');
const stop = results.indexOf('## Failures and errors');
const summary = results.slice(start, stop === -1 ? undefined : stop).replace(/^## /gm, '#### ').trim();

const readme = fs.readFileSync(readmeFile, 'utf8');
const pattern = /<!-- EVAL:START -->[\s\S]*?<!-- EVAL:END -->/;
if (!pattern.test(readme)) { console.error('README.md has no EVAL markers'); process.exit(1); }
fs.writeFileSync(readmeFile, readme.replace(pattern, `<!-- EVAL:START -->\n**Latest evaluation run** (full details in [server/evals/RESULTS.md](server/evals/RESULTS.md)):\n\n${summary}\n<!-- EVAL:END -->`));
console.log('README.md updated with the latest evaluation summary.');
