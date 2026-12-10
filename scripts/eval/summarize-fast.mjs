// Render only complete resource-enveloped runs; assert the bank identities before comparison.
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { rows as bank } from '../player-bank.mjs';
import { endingDefect } from './ending-defects.mjs';
const report = process.argv[2];
if (!report) throw Error('Report directory required');
const names = readdirSync(report).filter(f => f.endsWith('-cgroup.txt')).map(f => f.slice(0, -11));
const key = r => r.index + ':' + r.kind;
const byKey = new Map(bank.map(r => [key(r), r]));
const timingIndices = new Set([0, 13, 25, 38, 51, 64, 77, 96]);
const all = [], incomplete = [];
function workload(name, set, c) {
  const file = join(report, name + '-' + set + '-c' + c + '.jsonl');
  if (!existsSync(file)) return null;
  const records = readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
  const expected = set === 'http-full' ? 300 : 24;
  if (records.length !== expected) return null;
  const found = new Set();
  for (const row of records) {
    const k = key(row), ref = byKey.get(k);
    if (!ref || found.has(k) || row.prompt !== ref.prompt || row.cue !== ref.cue || row.seed !== ref.seed ||
        (expected === 24 && !timingIndices.has(row.index))) throw Error('Bank drift: ' + file);
    found.add(k);
  }
  const summary = JSON.parse(execFileSync(process.execPath, ['scripts/summarize-player-eval.mjs', file], { encoding: 'utf8' })).all;
  const defects = { cue_only: 0, detached: 0, duplicate: 0, announced: 0, clean: 0 };
  for (const row of records.filter(r => !r.error && r.hit)) {
    const defect = endingDefect(row.answer, row.cue);
    if (defect) defects[defect]++;
    else if (!row.recital) defects.clean++;
  }
  return { summary, defects, records };
}
const sec = ms => ms === null ? '—' : (ms / 1000).toFixed(3);
const latency = s => sec(s.totalP50) + ' / ' + sec(s.totalP95);
const pct = (n, d) => d ? (100*n/d).toFixed(1) + '%' : '—';
function table(headings, records) {
  console.log('| ' + headings.join(' | ') + ' |');
  console.log('| ' + headings.map(() => '---').join(' | ') + ' |');
  for (const row of records) console.log('| ' + row.join(' | ') + ' |');
}
for (const name of names.sort()) {
  const cg = readFileSync(join(report, name + '-cgroup.txt'), 'utf8');
  const end = cg.match(/\nexit (\d+)\n(\d+)\n([\s\S]*)$/);
  const full = workload(name, 'http-full', 8);
  const timing = [1, 4, 8].map(c => workload(name, 'http', c));
  const profilePath = join(report, name + '-profile.json');
  if (!end || Number(end[1]) !== 0 || !full || timing.some(r => !r) || !existsSync(profilePath)) {
    incomplete.push([name, end ? 'exit '+end[1] : 'not settled', full ? '300' : 'incomplete', timing.map(r => r ? '24' : '—').join('/'), existsSync(profilePath) ? 'present' : 'missing']);
    continue;
  }
  const peak = Number(end[2]);
  const oom = Number(end[3].match(/^oom (\d+)$/m)?.[1]);
  const killed = Number(end[3].match(/^oom_kill (\d+)$/m)?.[1]);
  const hwm = Number(end[3].match(/^model VmHWM KiB (\d+)$/m)?.[1]);
  if (!Number.isFinite(oom) || !Number.isFinite(killed)) throw Error('Missing OOM record: ' + name);
  const profile = JSON.parse(readFileSync(profilePath, 'utf8'));
  all.push({ name, full, timing, peak, oom, killed, hwm, profile, seedOffset: Number(cg.match(/^seed offset: (\d+)$/m)?.[1]) });
}
console.log('## Full 300-round HTTP bank (8 players)\n');
table(['Case', 'Seed offset', 'Hit', 'Broad flagged / hit', 'Detached / hit', 'Clean hit', 'Recital', 'Errors', 'Cap', 'Tokens p50', 'Total p50 / p95 s', 'Peak GiB', 'OOM / kill'], all.map(r => {
  const a = r.full.summary, d = r.full.defects;
  return [r.name, r.seedOffset, a.hit, a.suspectHit + '/' + a.hit + ' (' + pct(a.suspectHit,a.hit) + ')', d.detached + '/' + a.hit + ' (' + pct(d.detached,a.hit) + ')', d.clean, a.recital, a.errors, a.capped, a.tokensP50, latency(a), (r.peak/2**30).toFixed(3), r.oom + '/' + r.killed];
}));
console.log('\n## Same 24-round timing subset (seconds; p50 / p95)\n');
table(['Case', '1 player', '4 players', '8 players', 'First visible p50 (1/4/8)', 'Tokens p50 (1/4/8)', 'Hits (1/4/8)', 'Errors (1/4/8)'], all.map(r => {
  const s = r.timing.map(x => x.summary);
  return [r.name, ...s.map(latency), s.map(x => sec(x.firstP50)).join(' / '), s.map(x => x.tokensP50).join(' / '), s.map(x => x.hit).join(' / '), s.map(x => x.errors).join(' / ')];
}));
console.log('\n## Single-answer cold-prompt profile\n');
table(['Case', 'Prompt tokens', 'Prompt ms', 'Generated tokens', 'Generate ms', 'Generate tok/s', 'Elapsed ms'], all.map(r => {
  const t = r.profile.timings;
  return [r.name, t?.prompt_n ?? '—', t?.prompt_ms?.toFixed(1) ?? '—', t?.predicted_n ?? '—', t?.predicted_ms?.toFixed(1) ?? '—', t?.predicted_per_second?.toFixed(1) ?? '—', r.profile.elapsedMs.toFixed(1)];
}));
const base = all.filter(r => r.name.startsWith('base-s'));
if (base.length) {
  const hits = base.map(r => r.full.summary.hit);
  console.log('\n## Observed baseline seed variation\n');
  console.log(base.map(r => r.name + ': ' + r.full.summary.hit + '/300').join('; ') + '. Observed min–max ' + Math.min(...hits) + '–' + Math.max(...hits) + ', spread ' + (Math.max(...hits)-Math.min(...hits)) + ' hits. This is an empirical range, not a statistical non-inferiority guarantee.');
}
if (incomplete.length) {
  console.log('\n## Incomplete or failed cases (excluded from comparison)\n');
  table(['Case','Status','Full rows','Timing rows 1/4/8','Profile'], incomplete);
}
