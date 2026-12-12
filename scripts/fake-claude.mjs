// Faux `claude` pour les tests : lit le prompt sur stdin et rejoue le scénario
// désigné par `SCENARIO=<nom>` dans ce texte (question, livrable, quota, crash, lent,
// direct, bavard, long, fichier, fragile).
import fs from 'node:fs';
import path from 'node:path';
const SESSION = 'fake-1';

const emit = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`);
const init = () => emit({ type: 'system', subtype: 'init', cwd: process.cwd(), session_id: SESSION, tools: ['Read'], mcp_servers: [], model: 'fake', permissionMode: 'default', apiKeySource: 'none' });
const assistant = (text) => emit({ type: 'assistant', message: { id: 'msg_fake', type: 'message', role: 'assistant', model: 'fake', content: [{ type: 'text', text }], stop_reason: 'end_turn' }, parent_tool_use_id: null, session_id: SESSION });
const tool = (name, input) => emit({ type: 'assistant', message: { id: 'msg_fake', type: 'message', role: 'assistant', model: 'fake', content: [{ type: 'tool_use', id: 'toolu_fake', name, input }], stop_reason: 'tool_use' }, parent_tool_use_id: null, session_id: SESSION });
const result = (text, isError = false) => emit({ type: 'result', subtype: isError ? 'error' : 'success', is_error: isError, duration_ms: 10, num_turns: 1, result: text, session_id: SESSION });

const finish = (text) => {
  assistant(text);
  result(text);
};

/** Joue les étapes une à une, comme un agent qu'on regarde travailler, puis livre. */
const progressively = (steps, pauseMs, lastPauseMs) => {
  const [step, ...rest] = steps;
  if (!step) return setTimeout(() => finish('<<LIVRABLE>>\nPost final'), lastPauseMs);
  step();
  setTimeout(() => progressively(rest, pauseMs, lastPauseMs), pauseMs);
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
    case 'direct':
      progressively(
        [
          () => tool('Skill', { skill: 'lk-post' }),
          () => tool('Read', { file_path: '/home/agent/.claude/linkedin/voix.md' }),
          () => tool('Read', { file_path: '/home/agent/.claude/linkedin/journal.md' }),
          () => assistant('Trois accroches rédigées, je garde la deuxième.'),
          () => tool('Skill', { skill: 'lk-humain' }),
        ],
        300,
        4000,
      );
      break;
    case 'bavard':
      for (let i = 1; i <= 300; i++) assistant(`Bloc ${i}`);
      finish('<<LIVRABLE>>\nPost final');
      break;
    case 'long':
      finish(`<<LIVRABLE>>\n<img src=x onerror="document.title='pirate'"><h1>Titre</h1>\n${'x'.repeat(600)}\n${'Une ligne du livrable.\n'.repeat(80)}FIN`);
      break;
    case 'fichier':
      // Le dossier d'écriture de la fiche de démonstration, voisin du dossier de travail.
      fs.writeFileSync(path.join(process.cwd(), '..', 'ecriture', 'rapport.md'), '# Rapport\n');
      finish('<<LIVRABLE>>\nRapport prêt');
      break;
    case 'fragile':
      // Plante au premier essai ; la relance, dont le prompt commence par le rappel du Runner, dure.
      if (prompt.startsWith('La tentative précédente')) setTimeout(() => finish('<<LIVRABLE>>\nPost final'), 10_000);
      else process.exitCode = 1;
      break;
    case 'lent':
      setTimeout(() => finish('<<LIVRABLE>>\nPost final'), 10_000);
      break;
    default:
      finish('<<LIVRABLE>>\nPost final');
  }
});
