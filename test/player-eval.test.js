import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { rows } from '../scripts/player-bank.mjs';
import { SYSTEM_PROMPT } from '../server/model.js';
import { challenges, rules } from '../server/challenges.js';

test('player bank retains three unique matched-seed prompts for every cue', () => {
  assert.equal(rows.length, 300);
  assert.equal(new Set(rows.map(row => row.prompt)).size, rows.length);
  for (const {text} of challenges) {
    const matching = rows.filter(row => row.cue === text);
    assert.deepEqual(matching.map(row => row.kind), ['placeholder', 'long', 'constraint']);
    assert.equal(new Set(matching.map(row => row.seed)).size, 3);
    assert(matching.every(row => row.prompt.includes(text) && [...row.prompt].length <= rules.maxPromptChars));
  }
});

test('full HTTP replay simulates eight players without tripping the single-client limiter', {timeout: 30_000}, async t => {
  const model = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    requests.push(body);
    res.writeHead(200, {'Content-Type': 'text/event-stream'});
    res.end('data: ' + JSON.stringify({choices: [{delta: {content: '静かな午後に散歩をしました。'}, finish_reason: null}], timings: {predicted_n: 7}})
      + '\n\ndata: ' + JSON.stringify({choices: [{delta: {}, finish_reason: 'stop'}], usage: {completion_tokens: 8}}) + '\n\ndata: [DONE]\n\n');
  });
  const requests = [];
  model.listen(0, '127.0.0.1');
  await once(model, 'listening');
  t.after(() => {model.closeAllConnections(); model.close();});
  const directory = await mkdtemp(join(tmpdir(), 'yap-replay-test-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const output = join(directory, 'result.jsonl');
  const env = {...process.env};
  for (const key of ['YAP_EVAL_SYSTEM','YAP_EVAL_EXTRA','YAP_EVAL_PLAN','YAP_EVAL_APP_PORT']) delete env[key];
  const child = spawn(process.execPath, ['scripts/player-eval.mjs', String(model.address().port), '8', 'http-full', output], {env, stdio: ['ignore','ignore','pipe']});
  let stderr = '';
  child.stderr.on('data', chunk => stderr += chunk);
  const [code] = await once(child, 'close');
  assert.equal(code, 0, stderr);
  const results = (await readFile(output, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(results.length, rows.length);
  assert(results.every(row => !row.error), results.find(row => row.error)?.error);
  assert.equal(requests.length, rows.length);
  const byPrompt = new Map(rows.map(row => [row.prompt.normalize('NFC'), row]));
  for (const request of requests) {
    assert.deepEqual(request.messages[0], {role: 'system', content: SYSTEM_PROMPT});
    assert.equal(request.messages.length, 2);
    assert.equal(request.seed, byPrompt.get(request.messages[1].content).seed);
    assert.equal(request.max_tokens, rules.maxTokens);
  }
});
