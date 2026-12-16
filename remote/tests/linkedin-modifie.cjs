// Vérifie que les outils de l'agent LinkedIn modifient vraiment une page : saisie puis clic, sur une fausse page de profil.
// Usage : node linkedin-modifie.cjs <cli.js de @playwright/mcp> <port de pilotage de Chromium>
'use strict';
const http = require('node:http');
const { spawn } = require('node:child_process');
const [cli, port] = process.argv.slice(2);

let enregistre = null;
const serveur = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/enregistrer') enregistre = url.searchParams.get('titre');
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end('<form action="/enregistrer"><label>Titre <input name="titre"></label><button>Enregistrer</button></form>');
});

const mcp = spawn(process.execPath, [cli, '--cdp-endpoint', `http://127.0.0.1:${port}`], { stdio: ['pipe', 'pipe', 'inherit'] });
let tampon = '';
let numero = 0;
const attentes = new Map();
mcp.stdout.on('data', (d) => {
  tampon += d;
  let i;
  while ((i = tampon.indexOf('\n')) >= 0) {
    const ligne = tampon.slice(0, i);
    tampon = tampon.slice(i + 1);
    if (!ligne.trim()) continue;
    const m = JSON.parse(ligne);
    attentes.get(m.id)?.(m);
  }
});
const demander = (method, params) =>
  new Promise((ok, ko) => {
    const id = ++numero;
    const delai = setTimeout(() => ko(new Error(`Pas de réponse à ${method}`)), 60_000);
    attentes.set(id, (m) => {
      clearTimeout(delai);
      if (m.error || m.result?.isError) ko(new Error(JSON.stringify(m.error ?? m.result)));
      else ok(m.result);
    });
    mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });

async function main() {
  await new Promise((ok) => serveur.listen(8796, '127.0.0.1', ok));
  await demander('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'essai', version: '1' } });
  mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  const { tools } = await demander('tools/list', {});
  const appel = (name, args) => demander('tools/call', { name, arguments: args });
  const viser = (name, element, ref) =>
    'target' in tools.find((t) => t.name === name).inputSchema.properties ? { element, target: ref } : { element, ref };
  const lire = async () => (await appel('browser_snapshot', {})).content.map((c) => c.text ?? '').join('\n');

  await appel('browser_navigate', { url: 'http://127.0.0.1:8796/' });
  let page = await lire();
  const champ = page.match(/textbox "Titre"[^\n]*\[ref=(\w+)\]/)?.[1];
  if (!champ) throw new Error(`Champ introuvable :\n${page}`);
  await appel('browser_type', { ...viser('browser_type', 'Titre', champ), text: 'Technicien SOC' });
  page = await lire();
  const bouton = page.match(/button "Enregistrer"[^\n]*\[ref=(\w+)\]/)?.[1];
  if (!bouton) throw new Error(`Bouton introuvable :\n${page}`);
  await appel('browser_click', viser('browser_click', 'Enregistrer', bouton));
  for (let i = 0; i < 20 && enregistre === null; i++) await new Promise((ok) => setTimeout(ok, 500));
  if (enregistre !== 'Technicien SOC') throw new Error(`Valeur reçue : ${enregistre}`);
  console.log('Modification enregistrée : la saisie et le clic fonctionnent.');
}

main()
  .then(() => 0, (e) => (console.error(e.message), 1))
  .then((code) => {
    mcp.kill();
    process.exit(code);
  });
