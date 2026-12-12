import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import type { Run } from '../src/runs/repo.js';

const TERMINE = new Set(['validated', 'rejected', 'cancelled']);

/** Chaque test part d'un bureau vide. */
test.beforeEach(async ({ request }) => {
  const runs = (await (await request.get('/api/runs')).json()) as Run[];
  for (const run of runs.filter((r) => !TERMINE.has(r.state))) {
    const res = await request.post(`/api/runs/${run.id}/${run.state === 'delivered' ? 'reject' : 'cancel'}`);
    expect(res.ok()).toBe(true);
  }
});

async function lancer(request: APIRequestContext, idee: string): Promise<Run> {
  const upload = await request.post('/api/files?name=note.txt', {
    headers: { 'content-type': 'application/octet-stream' },
    data: Buffer.from('note de démonstration'),
  });
  const { id } = (await upload.json()) as { id: string };
  const res = await request.post('/api/runs', {
    data: { agentId: 'factice', input: { idee, format: 'court', piece: id } },
  });
  expect(res.status()).toBe(201);
  return (await res.json()) as Run;
}

const piece = (page: Page) => page.getByRole('link', { name: /^Agent factice,/ });
const carte = (page: Page, texte: string) =>
  page.getByRole('region', { name: /À traiter/ }).getByRole('listitem').filter({ hasText: texte });

test('le bureau montre chaque agent et son état', async ({ page }) => {
  await page.goto('/');
  await expect(piece(page)).toHaveAttribute('data-state', 'repos');
  await expect(piece(page)).toHaveAttribute('href', '#/agent/factice');
  await expect(piece(page)).toHaveAccessibleName('Agent factice, au repos');
  await expect(page.getByRole('link', { name: 'Lancer un agent' })).toHaveAttribute('href', '#/lancer');
});

test('un agent qui travaille tape à son bureau', async ({ page, request }) => {
  await page.goto('/');
  await lancer(request, 'SCENARIO=lent');
  await expect(piece(page)).toHaveAttribute('data-state', 'travaille');
  await expect(page.getByText('1 actif')).toBeVisible();
});

test('une question apparaît dans À traiter sans recharger', async ({ page, request }) => {
  await page.goto('/');
  await expect(piece(page)).toHaveAttribute('data-state', 'repos');
  const run = await lancer(request, 'SCENARIO=question');
  await expect(carte(page, 'Infra ou support ?')).toBeVisible();
  await expect(piece(page)).toHaveAttribute('data-state', 'question');
  await carte(page, 'Infra ou support ?').getByRole('link', { name: 'Répondre' }).click();
  await expect(page).toHaveURL(`/#/run/${run.id}`);
  await page.getByRole('link', { name: 'Accueil' }).click();
  await expect(piece(page)).toBeVisible();
});

test('un livrable propose Valider et la carte disparaît après validation', async ({ page, request }) => {
  await page.goto('/');
  const run = await lancer(request, 'SCENARIO=livrable');
  await expect(piece(page)).toHaveAttribute('data-state', 'pret');
  await carte(page, 'Post final').getByRole('button', { name: 'Valider' }).click();
  await expect(carte(page, 'Post final')).toHaveCount(0);
  await expect(piece(page)).toHaveAttribute('data-state', 'repos');
  const { run: apres } = (await (await request.get(`/api/runs/${run.id}`)).json()) as { run: Run };
  expect(apres.state).toBe('validated');
});

test('une erreur propose Relancer', async ({ page, request }) => {
  await page.goto('/');
  await lancer(request, 'SCENARIO=crash');
  await expect(piece(page)).toHaveAttribute('data-state', 'erreur');
  await expect(carte(page, 'Agent factice').getByRole('button', { name: 'Relancer' })).toBeVisible();
});

test('la pause de quota s’annonce en bannière', async ({ page, request }) => {
  await page.goto('/');
  await lancer(request, 'SCENARIO=quota');
  await expect(piece(page)).toHaveAttribute('data-state', 'pause');
  await expect(page.getByText(/Abonnement en pause · reprise vers/)).toBeVisible();
});

test('aucun défilement horizontal et des cibles d’au moins 44 px', async ({ page, request }) => {
  for (const scenario of ['question', 'livrable', 'crash']) await lancer(request, `SCENARIO=${scenario}`);
  await page.goto('/');
  await expect(page.getByRole('region', { name: /À traiter/ }).getByRole('listitem')).toHaveCount(3);
  const { scroll, visible } = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    visible: document.documentElement.clientWidth,
  }));
  expect(scroll).toBeLessThanOrEqual(visible);
  for (const cible of await page.locator('a, button').all()) {
    const box = (await cible.boundingBox())!;
    expect(Math.min(box.width, box.height), (await cible.textContent()) ?? '').toBeGreaterThanOrEqual(44);
  }
});

test('l’action de la carte suivante se voit et une nouvelle question arrive en tête, visible', async ({ page, request }) => {
  await lancer(request, 'SCENARIO=livrable');
  await lancer(request, 'SCENARIO=livrable');
  await page.goto('/');
  const cartes = page.getByRole('region', { name: /À traiter/ }).getByRole('listitem');
  await expect(cartes).toHaveCount(2);
  // La deuxième carte dépasse de l'écran, mais son bouton reste entier.
  await expect(cartes.nth(1).getByRole('button', { name: 'Valider' })).toBeInViewport({ ratio: 1 });
  await lancer(request, 'SCENARIO=question');
  await expect(cartes).toHaveCount(3);
  await expect(carte(page, 'Infra ou support ?')).toBeInViewport({ ratio: 1 });
});

test('un double appui sur Valider ne valide qu’un seul livrable', async ({ page, request }) => {
  const ids = [(await lancer(request, 'SCENARIO=livrable')).id, (await lancer(request, 'SCENARIO=livrable')).id];
  await page.goto('/');
  const cartes = page.getByRole('region', { name: /À traiter/ }).getByRole('listitem');
  await expect(cartes).toHaveCount(2);
  const bouton = cartes.first().getByRole('button', { name: 'Valider' });
  await expect(bouton).toBeEnabled();
  const box = (await bouton.boundingBox())!;
  const appui = () => page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  await appui();
  // La carte suivante a pris la place : le second appui du doigt tombe sur son bouton.
  await expect(cartes).toHaveCount(1);
  await appui();
  await page.waitForTimeout(1000);
  const etats = await Promise.all(
    ids.map(async (id) => ((await (await request.get(`/api/runs/${id}`)).json()) as { run: Run }).run.state),
  );
  expect(etats.sort()).toEqual(['delivered', 'validated']);
  // Passé ce délai, la carte restante se valide normalement.
  await appui();
  await expect(cartes).toHaveCount(0);
});

/** Remplace la liste des fiches du Hub de démonstration. */
const fiches = (page: Page, liste: unknown[]) => page.route('**/api/agents', (route) => route.fulfill({ json: liste }));

test('sans aucune fiche, le bureau le dit au lieu de charger sans fin', async ({ page }) => {
  await fiches(page, []);
  await page.goto('/');
  await expect(page.getByText('Aucun agent pour l’instant')).toBeVisible();
  await expect(page.getByText('Chargement du bureau…')).toHaveCount(0);
});

test('un agent planifié annonce son rendez-vous', async ({ page }) => {
  const veille = { id: 'veille', nom: 'Veille', couleur: '#39c5cf', skills: [], entrees: [], livrable: 'texte' };
  await fiches(page, [{ ...veille, planification: 'lundi 8 h' }]);
  await page.goto('/');
  await expect(page.getByRole('link', { name: /^Veille,/ })).toHaveAccessibleName('Veille, planifié : lundi 8 h');
});
