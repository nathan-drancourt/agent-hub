import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';

export type AgentSheet = {
  id: string;
  nom: string;
  couleur: string;
  skills: string[];
  dossier: string;
  entrees: { cle: string; libelle: string; type: 'texte' | 'choix' | 'fichier'; options?: string[] }[];
  livrable: 'texte' | 'fichier' | 'deploiement';
  permissions: { allow: string[]; deny: string[] };
  /** Seul dossier où le hook de permission autorise Write, Edit et les arguments des scripts. */
  ecriture: string | null;
  /** Scripts que l'agent peut lancer par `node <script>` (exige `ecriture`). */
  scripts: string[];
  planification: string | null;
  delaiMaxMinutes: number;
  /** Discussion poursuivie : pas de marqueurs de fin de tour, et aucun réglage lu dans son dossier. */
  conversation: boolean;
};

const schema = z.strictObject({
  nom: z.string().min(1),
  couleur: z.string().min(1),
  skills: z.array(z.string()),
  dossier: z.string().min(1),
  entrees: z.array(
    z.strictObject({
      cle: z.string().min(1),
      libelle: z.string().min(1),
      type: z.enum(['texte', 'choix', 'fichier']),
      options: z.array(z.string()).optional(),
    }),
  ),
  livrable: z.enum(['texte', 'fichier', 'deploiement']),
  permissions: z.strictObject({
    allow: z.array(z.string()),
    deny: z.array(z.string()).default([]),
  }),
  planification: z.string().nullable().default(null),
  delaiMaxMinutes: z.number().int().positive().default(30),
  ecriture: z.string().min(1).optional(),
  scripts: z.array(z.string().min(1)).optional(),
  conversation: z.boolean().default(false),
}).refine((f) => f.scripts === undefined || f.ecriture !== undefined, {
  message: '`scripts` exige `ecriture`',
  path: ['scripts'],
});

const developperDossier = (dossier: string): string =>
  dossier === '~' || dossier.startsWith('~/') ? path.join(os.homedir(), dossier.slice(1)) : dossier;

/** Chemin absolu obligatoire après développement de `~` : le hook le compare tel quel. */
function cheminAbsolu(champ: string, valeur: string): string {
  const chemin = developperDossier(valeur);
  if (!path.isAbsolute(chemin)) throw new Error(`« ${champ} » doit être un chemin absolu ou commencer par ~/ : ${valeur}`);
  return path.resolve(chemin);
}

/** Le dossier d'écriture ne doit couvrir ni la racine, ni le dossier personnel, ni ~/.claude, ni des skills. */
function dossierEcriture(valeur: string): string {
  const dossier = cheminAbsolu('ecriture', valeur);
  const segments = dossier.split(path.sep).map((s) => s.toLowerCase());
  if (
    path.parse(dossier).root === dossier ||
    path.relative(os.homedir(), dossier) === '' ||
    segments.at(-1) === '.claude' ||
    segments.includes('skills')
  ) {
    throw new Error(`« ecriture » trop large ou dans des skills : ${valeur}`);
  }
  return dossier;
}

export function parseSheet(id: string, yamlText: string): AgentSheet {
  const fiche = schema.parse(parse(yamlText));
  return {
    id,
    ...fiche,
    dossier: developperDossier(fiche.dossier),
    ecriture: fiche.ecriture === undefined ? null : dossierEcriture(fiche.ecriture),
    scripts: (fiche.scripts ?? []).map((s) => cheminAbsolu('scripts', s)),
  };
}

export function loadSheets(dir: string): Map<string, AgentSheet> {
  const fiches = new Map<string, AgentSheet>();
  for (const fichier of fs.readdirSync(dir).filter((f) => f.endsWith('.yaml')).sort()) {
    const id = fichier.slice(0, -'.yaml'.length);
    try {
      fiches.set(id, parseSheet(id, fs.readFileSync(path.join(dir, fichier), 'utf8')));
    } catch (err) {
      throw new Error(`Fiche d'agent invalide : ${fichier} (${err instanceof Error ? err.message : String(err)})`);
    }
  }
  return fiches;
}
