// Faux `claude` pour les tests : lit le prompt sur stdin et rejoue le scénario
// désigné par `SCENARIO=<nom>` dans ce texte (question, livrable, quota, crash, lent).
const SESSION = 'fake-1';

const emit = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`);
const init = () => emit({ type: 'system', subtype: 'init', cwd: process.cwd(), session_id: SESSION, tools: ['Read'], mcp_servers: [], model: 'fake', permissionMode: 'default', apiKeySource: 'none' });
const assistant = (text) => emit({ type: 'assistant', message: { id: 'msg_fake', type: 'message', role: 'assistant', model: 'fake', content: [{ type: 'text', text }], stop_reason: 'end_turn' }, parent_tool_use_id: null, session_id: SESSION });
const result = (text, isError = false) => emit({ type: 'result', subtype: isError ? 'error' : 'success', is_error: isError, duration_ms: 10, num_turns: 1, result: text, session_id: SESSION });

const finish = (text) => {
  assistant(text);
  result(text);
};

let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { prompt += chunk; });
process.stdin.on('end', () => {
  const scenario = /SCENARIO=(\w+)/.exec(prompt)?.[1] ?? 'livrable';
  init();
  switch (scenario) {
    case 'question':
      finish('Je réfléchis\n<<QUESTION>>\nInfra ou support ?');
      break;
    case 'quota':
      result('Claude AI usage limit reached|1765450800', true);
      break;
    case 'crash':
      assistant('Je commence…');
      process.stderr.write('fake-claude : plantage simulé\n');
      process.exitCode = 1;
      break;
    case 'lent':
      setTimeout(() => finish('<<LIVRABLE>>\nPost final'), 10_000);
      break;
    default:
      finish('<<LIVRABLE>>\nPost final');
  }
});
