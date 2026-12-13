import { expect, test } from '@playwright/test';
import { viderLeBureau } from './outils.js';

test.beforeEach(({ request }) => viderLeBureau(request));

const session = '5e20fc20-4c06-41f5-91c0-0623ecdd1422';
const conversation = [
  JSON.stringify({ type: 'user', message: { content: 'Refais mon CV' } }),
  JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Voici la nouvelle version' }] } }),
].join('\n');

test('une discussion envoyée se lit, se poursuit puis se supprime', async ({ page, request }) => {
  const base = '/api/discussions/essai';
  expect((await request.put(base, { data: { titre: 'Essai CV', ecraser: true } })).ok()).toBe(true);
  const envoi = await request.put(`${base}/transcript?session=${session}`, {
    headers: { 'content-type': 'application/octet-stream' },
    data: Buffer.from(conversation),
  });
  expect(envoi.status()).toBe(201);

  await page.goto('/');
  await page.getByRole('region', { name: 'Discussions' }).getByRole('link', { name: /Essai CV/ }).click();
  const fil = page.getByRole('list', { name: 'Discussion' });
  await expect(fil.getByRole('listitem')).toHaveText(['Refais mon CV', 'Voici la nouvelle version']);

  await page.getByLabel('Ton message').fill('Plus court');
  await page.getByRole('button', { name: 'Envoyer' }).click();
  await expect(fil.getByRole('listitem').nth(2)).toHaveText('Plus court');
  await expect(fil.getByRole('listitem').nth(3)).toBeVisible();
  // La réponse arrivée n'est pas un livrable à valider.
  await page.goto('/');
  await expect(page.getByRole('region', { name: /À traiter/ })).toHaveCount(0);

  await page.getByRole('link', { name: /Essai CV/ }).click();
  await page.getByRole('button', { name: 'Supprimer la discussion' }).click();
  await page.getByRole('button', { name: 'Confirmer la suppression' }).click();
  await expect(page.getByRole('heading', { name: 'Mes agents' })).toBeVisible();
  await expect(page.getByRole('link', { name: /Essai CV/ })).toHaveCount(0);
});
