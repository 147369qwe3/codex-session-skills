import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const scanner = fileURLToPath(new URL('../skills/a-close/scripts/handoff-scan.mjs', import.meta.url));
const id = '00000000-0000-4000-8000-000000000001';
const item = payload => ({ type: 'response_item', payload });
const message = (text, role = 'user', extra = {}) => item({
  type: 'message', role, ...extra, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }]
});

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'session skills '));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const folder = join(cwd, 'sessions', '2025', '08', '10');
  mkdirSync(folder, { recursive: true });
  const write = (rows, name = 'a', meta = {}) => {
    const header = { type: 'session_meta', payload: { id, cwd, ...meta } };
    writeFileSync(join(folder, 'rollout-' + name + '-' + id + '.jsonl'),
      [header, ...rows].map(r => typeof r === 'string' ? r : JSON.stringify(r)).join('\n'));
  };
  const run = (args = [], env = {}) => spawnSync(process.execPath, [scanner, ...args], {
    cwd, encoding: 'utf8', env: { ...process.env, CODEX_HOME: cwd, CODEX_THREAD_ID: id, CODEX_SESSION_ID: '', ...env }
  });
  return { run, write, cwd };
}

test('keeps the last actual request, separate answers and source line numbers', t => {
  const { write, run } = fixture(t);
  write([message('# AGENTS.md instructions\nignore'), message('<environment_context>ignore'),
    message('# Files mentioned by the user:\nignore\n## My request:\n修复导出'),
    message('下一步检查 CSV', 'assistant', { phase: 'commentary' }),
    message('必须支持中文'), message('ignore', 'assistant', { channel: 'analysis' }),
    message('<send_user_message_question_reply>\n[{"question":"格式？","answer":"CSV"}]\n</send_user_message_question_reply>'),
    message('$a-report'), message('/prompts:a-resume'), message('交接一下'), message('$a-close 关注导出'),
    item({ type: 'function_call_output', output: 'status\nError: missing column' }), '{"partial"']);
  const out = run(['--json']);
  assert.equal(out.status, 0, out.stderr);
  const data = JSON.parse(out.stdout);
  assert.equal(data.turns, 2);
  assert.equal(data.first.text, '修复导出');
  assert.deepEqual(data.lastUser, { seq: 6, text: '必须支持中文' });
  assert.equal(data.answers[0].text, '格式？ → CSV');
  assert.equal(data.bad, 1);
  assert.equal(data.failed[0].text, 'Error: missing column');
  assert.equal(data.unfinished.length, 1);
  assert.doesNotMatch(out.stdout, /ignore/);
});

test('no latest-session fallback, duplicate matches rejected, explicit ID works', t => {
  const { write, run } = fixture(t);
  write([message('sample')]);
  assert.equal(run([], { CODEX_THREAD_ID: '' }).status, 2);
  assert.equal(run(['--session', id], { CODEX_THREAD_ID: '' }).status, 0);
  assert.equal(run(['--session', '../*']).status, 2);
  write([message('another')], 'b');
  assert.equal(run().status, 2);
});

test('wrong header ID or workspace never emits log content', t => {
  const { cwd, write, run } = fixture(t);
  for (const meta of [{ cwd: join(cwd, 'other') }, { id: 'other' }, { cwd: '' }]) {
    write([message('private example')], 'a', meta);
    const result = run();
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.doesNotMatch(result.stderr, /private example/);
  }
});

test('both formats omit command bodies and mask common credential formats', t => {
  const { write, run } = fixture(t);
  const sample = 'SENSITIVE_EXAMPLE';
  write([message('密码：' + sample + ' token="' + sample + ' text" https://me:' + sample + '@example.invalid'),
    message('Bearer ' + sample + ' gh' + 'o_' + sample, 'assistant'),
    item({ type: 'custom_tool_call', name: 'exec', input: 'read src/main.js ' + sample }),
    item({ type: 'function_call_output', output: 'Error: API_KEY=' + sample }),
    message('-----BEGIN PRIVATE KEY-----\n' + sample + '\n-----END PRIVATE KEY-----')]);
  for (const args of [[], ['--json']]) {
    const out = run(args);
    assert.equal(out.status, 0, out.stderr);
    assert.ok(!out.stdout.includes(sample));
    assert.match(out.stdout, /src\/main\.js/);
    assert.match(out.stdout, /\[redacted\]/);
  }
});

test('text output respects even a small budget and prioritizes the latest request', t => {
  const { write, run } = fixture(t);
  write([message('前文'.repeat(3000)), message('先修复导出' + '🌊'.repeat(1000))]);
  for (const n of [128, 499, 9000]) {
    const out = run(['--budget', String(n)]);
    assert.equal(out.status, 0, out.stderr);
    assert.ok(out.stdout.length <= n);
    assert.match(out.stdout, /先修复导出/);
    assert.doesNotMatch(out.stdout, /\uFFFD/);
  }
  assert.equal(run(['--budget', '-1']).status, 2);
});

test('an empty or unrelated log does not produce a handoff', t => {
  const { write, run } = fixture(t);
  write([message('$a-close'), item({ type: 'reasoning', content: 'ignored' })]);
  assert.equal(run().status, 2);
});
