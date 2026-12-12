import { defineConfig } from '@playwright/test';

const URL = 'http://127.0.0.1:8799';

export default defineConfig({
  testDir: 'e2e',
  // Un seul Hub de démonstration pour tous les tests : ils passent l'un après l'autre.
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: URL,
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  },
  webServer: {
    command: 'npx tsx scripts/serveur-demo.mjs',
    url: `${URL}/api/agents`,
    reuseExistingServer: false,
  },
});
