import fs from 'node:fs';
import path from 'node:path';
import { stringify } from 'yaml';
import { parseSheet, type AgentSheet } from '../agents/sheet.js';

/**
 * Discussions envoyées depuis le PC : un dossier de travail par discussion et une fiche `disc-….yaml`.
 * Le Hub n'a pas de mot de passe : tout ce qui arrive de l'extérieur est vérifié ici.
 */

export const PREFIXE = 'disc-';

export const isDiscussion = (id: string): boolean => id.startsWith(PREFIXE);

/** Les derniers messages repris dans l'écran : la session, elle, est envoyée entière. */
const HISTORIQUE_MAX = 200;
const MESSAGE_MAX = 20_000;

export const discussionId = (slug: string): string | null =>
  /^[a-z0-9][a-z0-9-]{0,59}$/.test(slug) ? PREFIXE + slug : null;

export const isSessionId = (id: string): boolean => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);

/**
 * Chemin relatif acceptable dans un dossier de discussion. Aucun fichier caché : un `.claude/settings.json` ou un
 * `.mcp.json` envoyé ainsi ferait exécuter des commandes sur le serveur.
 */
export function safePath(relatif: string): boolean {
  if (relatif === '' || relatif.length > 300 || /[\\:\0]/.test(relatif)) return false;
  return relatif.split('/').every((s) => s !== '' && !s.startsWith('.') && s.toLowerCase() !== 'node_modules');
}

/** Nom du dossier où `claude` range les sessions d'un dossier de travail. */
export const projectSlug = (dossier: string): string => dossier.replace(/[^A-Za-z0-9]/g, '-');

export const workDir = (dir: string, id: string): string => path.resolve(dir, id);

export const transcriptPath = (claudeHome: string, dir: string, id: string, session: string): string =>
  path.join(claudeHome, 'projects', projectSlug(workDir(dir, id)), `${session}.jsonl`);

export type Message = { kind: 'user' | 'text'; text: string };

type Bloc = { type?: unknown; text?: unknown };

function texte(contenu: unknown): string {
  if (typeof contenu === 'string') return contenu;
  if (!Array.isArray(contenu)) return '';
  return (contenu as Bloc[])
    .filter((b) => b?.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text as string)
    .join('\n');
}

/** Ce que les deux parties se sont dit, sans les consignes injectées, les outils ni les sous-agents. */
export async function historyOf(lignes: Iterable<string> | AsyncIterable<string>): Promise<Message[]> {
  const messages: Message[] = [];
  for await (const ligne of lignes) {
    let o: { type?: unknown; isMeta?: unknown; isSidechain?: unknown; isCompactSummary?: unknown; message?: { content?: unknown } };
    try {
      o = JSON.parse(ligne) as typeof o;
    } catch {
      continue;
    }
    if (o === null || typeof o !== 'object' || (o.type !== 'user' && o.type !== 'assistant')) continue;
    if (o.isMeta || o.isSidechain || o.isCompactSummary) continue;
    const propre = texte(o.message?.content)
      .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
      .trim();
    // Une ligne « utilisateur » qui commence par une balise vient de l'application, pas du clavier.
    if (propre === '' || propre.startsWith('[Request interrupted') || (o.type === 'user' && /^<[a-z][a-z0-9_-]*[ >]/.test(propre))) continue;
    messages.push({ kind: o.type === 'user' ? 'user' : 'text', text: propre.slice(0, MESSAGE_MAX) });
    if (messages.length > HISTORIQUE_MAX) messages.shift();
  }
  return messages;
}

export function saveDiscussion(dir: string, id: string, titre: string, skills: string[]): AgentSheet {
  const travail = workDir(dir, id);
  const yaml = stringify({
    nom: titre,
    couleur: '#39c5cf',
    skills,
    dossier: travail,
    entrees: [],
    livrable: 'texte',
    permissions: { allow: ['Read', 'Glob', 'Grep', 'Skill'], deny: [] },
    ecriture: travail,
    conversation: true,
  });
  const fiche = parseSheet(id, yaml);
  fs.mkdirSync(travail, { recursive: true });
  fs.writeFileSync(`${travail}.yaml.tmp`, yaml);
  fs.renameSync(`${travail}.yaml.tmp`, `${travail}.yaml`);
  return fiche;
}

export function deleteDiscussion(dir: string, claudeHome: string, id: string): void {
  const travail = workDir(dir, id);
  fs.rmSync(`${travail}.yaml`, { force: true });
  fs.rmSync(travail, { recursive: true, force: true });
  fs.rmSync(path.join(claudeHome, 'projects', projectSlug(travail)), { recursive: true, force: true });
}
