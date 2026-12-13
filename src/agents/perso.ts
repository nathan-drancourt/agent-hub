import fs from 'node:fs';
import path from 'node:path';
import { stringify } from 'yaml';
import { z } from 'zod';
import { parseSheet, type AgentSheet } from './sheet.js';

/**
 * Agents créés depuis l'interface. Le Hub n'a pas de mot de passe : la saisie ne porte jamais de droits, de dossier
 * ni de script. Chaque agent lit, utilise ses skills et écrit dans son seul dossier.
 */

/** Préfixe des identifiants : il les distingue des agents livrés, qu'on ne modifie pas. */
const PREFIXE = 'perso-';

export const isCustom = (id: string): boolean => id.startsWith(PREFIXE);

/** Une ligne : le texte part tel quel dans la demande faite à `claude`. */
const ligne = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\r\n]*$/);

export const customInput = z.strictObject({
  nom: ligne(40),
  couleur: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  skills: z.array(z.string()).max(20),
  entrees: z
    .array(z.strictObject({ libelle: ligne(80), type: z.enum(['texte', 'fichier']) }))
    .min(1)
    .max(6),
  livrable: z.enum(['texte', 'fichier']),
});

export type CustomInput = z.infer<typeof customInput>;

/** Skills présents dans `~/.claude`. Un nom avec virgule ou parenthèse casserait la liste des règles : écarté. */
export function listSkills(claudeHome: string): string[] {
  const dir = path.join(claudeHome, 'skills');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((nom) => /^[A-Za-z0-9._-]+$/.test(nom) && fs.existsSync(path.join(dir, nom, 'SKILL.md')))
    .sort();
}

/** Une fiche abîmée est ignorée : elle ne doit pas empêcher le Hub de démarrer. */
export function loadCustom(
  dir: string,
  log: (message: string, err: unknown) => void = () => {},
  prefixe = PREFIXE,
): Map<string, AgentSheet> {
  const fiches = new Map<string, AgentSheet>();
  if (!fs.existsSync(dir)) return fiches;
  for (const fichier of fs.readdirSync(dir).filter((f) => f.startsWith(prefixe) && f.endsWith('.yaml')).sort()) {
    const id = fichier.slice(0, -'.yaml'.length);
    try {
      fiches.set(id, parseSheet(id, fs.readFileSync(path.join(dir, fichier), 'utf8')));
    } catch (err) {
      log(`Fiche d’agent ignorée : ${fichier}`, err);
    }
  }
  return fiches;
}

function nouvelId(nom: string, pris: ReadonlySet<string>): string {
  const slug = nom
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const base = PREFIXE + (slug || 'agent');
  let id = base;
  for (let n = 2; pris.has(id); n += 1) id = `${base}-${n}`;
  return id;
}

/** Écrit la fiche, d'un nouvel agent (`id` nul) ou d'un agent existant, et la renvoie telle que le Hub la lit. */
export function saveCustom(dir: string, id: string | null, saisie: CustomInput, pris: ReadonlySet<string>): AgentSheet {
  const final = id ?? nouvelId(saisie.nom, pris);
  const travail = path.resolve(dir, final);
  const texte = stringify({
    nom: saisie.nom,
    couleur: saisie.couleur,
    skills: saisie.skills,
    dossier: travail,
    entrees: saisie.entrees.map((e, i) => ({ cle: `champ${i + 1}`, libelle: e.libelle, type: e.type })),
    livrable: saisie.livrable,
    permissions: { allow: ['Read', 'Glob', 'Grep', 'Skill'], deny: [] },
    ecriture: travail,
  });
  const fiche = parseSheet(final, texte);
  fs.mkdirSync(dir, { recursive: true });
  const cible = path.join(dir, `${final}.yaml`);
  // Écriture puis renommage : un arrêt en plein milieu ne laisse pas une fiche à moitié écrite.
  fs.writeFileSync(`${cible}.tmp`, texte);
  fs.renameSync(`${cible}.tmp`, cible);
  return fiche;
}

/** Retire la fiche seule : les fichiers produits par l'agent restent sur le serveur. */
export function deleteCustom(dir: string, id: string): void {
  fs.rmSync(path.join(dir, `${id}.yaml`), { force: true });
}
