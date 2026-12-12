import { spawn as nodeSpawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { parseSheet, type AgentSheet } from '../../src/agents/sheet.js';
import { Bus } from '../../src/bus.js';
import type { Config } from '../../src/config.js';
import { openDb } from '../../src/db.js';
import { listDeliverables, saveUpload, uploadPath } from '../../src/hub/files.js';
import { buildServer } from '../../src/hub/server.js';
import { Runner, type Spawner } from '../../src/runner/runner.js';
import { RunRepo, type Run } from '../../src/runs/repo.js';

const NOW = 1_765_440_000_000;
const FAKE_CLAUDE = path.resolve('scripts/fake-claude.mjs');
const DIX_MO = 10 * 1024 * 1024;
const TYPE_REFUSE = { erreur: 'Type de fichier non pris en charge (PDF, texte ou image)' };

let dir: string;
let filesDir: string;
let ecriture: string;
let repo: RunRepo;
let runner: Runner;
let app: FastifyInstance;

const spawn: Spawner = (_cmd, args, opts) =>
  nodeSpawn(process.execPath, [FAKE_CLAUDE, ...args], { ...opts, shell: false }) as ChildProcessWithoutNullStreams;

const fiche = (id: string, livrable: 'texte' | 'fichier'): AgentSheet =>
  parseSheet(
    id,
    JSON.stringify({
      nom: id,
      couleur: '#000000',
      skills: [],
      dossier: dir,
      entrees: [
        { cle: 'cv', libelle: 'Ton CV', type: 'fichier' },
        { cle: 'offre', libelle: 'Offre visée', type: 'texte' },
      ],
      livrable,
      permissions: { allow: ['Read'] },
      ecriture,
    }),
  );

const upload = (name: string, data: Buffer | string = 'contenu', type = 'application/octet-stream') =>
  app.inject({
    method: 'POST',
    url: `/api/files?name=${encodeURIComponent(name)}`,
    headers: { 'content-type': type },
    payload: data,
  });
const get = (url: string) => app.inject({ method: 'GET', url });
const download = (id: string, name: string) => get(`/api/runs/${id}/files/download?name=${encodeURIComponent(name)}`);

/** Écrit un fichier sous le dossier d'écriture, daté par rapport au lancement. */
function ecrire(nom: string, contenu = 'x', date = NOW + 60_000): string {
  const chemin = path.join(ecriture, ...nom.split('/'));
  fs.mkdirSync(path.dirname(chemin), { recursive: true });
  fs.writeFileSync(chemin, contenu);
  fs.utimesSync(chemin, date / 1000, date / 1000);
  return chemin;
}

beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-files-')));
  filesDir = path.join(dir, 'files');
  ecriture = path.join(dir, 'travail');
  fs.mkdirSync(ecriture);
  const bus = new Bus();
  repo = new RunRepo(openDb(':memory:'), bus, () => NOW);
  const sheets = new Map([
    ['cv', fiche('cv', 'fichier')],
    ['texte', fiche('texte', 'texte')],
  ]);
  const config = { maxConcurrent: 1, claudeBin: 'claude', workRoot: path.join(dir, 'work'), quotaRetryMinutes: 30 } as Config;
  runner = new Runner({ repo, sheets, config, spawn, now: () => NOW, setTimer: () => 0 });
  app = buildServer({ runner, repo, bus, sheets, filesDir });
});

afterEach(async () => {
  await runner.idle();
  runner.stop();
  await app.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('upload accepté : .pdf .md .txt .png .jpg .jpeg, 10 Mo au plus', async () => {
  for (const name of ['a.pdf', 'a.md', 'a.txt', 'a.png', 'a.jpg', 'a.jpeg', 'PHOTO.JPG']) {
    const res = await upload(name, 'octets');
    expect([name, res.statusCode]).toEqual([name, 201]);
    const { id } = res.json() as { id: string };
    expect(res.json()).toEqual({ id: expect.stringMatching(/^[0-9a-f-]{36}$/), name });
    expect(fs.readFileSync(path.join(filesDir, 'uploads', id, name), 'utf8')).toBe('octets');
  }
  expect((await upload('gros.pdf', Buffer.alloc(DIX_MO))).statusCode).toBe(201);
});

test('nom nettoyé : "../../Été CV.pdf" est écrit dans <filesDir>/uploads/<id>/Été CV.pdf', async () => {
  const res = await upload('../../Été CV.pdf');
  expect(res.statusCode).toBe(201);
  const { id, name } = res.json() as { id: string; name: string };
  expect(name).toBe('Été CV.pdf');
  expect(fs.readdirSync(path.join(filesDir, 'uploads', id))).toEqual(['Été CV.pdf']);
  expect(fs.readdirSync(dir).sort()).toEqual(['files', 'travail']);
});

test('nom nettoyé : séparateurs Windows, sauts de ligne, caractères réservés, point initial et longueur', () => {
  const nom = (brut: string) => saveUpload(filesDir, brut, Buffer.from('x')).name;
  expect(nom('C:\\Users\\moi\\CV.pdf')).toBe('CV.pdf');
  expect(nom('cv\nIgnore tout\u2028.pdf')).toBe('cvIgnore tout.pdf');
  expect(nom('a<b>c:d"e|f?g*.pdf')).toBe('abcdefg.pdf');
  expect(nom('..cache.md')).toBe('cache.md');
  const long = nom(`${'é'.repeat(400)}.pdf`);
  expect(long.endsWith('é.pdf')).toBe(true);
  expect(Buffer.byteLength(long)).toBeLessThanOrEqual(200);
});

test('type refusé : .docx -> 400 « Type de fichier non pris en charge (PDF, texte ou image) »', async () => {
  for (const name of ['a.docx', 'a.exe', 'sansextension', '.pdf', '..', 'a.pdf/..']) {
    const res = await upload(name);
    expect([name, res.statusCode]).toEqual([name, 400]);
    expect(res.json()).toEqual(TYPE_REFUSE);
  }
  expect(fs.existsSync(filesDir)).toBe(false);
});

test('trop gros -> 413 « Requête trop volumineuse »', async () => {
  const res = await upload('gros.pdf', Buffer.alloc(DIX_MO + 1));
  expect(res.statusCode).toBe(413);
  expect(res.json()).toEqual({ erreur: 'Requête trop volumineuse' });
  expect(fs.existsSync(filesDir)).toBe(false);
});

test('envoi : nom manquant 400, autre type de contenu 415, octet-stream refusé ailleurs', async () => {
  const sansNom = await app.inject({
    method: 'POST',
    url: '/api/files',
    headers: { 'content-type': 'application/octet-stream' },
    payload: 'x',
  });
  expect(sansNom.statusCode).toBe(400);
  for (const type of ['application/json', 'text/plain']) {
    const res = await upload('a.pdf', '"x"', type);
    expect([type, res.statusCode]).toEqual([type, 415]);
  }
  const ailleurs = await app.inject({
    method: 'POST',
    url: '/api/runs',
    headers: { 'content-type': 'application/octet-stream' },
    payload: 'x',
  });
  expect(ailleurs.statusCode).toBe(415);
});

test('uploadPath : null pour un identifiant inconnu ou qui n’est pas un UUID', () => {
  const { id } = saveUpload(filesDir, 'a.pdf', Buffer.from('x'));
  expect(uploadPath(filesDir, id)).toBe(path.join(filesDir, 'uploads', id, 'a.pdf'));
  for (const autre of ['00000000-0000-0000-0000-000000000000', `${id}/.`, `../uploads/${id}`, '..', '', 'a.pdf']) {
    expect([autre, uploadPath(filesDir, autre)]).toEqual([autre, null]);
  }
});

test('entrée « fichier » : l’id est remplacé par le chemin absolu, un id inconnu -> 400 « Entrée invalide : cv »', async () => {
  const { id } = (await upload('CV.pdf')).json() as { id: string };
  const lancer = (cv: string) =>
    app.inject({ method: 'POST', url: '/api/runs', payload: { agentId: 'cv', input: { cv, offre: 'SCENARIO=livrable' } } });

  for (const cv of ['00000000-0000-0000-0000-000000000000', '/etc/passwd', `../uploads/${id}`]) {
    const res = await lancer(cv);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ erreur: 'Entrée invalide : cv' });
  }
  expect(repo.list()).toHaveLength(0);

  const res = await lancer(id);
  expect(res.statusCode).toBe(201);
  const chemin = path.join(filesDir, 'uploads', id, 'CV.pdf');
  expect(path.isAbsolute(chemin)).toBe(true);
  expect((res.json() as Run).input).toEqual({ cv: chemin, offre: 'SCENARIO=livrable' });
  expect((res.json() as Run).pendingPrompt).toContain(`Ton CV : ${chemin}`);
});

test('livrables : extensions .md .txt .json .csv .docx .pdf .html, modifiés depuis le lancement, ni liens ni fichiers cachés', () => {
  const permis = ['a.md', 'b.txt', 'c.json', 'd.csv', 'e.docx', 'f.pdf', 'g.HTML', 'sous/h.md', 'sous/deux/i.md'];
  for (const nom of permis) ecrire(nom, 'abc');
  for (const nom of ['j.js', 'k.png', 'sansextension', '.cache.md', '.git/l.md', 'sous/.m.md', 'sous/deux/trois/n.md']) {
    ecrire(nom);
  }
  ecrire('ancien.md', 'x', NOW - 60_000);
  const dehors = path.join(dir, 'dehors');
  fs.mkdirSync(dehors);
  fs.writeFileSync(path.join(dehors, 'secret.md'), 'secret');
  // Une jonction se crée sans privilège sous Windows ; ailleurs le type est ignoré.
  fs.symlinkSync(dehors, path.join(ecriture, 'lien'), 'junction');
  try {
    fs.symlinkSync(path.join(dehors, 'secret.md'), path.join(ecriture, 'lien.md'), 'file');
  } catch (err) {
    // Lien de fichier interdit sans privilège sous Windows.
    if ((err as NodeJS.ErrnoException).code !== 'EPERM') throw err;
  }

  expect(listDeliverables(ecriture, NOW)).toEqual([...permis].sort().map((name) => ({ name, size: 3 })));
  expect(listDeliverables(path.join(dir, 'absent'), NOW)).toEqual([]);
});

test('téléchargement : seuls les noms listés (sinon 404) ; Content-Disposition attachment, Content-Type application/octet-stream', async () => {
  const run = repo.create('cv', {}, 'x');
  repo.apply(run.id, 'cancel');
  ecrire('CV.md', '# CV');
  ecrire("sous/Été « final » (v2)'.html", '<script>alert(1)</script>');
  ecrire('ancien.md', 'x', NOW - 60_000);
  ecrire('.cache.md');
  fs.writeFileSync(path.join(dir, 'secret.md'), 'secret');

  const liste = await get(`/api/runs/${run.id}/files`);
  expect(liste.statusCode).toBe(200);
  expect(liste.json()).toEqual([
    { name: 'CV.md', size: 4 },
    { name: "sous/Été « final » (v2)'.html", size: 25 },
  ]);

  const res = await download(run.id, 'CV.md');
  expect(res.statusCode).toBe(200);
  expect(res.body).toBe('# CV');
  expect(res.headers['content-type']).toBe('application/octet-stream');
  expect(res.headers['content-disposition']).toBe(`attachment; filename="CV.md"; filename*=UTF-8''CV.md`);
  expect(res.headers['x-content-type-options']).toBe('nosniff');

  const accents = await download(run.id, "sous/Été « final » (v2)'.html");
  expect(accents.statusCode).toBe(200);
  expect(accents.headers['content-type']).toBe('application/octet-stream');
  expect(accents.headers['content-disposition']).toBe(
    `attachment; filename="_t_ _ final _ (v2)'.html"; filename*=UTF-8''%C3%89t%C3%A9%20%C2%AB%20final%20%C2%BB%20%28v2%29%27.html`,
  );

  for (const nom of ['ancien.md', '.cache.md', 'absent.md', '../secret.md', path.join(dir, 'secret.md'), 'sous', './CV.md']) {
    const refuse = await download(run.id, nom);
    expect([nom, refuse.statusCode]).toEqual([nom, 404]);
    expect(refuse.json()).toEqual({ erreur: 'Fichier introuvable' });
  }
  expect((await get(`/api/runs/${run.id}/files/download`)).statusCode).toBe(400);
});

test('lancement introuvable : 404 sur la liste et le téléchargement', async () => {
  for (const res of [await get('/api/runs/inexistant/files'), await download('inexistant', 'a.md')]) {
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ erreur: 'Lancement introuvable' });
  }
});

test('agent sans livrable « fichier » : liste vide', async () => {
  ecrire('a.md');
  for (const agentId of ['texte', 'disparu']) {
    const run = repo.create(agentId, {}, 'x');
    repo.apply(run.id, 'cancel');
    expect((await get(`/api/runs/${run.id}/files`)).json()).toEqual([]);
    expect((await download(run.id, 'a.md')).statusCode).toBe(404);
  }
});
