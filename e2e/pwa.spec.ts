import { expect, test, type APIRequestContext } from '@playwright/test';

type Icone = { src: string; sizes: string; type: string; purpose?: string };

/** Largeur et hauteur lues dans l'en-tête IHDR d'un PNG servi par le Hub. */
async function dimensions(request: APIRequestContext, url: string): Promise<string> {
  const res = await request.get(url);
  expect(res.status(), url).toBe(200);
  expect(res.headers()['content-type'], url).toBe('image/png');
  const png = await res.body();
  return `${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`;
}

test('le manifeste décrit une application installable avec ses icônes', async ({ request }) => {
  const res = await request.get('/manifest.webmanifest');
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toContain('application/manifest+json');
  const manifeste = (await res.json()) as Record<string, unknown> & { icons: Icone[] };
  expect(manifeste).toMatchObject({ name: 'Agent Hub', display: 'standalone', start_url: '/', lang: 'fr' });
  for (const taille of ['192x192', '512x512']) {
    const icone = manifeste.icons.find((i) => i.sizes === taille && i.type === 'image/png');
    expect(icone, taille).toBeDefined();
    expect(await dimensions(request, icone!.src)).toBe(taille);
  }
});

test('la page annonce le manifeste et les métadonnées iOS, sans ressource externe ni service worker', async ({
  page,
  request,
}) => {
  await page.goto('/');
  const attribut = (selecteur: string, nom: string) => page.locator(selecteur).getAttribute(nom);
  expect(await attribut('link[rel="manifest"]', 'href')).toBe('/manifest.webmanifest');
  expect(await attribut('meta[name="apple-mobile-web-app-capable"]', 'content')).toBe('yes');
  expect(await attribut('meta[name="apple-mobile-web-app-title"]', 'content')).toBe('Agent Hub');
  expect(await dimensions(request, (await attribut('link[rel="apple-touch-icon"]', 'href'))!)).toBe('180x180');
  const icone = await request.get((await attribut('link[rel="icon"]', 'href'))!);
  expect(icone.headers()['content-type']).toContain('image/svg+xml');
  // L'espace de noms SVG n'est pas une adresse chargée.
  expect((await icone.text()).replaceAll('http://www.w3.org/2000/svg', '')).not.toMatch(/https?:|<text/);
  expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(0);
});
