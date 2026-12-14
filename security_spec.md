# Spécification de Sécurité Firestore — GESTOCK PRO

## 1. Invariants de Données & Séparation des Pouvoirs

1. **Aucune auto-inscription (`users/{uid}`)**: Seul le Super Administrateur (ou le bootstrap initial vérifié `yannd385@gmail.com` avec `email_verified == true`) peut créer ou modifier un profil utilisateur et attribuer un rôle.
2. **Isolation PII (`users/{uid}`)**: Les emails et téléphones sont confinés à `users/{uid}`, lisibles uniquement par le propriétaire du compte (`request.auth.uid == userId`) et le Super Administrateur.
3. **Cloisonnement par emplacement (`locationId`)**:
   - Le **Vendeur Principal** de `boutique_1` ou `boutique_2` ne peut lire/lister/écrire que les stocks, ventes, finances et transferts destinés à **sa** boutique.
   - Le **Vendeur du Dépôt** ne peut accéder qu'à `depot_principal`.
4. **Séparation Création vs Réception des Transferts (`transfers/{transferId}`)**:
   - Seul le **Manager du Dépôt** peut créer un transfert (`status == 'en_attente'`, `sourceLocationId == 'depot_principal'`).
   - Le Manager ne peut **jamais** passer un transfert à `'valide'` ou `'rejete'`.
   - Seul le **Vendeur Principal** de `destinationLocationId` peut passer un transfert de `'en_attente'` à `'valide'` ou `'rejete'`.
   - Une fois `'valide'` ou `'rejete'`, le transfert est terminal et immuable.
5. **Verrouillage temporel des Rapports de Vente (`sales/{saleId}`)**:
   - À la création, `createdAt == request.time` et `editableUntil == request.time + duration.value(30, 'm')`.
   - Toute mise à jour est rejetée dès que `request.time > resource.data.editableUntil` (y compris pour le Super Admin et le Manager).
   - La suppression (`delete`) d'un rapport de vente est strictement réservée au **Manager** et au **Super Administrateur**.
6. **Immuabilité des Journaux (`stock_movements`, `audit_logs`)**:
   - Aucun utilisateur (même Super Admin) ne peut modifier ou supprimer une ligne d'audit ou un mouvement de stock (`allow update, delete: if false`).

## 2. Les "Dirty Dozen" Payloads (Tests Adversariaux)

1. **Auto-élévation de privilège**: Un Vendeur tente de créer ou mettre à jour `users/{sonUid}` avec `role: "super_admin"`. -> `PERMISSION_DENIED`.
2. **Fuite PII inter-utilisateurs**: Un Vendeur Principal tente `get(/users/{autreUid})` ou `list(/users)`. -> `PERMISSION_DENIED`.
3. **Spoofing d'email non vérifié**: Un attaquant s'authentifie avec `email: "yannd385@gmail.com"` mais `email_verified: false` et tente d'écrire `users/{uid}`. -> `PERMISSION_DENIED`.
4. **Champ fantôme (Shadow Update)**: Le Manager ajoute `isVerified: true` ou `secretFlag: 1` lors de la mise à jour d'un article `products/{id}`. -> `PERMISSION_DENIED` (`hasOnly` / `affectedKeys`).
5. **Manager validant sa propre réception**: Le Manager tente `update(/transfers/{id})` avec `status: "valide"`. -> `PERMISSION_DENIED`.
6. **Vendeur Boutique 1 validant un transfert de Boutique 2**: Un Vendeur Principal (`boutique_1`) tente de valider un transfert ayant `destinationLocationId == "boutique_2"`. -> `PERMISSION_DENIED`.
7. **Saut d'état / Réouverture d'un transfert terminal**: Un Vendeur Principal tente de repasser un transfert `'valide'` vers `'en_attente'` ou `'rejete'`. -> `PERMISSION_DENIED`.
8. **Modification de vente après 30 minutes**: Un vendeur (ou manager) tente `update(/sales/{id})` lorsque `request.time > resource.data.editableUntil`. -> `PERMISSION_DENIED`.
9. **Prolongation frauduleuse de `editableUntil`**: Un vendeur tente de créer une vente avec `editableUntil = request.time + 24h` ou de modifier `editableUntil` lors d'un `update`. -> `PERMISSION_DENIED`.
10. **Suppression de vente par un Vendeur**: Un Vendeur Principal ou Vendeur du Dépôt tente `delete(/sales/{id})`. -> `PERMISSION_DENIED`.
11. **Empoisonnement d'ID / Chaîne géante (DoW)**: Un utilisateur tente de créer `products/{id_de_2kb}` ou d'injecter un champ `name` de 5 000 caractères. -> `PERMISSION_DENIED`.
12. **Altération d'audit (`audit_logs`)**: Un utilisateur ou administrateur tente `update` ou `delete` sur `audit_logs/{id}` pour effacer ses traces. -> `PERMISSION_DENIED`.
