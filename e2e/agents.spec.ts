import { expect, test } from '@playwright/test';
import { viderLeBureau } from './outils.js';

test.beforeEach(({ request }) => viderLeBureau(request));

test('créer, modifier puis supprimer un agent depuis le téléphone', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Nouvel agent' }).click();
  await page.getByLabel('Nom').fill('Veille emploi');
  await page.getByText('lk-post').click();
  await page.getByRole('button', { name: 'Ajouter une question' }).click();
  await page.getByLabel('Question 2', { exact: true }).fill('Ton CV');
  await page.getByLabel('Réponse à la question 2').selectOption('fichier');
  await page.getByRole('button', { name: 'Créer l’agent' }).click();

  const piece = page.getByRole('link', { name: /^Veille emploi,/ });
  await expect(piece).toBeVisible();
  await piece.click();
  await page.getByRole('link', { name: 'Modifier l’agent' }).click();
  await page.getByLabel('Nom').fill('Veille IA');
  await page.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(page.getByRole('link', { name: /^Veille IA,/ })).toBeVisible();

  await page.goto('/#/modifier/perso-veille-emploi');
  await page.getByRole('button', { name: 'Supprimer l’agent' }).click();
  await page.getByRole('button', { name: 'Confirmer la suppression' }).click();
  await expect(page.getByRole('link', { name: 'Nouvel agent' })).toBeVisible();
  await expect(page.getByRole('link', { name: /^Veille IA,/ })).toHaveCount(0);
});
