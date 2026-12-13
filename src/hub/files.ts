import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const UPLOAD_MAX_BYTES = 10 * 1024 * 1024;
export const UPLOAD_EXTENSIONS = new Set(['.pdf', '.md', '.txt', '.png', '.jpg', '.jpeg']);
const DELIVERABLE_EXTENSIONS = new Set(['.md', '.txt', '.json', '.csv', '.docx', '.pdf', '.html']);
const DELIVERABLE_DEPTH = 3;
/** Sous la limite de 255 octets d'un nom de fichier, avec de la marge. */
const NAME_MAX_BYTES = 200;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export class UnsupportedFileType extends Error {}

/**
 * Nom sûr pour le disque et pour le prompt, où son chemin est recopié : sans dossier, sans caractère de
 * contrôle ni saut de ligne, sans caractère réservé et jamais caché.
 */
function cleanName(name: string): string {
  const base = name
    .normalize('NFC')
    .split(/[\\/]/)
    .at(-1)!
    .replace(/[\p{C}\p{Zl}\p{Zp}<>:"|?*]/gu, '')
    .replace(/^[.\s]+|[.\s]+$/g, '');
  const ext = path.extname(base);
  if (!UPLOAD_EXTENSIONS.has(ext.toLowerCase())) throw new UnsupportedFileType();
  // Découpe par caractère : jamais au milieu d'un point de code.
  const stem = [...base.slice(0, -ext.length)];
  while (Buffer.byteLength(stem.join('') + ext) > NAME_MAX_BYTES) stem.pop();
  return stem.join('') + ext;
}

/** Écrit une pièce jointe dans son propre dossier `<filesDir>/uploads/<id>/`. */
export function saveUpload(filesDir: string, name: string, data: Buffer): { id: string; name: string } {
  const clean = cleanName(name);
  const id = randomUUID();
  const dir = path.resolve(filesDir, 'uploads', id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, clean), data, { flag: 'wx' });
  return { id, name: clean };
}

/** Chemin absolu de la pièce jointe ; null si l'identifiant n'est pas un UUID connu. */
export function uploadPath(filesDir: string, id: string): string | null {
  if (!UUID.test(id)) return null;
  const dir = path.resolve(filesDir, 'uploads', id);
  try {
    const file = fs.readdirSync(dir, { withFileTypes: true }).find((e) => e.isFile());
    return file ? path.join(dir, file.name) : null;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

/**
 * Fichiers livrés sous `dir` (trois niveaux au plus), modifiés depuis `since`. Les liens, qui pourraient
 * sortir du dossier, et les noms cachés sont ignorés. Noms relatifs, séparés par « / ».
 */
export function listDeliverables(dir: string, since: number): { name: string; size: number }[] {
  const found: { name: string; size: number }[] = [];
  const walk = (current: string, parents: string[]) => {
    let names: string[];
    try {
      names = fs.readdirSync(current);
    } catch {
      return; // Dossier absent ou illisible : rien à proposer.
    }
    for (const name of names) {
      if (name.startsWith('.')) continue;
      const full = path.join(current, name);
      const stat = fs.lstatSync(full, { throwIfNoEntry: false });
      const segments = [...parents, name];
      if (stat?.isDirectory()) {
        if (segments.length < DELIVERABLE_DEPTH) walk(full, segments);
      } else if (stat?.isFile() && stat.mtimeMs >= since && DELIVERABLE_EXTENSIONS.has(path.extname(name).toLowerCase())) {
        found.push({ name: segments.join('/'), size: stat.size });
      }
    }
  };
  walk(dir, []);
  return found.sort((a, b) => (a.name < b.name ? -1 : 1));
}

/** Contenu d'un fichier livré ; null si `name` n'est pas exactement l'un des noms listés. */
export function readDeliverable(dir: string, since: number, name: string): Buffer | null {
  if (!listDeliverables(dir, since).some((f) => f.name === name)) return null;
  // O_NOFOLLOW (absent sous Windows) : un lien posé entre la liste et la lecture n'est pas suivi.
  const fd = fs.openSync(path.join(dir, name), fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    return fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}
