const fs = require('fs');
const os = require('os');
const path = require('path');
const { randomUUID } = require('crypto');

const args = process.argv.slice(2);
if (args.includes('--version')) {
  console.log('0.0.0 (Fake Claude)');
  process.exit(0);
}

if (args[0] === 'agents') {
  const list = path.join(os.homedir(), 'fake-agents.json');
  console.log(fs.existsSync(list) ? fs.readFileSync(list, 'utf8') : '[]');
  process.exit(0);
}

if (args.includes('--worktree')) {
  const worktree = path.join(process.cwd(), '.claude', 'worktrees', 'fake-tree');
  fs.mkdirSync(worktree, { recursive: true });
  process.chdir(worktree);
}

const flag = (name) => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
let model = flag('--model') ?? 'default';
let mode = flag('--permission-mode') ?? 'default';
const written = new Map();

const resumeIndex = args.indexOf('--resume');
const sessionId = resumeIndex >= 0 ? args[resumeIndex + 1] : randomUUID();
const projectDir = path.join(os.homedir(), '.claude', 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
const transcript = path.join(projectDir, `${sessionId}.jsonl`);
fs.mkdirSync(projectDir, { recursive: true });
fs.appendFileSync(path.join(os.homedir(), 'claude-runs.jsonl'), JSON.stringify({ pid: process.pid, args, env: Object.keys(process.env) }) + '\n');

const emit = (message) => process.stdout.write(JSON.stringify({ session_id: sessionId, ...message }) + '\n');
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const approvals = new Map();
const queue = [];
let interrupted = false;
let stuck = false;
let working = false;
let nextRequest = 0;

let lastUserId;
const record = (role, content, id) => fs.appendFileSync(transcript, JSON.stringify({
  type: role, uuid: role === 'user' ? (lastUserId = randomUUID()) : randomUUID(), sessionId, cwd: process.cwd(), timestamp: new Date().toISOString(), message: { id, role, content },
}) + '\n');

if (resumeIndex >= 0 && !fs.existsSync(transcript)) {
  process.stderr.write(`No conversation found with session ID: ${sessionId}\n`);
  process.exit(1);
}

const history = () => fs.existsSync(transcript) ? fs.readFileSync(transcript, 'utf8') : '';

function askPermission(tool_name, input) {
  const request_id = `fake-${++nextRequest}`;
  emit({ type: 'assistant', message: { id: randomUUID(), content: [{ type: 'tool_use', id: request_id, name: tool_name, input }] } });
  if (args.includes('--dangerously-skip-permissions') && tool_name !== 'AskUserQuestion') return Promise.resolve({ behavior: 'allow', updatedInput: input });
  emit({ type: 'control_request', request_id, request: { subtype: 'can_use_tool', tool_name, input, tool_use_id: request_id } });
  return new Promise((resolve) => approvals.set(request_id, resolve));
}

async function speak(text, delay = 15) {
  const id = `msg_${randomUUID()}`;
  const stream = (event) => emit({ type: 'stream_event', parent_tool_use_id: null, event });
  stream({ type: 'message_start', message: { id } });
  let spoken = '';
  for (const piece of text.match(/\S+\s*/g) ?? []) {
    if (interrupted) break;
    spoken += piece;
    stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: piece } });
    await pause(delay);
  }
  if (interrupted) return;
  stream({ type: 'content_block_stop', index: 0 });
  stream({ type: 'message_stop' });
  emit({ type: 'assistant', message: { id, content: [{ type: 'text', text: spoken }] } });
  record('assistant', [{ type: 'text', text: spoken }], id);
}

async function respondTo(content) {
  const images = Array.isArray(content) ? content.filter((block) => block.type === 'image').length : 0;
  const prompt = Array.isArray(content) ? content.filter((block) => block.type === 'text').map((block) => block.text).join('\n') : content;
  if (/die before saving/.test(prompt)) process.exit(3);
  record('user', prompt);
  let match;
  if (/crash now/.test(prompt)) {
    process.stderr.write('simulated crash\n');
    process.exit(3);
  }
  if (/get stuck/.test(prompt)) {
    stuck = true;
    setInterval(() => undefined, 1_000);
    await new Promise(() => undefined);
  }
  if (/emit garbage/.test(prompt)) process.stdout.write('this is not json\n');
  if (/What colour/.test(prompt)) {
    await speak(images ? 'Red' : 'no image');
  } else if (/which model and mode/.test(prompt)) {
    await speak(`${model} ${mode}`);
  } else if (/What number/.test(prompt)) {
    await speak(history().match(/Remember the number (\d+)/)?.[1] ?? 'unknown');
  } else if ((match = prompt.match(/Write tool to create (\S+) containing (\S+?)(?:\.| in )/))) {
    const input = { file_path: path.join(process.cwd(), match[1]), content: match[2] };
    const decision = await askPermission('Write', input);
    if (decision.behavior === 'allow') {
      fs.writeFileSync(decision.updatedInput.file_path, decision.updatedInput.content);
      written.set(lastUserId, decision.updatedInput.file_path);
    }
    await speak(decision.behavior === 'allow' ? 'done' : 'refused');
  } else if (/AskUserQuestion/.test(prompt)) {
    const question = 'Tea or coffee?';
    const decision = await askPermission('AskUserQuestion', {
      questions: [{ question, header: 'Drink', multiSelect: false, options: [{ label: 'Tea', description: 'Tea' }, { label: 'Coffee', description: 'Coffee' }] }],
    });
    await speak(decision.updatedInput?.answers?.[question] ?? 'unanswered');
  } else if (/essay/.test(prompt)) {
    await speak('river '.repeat(600), 20);
  } else {
    await speak(prompt.match(/exactly: (.*)$/)?.[1] ?? 'ok');
  }
}

function control(request) {
  if (request.subtype === 'set_model') model = request.model;
  if (request.subtype === 'set_permission_mode') mode = request.mode;
  if (request.subtype === 'initialize') {
    return {
      models: [{ value: 'haiku', displayName: 'Haiku', description: 'Fast' }, { value: 'sonnet', displayName: 'Sonnet', description: 'Balanced' }],
      commands: [{ name: 'compact', description: 'Free up context', argumentHint: '' }],
    };
  }
  if (request.subtype === 'rewind_files') {
    const file = written.get(request.user_message_id);
    if (file) fs.rmSync(file, { force: true });
    return { canRewind: !!file };
  }
  return {};
}

async function drain() {
  if (working) return;
  working = true;
  while (queue.length) {
    interrupted = false;
    emit({ type: 'system', subtype: 'init', cwd: process.cwd() });
    const batch = queue.splice(0);
    await respondTo(batch.length === 1 ? batch[0] : batch.join('\n'));
    emit({ type: 'result', subtype: interrupted ? 'error_during_execution' : 'success', is_error: interrupted, usage: { input_tokens: 10, output_tokens: 5 } });
  }
  working = false;
}

let buffer = '';
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  const lines = buffer.split('\n');
  buffer = lines.pop();
  for (const line of stuck ? [] : lines.filter(Boolean)) {
    const message = JSON.parse(line);
    if (message.type === 'user') {
      queue.push(message.message.content);
      drain();
    } else if (message.type === 'control_response') {
      approvals.get(message.response.request_id)?.(message.response.response);
      approvals.delete(message.response.request_id);
    } else if (message.type === 'control_request') {
      if (message.request.subtype === 'interrupt') {
        interrupted = true;
        approvals.forEach((resolve, request_id) => {
          emit({ type: 'control_cancel_request', request_id });
          resolve({ behavior: 'deny' });
        });
      }
      emit({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response: control(message.request) } });
    }
  }
});
process.stdin.on('end', () => { if (!stuck) process.exit(0); });
