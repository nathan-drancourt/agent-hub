import { expect, test, type Page } from '@playwright/test';
import { lancer, lire, viderLeBureau } from './outils.js';

test.beforeEach(({ request }) => viderLeBureau(request));

const etat = (page: Page) => page.getByTestId('etat');
const fil = (page: Page) => page.getByRole('list', { name: 'Fil d’activité' });
const bouton = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const livrable = (page: Page) => page.getByRole('region', { name: 'Livrable' });

async function sansDefilementHorizontal(page: Page): Promise<void> {
  const { scroll, visible } = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    visible: document.documentElement.clientWidth,
  }));
  expect(scroll).toBeLessThanOrEqual(visible);
}

async function ciblesAssezGrandes(page: Page): Promise<void> {
  for (const cible of await page.locator('a, button, textarea').all()) {
    const box = (await cible.boundingBox())!;
    expect(Math.min(box.width, box.height), (await cible.textContent()) ?? '').toBeGreaterThanOrEqual(44);
  }
}

test('fil en direct puis livrable avec Copier', async ({ page, request, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const run = await lancer(request, 'SCENARIO=direct');
  await page.goto(`/#/run/${run.id}`);
  await expect(fil(page).getByText('Skill lk-post chargé')).toBeVisible();
  await expect(etat(page)).toContainText('En cours');
  await expect(page.locator('.scene')).toHaveAttribute('data-state', 'travaille');
  await expect(livrable(page)).toHaveCount(0);
  await expect(fil(page).getByText('Lecture de voix.md')).toBeVisible();
  await expect(livrable(page)).toContainText('Post final', { timeout: 10_000 });
  await expect(etat(page)).toHaveText('Livrable prêt');
  await bouton(page, 'Copier').click();
  await expect(bouton(page, 'Copié')).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('Post final');
  await sansDefilementHorizontal(page);
  await ciblesAssezGrandes(page);
});

test('sans presse-papiers (page en HTTP), Copier sélectionne le texte', async ({ page, request }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
  const run = await lancer(request, 'SCENARIO=livrable');
  await page.goto(`/#/run/${run.id}`);
  await bouton(page, 'Copier').click();
  await expect(page.getByText('Texte sélectionné')).toBeVisible();
  expect(await page.evaluate(() => String(getSelection()))).toBe('Post final');
});

test('répondre à une question relance et livre', async ({ page, request }) => {
  const run = await lancer(request, 'SCENARIO=question');
  await page.goto(`/#/run/${run.id}`);
  await expect(page.getByRole('region', { name: 'Question' })).toContainText('Infra ou support ?');
  await expect(bouton(page, 'Arrêter')).toBeVisible();
  await expect(bouton(page, 'Répondre')).toBeDisabled();
  await page.getByRole('textbox', { name: 'Ta réponse' }).fill('Infra');
  await bouton(page, 'Répondre').click();
  await expect(livrable(page)).toContainText('Post final');
  expect((await lire(request, run.id)).state).toBe('delivered');
});

test('retoucher renvoie le lancement en file', async ({ page, request }) => {
  const run = await lancer(request, 'SCENARIO=livrable');
  await page.goto(`/#/run/${run.id}`);
  await bouton(page, 'Retoucher').click();
  await page.getByRole('textbox', { name: 'Que faut-il changer ?' }).fill('Plus court. SCENARIO=lent');
  await bouton(page, 'Envoyer la retouche').click();
  await expect(etat(page)).toContainText('En cours');
  await expect(livrable(page)).toHaveCount(0);
  await expect(bouton(page, 'Arrêter')).toBeVisible();
  await expect(page.getByRole('textbox')).toHaveCount(0);
  expect(['queued', 'running']).toContain((await lire(request, run.id)).state);
});

test('valider, puis le livrable reste copiable', async ({ page, request }) => {
  const run = await lancer(request, 'SCENARIO=livrable');
  await page.goto(`/#/run/${run.id}`);
  await bouton(page, 'Valider').click();
  await expect(etat(page)).toHaveText('Validé');
  await expect(bouton(page, 'Valider')).toHaveCount(0);
  await expect(bouton(page, 'Copier')).toBeVisible();
});

test('erreur : message et bouton Relancer', async ({ page, request }) => {
  const run = await lancer(request, 'SCENARIO=crash');
  await page.goto(`/#/run/${run.id}`);
  await expect(page.getByRole('region', { name: 'Erreur' })).toContainText('claude s\'est arrêté avec le code 1');
  await expect(bouton(page, 'Relancer')).toBeVisible();
  await expect(bouton(page, 'Arrêter')).toBeVisible();
});

test('un double appui sur Relancer n’arrête pas la relance', async ({ page, request }) => {
  const run = await lancer(request, 'SCENARIO=fragile');
  await page.goto(`/#/run/${run.id}`);
  await expect(bouton(page, 'Relancer')).toBeEnabled();
  const box = (await bouton(page, 'Relancer').boundingBox())!;
  const appui = () => page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  await appui();
  // Les boutons ont changé sous le doigt : « Arrêter » occupe maintenant cet endroit.
  await expect(bouton(page, 'Relancer')).toHaveCount(0);
  await appui();
  await page.waitForTimeout(800);
  expect((await lire(request, run.id)).state).toBe('running');
  // L'ancien message ne reste pas affiché pendant la nouvelle tentative.
  await expect(page.getByRole('region', { name: 'Erreur' })).toHaveCount(0);
  // Passé ce délai, le même appui arrête bien.
  await appui();
  await expect(etat(page)).toHaveText('Annulé');
});

test('arrêter un lancement lent : état « Annulé »', async ({ page, request }) => {
  const run = await lancer(request, 'SCENARIO=lent');
  await page.goto(`/#/run/${run.id}`);
  await bouton(page, 'Arrêter').click();
  await expect(etat(page)).toHaveText('Annulé');
  await expect(bouton(page, 'Arrêter')).toHaveCount(0);
});

test('un refus de l’API s’affiche en français et le bouton redevient actif', async ({ page, request }) => {
  const run = await lancer(request, 'SCENARIO=livrable');
  await page.route('**/api/runs/*/validate', (route) =>
    route.fulfill({ status: 409, json: { erreur: 'Ce lancement n’attend pas cette action' } }),
  );
  await page.goto(`/#/run/${run.id}`);
  await bouton(page, 'Valider').click();
  await expect(page.getByRole('alert')).toHaveText('Ce lancement n’attend pas cette action');
  await expect(bouton(page, 'Valider')).toBeEnabled();
});

test('livrable long ou HTML : affiché en texte, pas de défilement horizontal', async ({ page, request }) => {
  const run = await lancer(request, 'SCENARIO=long');
  await page.goto(`/#/run/${run.id}`);
  await expect(livrable(page)).toContainText('<h1>Titre</h1>');
  await expect(livrable(page)).toContainText('FIN');
  await expect(livrable(page).locator('h1, img')).toHaveCount(0);
  await expect(page).toHaveTitle('Agent Hub');
  await sansDefilementHorizontal(page);
  // Les actions restent sous le pouce, sans avoir à parcourir tout le texte.
  await expect(bouton(page, 'Valider')).toBeInViewport({ ratio: 1 });
});

test('plus de 200 événements : 200 lignes au plus, les dernières', async ({ page, request }) => {
  const run = await lancer(request, 'SCENARIO=bavard');
  await page.goto(`/#/run/${run.id}`);
  const lignes = fil(page).getByRole('listitem');
  await expect(lignes).toHaveCount(200);
  await expect(lignes.last()).toHaveText('Livrable rédigé');
  await expect(lignes.first()).toHaveText('Bloc 102');
  // Le fil s'ouvre sur les dernières lignes, pas sur les plus anciennes.
  await expect(lignes.last()).toBeInViewport();
});

test('un agent ouvre son lancement le plus récent ; les anciens sont listés et ouvrables', async ({ page, request }) => {
  const ancien = await lancer(request, 'Ancienne idée SCENARIO=livrable');
  await expect.poll(async () => (await lire(request, ancien.id)).state).toBe('delivered');
  const recent = await lancer(request, 'Idée récente SCENARIO=question');
  await page.goto('/#/agent/factice');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Agent factice');
  await expect(page.getByRole('region', { name: 'Question' })).toBeVisible();
  await expect(page.getByTestId('demande')).toContainText('Idée récente');
  await expect(page.getByTestId('demande')).toContainText('note.txt');
  const historique = page.getByRole('region', { name: /^Historique/ });
  await expect(historique.getByRole('link', { name: /Idée récente/ })).toHaveCount(0);
  await historique.getByRole('link', { name: /Ancienne idée/ }).click();
  await expect(page).toHaveURL(`/#/run/${ancien.id}`);
  await expect(livrable(page)).toContainText('Post final');
  await expect(page.getByTestId('demande')).toContainText('Ancienne idée');
  await expect(historique.getByRole('link', { name: /Idée récente/ })).toHaveAttribute('href', `#/run/${recent.id}`);
  await ciblesAssezGrandes(page);
});

test('un agent sans lancement propose de le lancer', async ({ page }) => {
  await page.route('**/api/runs', (route) => route.fulfill({ json: [] }));
  await page.goto('/#/agent/factice');
  await expect(page.getByText('Aucun lancement')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Lancer' })).toHaveAttribute('href', '#/lancer?agent=factice');
  await page.getByRole('link', { name: 'Accueil' }).click();
  await expect(page).toHaveURL('/#/');
});

test('un lien périmé le dit', async ({ page }) => {
  await page.goto('/#/run/inconnu');
  await expect(page.getByText('Lancement introuvable')).toBeVisible();
  await page.goto('/#/agent/inconnu');
  await expect(page.getByText('Agent introuvable')).toBeVisible();
});

test('un livrable de fichiers liste les fichiers à télécharger', async ({ page, request }) => {
  const run = await lancer(request, 'SCENARIO=fichier', 'documents');
  await page.goto(`/#/run/${run.id}`);
  const lien = livrable(page).getByRole('link', { name: /rapport\.md/ });
  await expect(lien).toHaveAttribute('href', `/api/runs/${run.id}/files/download?name=rapport.md`);
  const [telechargement] = await Promise.all([page.waitForEvent('download'), lien.click()]);
  expect(telechargement.suggestedFilename()).toBe('rapport.md');
});
