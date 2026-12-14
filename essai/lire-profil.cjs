// Essai : lit le profil LinkedIn ouvert dans le navigateur du conteneur, et rien d'autre.
// Aucun clic ni aucune saisie : une navigation vers son propre profil, un défilement, puis la lecture du texte.
'use strict';

const Socket = globalThis.WebSocket ?? require('ws');
const PORT = process.env.CDP_PORT || 9222;
const CIBLE = process.env.CIBLE || 'https://www.linkedin.com/in/me/';
const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));

async function onglet() {
  const liste = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const page = liste.find((t) => t.type === 'page');
  if (!page) throw new Error('Aucun onglet ouvert dans le navigateur');
  return page.webSocketDebuggerUrl;
}

async function ouvrir(url) {
  const socket = new Socket(url);
  await new Promise((ok, ko) => {
    socket.onopen = ok;
    socket.onerror = () => ko(new Error('Le navigateur refuse la connexion'));
  });
  let numero = 0;
  const attentes = new Map();
  socket.onmessage = (message) => {
    const reponse = JSON.parse(String(message.data));
    attentes.get(reponse.id)?.(reponse);
  };
  const demander = (method, params = {}) =>
    new Promise((ok, ko) => {
      const id = ++numero;
      const delai = setTimeout(() => ko(new Error(`Pas de réponse à ${method}`)), 30_000);
      attentes.set(id, (reponse) => {
        clearTimeout(delai);
        if (reponse.error) ko(new Error(reponse.error.message));
        else ok(reponse.result);
      });
      socket.send(JSON.stringify({ id, method, params }));
    });
  return { demander, fermer: () => socket.close() };
}

async function main() {
  const page = await ouvrir(await onglet());
  const lire = async (expression) => (await page.demander('Runtime.evaluate', { expression, returnByValue: true })).result.value;
  await page.demander('Page.navigate', { url: CIBLE });
  await pause(6000);
  // Les sections du profil se chargent en descendant dans la page.
  for (let i = 1; i <= 8; i++) {
    await lire(`window.scrollTo(0, document.body.scrollHeight * ${i} / 8)`);
    await pause(1200);
  }
  const vue = await lire(`(() => ({
    adresse: location.pathname,
    titre: document.title,
    nom: document.querySelector('h1')?.innerText ?? '',
    sections: [...document.querySelectorAll('main section')]
      .map((s) => ({ titre: s.querySelector('h2')?.innerText.split('\\n')[0] ?? '', taille: s.innerText.length }))
      .filter((s) => s.titre),
  }))()`);
  page.fermer();

  console.log(`Adresse : ${vue.adresse}`);
  console.log(`Titre   : ${vue.titre}`);
  if (/^\/(login|authwall|uas\/login)/.test(vue.adresse)) {
    console.log('Résultat : pas connecté. Connecte-toi dans le navigateur puis relance.');
    return 2;
  }
  if (vue.adresse.startsWith('/checkpoint')) {
    console.log('Résultat : LinkedIn demande une vérification. Regarde le navigateur.');
    return 3;
  }
  console.log(`Nom     : ${vue.nom}`);
  for (const s of vue.sections) console.log(`  - ${s.titre} (${s.taille} caractères)`);
  if (vue.sections.length === 0) {
    console.log('Résultat : la page est ouverte mais aucune section n’est lisible.');
    return 4;
  }
  console.log('Résultat : profil lu.');
  return 0;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(`Échec : ${err.message}`);
    process.exit(1);
  },
);
