#!/usr/bin/env node
// Read-only Codex JSONL scanner. Event numbers are source line numbers.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';

const fail = message => { throw new Error(message); };
function options() {
  try {
    return parseArgs({ options: {
      session: { type: 'string' }, budget: { type: 'string', default: '9000' },
      json: { type: 'boolean' }
    } }).values;
  } catch { fail('参数应为 --session <id>、--budget <正整数> 或 --json'); }
}

function locate(id) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id))
    fail('需要当前 Codex 会话 ID 或 --session <id>');
  const home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  let dirs = [path.join(home, 'sessions')];
  // Only walk YYYY/MM/DD directories, never follow session symlinks.
  for (const part of [/^\d{4}$/, /^\d{2}$/, /^\d{2}$/]) {
    dirs = dirs.flatMap(dir => fs.readdirSync(dir, { withFileTypes: true })
      .filter(e => e.isDirectory() && part.test(e.name)).map(e => path.join(dir, e.name)));
  }
  const matches = dirs.flatMap(dir => fs.readdirSync(dir, { withFileTypes: true })
    .filter(e => e.isFile() && e.name.startsWith('rollout-') && e.name.endsWith('-' + id + '.jsonl'))
    .map(e => path.join(dir, e.name)));
  if (matches.length !== 1) fail('没有唯一匹配的会话日志');
  return matches[0];
}

function redact(s) {
  return s.replace(/data:[\w.+/-]+;base64,[\w+/=]+/gi, '[media]')
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g, '[redacted]')
    .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1[redacted]@')
    .replace(/\b(?:Bearer|Basic)\s+[^\s"',;]+/gi, '[redacted]')
    .replace(/((?:token|password|passwd|secret|api[_-]?key|authorization|cookie|密码|密钥|令牌)["']?\s*(?:[:=：]|\s)\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s,;]+)/gi, '$1[redacted]')
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_)[\w-]{8,}/gi, '[redacted]');
}

function short(s, n) {
  const line = s.replace(/\s+/g, ' ').trim();
  return line.length <= n ? line : line.slice(0, n - 1) + '…';
}

function userRequest(s) {
  s = s.replace(/^# (?:Files mentioned by the user|Context from my IDE):[\s\S]*?## My request:\s*/i, '')
    .replace(/<\/?image(?:\s[^>]*)?>/gi, '').trim();
  if (/^(?:<environment_context>|<skill>|<permissions instructions>|<turn_aborted>|# AGENTS\.md instructions|<system-reminder>)/i.test(s)) return '';
  if (/^(?:\/(?:prompts:)?|\$)a-(?:close|resume|report)(?:\s|[，。]|$)/i.test(s)) return '';
  if (/^(?:请依据「取证包」写一份|请从上一场的交接文件恢复工作|请依据当前会话，为使用者本人写一份)/.test(s)) return '';
  if (/^(?:请|帮我)?(?:交接一下|写一份交接|生成交接文件|做个交接|写个完成汇报)[吧。！!，,\s]*$/.test(s)) return '';
  return s;
}

function remember(list, entry, limit) {
  list.push(entry);
  if (list.length > limit) list.shift();
}

async function scan(file, id) {
  const bytes = fs.statSync(file).size;
  if (!bytes) fail('会话日志为空');
  const pack = { bytes, bad: 0, turns: 0, first: null, lastUser: null, stopped: null, answers: [],
    constraints: [], unfinished: [], failed: [], files: [], users: [], asst: [], calls: [] };
  let seq = 0, checked = false;
  const paths = new Map();
  // Snapshot the current length so our own output cannot feed back into the scan.
  const input = fs.createReadStream(file, { encoding: 'utf8', end: bytes - 1 });
  const lines = createInterface({ input, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      seq++;
      let row;
      try { row = JSON.parse(line); } catch { pack.bad++; continue; }
      const p = row?.payload;
      if (row?.type === 'session_meta') {
        if (p?.id !== id || typeof p.cwd !== 'string' || !path.isAbsolute(p.cwd) ||
            path.relative(process.cwd(), p.cwd) !== '') fail('会话 ID 或工作目录不符');
        checked = true;
        continue;
      }
      if (!checked || row?.type !== 'response_item' || !p) continue;
      if (p.type === 'message' && Array.isArray(p.content)) {
        const user = p.role === 'user';
        if (!user && (p.role !== 'assistant' ||
            (p.channel && !['final', 'commentary'].includes(p.channel)) ||
            (p.phase && !['final_answer', 'commentary'].includes(p.phase)))) continue;
        const raw = p.content.filter(c => c?.type === (user ? 'input_text' : 'output_text'))
          .map(c => c.text).join('\n').trim();
        if (user && raw.startsWith('<send_user_message_question_reply>')) {
          try {
            const replies = JSON.parse(raw.replace(/<\/?send_user_message_question_reply>/g, ''));
            for (const reply of replies) {
              if (typeof reply?.answer !== 'string') continue;
              const answer = short(redact(reply.answer), 300);
              const question = short(redact(String(reply.question ?? '')), 140);
              remember(pack.answers, { seq, text: question + ' → ' + answer }, 8);
            }
          } catch { pack.bad++; }
          continue;
        }
        const s = redact(user ? userRequest(raw) : raw);
        if (!s) continue;
        const entry = { seq, text: short(s, 600) };
        if (user) {
          pack.turns++;
          pack.first ??= entry;
          pack.lastUser = entry;
          pack.stopped = pack.asst.at(-1) ?? null;
          remember(pack.users, entry, 12);
          if (/不要|不许|不用|必须|禁止|不准|只能|别再|别用|never|must not|do not|don't/i.test(s))
            remember(pack.constraints, entry, 10);
        } else {
          remember(pack.asst, entry, 10);
          for (const part of s.split(/\r?\n/)) {
            if (/未完成|下一步|待办|还没|尚未|剩下|剩余|open question|next step|TODO/i.test(part))
              remember(pack.unfinished, { seq, text: short(part, 180) }, 8);
          }
        }
      } else if (['function_call', 'custom_tool_call'].includes(p.type)) {
        // Never output the raw command, patch or arguments.
        remember(pack.calls, { seq, name: short(redact(String(p.name ?? 'tool')), 80) }, 25);
        const args = String(p.arguments ?? p.input ?? '').slice(0, 32768);
        for (const match of args.matchAll(/(?:^|[\s"'=(])((?:[\w.-]+[\\/]+){0,8}[\w.-]+\.(?:[cm]?[jt]sx?|json|md|py|ps1|ya?ml|txt|rs|go|css|html|java|cpp))\b/gi)) {
          const key = redact(match[1].replace(/\\+/g, '/'));
          if (key.length <= 150 && !key.includes('[redacted]') && (paths.has(key) || paths.size < 1000))
            paths.set(key, (paths.get(key) ?? 0) + 1);
        }
      } else if (['function_call_output', 'custom_tool_call_output'].includes(p.type)) {
        const raw = Array.isArray(p.output) ? p.output.filter(c => ['text', 'input_text'].includes(c?.type))
          .map(c => c.text).join('\n') : p.output;
        if (typeof raw !== 'string') continue;
        const err = redact(raw).split(/\r?\n/).find(l =>
          /^\s*(?:(?:\w*Error|ENOENT|EACCES|EPERM|FAIL|failed|fatal|panic)\b|(?:process exited with code|exit code:?)\s*[1-9])/i.test(l));
        if (err) remember(pack.failed, { seq, text: short(err, 170) }, 8);
      }
    }
  } finally { input.destroy(); }
  if (!checked || !pack.turns) fail('缺少有效的会话标头或任务请求');
  pack.files = [...paths].sort((a, b) => b[1] - a[1]).slice(0, 20);
  return pack;
}

function render(pack, budget) {
  const output = ['# 交接线索（日志行号仅供核对）', '请求数 ' + pack.turns + '，跳过损坏行 ' + pack.bad];
  const section = (name, rows) => {
    if (rows.length) output.push('', '## ' + name, ...rows.map(r => '- [evt ' + r.seq + '] ' + (r.text ?? r.name)));
  };
  section('最后请求', [pack.lastUser]);
  section('用户补充', pack.answers.slice().reverse());
  if (pack.first !== pack.lastUser) section('最初请求', [pack.first]);
  section('最近回复', pack.asst.slice(-1));
  section('用户约束线索', pack.constraints.slice().reverse());
  section('待核对的未完成事项', pack.unfinished.slice().reverse());
  section('历史报错（可能已解决）', pack.failed.slice().reverse());
  if (pack.files.length) output.push('', '## 工具提及的路径（不代表修改）',
    ...pack.files.map(([key, count]) => '- ' + key + ' ×' + count));
  section('最近的用户消息', pack.users.slice(0, -1).reverse());
  section('之前的回复', pack.asst.slice(0, -1).reverse());
  section('最近的工具', pack.calls.slice().reverse());
  const full = output.join('\n') + '\n';
  const suffix = '\n…（已按预算截断）\n';
  if (full.length <= budget) return full;
  return full.slice(0, budget - suffix.length).replace(/[\uD800-\uDBFF]$/, '') + suffix;
}

try {
  const values = options();
  const budget = Number(values.budget);
  if (!Number.isSafeInteger(budget) || budget < 128) fail('--budget 必须是至少 128 的整数');
  const id = values.session ?? (process.env.CODEX_THREAD_ID || process.env.CODEX_SESSION_ID || '');
  const pack = await scan(locate(id), id);
  process.stdout.write(values.json ? JSON.stringify(pack, null, 2) + '\n' : render(pack, budget));
} catch (err) {
  const message = err.code ? '日志读取失败，错误码 ' + err.code : err.message;
  process.stderr.write('扫描未完成，请仅依据可见会话交接。' + message + '\n');
  process.exitCode = 2;
}
