import { afterEach, expect, test, vi } from 'vitest';
import { dictate, dictationSupported } from '../../web/src/dictation.js';

type Result = { isFinal: boolean; 0: { transcript: string } };

class Fake {
  static last: Fake;
  lang = '';
  onresult: ((event: { resultIndex: number; results: Result[] }) => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  start = vi.fn();
  stop = vi.fn();
  constructor() {
    Fake.last = this;
  }
}

const heard = (transcript: string, isFinal = true): Result => ({ isFinal, 0: { transcript } });

afterEach(() => vi.unstubAllGlobals());

test('sans reconnaissance vocale, ou hors contexte sécurisé, la dictée n’est pas proposée', () => {
  expect(dictationSupported()).toBe(false);
  vi.stubGlobal('webkitSpeechRecognition', Fake);
  expect(dictationSupported()).toBe(true);
  // Page servie en HTTP : le micro y est toujours refusé.
  vi.stubGlobal('isSecureContext', false);
  expect(dictationSupported()).toBe(false);
});

test('écoute en français, ne rend que les phrases définitives et nouvelles, puis s’arrête à la demande', () => {
  vi.stubGlobal('SpeechRecognition', Fake);
  const texts: string[] = [];
  const ends: (string | null)[] = [];
  const stop = dictate(
    (text) => texts.push(text),
    (failure) => ends.push(failure),
  );
  const fake = Fake.last;
  expect(fake.lang).toBe('fr-FR');
  expect(fake.start).toHaveBeenCalledOnce();
  fake.onresult!({ resultIndex: 0, results: [heard(' bonjour ')] });
  fake.onresult!({ resultIndex: 1, results: [heard(' bonjour '), heard('le mon', false)] });
  fake.onresult!({ resultIndex: 1, results: [heard(' bonjour '), heard('  ')] });
  expect(texts).toEqual(['bonjour']);
  stop();
  expect(fake.stop).toHaveBeenCalledOnce();
  expect(ends).toEqual([]);
  fake.onend!();
  expect(ends).toEqual([null]);
});

test('un échec est rapporté en français ; un arrêt volontaire n’en est pas un', () => {
  vi.stubGlobal('SpeechRecognition', Fake);
  const failure = (code: string): string | null => {
    let got: string | null = null;
    dictate(
      () => {},
      (message) => (got = message),
    );
    Fake.last.onerror!({ error: code });
    Fake.last.onend!();
    return got;
  };
  expect(failure('not-allowed')).toBe('Micro refusé : autorise-le, ou dicte avec le clavier.');
  expect(failure('network')).toBe('Dictée indisponible sans réseau.');
  expect(failure('no-speech')).toBe('Je n’ai rien entendu.');
  expect(failure('bizarre')).toBe('La dictée s’est arrêtée.');
  expect(failure('aborted')).toBeNull();
});

test('un démarrage impossible ne reste pas « en écoute »', () => {
  vi.stubGlobal(
    'SpeechRecognition',
    class extends Fake {
      override start = vi.fn(() => {
        throw new Error('InvalidStateError');
      });
    },
  );
  const ends: (string | null)[] = [];
  dictate(
    () => {},
    (failure) => ends.push(failure),
  );
  expect(ends).toEqual(['La dictée s’est arrêtée.']);
});
