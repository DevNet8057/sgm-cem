# Reprise AWS — 2 décembre 2026

L'installation a été récupérée depuis un instantané du disque de l'ancien serveur.
L'instantané d'origine est conservé. Les secrets et les fichiers de sauvegarde ne
doivent jamais être ajoutés à Git.

## Accès

- Site : https://sgm-cem.16-170-15-97.sslip.io
- Serveur : `16.170.15.97`, utilisateur SSH `ubuntu`.
- Répertoire : `/srv/sgm-cem/sgm-cem`.
- Depuis le PC déjà configuré : `ssh sgm-cem`.
- PostgreSQL et Redis restent privés. Seuls HTTP/HTTPS sont publics ; SSH est
  limité à l'adresse IP du poste autorisé. Si cette adresse change, adapter la
  règle SSH dans EC2 avant de tenter la connexion.

L'adresse publique est attribuée automatiquement par AWS : un arrêt/démarrage
de l'instance peut la changer. Un simple redémarrage de l'application ne la change
pas. En cas de changement, il faut aussi mettre à jour DNS, certificat, origines
Google, URLs de configuration, liens des fichiers et compilation du frontend.

## Mise à jour de cette installation

La branche de reprise est `codex/aws-recovery-20261202`. Elle inclut les correctifs
de paiement et du rapport PDF. La modification de mot de passe partagé `123`,
préparée pour les présentations locales, n'est pas incluse dans cette branche de
production. Ne pas remplacer sa version par une autre branche sans revue.

```bash
ssh sgm-cem
cd /srv/sgm-cem
git status --short
git fetch origin codex/aws-recovery-20261202
git merge --ff-only origin/codex/aws-recovery-20261202
cd sgm-cem
sudo env SGM_PUBLIC_ORIGIN=https://sgm-cem.16-170-15-97.sslip.io \
  ./deploy/update-production.sh
sudo ./deploy/verify-production.py
```

Le script refuse les sources modifiées et les changements de schéma non préparés.
Il sauvegarde les données, conserve les images de retour arrière, compile et
vérifie les services. Ne jamais utiliser `docker compose down -v`.

Sur la petite instance, compiler pendant une période calme : le mode CPU standard
peut ralentir les builds. Ne pas lancer plusieurs compilations ou exports PDF en
parallèle. Les crédits AWS sont temporaires ; consulter régulièrement leur solde
et la date de fin du plan gratuit sans basculer vers une offre payante par erreur.

## Configuration à préserver

La source de vérité des paramètres métier est `system_configs`. Le fichier `.env`
reste privé et sert aussi de configuration d'infrastructure. Les variables
`NEXT_PUBLIC_*` exigent une reconstruction du frontend après modification.

- Retour paiement : `https://sgm-cem.16-170-15-97.sslip.io/payment/return`.
- Webhook Yelii : `https://sgm-cem.16-170-15-97.sslip.io/webhooks/yelii`.
- Origine Google : `https://sgm-cem.16-170-15-97.sslip.io`, sans chemin.
- Vhost actif : `/etc/nginx/sites-enabled/sgm-cem`.
- Certificat : `/etc/letsencrypt/live/sgm-cem-recovery-domain/`.

## Sauvegardes et contrôles

```bash
sudo systemctl start sgm-cem-backup.service
sudo systemctl status sgm-cem-backup.service --no-pager
sudo systemctl list-timers --all | grep -E 'certbot|sgm-cem'
sudo docker compose -p sgm-cem -f docker-compose.prod.yml ps
curl --fail https://sgm-cem.16-170-15-97.sslip.io/api/health
```

Les sauvegardes finalisées sont dans `/var/backups/sgm-cem/`. Elles comprennent la
base, les uploads, les fichiers privés de configuration et le vhost Nginx actif,
avec vérification d'intégrité. Une copie chiffrée doit aussi être conservée hors
du serveur. Les rapports de recette détaillés restent privés, hors du dépôt.

## Diagnostic Mobile Money du 3 décembre

Un test réel effectué depuis Chrome a reproduit un rejet chez le prestataire
amont de Yelii : création de la méthode de paiement source refusée (HTTP 401).
La clé partenaire permet pourtant de consulter le wallet et le statut des
transactions. Régénérer cette clé partenaire ne prouve donc pas que les accès
du prestataire amont sont réparés.

Lorsqu'une initiation est incertaine et ne fournit pas de référence, ne jamais
annuler automatiquement la réservation à cause de son ancienneté : le fournisseur
peut avoir reçu la demande. Pour résoudre une tentative, retrouver la transaction
dans le tableau partenaire, rapprocher numéro, canal, montant majoré et date,
puis vérifier son identifiant via l'endpoint officiel de statut. Toute correction
doit être conditionnelle et auditée dans la même transaction en base.

Le paiement numérique ne doit jamais être confirmé avec le bouton réservé aux
remises manuelles. Un reçu de succès exige une confirmation vérifiée. Les preuves
du test et les identifiants fournisseur sont conservés dans les rapports privés.

Le taux de commission configuré dans l'application et celui renvoyé par le wallet
Yelii doivent être rapprochés avant la reprise des paiements. Aucun changement de
tarif n'est appliqué implicitement par le correctif de sécurité.
