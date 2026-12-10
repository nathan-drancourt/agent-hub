# Agent Hub : tableau de bord de mes agents sur le homelab

Date : 11 décembre 2026
Statut : design validé, en attente de relecture de la spécification

## 1. Objectif

Piloter mes agents Claude (LinkedIn, audit de CV, portfolio, coach salle et les suivants) depuis mon téléphone, n'importe où, sans que mon PC soit allumé. Je veux voir mes agents travailler en direct de façon très visuelle, et passer d'une idée à un livrable en quelques touches pour ne plus oublier mes idées.

**Critère de réussite :** je tape une idée dans le métro, l'agent la traite sur le homelab, je reçois une notification quand le livrable est prêt ou quand il a une question, et je valide depuis mon téléphone.

### Usages couverts

- **A. Lancements à la demande** : post LinkedIn, audit de CV, modification du portfolio, etc.
- **B. Agents planifiés** : veille LinkedIn du lundi, rapport hebdomadaire, etc. Ils sont planifiés et non permanents, pour ménager le quota de l'abonnement.

### Hors périmètre (V1)

- Publication automatique sur LinkedIn ou tout autre compte : je publie toujours moi-même.
- Accès depuis Internet sans VPN.
- Plusieurs utilisateurs.
- Agents qui tournent en continu.

## 2. Contraintes

- Exécution sur le homelab, accès **uniquement par Tailscale**.
- Usage payé par mon **abonnement Claude** (pas de clé API). Claude Code tourne en ligne de commande sur le serveur, connecté une fois avec un jeton longue durée.
- Les limites d'usage de l'abonnement fonctionnent par fenêtres de quelques heures : **une ou deux exécutions en parallèle au maximum**, les autres attendent dans la file.
- Portfolio hébergé sur **Cloudflare Pages** depuis un dépôt GitHub. Chaque branche poussée reçoit automatiquement une preview.
- Mise en prod du portfolio : **preview, puis validation d'un tap**. L'agent ne pousse jamais sur `main`.

## 3. Architecture

Un seul conteneur LXC (Debian, environ 4 vCPU, 8 Go de RAM, 30 Go de disque).

```
 Téléphone (PWA) ──Tailscale──▶ LXC « agents »
                                 ├─ Hub (API + WebSocket + interface web)
                                 ├─ Runner ──lance──▶ claude -p (flux JSON)
                                 ├─ Scheduler (agents planifiés)
                                 ├─ SQLite (agents, lancements, événements)
                                 ├─ ~/.claude (skills, CLAUDE.md, données) ◀─ dépôt Git privé synchronisé avec le PC
                                 └─ /srv/work/<agent>/<lancement>
                                        │
            GitHub ◀── push branche ────┘──▶ Cloudflare Pages construit la preview
            GitHub ◀── fusion vers main (bouton Valider) ──▶ prod
            ntfy  ◀── notifications
```

| Brique | Rôle | Dépend de |
|---|---|---|
| **Hub** | API REST, WebSocket temps réel, service de l'interface web | SQLite, Runner |
| **Runner** | Prépare le dossier de travail, lance `claude -p --output-format stream-json`, transforme le flux en événements, gère `--resume` | Claude Code, Git |
| **Service Git** | Branche, push, URL de preview, fusion par l'API GitHub | Jeton GitHub limité aux dépôts choisis |
| **Scheduler** | Déclenche les agents planifiés (expressions cron) | Runner |
| **Notifier** | Envoie les notifications au téléphone | ntfy |
| **Interface web** | PWA installable : accueil, détail d'agent, lancement | Hub |

**Pile technique :** TypeScript partout. Node pour le backend, React et Vite pour le front, SQLite pour le stockage.

### Synchronisation des skills

`~/.claude` (skills, CLAUDE.md, `~/.claude/linkedin`, etc.) est placé dans un dépôt Git privé. Le serveur fait un `git pull` avant chaque lancement et un `commit` puis `push` des données produites (journal LinkedIn, historique) après chaque lancement. Le PC se synchronise de la même façon. Aucun secret n'est versionné dans ce dépôt.

## 4. Modèle : un agent, c'est une fiche

Chaque agent est décrit par une fiche modifiable depuis l'interface.

| Champ | Description | Exemple LinkedIn | Exemple Portfolio |
|---|---|---|---|
| `nom`, `couleur` | Affichage dans le bureau | LinkedIn post, bleu | Portfolio, vert |
| `skills` | Skills à utiliser | `lk-post`, `lk-humain` | `web-dev`, `portfolio-audit` |
| `dossier` | Dossier de travail | `~/.claude/linkedin` | dépôt Git du portfolio |
| `entrees` | Champs du formulaire de lancement | texte libre, format (post ou carrousel) | texte libre |
| `livrable` | `texte`, `fichier` ou `deploiement` | texte | déploiement |
| `permissions` | Liste blanche d'outils et de commandes | lecture et écriture dans le dossier | + `npm`, `git push` sur une branche |
| `planification` | Expression cron facultative | aucune | aucune |
| `delai_max` | Durée maximale d'un tour | 30 min | 30 min |

Types de livrables :
- **Texte** : affiché avec un bouton Copier.
- **Fichier** : .docx, PDF ou rapport, téléchargeable depuis le téléphone.
- **Déploiement** : lien de preview Cloudflare, puis bouton Valider.

## 5. Parcours d'un lancement

```
 En file ─▶ En cours ─▶ Livrable prêt ─▶ Validé
              │   ▲           │
              ▼   │           └─▶ Retouche demandée ─▶ En cours
         Question pour toi

 À tout moment : Erreur · Quota atteint · Annulé
```

1. **Lancer** : choix de l'agent, texte, dictée ou fichier joint. Le lancement entre dans la file.
2. **Exécuter** : le Runner démarre `claude -p` dans le dossier de l'agent avec les permissions de sa fiche. Chaque événement du flux est enregistré dans SQLite et poussé par WebSocket. Un lancement peut être rejoué plus tard.
3. **Questions** : l'agent termine son tour en posant sa question. Le lancement passe en « Question pour toi » et une notification part. Ma réponse relance la même conversation avec `--resume <session>`. Un lancement en attente ne consomme rien.
4. **Livrable et retouches** : le bouton Retoucher relance la même conversation avec ma remarque.
5. **Validation (déploiement)** : le bouton Valider fusionne la pull request de la branche `agent/*` dans `main` par l'API GitHub. Cloudflare met en prod. Le bouton Rejeter ferme la pull request et supprime la branche.

### Gestion des erreurs

| Cas | Réaction |
|---|---|
| Limite d'abonnement atteinte | Pause, reprise automatique à la réouverture de la fenêtre, notification |
| Plantage ou délai dépassé | Journal conservé, notification, bouton Relancer |
| Échec du build de preview | L'agent lit l'erreur et tente une seule correction, puis me laisse la main |
| Action hors liste blanche | Refusée, visible dans le journal |
| Redémarrage du serveur | Les lancements interrompus reprennent par `--resume` |
| Conflit lors de la synchro de `~/.claude` | Le lancement s'arrête avant d'exécuter et me notifie |

## 6. Écrans (style « bureau d'agents » + « fil d'activité »)

Maquettes : `.superpowers/brainstorm/*/content/ecrans-principaux.html`.

1. **Accueil**
   - Jauge du quota de l'abonnement.
   - Bande **« À traiter »** : cartes des questions et des livrables à valider, avec action directe (Répondre, Valider).
   - **Le bureau** : une pièce par agent avec un personnage animé. Il tape quand l'agent travaille, affiche une bulle « ? » quand il attend, ✓ quand c'est prêt, 💤 au repos et 🕗 quand il est planifié.
   - Bouton **+** pour lancer un agent.
2. **Détail d'un agent** : personnage en tête, fil en direct des événements, aperçu du livrable avec Copier, Retoucher et Arrêter, historique des lancements.
3. **Lancement** : choix de l'agent, champ texte avec dictée et pièce jointe, options issues de la fiche, bouton Lancer.

## 7. Sécurité

- Aucun port exposé sur Internet. Tailscale uniquement.
- Jeton GitHub à granularité fine, limité aux dépôts listés (contenu et pull requests).
- L'agent ne peut pousser que vers des branches `agent/*` : sa liste blanche refuse tout push vers `main`. Le Service Git ouvre une pull request pour chaque branche et le bouton Valider la fusionne. Mes propres push depuis le PC restent possibles.
- Secrets (jeton Claude, jeton GitHub, sujet ntfy) dans un fichier `.env` hors des dépôts, lisible par le seul utilisateur du service.
- Claude Code tourne sous un utilisateur système dédié, sans droits root.
- Aucun accès aux comptes LinkedIn ou autres : publication toujours manuelle.

## 8. Tests

- **Runner** : tests unitaires du parseur de flux JSON à partir de flux enregistrés, et de la machine d'états des lancements.
- **Service Git** : tests sur un dépôt de test, branche, push, calcul de l'URL de preview, fusion.
- **Bout en bout** : un agent factice qui répond vite permet de dérouler lancement, question, réponse, livrable et validation sans consommer de quota.
- **Interface** : tests Playwright sur les trois écrans en taille mobile.

## 9. Découpage en étapes

1. **Socle** : LXC, Tailscale, Claude Code connecté, synchro de `~/.claude`.
2. **Runner et Hub** : lancements, flux en direct, questions et reprises, SQLite.
3. **Interface** : les trois écrans, PWA, notifications ntfy.
4. **Déploiement** : service Git, preview Cloudflare, bouton Valider.
5. **Planification** : agents planifiés et gestion du quota.

Chaque étape est utilisable seule : dès l'étape 3, les agents LinkedIn et CV fonctionnent depuis le téléphone.
