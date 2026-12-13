import { useEffect, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode, type RefObject } from 'react';
import type { AgentView } from '../../../src/hub/server.js';
import type { Run } from '../../../src/runs/repo.js';
import { api } from '../api.js';
import { Character } from '../components/Character.js';
import { Deliverable } from '../components/Deliverable.js';
import { Feed } from '../components/Feed.js';
import { ReplyBox } from '../components/ReplyBox.js';
import { useRequest } from '../components/useRequest.js';
import { Chat } from './Chat.js';
import { useSettling } from '../components/useSettling.js';
import { agentRuns, excerpt, quotaBanner, requestSummary, roomState, stateLabel } from '../derive.js';
import type { Route } from '../route.js';
import type { Ev, State } from '../store.js';

/** États dont le livrable se lit ; ailleurs, `outcomeText` est celui d'un tour dépassé. */
const WITH_DELIVERABLE = new Set<Run['state']>(['delivered', 'validated', 'rejected']);

const HISTORY_MAX = 20;

/** Durée pendant laquelle le bouton Copier confirme la copie. */
const COPIED_MS = 2_000;

/** Durée pendant laquelle « Rejeter » attend sa confirmation. */
const CONFIRM_MS = 5_000;

/** Copie impossible (page servie en HTTP) : le texte est sélectionné, à copier à la main. */
function useCopy(text: string, node: RefObject<HTMLElement | null>) {
  const [copy, setCopy] = useState<'idle' | 'copied' | 'selected'>('idle');
  useEffect(() => {
    if (copy !== 'copied') return;
    const timer = setTimeout(() => setCopy('idle'), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copy]);
  const run = () => {
    const select = () => {
      if (!node.current) return;
      getSelection()?.selectAllChildren(node.current);
      node.current.scrollIntoView({ block: 'nearest' });
      setCopy('selected');
    };
    if (!navigator.clipboard) select();
    else navigator.clipboard.writeText(text).then(() => setCopy('copied'), select);
  };
  return { copy, run };
}

/**
 * Les actions de l'état courant, à place fixe sous le pouce : le fil et le livrable peuvent grandir sans les
 * déplacer. Juste après un changement, elles ignorent les appuis.
 */
function Actions({
  run,
  agent,
  textRef,
  retouching,
  onRetouch,
}: {
  run: Run;
  agent: AgentView | undefined;
  textRef: RefObject<HTMLPreElement | null>;
  retouching: boolean;
  onRetouch: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  // La demande de confirmation change aussi les boutons : le second appui d'un double appui ne confirme rien.
  const settling = useSettling(`${run.id}:${run.state}:${confirming}`);
  useEffect(() => {
    if (!confirming) return;
    const timer = setTimeout(() => setConfirming(false), CONFIRM_MS);
    return () => clearTimeout(timer);
  }, [confirming]);
  const request = useRequest();
  const { copy, run: copyText } = useCopy(run.outcomeText ?? '', textRef);
  const { state } = run;

  const button = (
    key: string,
    tone: string,
    onClick: () => void,
    { label = key, expanded, disabled = request.pending }: { label?: string; expanded?: boolean; disabled?: boolean } = {},
  ) => (
    <button
      key={key}
      type="button"
      className={`button ${tone}`}
      disabled={disabled}
      // Et non `disabled` : les boutons ne doivent pas clignoter pendant ce court délai.
      aria-disabled={settling || undefined}
      aria-expanded={expanded}
      onClick={onClick}
    >
      {label}
    </button>
  );
  const send = (action: (id: string) => Promise<Run>) => () => request.send(() => action(run.id));
  const stop = () => button('Arrêter', 'stop', send(api.cancel));

  const buttons = [];
  if (state === 'queued' || state === 'running' || state === 'waiting_user') buttons.push(stop());
  if (state === 'error') buttons.push(stop(), button('Relancer', 'primary', send(api.retry)));
  if (state === 'quota_paused') buttons.push(stop(), button('Relancer maintenant', 'primary', send(api.retry)));
  if (WITH_DELIVERABLE.has(state) && run.outcomeText !== null) {
    // Copier ne demande rien au Hub : jamais grisé.
    buttons.push(button('Copier', 'primary', copyText, { label: copy === 'copied' ? 'Copié' : 'Copier', disabled: false }));
  }
  if (state === 'delivered') {
    buttons.push(button('Retoucher', '', onRetouch, { expanded: retouching }));
    // Définitif et voisin de « Valider » : il faut le demander deux fois.
    buttons.push(
      confirming
        ? button('Rejeter', 'stop armed', send(api.reject), { label: 'Confirmer le rejet' })
        : button('Rejeter', 'stop', () => setConfirming(true)),
    );
    // La validation d'un déploiement n'existe pas encore côté Hub.
    if (agent?.livrable !== 'deploiement') buttons.push(button('Valider', 'go', send(api.validate)));
  }
  if (buttons.length === 0) return null;

  const ignoreWhileSettling = (event: MouseEvent) => {
    if (!settling) return;
    event.preventDefault();
    event.stopPropagation();
  };
  return (
    <div className="actions" role="group" aria-label="Actions">
      {request.failure !== null && (
        <p className="failure" role="alert">
          {request.failure}
        </p>
      )}
      {copy === 'selected' && (
        <p className="actions-note" role="status">
          Texte sélectionné : copie-le avec un appui long.
        </p>
      )}
      <div className="actions-row" onClickCapture={ignoreWhileSettling}>
        {buttons}
      </div>
    </div>
  );
}

/** Change à chaque nouveau tour, pour repartir sans attente ni saisie de l'état précédent. */
const turnKey = (run: Run): string => `${run.id}:${run.state}:${run.state === 'running' ? '' : run.updatedAt}`;

function useNow(active: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

function Header({ name, children }: { name: string; children?: ReactNode }) {
  return (
    <header className="bar detail-bar">
      <a className="back" href="#/" aria-label="Accueil">
        <span aria-hidden="true">‹</span>
      </a>
      <h1>{name}</h1>
      {children}
    </header>
  );
}

const NO_AGENT: AgentView = {
  id: '',
  nom: '',
  couleur: '#8b949e',
  skills: [],
  entrees: [],
  livrable: 'texte',
  planification: null,
  modifiable: false,
  conversation: false,
};

/** L'attitude du personnage, et la couleur de l'état, pour ce seul lancement. */
const runTone = (agent: AgentView | undefined, run: Run) =>
  roomState(agent ?? { ...NO_AGENT, id: run.agentId }, [run]);

/** La scène : ce qui a été demandé, et le personnage qui y travaille. */
function Stage({ agent, run }: { agent: AgentView | undefined; run: Run | undefined }) {
  const color = agent?.couleur ?? NO_AGENT.couleur;
  const mood = run ? runTone(agent, run) : roomState(agent ?? NO_AGENT, []);
  const request = run && requestSummary(run, agent);
  return (
    <div className="stage" data-state={mood} style={{ '--agent': color } as CSSProperties}>
      {request && (request.text !== '' || request.files.length > 0) && (
        <div className="request" data-testid="demande">
          {request.text !== '' && <p>« {request.text} »</p>}
          {request.files.map((file, i) => (
            <span key={i} className="chip">
              <span aria-hidden="true">📎 </span>
              {file}
            </span>
          ))}
        </div>
      )}
      <div className="stage-scene">
        <Character color={color} state={mood} />
      </div>
    </div>
  );
}

const DATE_FORMAT: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' };

function History({ runs, agent }: { runs: Run[]; agent: AgentView | undefined }) {
  if (runs.length === 0) return null;
  return (
    <section aria-labelledby="historique">
      <h2 id="historique" className="section-title">
        Historique · {runs.length} autre{runs.length > 1 ? 's' : ''}
      </h2>
      <ul className="history">
        {runs.slice(0, HISTORY_MAX).map((run) => {
          const { text, files } = requestSummary(run, agent);
          return (
            <li key={run.id}>
              <a href={`#/run/${encodeURIComponent(run.id)}`} data-state={runTone(agent, run)}>
                <span className="history-head">
                  <span>{new Date(run.createdAt).toLocaleString('fr-FR', DATE_FORMAT)}</span>
                  <span className="pill">{stateLabel(run, [], 0)}</span>
                </span>
                <span className="history-text">{text || files.join(', ') || excerpt(run) || 'Sans texte'}</span>
              </a>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function RunView({ run, agent, events }: { run: Run; agent: AgentView | undefined; events: Ev[] }) {
  const [retouching, setRetouching] = useState<number | null>(null);
  const textRef = useRef<HTMLPreElement>(null);
  // Liée au livrable affiché : une nouvelle version referme la saisie.
  const retouch = run.state === 'delivered' && retouching === run.updatedAt;
  return (
    <>
      <Feed events={events} state={run.state} />
      {run.state === 'waiting_user' && (
        <section className="panel" data-state="question" aria-label="Question">
          <h2 className="section-title">Question</h2>
          <p className="panel-text">{run.outcomeText}</p>
          <ReplyBox
            key={turnKey(run)}
            draftKey={turnKey(run)}
            label="Ta réponse"
            submit="Répondre"
            send={(text) => api.answer(run.id, text)}
          />
        </section>
      )}
      {/* `error` garde le message d'une tentative précédente : il ne vaut qu'à cet état. */}
      {run.state === 'error' && (
        <section className="panel" data-state="erreur" aria-label="Erreur">
          <h2 className="section-title">Erreur</h2>
          <p className="panel-text">{run.error ?? 'Le lancement a échoué'}</p>
        </section>
      )}
      {run.state === 'quota_paused' && <p className="banner quota">{quotaBanner([run])}</p>}
      {WITH_DELIVERABLE.has(run.state) && (
        <Deliverable run={run} files={agent?.livrable === 'fichier'} textRef={textRef} />
      )}
      {run.state === 'delivered' && agent?.livrable === 'deploiement' && (
        <p className="empty">La validation d’un déploiement n’est pas encore disponible.</p>
      )}
      {retouch && (
        <ReplyBox
          draftKey={turnKey(run)}
          label="Que faut-il changer ?"
          submit="Envoyer la retouche"
          autoFocus
          send={(text) => api.retouch(run.id, text)}
        />
      )}
      <Actions
        key={turnKey(run)}
        run={run}
        agent={agent}
        textRef={textRef}
        retouching={retouch}
        onRetouch={() => setRetouching(retouch ? null : run.updatedAt)}
      />
    </>
  );
}

/** Détail d'un lancement, ou du plus récent d'un agent : le personnage, le fil en direct, puis le résultat. */
export function Detail({
  state,
  route,
  loadEvents,
  closeEvents,
}: {
  state: State;
  route: Extract<Route, { page: 'run' | 'agent' }>;
  loadEvents: (runId: string) => void;
  closeEvents: (runId: string) => void;
}) {
  const runs = Object.values(state.runs);
  // Sur un agent, le lancement lu reste le même : un plus récent s'annonce par un lien et ne le remplace pas. Il est
  // retenu dès que le Hub a tout dit, pas avant : le premier message du direct n'est pas forcément le plus récent.
  const latest = route.page === 'agent' && state.loaded ? agentRuns(route.id, runs)[0] : undefined;
  const [pinned, setPinned] = useState<string>();
  if (pinned === undefined && latest) setPinned(latest.id);
  const run = route.page === 'run' ? state.runs[route.id] : pinned === undefined ? latest : state.runs[pinned];
  const newer = run && latest && latest.createdAt > run.createdAt ? latest : undefined;
  const agentId = route.page === 'agent' ? route.id : run?.agentId;
  const agent = state.agents.find((a) => a.id === agentId);
  // Un lien vers un lancement demande son journal avant même de le connaître : la réponse apporte les deux.
  const runId = route.page === 'run' ? route.id : run?.id;
  const events = (runId !== undefined && state.events[runId]) || [];
  const now = useNow(run?.state === 'running');

  useEffect(() => {
    scrollTo(0, 0);
    if (runId === undefined) return;
    loadEvents(runId);
    return () => closeEvents(runId);
  }, [runId, loadEvents, closeEvents]);

  if (route.page === 'run' ? !run : !agent && !run) {
    const gone = route.page === 'run' ? 'Lancement introuvable' : 'Agent introuvable';
    return (
      <>
        <Header name="Détail" />
        <p className="empty">{state.loaded ? gone : 'Chargement…'}</p>
      </>
    );
  }

  const name = agent?.nom ?? agentId!;
  if (agent?.conversation) {
    return (
      <div className="detail">
        <Header name={name} />
        {run ? <Chat key={run.id} run={run} events={events} /> : <p className="empty">Chargement…</p>}
      </div>
    );
  }
  return (
    <div className="detail">
      <Header name={name}>
        {run && (
          <span className="pill" data-testid="etat" data-state={runTone(agent, run)}>
            {stateLabel(run, events, now)}
          </span>
        )}
      </Header>
      {newer && (
        <a className="newer" href={`#/run/${encodeURIComponent(newer.id)}`}>
          Nouveau lancement
        </a>
      )}
      <Stage agent={agent} run={run} />
      {agent?.modifiable && (
        <a className="button edit-agent" href={`#/modifier/${encodeURIComponent(agent.id)}`}>
          Modifier l’agent
        </a>
      )}
      {run ? (
        <RunView key={run.id} run={run} agent={agent} events={events} />
      ) : (
        <div className="nothing">
          <p className="empty">{state.loaded ? 'Aucun lancement' : 'Chargement…'}</p>
          {state.loaded && (
            <a className="button primary" href={`#/lancer?agent=${encodeURIComponent(agentId!)}`}>
              Lancer
            </a>
          )}
        </div>
      )}
      <History runs={agentRuns(agentId!, runs).filter((r) => r.id !== run?.id)} agent={agent} />
    </div>
  );
}
