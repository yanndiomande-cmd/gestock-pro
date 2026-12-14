import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { Timestamp } from 'firebase/firestore';
import { StockLevel, Transfer, TransferItem, UserProfile } from '../src/types';
import {
  buildTransferCreationStockPlan,
  buildTransferReceptionOutcome,
  buildTransferReconciliationPlan,
  canActorCreateTransfer,
  canActorDecideTransferReception,
  canActorReconcileTransfer,
  formatTransferNumber,
} from '../src/utils/transferEngine';

function makeUser(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    uid: 'uid-user',
    matricule: 'VND-00002',
    firstName: 'Kouassi',
    lastName: 'Jean',
    email: 'jean@gestock.ci',
    phone: '+225 07 00 00 02',
    role: 'manager',
    locationId: 'all',
    isActive: true,
    createdBy: 'uid-admin',
    createdAt: Timestamp.now(),
    updatedAt: Timestamp.now(),
    ...overrides,
  };
}

function makeTransfer(overrides: Partial<Transfer> = {}): Transfer {
  const items: TransferItem[] = [
    {
      productId: 'prod_001',
      reference: 'ART-00001',
      name: 'Routeur Wi-Fi 6 Pro',
      characteristics: 'Dual-Band AX3000 · 4 ports Gigabit',
      quantity: 10,
      receivedQuantity: null,
      returnedQuantity: null,
      reconciledReturnedToDepotQty: null,
      reconciledLostQty: null,
      unitPrice: 45000,
    },
  ];
  return {
    id: 'trf_001',
    transferNumber: 'TRF-2026-00001',
    sourceLocationId: 'depot_principal',
    destinationLocationId: 'boutique_1',
    status: 'en_attente',
    items,
    totalItemsCount: 10,
    totalValue: 450000,
    receivedItemsCount: null,
    receivedValue: null,
    hasDiscrepancy: false,
    anomalyComment: null,
    reconciliationStatus: 'non_requis',
    reconciledBy: null,
    reconciledByName: null,
    reconciledAt: null,
    reconciliationNote: null,
    notes: 'Expédition matin',
    rejectionReason: null,
    createdBy: 'uid-manager',
    createdByName: 'Kouassi Jean',
    createdAt: Timestamp.now(),
    validatedBy: null,
    validatedByName: null,
    validatedAt: null,
    updatedAt: Timestamp.now(),
    ...overrides,
  };
}

describe('GESTOCK PRO — Module Transferts Dépôt → Boutiques', () => {
  test('Numérotation automatique TRF-2026-00001 à 5 chiffres', () => {
    assert.equal(formatTransferNumber(1, 2026), 'TRF-2026-00001');
    assert.equal(formatTransferNumber(42, 2026), 'TRF-2026-00042');
    assert.equal(formatTransferNumber(12345, 2026), 'TRF-2026-12345');
  });

  test('RBAC Création : seul le Manager actif du dépôt peut créer un transfert', () => {
    const manager = makeUser({ uid: 'uid-mgr', role: 'manager', locationId: 'all' });
    const superAdmin = makeUser({ uid: 'uid-sa', role: 'super_admin', locationId: 'all' });
    const vendeurB1 = makeUser({
      uid: 'uid-vb1',
      role: 'vendeur_principal',
      locationId: 'boutique_1',
    });
    const vendeurDepot = makeUser({
      uid: 'uid-vd',
      role: 'vendeur_depot',
      locationId: 'depot_principal',
    });
    const inactiveManager = makeUser({ uid: 'uid-mgr-off', role: 'manager', isActive: false });

    assert.equal(canActorCreateTransfer(manager), true);
    assert.equal(canActorCreateTransfer(superAdmin), false);
    assert.equal(canActorCreateTransfer(vendeurB1), false);
    assert.equal(canActorCreateTransfer(vendeurDepot), false);
    assert.equal(canActorCreateTransfer(inactiveManager), false);

    const depotMap = new Map<string, Pick<StockLevel, 'quantity' | 'reservedQuantity'>>([
      ['prod_001', { quantity: 20, reservedQuantity: 0 }],
    ]);

    assert.throws(
      () =>
        buildTransferCreationStockPlan({
          actor: superAdmin,
          items: [
            {
              productId: 'prod_001',
              reference: 'ART-00001',
              name: 'Routeur Wi-Fi 6 Pro',
              quantity: 5,
              unitPrice: 45000,
            },
          ],
          depotStockByProductId: depotMap,
        }),
      /Manager du dépôt/i
    );
  });

  test('Création : réservation immédiate au Dépôt et blocage si stock insuffisant', () => {
    const manager = makeUser({ uid: 'uid-mgr', role: 'manager' });
    const depotMap = new Map<string, Pick<StockLevel, 'quantity' | 'reservedQuantity'>>([
      ['prod_001', { quantity: 25, reservedQuantity: 2 }],
    ]);

    const plan = buildTransferCreationStockPlan({
      actor: manager,
      items: [
        {
          productId: 'prod_001',
          reference: 'ART-00001',
          name: 'Routeur Wi-Fi 6 Pro',
          characteristics: 'AX3000 Dual-Band',
          quantity: 6,
          unitPrice: 45000,
        },
        {
          productId: 'prod_001',
          reference: 'ART-00001',
          name: 'Routeur Wi-Fi 6 Pro',
          characteristics: 'AX3000 Dual-Band',
          quantity: 4,
          unitPrice: 45000,
        },
      ],
      depotStockByProductId: depotMap,
    });

    assert.equal(plan.normalizedItems.length, 1);
    assert.equal(plan.totalItemsCount, 10);
    assert.equal(plan.totalValue, 450000);
    assert.equal(plan.depotUpdates[0].previousAvailableQty, 25);
    assert.equal(plan.depotUpdates[0].nextAvailableQty, 15);
    assert.equal(plan.depotUpdates[0].nextReservedQty, 12);
    // Conservation Dépôt : disponible + réservé = 15 + 12 = 27 = 25 + 2
    assert.equal(
      plan.depotUpdates[0].nextAvailableQty + plan.depotUpdates[0].nextReservedQty,
      27
    );

    assert.throws(
      () =>
        buildTransferCreationStockPlan({
          actor: manager,
          items: [
            {
              productId: 'prod_001',
              reference: 'ART-00001',
              name: 'Routeur Wi-Fi 6 Pro',
              quantity: 26,
              unitPrice: 45000,
            },
          ],
          depotStockByProductId: depotMap,
        }),
      /Stock insuffisant/i
    );
  });

  test('Sécurité Réception : le Manager ne peut JAMAIS valider, et chaque boutique est isolée', () => {
    const transfer = makeTransfer({ destinationLocationId: 'boutique_1', status: 'en_attente' });
    const manager = makeUser({ uid: 'uid-mgr', role: 'manager', locationId: 'all' });
    const superAdmin = makeUser({ uid: 'uid-sa', role: 'super_admin', locationId: 'all' });
    const vendeurB2 = makeUser({
      uid: 'uid-vb2',
      role: 'vendeur_principal',
      locationId: 'boutique_2',
    });
    const vendeurB1 = makeUser({
      uid: 'uid-vb1',
      role: 'vendeur_principal',
      locationId: 'boutique_1',
    });

    assert.equal(canActorDecideTransferReception(manager, transfer), false);
    assert.equal(canActorDecideTransferReception(superAdmin, transfer), false);
    assert.equal(canActorDecideTransferReception(vendeurB2, transfer), false);
    assert.equal(canActorDecideTransferReception(vendeurB1, transfer), true);

    assert.throws(
      () =>
        buildTransferReceptionOutcome({
          actor: manager,
          transfer,
          decision: 'valide',
        }),
      /Manager ne peut jamais approuver/i
    );

    assert.throws(
      () =>
        buildTransferReceptionOutcome({
          actor: vendeurB2,
          transfer,
          decision: 'valide',
        }),
      /boutique destinataire/i
    );
  });

  test('Flux normal (Effectué) : sortie définitive Dépôt et entrée atomique Boutique', () => {
    const transfer = makeTransfer({ destinationLocationId: 'boutique_1', status: 'en_attente' });
    const vendeurB1 = makeUser({
      uid: 'uid-vb1',
      role: 'vendeur_principal',
      locationId: 'boutique_1',
    });

    const outcome = buildTransferReceptionOutcome({
      actor: vendeurB1,
      transfer,
      decision: 'valide',
      receivedQuantitiesByProductId: { prod_001: 10 },
    });

    assert.equal(outcome.decision, 'valide');
    assert.equal(outcome.receivedItemsCount, 10);
    assert.equal(outcome.receivedValue, 450000);
    assert.equal(outcome.hasDiscrepancy, false);
    assert.equal(outcome.reconciliationStatus, 'non_requis');
    assert.equal(outcome.lineTransitions[0].boutiqueEntryQty, 10);
    assert.equal(outcome.lineTransitions[0].depotReservedReleaseQty, 10);
  });

  test('Quantités manquantes à la réception : quarantaine sans disparition + rapprochement physique obligatoire', () => {
    const transfer = makeTransfer({ destinationLocationId: 'boutique_1', status: 'en_attente' });
    const vendeurB1 = makeUser({
      uid: 'uid-vb1',
      role: 'vendeur_principal',
      locationId: 'boutique_1',
    });
    const manager = makeUser({ uid: 'uid-mgr', role: 'manager', locationId: 'all' });

    // Écart sans commentaire d'anomalie => rejeté
    assert.throws(
      () =>
        buildTransferReceptionOutcome({
          actor: vendeurB1,
          transfer,
          decision: 'valide',
          receivedQuantitiesByProductId: { prod_001: 7 },
          anomalyComment: '',
        }),
      /commentaire explicatif d’anomalie/i
    );

    // Réception partielle (7 reçues sur 10) avec commentaire d'anomalie
    const outcome = buildTransferReceptionOutcome({
      actor: vendeurB1,
      transfer,
      decision: 'valide',
      receivedQuantitiesByProductId: { prod_001: 7 },
      anomalyComment: 'Carton endommagé, 3 routeurs manquants à la livraison',
    });

    assert.equal(outcome.receivedItemsCount, 7);
    assert.equal(outcome.receivedValue, 7 * 45000);
    assert.equal(outcome.hasDiscrepancy, true);
    assert.equal(outcome.reconciliationStatus, 'en_attente_rapprochement');
    // IMPORTANT : seules 7 unités entrent en boutique et 7 unités sortent de la réservation Dépôt.
    // Les 3 unités manquantes restent bloquées en réservation jusqu'au rapprochement !
    assert.equal(outcome.lineTransitions[0].boutiqueEntryQty, 7);
    assert.equal(outcome.lineTransitions[0].depotReservedReleaseQty, 7);
    assert.equal(outcome.lineTransitions[0].missingQuantity, 3);

    const validatedWithGap = makeTransfer({
      status: 'valide',
      items: outcome.updatedItems,
      receivedItemsCount: outcome.receivedItemsCount,
      receivedValue: outcome.receivedValue,
      hasDiscrepancy: outcome.hasDiscrepancy,
      anomalyComment: outcome.anomalyComment,
      reconciliationStatus: outcome.reconciliationStatus,
    });

    assert.equal(canActorReconcileTransfer(vendeurB1, validatedWithGap), false);
    assert.equal(canActorReconcileTransfer(manager, validatedWithGap), true);

    // Tentative de faire disparaître une unité (2 + 0 !== 3) => bloqué
    assert.throws(
      () =>
        buildTransferReconciliationPlan({
          actor: manager,
          transfer: validatedWithGap,
          byProductId: { prod_001: { returnedToDepotQty: 2, lostOrDamagedQty: 0 } },
          reconciliationNote: 'Rapprochement incomplet',
        }),
      /Aucune quantité ne peut disparaître/i
    );

    // Rapprochement exact : 2 réintégrées au Dépôt + 1 perte confirmée = 3
    const recPlan = buildTransferReconciliationPlan({
      actor: manager,
      transfer: validatedWithGap,
      byProductId: { prod_001: { returnedToDepotQty: 2, lostOrDamagedQty: 1 } },
      reconciliationNote: '2 unités retrouvées au quai Dépôt, 1 unité avariée constatée',
    });

    assert.equal(recPlan.totalReturnedToDepot, 2);
    assert.equal(recPlan.totalLostConfirmed, 1);
    assert.equal(recPlan.lines[0].remainingDiscrepancy, 3);
    // Conservation totale : 7 (boutique) + 2 (retour dépôt) + 1 (perte justifiée) = 10 expédiées
    assert.equal(
      outcome.receivedItemsCount + recPlan.totalReturnedToDepot + recPlan.totalLostConfirmed,
      10
    );
  });

  test('Rejet du transfert : annulation réservation et procédure de rapprochement physique', () => {
    const transfer = makeTransfer({ destinationLocationId: 'boutique_2', status: 'en_attente' });
    const vendeurB2 = makeUser({
      uid: 'uid-vb2',
      role: 'vendeur_principal',
      locationId: 'boutique_2',
    });
    const manager = makeUser({ uid: 'uid-mgr', role: 'manager', locationId: 'all' });

    // Rejet sans motif => bloqué
    assert.throws(
      () =>
        buildTransferReceptionOutcome({
          actor: vendeurB2,
          transfer,
          decision: 'rejete',
          rejectionReason: '',
        }),
      /motif de rejet/i
    );

    // Rejet partiel : 10 expédiées, 8 physiquement retournées au Dépôt (2 manquantes)
    const rejectOutcome = buildTransferReceptionOutcome({
      actor: vendeurB2,
      transfer,
      decision: 'rejete',
      receivedQuantitiesByProductId: { prod_001: 0 },
      returnedQuantitiesByProductId: { prod_001: 8 },
      rejectionReason: 'Colis non conforme à la commande boutique',
      anomalyComment: '8 unités retournées par chauffeur, 2 manquantes à vérifier',
    });

    assert.equal(rejectOutcome.decision, 'rejete');
    assert.equal(rejectOutcome.reconciliationStatus, 'en_attente_rapprochement');
    assert.equal(rejectOutcome.lineTransitions[0].boutiqueEntryQty, 0);
    assert.equal(rejectOutcome.lineTransitions[0].depotReturnedToAvailableQty, 8);
    assert.equal(rejectOutcome.lineTransitions[0].depotReservedReleaseQty, 8);
    assert.equal(rejectOutcome.lineTransitions[0].missingQuantity, 2);

    const rejectedTransfer = makeTransfer({
      destinationLocationId: 'boutique_2',
      status: 'rejete',
      items: rejectOutcome.updatedItems,
      reconciliationStatus: 'en_attente_rapprochement',
      rejectionReason: rejectOutcome.rejectionReason,
    });

    const recPlan = buildTransferReconciliationPlan({
      actor: manager,
      transfer: rejectedTransfer,
      byProductId: { prod_001: { returnedToDepotQty: 2, lostOrDamagedQty: 0 } },
      reconciliationNote: '2 unités restantes récupérées auprès du transporteur et remises en rayon Dépôt',
    });

    assert.equal(recPlan.totalReturnedToDepot, 2);
    assert.equal(recPlan.totalLostConfirmed, 0);
    assert.equal(
      rejectOutcome.lineTransitions[0].depotReturnedToAvailableQty + recPlan.totalReturnedToDepot,
      10
    );
  });

  test('Double validation bloquée & concurrence OCC (une seule écriture boutique)', async () => {
    const vendeurB1 = makeUser({
      uid: 'uid-vb1',
      role: 'vendeur_principal',
      locationId: 'boutique_1',
    });
    const alreadyValidated = makeTransfer({ status: 'valide' });

    assert.throws(
      () =>
        buildTransferReceptionOutcome({
          actor: vendeurB1,
          transfer: alreadyValidated,
          decision: 'valide',
        }),
      /ne peut pas être validé deux fois/i
    );

    // Simulation transactionnelle OCC : deux appels concurrents sur le même transfert
    let dbTransfer = makeTransfer({ status: 'en_attente', destinationLocationId: 'boutique_1' });
    let depotQty = 15;
    let depotReserved = 10;
    let boutiqueQty = 0;

    let version = 0;
    const executeOptimisticReception = async () => {
      const readVersion = version;
      const snapshot = structuredClone(dbTransfer);
      const outcome = buildTransferReceptionOutcome({
        actor: vendeurB1,
        transfer: snapshot,
        decision: 'valide',
        receivedQuantitiesByProductId: { prod_001: 10 },
      });

      await new Promise((resolve) => setTimeout(resolve, 10));

      if (version !== readVersion) {
        // Retry transactionnel comme Firestore runTransaction -> relit le transfert déjà validé
        const refreshed = structuredClone(dbTransfer);
        return buildTransferReceptionOutcome({
          actor: vendeurB1,
          transfer: refreshed,
          decision: 'valide',
          receivedQuantitiesByProductId: { prod_001: 10 },
        });
      }

      version += 1;
      dbTransfer = {
        ...snapshot,
        status: outcome.decision,
        items: outcome.updatedItems,
      };
      depotReserved -= outcome.lineTransitions[0].depotReservedReleaseQty;
      boutiqueQty += outcome.lineTransitions[0].boutiqueEntryQty;
      return outcome;
    };

    const results = await Promise.allSettled([
      executeOptimisticReception(),
      executeOptimisticReception(),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(depotQty, 15);
    assert.equal(depotReserved, 0);
    assert.equal(boutiqueQty, 10);
  });

  test('Vérification des règles Firestore, du blueprint et du reçu A4 PDF', () => {
    const rulesSrc = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
    const serviceSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/services/firestoreService.ts'),
      'utf8'
    );
    const moduleSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/modules/TransfertsModule.tsx'),
      'utf8'
    );
    const blueprint = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'firebase-blueprint.json'), 'utf8')
    );

    assert.match(rulesSrc, /match \/transfers\/\{transferId\}/);
    assert.match(rulesSrc, /isManager\(\)/);
    assert.match(rulesSrc, /isVendeurPrincipal\(\)/);
    assert.match(rulesSrc, /reconciliationStatus == 'en_attente_rapprochement'/);
    assert.match(rulesSrc, /reconciliationStatus == 'rapproche'/);
    assert.match(rulesSrc, /allow delete: if false;/);

    assert.match(serviceSrc, /formatTransferNumber/);
    assert.match(serviceSrc, /clientTransferId/);
    assert.match(serviceSrc, /reconcileTransferDiscrepancy/);

    assert.match(moduleSrc, /Reçu de Transfert de Marchandises/);
    assert.match(moduleSrc, /print-a4-sheet/);
    assert.match(moduleSrc, /Signature du Manager \(Dépôt\)/);
    assert.match(moduleSrc, /Signature du Vendeur Réceptionnaire/);

    assert.ok(blueprint.entities.Transfer.properties.reconciliationStatus);
    assert.ok(blueprint.entities.Transfer.properties.receivedItemsCount);
  });
});
