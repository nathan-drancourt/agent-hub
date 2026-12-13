import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import type { Run } from '../src/runs/repo.js';
import { lire, viderLeBureau } from './outils.js';

test.beforeEach(({ request }) => viderLeBureau(request));

const idee = (page: Page) => page.getByRole('textbox', { name: 'Ton idée' });
const lancer = (page: Page) => page.getByRole('button', { name: /^Lancer$|^Lancement…$/ });
const agent = (page: Page, name: string) => page.getByRole('radio', { name });
const fichier = (page: Page) => page.getByLabel('Pièce jointe', { exact: true });
const retirer = (page: Page, name: string) => page.getByRole('button', { name: `Retirer ${name}` });

const piece = (name: string, content = 'contenu') => ({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(content) });

const compter = async (request: APIRequestContext) => ((await (await request.get('/api/runs')).json()) as Run[]).length;

async function remplir(page: Page, texte: string): Promise<void> {
  await page.goto('/#/lancer?agent=factice');
  await idee(page).fill(texte);
  await fichier(page).setInputFiles(piece('note.txt'));
  await expect(retirer(page, 'note.txt')).toBeVisible();
}

async function lancementOuvert(page: Page): Promise<string> {
  await expect(page).toHaveURL(/#\/run\/[0-9a-f-]+$/);
  return page.url().split('#/run/')[1]!;
}

test('choisir un agent, saisir, joindre un fichier, lancer : on arrive sur #/run/<id>', async ({ page, request }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Lancer un agent' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Lancer un agent');
  await agent(page, 'Agent documents').check();
  await expect(idee(page)).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Ton sujet' })).toBeVisible();
  await agent(page, 'Agent factice').check();
  await idee(page).fill('Retour sur ma migration');
  await page.getByRole('radio', { name: 'long' }).check();
  await fichier(page).setInputFiles(piece('note.txt'));
  await expect(retirer(page, 'note.txt')).toBeVisible();
  await lancer(page).click();
  const run = await lire(request, await lancementOuvert(page));
  expect(run.agentId).toBe('factice');
  expect(run.input).toMatchObject({ idee: 'Retour sur ma migration', format: 'long' });
  expect(run.input.piece).toMatch(/note\.txt$/);
  await expect(page.getByTestId('demande')).toContainText('Retour sur ma migration');
  // Le retour arrière ne ramène pas sur le formulaire envoyé, et le brouillon est vidé.
  await page.goBack();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Mes agents');
  await page.goto('/#/lancer?agent=factice');
  await expect(idee(page)).toHaveValue('');
  await expect(retirer(page, 'note.txt')).toHaveCount(0);
});

test('Lancer désactivé tant qu’une entrée est vide', async ({ page }) => {
  await page.goto('/#/lancer?agent=factice');
  await expect(lancer(page)).toBeDisabled();
  await expect(page.getByText('Il manque : Ton idée, Pièce jointe')).toBeVisible();
  await idee(page).fill('   ');
  await fichier(page).setInputFiles(piece('note.txt'));
  await expect(retirer(page, 'note.txt')).toBeVisible();
  await expect(lancer(page)).toBeDisabled();
  await idee(page).fill('Une idée');
  await expect(lancer(page)).toBeEnabled();
  // Le premier choix est déjà pris.
  await expect(page.getByRole('radio', { name: 'court' })).toBeChecked();
  await retirer(page, 'note.txt').click();
  await expect(lancer(page)).toBeDisabled();
});

test('double appui : un seul lancement', async ({ page, request }) => {
  await remplir(page, 'Une idée SCENARIO=lent');
  const avant = await compter(request);
  // La réponse tarde : le second appui tombe pendant la requête.
  await page.route('**/api/runs', async (route) => {
    if (route.request().method() === 'POST') await new Promise((done) => setTimeout(done, 300));
    await route.continue();
  });
  const box = (await lancer(page).boundingBox())!;
  const appui = () => page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  await appui();
  await appui();
  const id = await lancementOuvert(page);
  // Et un appui de plus, tombé sur l'écran d'arrivée, n'arrête rien.
  await appui();
  await page.waitForTimeout(800);
  expect(await compter(request)).toBe(avant + 1);
  expect((await lire(request, id)).state).not.toBe('cancelled');
});

test('type de fichier refusé : message affiché, saisie conservée', async ({ page }) => {
  await remplir(page, 'Une idée');
  await fichier(page).setInputFiles(piece('virus.exe'));
  await expect(page.getByRole('alert')).toHaveText('Type de fichier non pris en charge (PDF, texte ou image)');
  await expect(idee(page)).toHaveValue('Une idée');
  await expect(retirer(page, 'note.txt')).toBeVisible();
  await expect(lancer(page)).toBeEnabled();
});

test('un fichier trop lourd est refusé sans être envoyé', async ({ page }) => {
  await page.goto('/#/lancer?agent=factice');
  await fichier(page).setInputFiles(piece('gros.pdf', 'x'.repeat(10 * 1024 * 1024 + 1)));
  await expect(page.getByRole('alert')).toHaveText('Fichier trop lourd (10 Mo au plus)');
});

test('le brouillon survit à un retour arrière', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Lancer un agent' }).click();
  await agent(page, 'Agent factice').check();
  await idee(page).fill('Idée gardée');
  await page.getByRole('radio', { name: 'long' }).check();
  await fichier(page).setInputFiles(piece('note.txt'));
  await expect(retirer(page, 'note.txt')).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Mes agents');
  // Sans agent dans le lien, le dernier choisi revient.
  await page.getByRole('link', { name: 'Lancer un agent' }).click();
  await expect(agent(page, 'Agent factice')).toBeChecked();
  await expect(idee(page)).toHaveValue('Idée gardée');
  // Chaque agent a son brouillon, et il survit aussi au rechargement.
  await agent(page, 'Agent documents').check();
  await expect(page.getByRole('textbox', { name: 'Ton sujet' })).toHaveValue('');
  await agent(page, 'Agent factice').check();
  await page.reload();
  await expect(idee(page)).toHaveValue('Idée gardée');
  await expect(page.getByRole('radio', { name: 'long' })).toBeChecked();
  await expect(retirer(page, 'note.txt')).toBeVisible();
});

test('refus du Hub au lancement : message affiché, saisie conservée', async ({ page }) => {
  await remplir(page, 'Une idée');
  await page.route('**/api/runs', (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({ status: 400, json: { erreur: 'Entrée invalide : piece' } })
      : route.continue(),
  );
  await lancer(page).click();
  await expect(page.getByRole('alert')).toHaveText('Entrée invalide : piece');
  await expect(idee(page)).toHaveValue('Une idée');
  await expect(retirer(page, 'note.txt')).toBeVisible();
  await expect(lancer(page)).toBeEnabled();
});

test('réponse perdue : prévient que la demande est peut-être partie', async ({ page }) => {
  await remplir(page, 'Une idée');
  await page.route('**/api/runs', (route) => (route.request().method() === 'POST' ? route.abort() : route.continue()));
  await lancer(page).click();
  await expect(page.getByRole('alert')).toHaveText(
    'Hub injoignable. La demande est peut-être partie : regarde l’accueil avant de relancer.',
  );
  await expect(idee(page)).toHaveValue('Une idée');
  await expect(lancer(page)).toBeEnabled();
});

test('quitter puis revenir pendant le lancement : ni second envoi ni saut d’écran', async ({ page, request }) => {
  await remplir(page, 'Une idée');
  const avant = await compter(request);
  let liberer = () => {};
  const attente = new Promise<void>((done) => (liberer = done));
  await page.route('**/api/runs', async (route) => {
    if (route.request().method() === 'POST') await attente;
    await route.continue();
  });
  await lancer(page).click();
  await expect(lancer(page)).toHaveText('Lancement…');
  await page.getByRole('link', { name: 'Fermer' }).click();
  await page.getByRole('link', { name: 'Lancer un agent' }).click();
  await expect(lancer(page)).toBeDisabled();
  await page.getByRole('link', { name: 'Fermer' }).click();
  liberer();
  await expect.poll(() => compter(request)).toBe(avant + 1);
  await page.waitForTimeout(300);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Mes agents');
});

test('changer d’agent pendant le lancement : on reste sur le nouvel agent', async ({ page, request }) => {
  await remplir(page, 'Une idée');
  const avant = await compter(request);
  let liberer = () => {};
  const attente = new Promise<void>((done) => (liberer = done));
  await page.route('**/api/runs', async (route) => {
    if (route.request().method() === 'POST') await attente;
    await route.continue();
  });
  await lancer(page).click();
  await expect(lancer(page)).toHaveText('Lancement…');
  await agent(page, 'Agent documents').check();
  liberer();
  await expect.poll(() => compter(request)).toBe(avant + 1);
  await page.waitForTimeout(300);
  await expect(page).toHaveURL(/#\/lancer\?agent=documents$/);
  await expect(agent(page, 'Agent documents')).toBeChecked();
});

test('une pièce envoyée pendant qu’on est ailleurs est là au retour', async ({ page }) => {
  await page.goto('/#/lancer?agent=factice');
  let liberer = () => {};
  const attente = new Promise<void>((done) => (liberer = done));
  await page.route('**/api/files?**', async (route) => {
    await attente;
    await route.continue();
  });
  await idee(page).fill('Une idée');
  await fichier(page).setInputFiles(piece('note.txt'));
  await expect(page.getByText('Envoi de note.txt…')).toBeVisible();
  await expect(lancer(page)).toBeDisabled();
  await page.getByRole('link', { name: 'Fermer' }).click();
  liberer();
  await page.getByRole('link', { name: 'Lancer un agent' }).click();
  await expect(retirer(page, 'note.txt')).toBeVisible();
  await expect(lancer(page)).toBeEnabled();
});

/** Remplace la reconnaissance vocale du navigateur : chaque démarrage « entend » une phrase puis s'arrête. */
const fausseDictee = (page: Page, erreur?: string) =>
  page.addInitScript((code) => {
    class Fausse {
      onresult: ((event: unknown) => void) | null = null;
      onerror: ((event: unknown) => void) | null = null;
      onend: (() => void) | null = null;
      start() {
        setTimeout(() => {
          if (code) this.onerror?.({ error: code });
          else this.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: ' et les erreurs' } }] });
          this.onend?.();
        }, 100);
      }
      stop() {}
      abort() {}
    }
    Object.assign(window, { SpeechRecognition: Fausse, webkitSpeechRecognition: Fausse });
  }, erreur);

test('dicter ajoute au texte déjà saisi', async ({ page }) => {
  await fausseDictee(page);
  await page.goto('/#/lancer?agent=factice');
  await idee(page).fill('Ma migration');
  await page.getByRole('button', { name: 'Dicter' }).click();
  await expect(idee(page)).toHaveValue('Ma migration et les erreurs');
  await expect(page.getByRole('button', { name: 'Dicter' })).toBeVisible();
});

test('micro refusé : message, et le texte reste', async ({ page }) => {
  await fausseDictee(page, 'not-allowed');
  await page.goto('/#/lancer?agent=factice');
  await idee(page).fill('Ma migration');
  await page.getByRole('button', { name: 'Dicter' }).click();
  await expect(page.getByRole('alert')).toContainText('Micro refusé');
  await expect(idee(page)).toHaveValue('Ma migration');
});

test('sans reconnaissance vocale, pas de bouton Dicter', async ({ page }) => {
  await page.addInitScript(() =>
    Object.assign(window, { SpeechRecognition: undefined, webkitSpeechRecognition: undefined }),
  );
  await page.goto('/#/lancer?agent=factice');
  await expect(idee(page)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Dicter' })).toHaveCount(0);
});

test('téléphone : pas de défilement horizontal, cibles d’au moins 44 px', async ({ page }) => {
  await fausseDictee(page);
  await page.goto('/#/lancer?agent=factice');
  await idee(page).fill('x'.repeat(300));
  await fichier(page).setInputFiles(piece(`${'nom-de-fichier-interminable-'.repeat(5)}.txt`));
  await expect(page.getByRole('button', { name: /^Retirer/ })).toBeVisible();
  const { scroll, visible } = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    visible: document.documentElement.clientWidth,
  }));
  expect(scroll).toBeLessThanOrEqual(visible);
  for (const cible of await page.locator('a, button, textarea, input').all()) {
    const box = (await cible.boundingBox())!;
    expect(Math.min(box.width, box.height), await cible.evaluate((n) => n.outerHTML)).toBeGreaterThanOrEqual(44);
  }
});
