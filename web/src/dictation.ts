// Dictée par la reconnaissance vocale du navigateur, quand il en a une. L'audio peut être traité par son éditeur
// (Google pour Chrome, Apple pour Safari) : rien ne part sans un appui sur « Dicter ».

/** La partie de `SpeechRecognition` utilisée ici : absente des types du DOM. */
type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult:
    | ((event: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void)
    | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
};

type Browser = {
  isSecureContext?: boolean;
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
};

const browser = () => globalThis as unknown as Browser;
const engine = () => browser().SpeechRecognition ?? browser().webkitSpeechRecognition;

const STOPPED = 'La dictée s’est arrêtée.';
const FAILURES: Record<string, string> = {
  'not-allowed': 'Micro refusé : autorise-le, ou dicte avec le clavier.',
  'service-not-allowed': 'Micro refusé : autorise-le, ou dicte avec le clavier.',
  'audio-capture': 'Aucun micro trouvé.',
  network: 'Dictée indisponible sans réseau.',
  'no-speech': 'Je n’ai rien entendu.',
};

/** Faux aussi en HTTP simple, où le navigateur refuse toujours le micro : mieux vaut ne rien proposer. */
export function dictationSupported(): boolean {
  return browser().isSecureContext !== false && engine() !== undefined;
}

/**
 * Écoute une prise de parole en français. `onText` reçoit chaque phrase reconnue ; `onEnd` est appelé une fois, à
 * la fin de l'écoute, avec le message d'échec éventuel. Renvoie l'arrêt, qui laisse arriver la dernière phrase.
 */
export function dictate(onText: (text: string) => void, onEnd: (failure: string | null) => void = () => {}): () => void {
  const Engine = engine();
  if (!Engine) {
    onEnd(STOPPED);
    return () => {};
  }
  let failure: string | null = null;
  try {
    const recognition = new Engine();
    recognition.lang = 'fr-FR';
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.onresult = ({ resultIndex, results }) => {
      for (let i = resultIndex; i < results.length; i++) {
        const { isFinal, 0: best } = results[i]!;
        const text = best.transcript.trim();
        if (isFinal && text !== '') onText(text);
      }
    };
    recognition.onerror = ({ error }) => {
      if (error !== 'aborted') failure = FAILURES[error] ?? STOPPED;
    };
    recognition.onend = () => onEnd(failure);
    recognition.start();
    return () => recognition.stop();
  } catch {
    onEnd(STOPPED);
    return () => {};
  }
}
