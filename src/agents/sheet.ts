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
  planification: string | null;
  delaiMaxMinutes: number;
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
});

const developperDossier = (dossier: string): string =>
  dossier === '~' || dossier.startsWith('~/') ? path.join(os.homedir(), dossier.slice(1)) : dossier;

export function parseSheet(id: string, yamlText: string): AgentSheet {
  const fiche = schema.parse(parse(yamlText));
  return { id, ...fiche, dossier: developperDossier(fiche.dossier) };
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
