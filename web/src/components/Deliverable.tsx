import { useEffect, useState, type Ref } from 'react';
import type { Run } from '../../../src/runs/repo.js';
import { api } from '../api.js';
import { basename } from '../derive.js';

type Files = { name: string; size: number }[];

const size = (bytes: number): string =>
  bytes < 1024 ? `${bytes} o` : `${Math.round(bytes / 1024).toLocaleString('fr-FR')} ko`;

/** Les fichiers livrés, à télécharger. */
function FileList({ run }: { run: Run }) {
  const [files, setFiles] = useState<Files | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    let stale = false;
    setFailure(null);
    api.files(run.id).then(
      (found) => !stale && setFiles(found),
      (err: unknown) => !stale && setFailure(err instanceof Error ? err.message : String(err)),
    );
    return () => {
      stale = true;
    };
  }, [run.id, run.updatedAt]);

  if (failure !== null) return <p className="failure">Fichiers indisponibles : {failure}</p>;
  if (files === null) return <p className="empty">Recherche des fichiers…</p>;
  if (files.length === 0) return <p className="empty">Aucun fichier livré</p>;
  return (
    <ul className="files">
      {files.map((file) => (
        <li key={file.name}>
          <a href={api.fileUrl(run.id, file.name)} download={basename(file.name)}>
            <span>
              <span aria-hidden="true">↓ </span>
              {file.name}
            </span>
            <span className="file-size">{size(file.size)}</span>
          </a>
        </li>
      ))}
    </ul>
  );
}

/** Le livrable, toujours affiché comme du texte : un agent peut écrire du HTML. */
export function Deliverable({ run, files, textRef }: { run: Run; files: boolean; textRef: Ref<HTMLPreElement> }) {
  return (
    <section className="panel" data-state="pret" aria-label="Livrable">
      <h2 className="section-title">Livrable</h2>
      {run.outcomeText !== null && (
        <pre ref={textRef} className="panel-text" tabIndex={0}>
          {run.outcomeText}
        </pre>
      )}
      {files && <FileList run={run} />}
    </section>
  );
}
