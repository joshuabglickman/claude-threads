// Drives the store/runner with a recorded-style stream-json event sequence, without a real `claude` process.
import assert from 'node:assert/strict';
import test from 'node:test';
import { GUI_PROMPT, buildArgs, parseArgs } from '../src/args';
import type { ChatThread, Turn } from '../src/model';
import type { Settings } from '../src/protocol';
import { inline, toHtml } from '../src/markdown';
import { deserialize, quickReplies, serialize } from '../src/model';
import type { WebviewMessage } from '../src/protocol';
import { ThreadStore } from '../src/store';
import { autoZoom, fontFamilyCss, stepZoom, validFontSize, validZoom } from '../src/zoom';

function setup() {
  const sent: WebviewMessage[] = [];
  const store = new ThreadStore(m => sent.push(m));
  const spawns = () => sent.filter((m): m is Extract<WebviewMessage, { type: 'spawn' }> => m.type === 'spawn');
  const emit = (procId: string, ...events: object[]) => {
    for (const e of events) store.handleHostMessage({ type: 'stdout', procId, line: JSON.stringify(e) });
  };
  return { store, sent, spawns, emit };
}

const MSG = 'msg_1';
const turnEvents = (session: string, text: string) => [
  { type: 'system', subtype: 'init', session_id: session },
  { type: 'stream_event', api_message_id: MSG, event: { type: 'content_block_start', index: 0, content_block: { type: 'text' } } },
  { type: 'stream_event', api_message_id: MSG, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: text.slice(0, 3) } } },
  { type: 'stream_event', api_message_id: MSG, event: { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tu_1', name: 'Bash' } } },
  { type: 'assistant', message: { id: MSG, content: [{ type: 'text', text }, { type: 'tool_use', id: 'tu_1', name: 'Bash', input: { command: 'echo hi' } }] } },
  { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: [{ type: 'text', text: 'hi' }] }] } },
  { type: 'result', subtype: 'success', is_error: false, session_id: session, total_cost_usd: 0.0123 },
];

test('a turn streams text and tool calls, then completes', () => {
  const { store, sent, spawns, emit } = setup();
  const t = store.newThread();
  store.send(t, 'Say hello\nsecond line');
  assert.equal(t.title, 'Say hello');
  const [spawn] = spawns();
  assert.deepEqual(spawn.args.slice(0, 9), [
    '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--permission-prompt-tool', 'stdio',
  ]);
  assert.ok(!spawn.args.includes('--resume'));
  assert.equal(spawn.keepStdinOpen, true);
  assert.ok(spawn.stdin.endsWith('\n') && !spawn.stdin.slice(0, -1).includes('\n'), 'one JSON line');
  const userMsg = JSON.parse(spawn.stdin);
  assert.equal(userMsg.type, 'user');
  assert.deepEqual(userMsg.message, { role: 'user', content: 'Say hello\nsecond line' });

  emit(spawn.procId, ...turnEvents('sess-1', 'Hello there'));
  assert.ok(sent.some(m => m.type === 'closeStdin' && m.procId === spawn.procId), 'stdin is closed after the result');
  const turn = t.turns[0];
  assert.equal(turn.status, 'DONE');
  assert.equal(turn.sessionId, 'sess-1');
  assert.equal(turn.costUsd, 0.0123);
  const [text, tool] = turn.segments;
  assert.equal(text.kind, 'TEXT');
  assert.equal(text.text, 'Hello there');
  assert.equal(tool.kind, 'TOOL');
  assert.equal(tool.text, ': echo hi');
  assert.equal(tool.toolResult, 'hi');
  assert.equal(turn.segments.length, 2, 'streamed and final blocks are merged');

  store.handleHostMessage({ type: 'exit', procId: spawn.procId, code: 0 });
  assert.equal(store.runningCount(), 0);
});

test('follow-ups resume and fork; edit-and-resend forks from the original parent', () => {
  const { store, spawns, emit } = setup();
  const t = store.newThread();
  store.send(t, 'one');
  emit(spawns()[0].procId, ...turnEvents('s1', 'ok'));
  store.handleHostMessage({ type: 'exit', procId: spawns()[0].procId, code: 0 });

  store.send(t, 'two');
  const second = spawns()[1];
  assert.deepEqual(second.args.slice(-3), ['--resume', 's1', '--fork-session']);
  emit(second.procId, ...turnEvents('s2', 'ok'));
  store.handleHostMessage({ type: 'exit', procId: second.procId, code: 0 });

  store.editAndResend(t, 1, 'two, edited');
  assert.equal(t.turns.length, 2);
  assert.equal(t.turns[1].userText, 'two, edited');
  assert.deepEqual(spawns()[2].args.slice(-3), ['--resume', 's1', '--fork-session']);
});

test('cancel kills the process and marks the turn', () => {
  const { store, sent, spawns } = setup();
  const t = store.newThread();
  store.send(t, 'long task');
  const { procId } = spawns()[0];
  store.cancel(t);
  assert.ok(sent.some(m => m.type === 'kill' && m.procId === procId));
  assert.equal(t.turns[0].status, 'CANCELLED');
  // Output arriving after the kill is ignored.
  store.handleHostMessage({ type: 'stdout', procId, line: JSON.stringify({ type: 'result', is_error: false }) });
  assert.equal(t.turns[0].status, 'CANCELLED');
  store.handleHostMessage({ type: 'exit', procId, code: 1 });
  assert.equal(t.turns[0].status, 'CANCELLED');
});

test('a non-zero exit without a result reports stderr', () => {
  const { store, spawns } = setup();
  const t = store.newThread();
  store.send(t, 'x');
  const { procId } = spawns()[0];
  store.handleHostMessage({ type: 'stderr', procId, text: 'not logged in\n' });
  store.handleHostMessage({ type: 'exit', procId, code: 1 });
  assert.equal(t.turns[0].status, 'ERROR');
  assert.match(t.turns[0].segments.at(-1)!.text, /code 1:\nnot logged in/);
});

test('saved threads round-trip and running turns load as interrupted', () => {
  const { store } = setup();
  const t = store.newThread();
  store.send(t, 'x');
  const loaded = deserialize(serialize(store.threads));
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].turns[0].status, 'INTERRUPTED');
  store.cancel(t);
  const json = serialize(store.threads);
  assert.ok(!json.includes('"revision"') && !json.includes('"activity"'), 'transient fields are not saved');
});

test('state saved by the Java plugin (Gson) still loads', () => {
  const json = '[{"id":"a","title":"Old","turns":[{"userText":"hi","sessionId":"s","segments":[{"kind":"TEXT","text":"hello","blockIndex":0,"complete":true,"toolInput":"","toolError":false}],"status":"DONE","startedAt":1,"finishedAt":2,"costUsd":0.5}],"model":"","permissionMode":"acceptEdits","createdAt":1,"unread":false}]';
  const [t] = deserialize(json);
  assert.equal(t.title, 'Old');
  assert.equal(t.turns[0].parentSessionId, null);
  assert.equal(t.turns[0].segments[0].text, 'hello');
});

// ------------------------------------------------------------------------------------------ permission prompts

const canUseTool = (requestId: string, extra: object = {}) => ({
  type: 'control_request',
  request_id: requestId,
  request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'git commit -m "x"' }, tool_use_id: 'tu_9', ...extra },
});

/** The control_response lines written to the process's stdin. */
function controlResponses(sent: WebviewMessage[], procId: string): any[] {
  return sent
    .filter((m): m is Extract<WebviewMessage, { type: 'writeStdin' }> => m.type === 'writeStdin' && m.procId === procId)
    .map(m => {
      assert.ok(m.data.endsWith('\n'), 'one line per message');
      const line = JSON.parse(m.data);
      assert.equal(line.type, 'control_response');
      return line.response;
    });
}

function startWithPermission(extra: object = {}) {
  const s = setup();
  const t = s.store.newThread();
  s.store.send(t, 'commit it');
  const { procId } = s.spawns()[0];
  s.emit(procId, { type: 'system', subtype: 'init', session_id: 'sp' }, canUseTool('req-1', extra));
  const seg = t.turns[0].segments.find(x => x.kind === 'PERMISSION')!;
  return { ...s, t, procId, seg };
}

test('a can_use_tool request shows a pending prompt; Allow answers it on stdin', () => {
  const { store, sent, t, procId, seg, emit } = startWithPermission();
  assert.ok(seg, 'permission segment added');
  assert.equal(seg.permission!.decision, null);
  assert.equal(seg.permission!.toolName, 'Bash');
  assert.deepEqual(seg.permission!.input, { command: 'git commit -m "x"' });
  assert.equal(seg.permission!.suggestions, null);
  assert.match(t.turns[0].activity!, /Waiting for permission: Bash/);
  assert.equal(controlResponses(sent, procId).length, 0, 'nothing answered until the user decides');

  store.answerPermission(t, 'req-1', 'allow');
  assert.deepEqual(controlResponses(sent, procId), [{
    subtype: 'success',
    request_id: 'req-1',
    response: { behavior: 'allow', updatedInput: { command: 'git commit -m "x"' }, toolUseID: 'tu_9' },
  }]);
  assert.equal(seg.permission!.decision, 'allow');

  // A second answer is ignored.
  store.answerPermission(t, 'req-1', 'deny');
  assert.equal(controlResponses(sent, procId).length, 1);

  emit(procId, { type: 'result', subtype: 'success', is_error: false, session_id: 'sp' });
  assert.equal(t.turns[0].status, 'DONE');
});

test('Deny answers with a deny message, and the denial is not reported twice', () => {
  const { store, sent, t, procId, emit } = startWithPermission();
  store.answerPermission(t, 'req-1', 'deny');
  const [r] = controlResponses(sent, procId);
  assert.equal(r.subtype, 'success');
  assert.equal(r.request_id, 'req-1');
  assert.equal(r.response.behavior, 'deny');
  assert.equal(typeof r.response.message, 'string');
  assert.ok(!r.response.interrupt);

  emit(procId, {
    type: 'result', subtype: 'success', is_error: false, session_id: 'sp',
    permission_denials: [{ tool_name: 'Bash', tool_use_id: 'tu_9', tool_input: {} }],
  });
  assert.ok(!t.turns[0].segments.some(s => s.kind === 'INFO' && /Permission denied/.test(s.text)));
});

test('Always allow sends the suggested permission updates back', () => {
  const suggestions = [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'git commit:*' }], behavior: 'allow', destination: 'localSettings' }];
  const { store, sent, t, procId, seg } = startWithPermission({ permission_suggestions: suggestions });
  assert.deepEqual(seg.permission!.suggestions, suggestions);
  store.answerPermission(t, 'req-1', 'allowAlways');
  const [r] = controlResponses(sent, procId);
  assert.equal(r.response.behavior, 'allow');
  assert.deepEqual(r.response.updatedPermissions, suggestions);
  assert.equal(seg.permission!.decision, 'allowAlways');
});

test('no Always allow when Claude Code suppresses the rule', () => {
  const { seg } = startWithPermission({
    permission_suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash' }], behavior: 'allow', destination: 'session' }],
    suppress_always_allow_rule: true,
  });
  assert.equal(seg.permission!.suggestions, null);
});

test('cancelling the turn denies a pending request before killing the process', () => {
  const { store, sent, t, procId, seg } = startWithPermission();
  store.cancel(t);
  const responses = controlResponses(sent, procId);
  assert.equal(responses.length, 1);
  assert.equal(responses[0].response.behavior, 'deny');
  assert.equal(responses[0].response.interrupt, true);
  const writeIdx = sent.findIndex(m => m.type === 'writeStdin');
  const killIdx = sent.findIndex(m => m.type === 'kill');
  assert.ok(writeIdx >= 0 && writeIdx < killIdx);
  assert.equal(seg.permission!.decision, 'cancelled');
  assert.equal(t.turns[0].status, 'CANCELLED');
});

test('a process exit leaves pending requests unanswerable', () => {
  const { store, sent, t, procId, seg } = startWithPermission();
  store.handleHostMessage({ type: 'exit', procId, code: 1 });
  assert.equal(seg.permission!.decision, 'cancelled');
  assert.equal(t.turns[0].status, 'ERROR');
  store.answerPermission(t, 'req-1', 'allow');
  assert.equal(controlResponses(sent, procId).length, 0, 'nothing written to a dead process');
});

test('Claude Code can withdraw a request', () => {
  const { store, sent, t, procId, seg, emit } = startWithPermission();
  emit(procId, { type: 'control_cancel_request', request_id: 'req-1' });
  assert.equal(seg.permission!.decision, 'cancelled');
  store.answerPermission(t, 'req-1', 'allow');
  assert.equal(controlResponses(sent, procId).length, 0);
});

test('other control requests get an error answer instead of hanging', () => {
  const { store, sent, spawns, emit } = setup();
  const t = store.newThread();
  store.send(t, 'x');
  const { procId } = spawns()[0];
  emit(procId, { type: 'control_request', request_id: 'req-h', request: { subtype: 'hook_callback', callback_id: 'c' } });
  const [r] = controlResponses(sent, procId);
  assert.equal(r.subtype, 'error');
  assert.equal(r.request_id, 'req-h');
  assert.equal(typeof r.error, 'string');
  assert.ok(!t.turns[0].segments.some(s => s.kind === 'PERMISSION'));
});

test('permission prompts are saved; an unanswered one loads as not answered', () => {
  const { store, t } = startWithPermission();
  const [loaded] = deserialize(serialize(store.threads));
  const seg = loaded.turns[0].segments.find(s => s.kind === 'PERMISSION')!;
  assert.equal(seg.permission!.toolName, 'Bash');
  assert.equal(seg.permission!.decision, 'cancelled');
  assert.match(seg.text, /Bash: git commit/);
  store.cancel(t);
});

test('Allow all for this reply auto-allows later requests of the turn, but not questions or the next turn', () => {
  const { store, sent, spawns, t, procId, seg, emit } = startWithPermission();
  store.answerPermission(t, 'req-1', 'allowTurn');
  assert.equal(seg.permission!.decision, 'allow');
  assert.equal(seg.permission!.allowAll, true);
  assert.deepEqual(controlResponses(sent, procId), [{
    subtype: 'success',
    request_id: 'req-1',
    response: { behavior: 'allow', updatedInput: { command: 'git commit -m "x"' }, toolUseID: 'tu_9' },
  }]);

  // A second Bash request is allowed without any user action, with its input sent back unchanged.
  emit(procId, canUseTool('req-2', { input: { command: 'npm test' }, tool_use_id: 'tu_10' }));
  const second = controlResponses(sent, procId)[1];
  assert.deepEqual(second, {
    subtype: 'success',
    request_id: 'req-2',
    response: { behavior: 'allow', updatedInput: { command: 'npm test' }, toolUseID: 'tu_10' },
  });
  const auto = t.turns[0].segments.find(s => s.permission?.requestId === 'req-2')!;
  assert.equal(auto.permission!.decision, 'allow');
  assert.equal(auto.permission!.auto, true);
  assert.doesNotMatch(t.turns[0].activity!, /Waiting/);

  // AskUserQuestion still waits for the user.
  emit(procId, {
    type: 'control_request', request_id: 'req-q',
    request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: QUESTIONS, tool_use_id: 'tu_q' },
  });
  assert.equal(controlResponses(sent, procId).length, 2, 'the question is not auto-answered');
  const q = t.turns[0].segments.find(s => s.permission?.requestId === 'req-q')!;
  assert.equal(q.permission!.decision, null);
  assert.ok(!q.permission!.auto);
  assert.equal(t.turns[0].activity, 'Waiting for your answer');
  store.answerPermission(t, 'req-q', 'allowTurn');
  assert.equal(q.permission!.decision, null, 'allow-all cannot answer a question');
  store.answerPermission(t, 'req-q', 'deny');

  emit(procId, { type: 'result', subtype: 'success', is_error: false, session_id: 'sp' });
  store.handleHostMessage({ type: 'exit', procId, code: 0 });
  assert.equal(t.turns[0].status, 'DONE');

  // The next turn asks again.
  store.send(t, 'and push it');
  const next = spawns()[1].procId;
  emit(next, { type: 'system', subtype: 'init', session_id: 'sp2' }, canUseTool('req-3'));
  assert.equal(controlResponses(sent, next).length, 0, 'a new turn prompts again');
  const pending = t.turns[1].segments.find(s => s.permission?.requestId === 'req-3')!;
  assert.equal(pending.permission!.decision, null);
  assert.match(t.turns[1].activity!, /Waiting for permission: Bash/);
  store.cancel(t);
});

test('Allow all for this reply also allows requests already waiting in parallel', () => {
  const { store, sent, t, procId, emit } = startWithPermission();
  emit(procId, canUseTool('req-2', { input: { command: 'ls' }, tool_use_id: 'tu_10' }));
  store.answerPermission(t, 'req-1', 'allowTurn');
  const responses = controlResponses(sent, procId);
  assert.deepEqual(responses.map(r => [r.request_id, r.response.behavior]), [['req-1', 'allow'], ['req-2', 'allow']]);
  assert.deepEqual(responses[1].response.updatedInput, { command: 'ls' });
  store.cancel(t);
});

function startInMode(mode: string) {
  const s = setup();
  const t = s.store.newThread();
  t.permissionMode = mode;
  s.store.send(t, 'commit it');
  const [spawn] = s.spawns();
  s.emit(spawn.procId, { type: 'system', subtype: 'init', session_id: 'sm' }, canUseTool('req-1'));
  return { ...s, t, spawn, procId: spawn.procId };
}

test('bypassPermissions mode auto-allows tool requests without a prompt, but still asks questions', () => {
  const { store, sent, t, spawn, procId, emit } = startInMode('bypassPermissions');
  assert.deepEqual(spawn.args.slice(spawn.args.indexOf('--permission-mode'), spawn.args.indexOf('--permission-mode') + 2),
    ['--permission-mode', 'bypassPermissions']);
  assert.deepEqual(controlResponses(sent, procId), [{
    subtype: 'success',
    request_id: 'req-1',
    response: { behavior: 'allow', updatedInput: { command: 'git commit -m "x"' }, toolUseID: 'tu_9' },
  }]);
  const seg = t.turns[0].segments.find(s => s.permission?.requestId === 'req-1')!;
  assert.equal(seg.permission!.decision, 'allow');
  assert.equal(seg.permission!.auto, true);
  assert.match(seg.text, /^Auto-allowed: Bash: git commit/);
  assert.doesNotMatch(t.turns[0].activity!, /Waiting/);

  emit(procId, {
    type: 'control_request', request_id: 'req-q',
    request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: QUESTIONS, tool_use_id: 'tu_q' },
  });
  assert.equal(controlResponses(sent, procId).length, 1, 'the question is not auto-answered');
  const q = t.turns[0].segments.find(s => s.permission?.requestId === 'req-q')!;
  assert.equal(q.permission!.decision, null);
  assert.ok(!q.permission!.auto);
  assert.equal(t.turns[0].activity, 'Waiting for your answer');
  assert.equal(store.answerQuestions(t, 'req-q', [{ labels: ['SQLite'], other: null }, { labels: ['Auth'], other: null }]), true);
  assert.equal(controlResponses(sent, procId)[1].response.behavior, 'allow');
  store.cancel(t);
});

test('acceptEdits mode still prompts for a Bash request', () => {
  const { sent, t, procId, store } = startInMode('acceptEdits');
  assert.equal(controlResponses(sent, procId).length, 0);
  const seg = t.turns[0].segments.find(s => s.permission?.requestId === 'req-1')!;
  assert.equal(seg.permission!.decision, null);
  assert.ok(!seg.permission!.auto);
  assert.match(t.turns[0].activity!, /Waiting for permission: Bash/);
  store.cancel(t);
});

// ------------------------------------------------------------------------------------------ AskUserQuestion

const QUESTIONS = {
  questions: [
    {
      question: 'Which database?', header: 'Database', multiSelect: false,
      options: [
        { label: 'Postgres', description: 'Relational', preview: '```sql\nCREATE TABLE t();\n```' },
        { label: 'SQLite', description: 'Embedded' },
      ],
    },
    {
      question: 'Which features?', header: 'Features', multiSelect: true,
      options: [
        { label: 'Auth', description: 'Login' },
        { label: 'Search, full text', description: 'Has a comma' },
        { label: 'Billing', description: 'Payments' },
      ],
    },
  ],
};

function startWithQuestions(input: object = QUESTIONS) {
  const s = setup();
  const t = s.store.newThread();
  s.store.send(t, 'build it');
  const { procId } = s.spawns()[0];
  s.emit(procId, { type: 'system', subtype: 'init', session_id: 'sq' }, {
    type: 'control_request', request_id: 'req-q',
    request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input, tool_use_id: 'tu_q', requires_user_interaction: true },
  });
  const seg = t.turns[0].segments.find(x => x.kind === 'PERMISSION')!;
  return { ...s, t, procId, seg };
}

test('AskUserQuestion: single and multi-select answers are added to the input', () => {
  const { store, sent, t, procId, seg } = startWithQuestions();
  assert.equal(seg.permission!.toolName, 'AskUserQuestion');
  assert.match(seg.text, /Which database\?/);
  assert.equal(t.turns[0].activity, 'Waiting for your answer');

  // An unanswered question blocks the submission.
  assert.equal(store.answerQuestions(t, 'req-q', [{ labels: ['SQLite'], other: null }, { labels: [], other: '  ' }]), false);
  assert.equal(controlResponses(sent, procId).length, 0);

  assert.equal(store.answerQuestions(t, 'req-q', [
    { labels: ['SQLite'], other: null },
    // Picked out of order: answers follow the option order; a label containing ", " is quoted.
    { labels: ['Billing', 'Search, full text', 'Auth'], other: null },
  ]), true);
  const [r] = controlResponses(sent, procId);
  assert.deepEqual(r, {
    subtype: 'success',
    request_id: 'req-q',
    response: {
      behavior: 'allow',
      updatedInput: {
        ...QUESTIONS,
        answers: { 'Which database?': 'SQLite', 'Which features?': 'Auth, "Search, full text", Billing' },
      },
      toolUseID: 'tu_q',
    },
  });
  assert.equal(seg.permission!.decision, 'allow');
  assert.deepEqual(seg.permission!.answers, r.response.updatedInput.answers);

  // Answers are saved with the thread.
  const [loaded] = deserialize(serialize(store.threads));
  const saved = loaded.turns[0].segments.find(s => s.kind === 'PERMISSION')!.permission!;
  assert.equal(saved.decision, 'allow');
  assert.deepEqual(saved.answers, seg.permission!.answers);
});

test('AskUserQuestion: "Other" text is the answer; a picked preview is sent as an annotation', () => {
  const { store, sent, t, procId } = startWithQuestions();
  store.answerQuestions(t, 'req-q', [
    { labels: ['Postgres'], other: null },
    { labels: ['Auth'], other: '  Webhooks  ' },
  ]);
  const [r] = controlResponses(sent, procId);
  assert.deepEqual(r.response.updatedInput.answers, { 'Which database?': 'Postgres', 'Which features?': 'Auth, Webhooks' });
  assert.deepEqual(r.response.updatedInput.annotations, { 'Which database?': { preview: QUESTIONS.questions[0].options[0].preview } });
});

test('AskUserQuestion: a single-select "Other" answer replaces the options', () => {
  const single = { questions: [QUESTIONS.questions[0]] };
  const { store, sent, t, procId } = startWithQuestions(single);
  // Single-select takes exactly one answer.
  assert.equal(store.answerQuestions(t, 'req-q', [{ labels: ['Postgres'], other: 'MySQL' }]), false);
  assert.equal(store.answerQuestions(t, 'req-q', [{ labels: [], other: 'MySQL' }]), true);
  const [r] = controlResponses(sent, procId);
  assert.deepEqual(r.response.updatedInput, { ...single, answers: { 'Which database?': 'MySQL' } });
  assert.equal(r.response.updatedInput.annotations, undefined);
});

test('AskUserQuestion: Skip denies, and a later answer is ignored', () => {
  const { store, sent, t, procId, seg } = startWithQuestions();
  store.answerPermission(t, 'req-q', 'deny');
  assert.equal(store.answerQuestions(t, 'req-q', [{ labels: ['SQLite'], other: null }, { labels: ['Auth'], other: null }]), false);
  const responses = controlResponses(sent, procId);
  assert.equal(responses.length, 1);
  assert.equal(responses[0].response.behavior, 'deny');
  assert.equal(seg.permission!.decision, 'deny');
  assert.equal(seg.permission!.answers ?? null, null);
});

test('only AskUserQuestion prompts take answers', () => {
  const { store, sent, t, procId } = startWithPermission();
  assert.equal(store.answerQuestions(t, 'req-1', []), false);
  assert.equal(controlResponses(sent, procId).length, 0);
});

test('extra CLI arguments are split like a shell', () => {
  assert.deepEqual(parseArgs(`--add-dir "C:/my dir" --flag 'a b' x`), ['--add-dir', 'C:/my dir', '--flag', 'a b', 'x']);
  assert.deepEqual(parseArgs('  '), []);
});

test('markdown escapes HTML and only links safe URLs', () => {
  assert.equal(inline('<b>x</b>'), '&lt;b&gt;x&lt;/b&gt;');
  assert.match(inline('[a](https://example.com)'), /<a href="https:\/\/example.com"/);
  assert.doesNotMatch(inline('[a](javascript:alert(1))'), /<a /);
  assert.equal(inline('**bold** and `co*de*`'), '<strong>bold</strong> and <code>co*de*</code>');
  assert.match(toHtml('```js\nlet a = 1 < 2;\n```'), /<pre><code>let a = 1 &lt; 2;<\/code><\/pre>/);
  assert.match(toHtml('| a | b |\n|---|---|\n| 1 | 2 |'), /<td>1<\/td><td>2<\/td>/);
});

test('turns ask Claude to use AskUserQuestion, merged with a user --append-system-prompt', () => {
  const thread = { model: '', permissionMode: '' } as unknown as ChatThread;
  const turn = { parentSessionId: null } as unknown as Turn;
  const base = { defaultModel: '', defaultPermissionMode: '', extraArgs: '' } as unknown as Settings;
  let args = buildArgs(thread, turn, base);
  assert.equal(args[args.indexOf('--append-system-prompt') + 1], GUI_PROMPT);
  args = buildArgs(thread, turn, { ...base, extraArgs: '--append-system-prompt "Be terse." --debug' });
  assert.equal(args.filter(a => a === '--append-system-prompt').length, 1);
  assert.equal(args[args.indexOf('--append-system-prompt') + 1], GUI_PROMPT + '\n\nBe terse.');
  assert.ok(args.includes('--debug'));
});

test('images are sent as image blocks before the text, kept for edit-and-resend, and saved without their data', () => {
  const { store, spawns, emit } = setup();
  const t = store.newThread();
  const img = { name: 'shot.png', mediaType: 'image/png', data: 'AAAA', thumb: 'data:image/webp;base64,BBBB' };
  store.send(t, 'what is this?', [img]);
  const content = JSON.parse(spawns()[0].stdin).message.content;
  assert.deepEqual(content, [
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
    { type: 'text', text: 'what is this?' },
  ]);
  emit(spawns()[0].procId, ...turnEvents('s1', 'ok'));

  store.editAndResend(t, 0, 'and now?');
  assert.equal(JSON.parse(spawns()[1].stdin).message.content[0].source.data, 'AAAA');

  const saved = JSON.parse(serialize([t]));
  assert.deepEqual(saved[0].turns[0].images, [{ name: 'shot.png', mediaType: 'image/png', thumb: img.thumb }]);
  const loaded = deserialize(serialize([t]))[0].turns[0];
  assert.deepEqual(loaded.images, [{ name: 'shot.png', mediaType: 'image/png', data: null, thumb: img.thumb }]);
});

test('a message can be only images; without images the content stays a plain string', () => {
  const { store, spawns } = setup();
  const t = store.newThread();
  store.send(t, '   ', [{ name: 'a.png', mediaType: 'image/png', data: 'AAAA', thumb: '' }]);
  assert.equal(t.title, 'Image');
  assert.deepEqual(JSON.parse(spawns()[0].stdin).message.content.map((b: { type: string }) => b.type), ['image']);
  const t2 = store.newThread();
  store.send(t2, 'hello');
  assert.equal(JSON.parse(spawns()[1].stdin).message.content, 'hello');
});

test('quickReplies offers "Go ahead" or "Yes"/"No" when a reply ends by asking for it', () => {
  const cases: [string, ReturnType<typeof quickReplies>][] = [
    ['Next up is still the Tel Aviv fix: retry without the country code when the search API rejects it. Should I go ahead?', 'proceed'],
    ['Done.\n\nWant me to fix the other two as well?', 'proceed'],
    ['I can also add tests. Would you like me to do that?', 'proceed'],
    ['Shall I commit it?', 'proceed'],
    ['Ready to proceed?**', 'proceed'],
    // A short note after the question.
    ['The plan is below.\n\nShould I go ahead? It takes about five minutes.', 'proceed'],
    ['Can I delete the old build folder?\n\n(It is 2 GB.)', 'proceed'],
    // Invitations without a question mark.
    ['Let me know if you want me to proceed.', 'proceed'],
    ['Say the word and I will push it.', 'proceed'],
    ['I am waiting for your go-ahead.', 'proceed'],
    // Plain yes/no questions.
    ['I found two configs. Is the one in src/main the one you use?', 'yesno'],
    ['Does that match what you expected?', 'yesno'],
    ['- Sound good?', 'yesno'],
    ['Do you want it to run on save, or not?', 'yesno'],
    // Not something a button answers.
    ['Done. Should I go ahead? No, I already did, and the tests pass.', null],
    ['Which database do you use?', null],
    ['Should I use Postgres or MySQL?', null],
    ['Should I use Postgres. It is faster.', null],
    ['Why does it fail only on Windows?', null],
    ['Should I fix it?\n\nHere is the full log:\n\nline 1\nline 2', null],
    ['Let me know if you have any questions.', null],
    ["Let me know if you'd like me to change anything else.", null],
    ['Fixed the bug.', null],
    ['', null],
  ];
  for (const [reply, want] of cases) assert.equal(quickReplies(reply), want, reply);
});

test('the picked permission mode is remembered for new threads after a restart, until the default changes', () => {
  const { store, sent } = setup();
  const old = store.newThread();
  assert.equal(old.permissionMode, 'acceptEdits');
  store.pickPermissionMode(old, 'bypassPermissions');
  assert.equal(old.permissionMode, 'bypassPermissions');
  const saved = sent.find(m => m.type === 'savePermissionMode');
  assert.ok(saved && saved.type === 'savePermissionMode');

  const restarted = setup().store;
  restarted.load(serialize(store.threads), saved.json);
  assert.equal(restarted.threads[0].permissionMode, 'bypassPermissions');
  assert.equal(restarted.newThread().permissionMode, 'bypassPermissions');
  restarted.settings.defaultPermissionMode = 'plan';
  assert.equal(restarted.newThread().permissionMode, 'plan');

  for (const bad of [null, '', 'nonsense', '{"mode":"bogus","over":"acceptEdits"}']) {
    const s = setup().store;
    s.load(null, bad);
    assert.equal(s.newThread().permissionMode, 'acceptEdits');
  }
  store.saveNow(); // clears the pending save timer
  restarted.saveNow();
});

test('the panel is enlarged automatically only where text would be tiny, and zooms in steps', () => {
  assert.equal(autoZoom(3840, 1, 13), 150); // 4K at 100% scale
  assert.equal(autoZoom(3840, 1, 19), 100); // the IDE font is already large
  assert.equal(autoZoom(2560, 1.5, 13), 100); // 4K at 150% scale
  assert.equal(autoZoom(1920, 1, 13), 100);
  assert.equal(stepZoom(150, 1), 175);
  assert.equal(stepZoom(140, -1), 125); // an automatic zoom between steps
  assert.equal(stepZoom(300, 1), 300);
  assert.equal(stepZoom(70, -1), 70);
  for (const bad of [undefined, null, 'x', 5, 900, NaN]) assert.equal(validZoom(bad), 0);
  assert.equal(validZoom(125), 125);
});

test('the chosen font falls back to the IDE font and cannot break out of the CSS value', () => {
  assert.equal(fontFamilyCss(''), '');
  assert.equal(fontFamilyCss(undefined), '');
  assert.equal(fontFamilyCss('Segoe UI'), '"Segoe UI", var(--ct-font)');
  assert.equal(fontFamilyCss("'Fira Sans', sans-serif"), '"Fira Sans", sans-serif, var(--ct-font)');
  assert.equal(fontFamilyCss('a"; } b'), '"a  b", var(--ct-font)');
  assert.equal(validFontSize(18), 18);
  for (const bad of [0, 3, 500, NaN, '18', undefined]) assert.equal(validFontSize(bad), 0);
});
