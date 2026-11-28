# Recette locale des paiements — mise à jour du 28 novembre 2026

Cette recette documente les vérifications réalisées sur le clone local après les corrections du 28/11/2026. Les résultats ci-dessous précisent leur portée ; ils ne valent pas validation générale de l'application ni de la production.

## Comportements vérifiés

- Les statuts métier `LITIGE` et `ANNULE` restent prioritaires, même si le fournisseur indique `SUCCESS` ; ils n'entraînent pas l'affichage d'un reçu.
- Le statut fournisseur `SUCCESS` sert de solution de repli uniquement lorsque le statut métier est absent ou `EN_ATTENTE_CONFIRMATION`.
- Le reçu est récupéré par l'endpoint authentifié. La requête est limitée à 30 secondes (`30_000` ms).

## Contrôles automatisés confirmés le 28 novembre

| Contrôle | Résultat | Portée |
|---|---:|---|
| Suite web complète, 5 fichiers Vitest | 67/67 | Exécution rapportée par le builder le 28/11/2026 |
| Tests ciblés des steppers | 30/30 | `PaymentStepper` : 16 ; `ContributionStepper` : 14 |
| Tests du reçu | 17/17 | Présentation et interactions couvertes par les tests ciblés |
| Tests API ciblés paiements et accès au reçu | 30/30 | Tests Vitest avec mocks et `DATABASE_URL` factice (`127.0.0.1:1`), sans connexion à une base PostgreSQL |
| Type-check web | Réussi | Vérification rapportée le 28/11/2026 |
| Type-check API | Réussi | Vérification du builder rapportée le 28/11/2026 |
| Build shared | Réussi | Vérification du builder rapportée le 28/11/2026 ; ce n'est pas un type-check shared |
| Build de production Next.js | Réussi le 28/11/2026 | Build final après le mapping `LITIGE`/`ANNULE` ; compilation, vérification des types et prérendu 8/8 réussis (code de sortie 0) |

Le résultat de la suite web complète comprend les tests ciblés des steppers et du reçu ; ces chiffres détaillent des périmètres de tests et ne doivent pas être additionnés aux 67 tests.

## Environnements de base de données

Les 30 tests API ciblés sont mockés et n'utilisent pas PostgreSQL. Des contrôles de base de données réels sur PostgreSQL 18 isolé — verrou advisory et API locale avec 21 contrôles — sont documentés dans le rapport SQL/API antérieur du 25 novembre ; ils ne correspondent pas aux 30 tests Vitest. La recette de migration sur PostgreSQL 15 isolé est distincte et ne valide ni les paiements ni Oracle. Docker local était indisponible pendant la présente recette.

## Limites de cette recette

- Aucun débit Mobile Money réel et aucun webhook fournisseur réel n'ont été testés.
- Aucun test Chrome sur mobile ou desktop n'a été réalisé.
- Aucun déploiement en production n'a été effectué dans le cadre de cette recette.
