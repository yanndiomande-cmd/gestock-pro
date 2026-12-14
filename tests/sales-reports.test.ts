import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { Timestamp } from 'firebase/firestore';
import { Product, Sale, UserProfile } from '../src/types';
import {
  buildDailySellerLocationReports,
  canActorCancelSale,
  canActorDeleteSale,
  canActorEditSale,
  canActorRecordSaleAtLocation,
  computeSaleTotals,
  isSaleEditableWithin30Minutes,
  SALE_EDIT_WINDOW_MS,
} from '../src/utils/salesEngine';
import { computeValidatedStockBalance } from '../src/utils/stockGuards';

function makeActor(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    uid: 'uid-vb1',
    matricule: 'VND-00003',
    firstName: 'Awa',
    lastName: 'Koné',
    email: 'awa@gestock.ci',
    phone: '+225 07 00 00 03',
    role: 'vendeur_principal',
    locationId: 'boutique_1',
    isActive: true,
    createdBy: 'uid-admin',
    createdAt: Timestamp.now(),
    updatedAt: Timestamp.now(),
    ...overrides,
  };
}

function makeProduct(overrides: Partial<Product> = {}): Product {
  return {
    id: 'prod_001',
    reference: 'ART-00001',
    name: 'Imprimante Laser Pro',
    characteristics: 'Noir & Blanc · Wi-Fi · Recto-verso auto',
    category: 'Informatique',
    unit: 'unité',
    purchasePrice: 85000,
    sellingPrice: 120000,
    minStockThreshold: 3,
    maxStockThreshold: 25,
    barcode: '629100000001',
    imageUrl: null,
    isActive: true,
    createdBy: 'uid-manager',
    createdAt: Timestamp.now(),
    updatedAt: Timestamp.now(),
    ...overrides,
  };
}

function makeSale(overrides: Partial<Sale> = {}): Sale {
  const createdMs = Date.UTC(2026, 3, 15, 10, 0, 0); // 15/04/2026 10:00 Abidjan
  return {
    id: 'vnt_001',
    saleNumber: 'VNT-2026-0001',
    locationId: 'boutique_1',
    sellerId: 'uid-vb1',
    sellerName: 'Awa Koné',
    sellerMatricule: 'VND-00003',
    items: [
      {
        productId: 'prod_001',
        reference: 'ART-00001',
        name: 'Imprimante Laser Pro',
        characteristics: 'Noir & Blanc · Wi-Fi · Recto-verso auto',
        quantity: 2,
        unitPrice: 120000,
        subtotal: 240000,
      },
    ],
    totalAmount: 240000,
    paymentMethod: 'especes',
    customerName: 'Entreprise Alpha',
    notes: '',
    status: 'validee',
    cancelledAt: null,
    cancelledBy: null,
    cancelledByName: null,
    cancellationReason: null,
    editableUntil: Timestamp.fromMillis(createdMs + SALE_EDIT_WINDOW_MS),
    createdAt: Timestamp.fromMillis(createdMs),
    updatedAt: Timestamp.fromMillis(createdMs),
    lastEditedBy: null,
    ...overrides,
  };
}

describe('GESTOCK PRO — Ventes, Calculs, Verrouillage 30 min & Rapports Journaliers', () => {
  test('Calculs exacts par ligne (Qté × PU), somme totale et caractéristiques conservées', () => {
    const computed = computeSaleTotals([
      {
        productId: 'prod_001',
        reference: 'ART-00001',
        name: 'Imprimante Laser Pro',
        characteristics: '  Wi-Fi · Recto-verso auto  ',
        quantity: 2,
        unitPrice: 120000,
        subtotal: 0, // recalculé de force
      },
      {
        productId: 'prod_002',
        reference: 'ART-00002',
        name: 'Toner Noir XL',
        characteristics: 'Capacité 5 000 pages',
        quantity: 3,
        unitPrice: 18500,
        subtotal: 1, // recalculé de force
      },
    ]);

    assert.equal(computed.items[0].subtotal, 240000);
    assert.equal(computed.items[0].characteristics, 'Wi-Fi · Recto-verso auto');
    assert.equal(computed.items[1].subtotal, 55500);
    assert.equal(computed.totalUnits, 5);
    assert.equal(computed.totalAmount, 295500);

    assert.throws(() => computeSaleTotals([]), /au moins un article/i);
    assert.throws(
      () =>
        computeSaleTotals([
          {
            productId: 'prod_001',
            reference: 'ART-00001',
            name: 'Imprimante Laser Pro',
            quantity: 0,
            unitPrice: 120000,
            subtotal: 0,
          },
        ]),
      /quantité/i
    );
    assert.throws(
      () =>
        computeSaleTotals([
          {
            productId: 'prod_001',
            reference: 'ART-00001',
            name: 'Imprimante Laser Pro',
            quantity: 1,
            unitPrice: -500,
            subtotal: 0,
          },
        ]),
      /prix unitaire/i
    );
  });

  test('Mises à jour de stock à la vente, modification (< 30 min) et restitution sur annulation', () => {
    const initialStock = 15;
    // 1. Vente initiale de 4 unités
    const afterSale = computeValidatedStockBalance({
      currentQuantity: initialStock,
      delta: -4,
      actorRole: 'vendeur_principal',
      operation: 'vente',
    });
    assert.equal(afterSale, 11);

    // 2. Modification < 30 min : quantité passée de 4 à 6 (delta supplémentaire -2)
    const afterIncrease = computeValidatedStockBalance({
      currentQuantity: afterSale,
      delta: -(6 - 4),
      actorRole: 'vendeur_principal',
      operation: 'vente',
    });
    assert.equal(afterIncrease, 9);

    // 3. Modification < 30 min : quantité ramenée de 6 à 3 (restitution +3)
    const afterDecrease = computeValidatedStockBalance({
      currentQuantity: afterIncrease,
      delta: -(3 - 6),
      actorRole: 'vendeur_principal',
      operation: 'vente',
    });
    assert.equal(afterDecrease, 12);

    // 4. Impossible de vendre plus que le disponible
    assert.throws(
      () =>
        computeValidatedStockBalance({
          currentQuantity: afterDecrease,
          delta: -13,
          actorRole: 'vendeur_principal',
          operation: 'vente',
        }),
      /négatif/i
    );

    // 5. Annulation / restitution des 3 unités vendues
    const afterCancel = computeValidatedStockBalance({
      currentQuantity: afterDecrease,
      delta: +3,
      actorRole: 'manager',
      operation: 'ajustement',
    });
    assert.equal(afterCancel, initialStock);
  });

  test('Sécurité RBAC : isolation stricte des ventes par boutique et dépôt', () => {
    const vb1 = makeActor({ uid: 'uid-vb1', role: 'vendeur_principal', locationId: 'boutique_1' });
    const vb2 = makeActor({ uid: 'uid-vb2', role: 'vendeur_principal', locationId: 'boutique_2' });
    const vDepot = makeActor({ uid: 'uid-vd', role: 'vendeur_depot', locationId: 'depot_principal' });
    const inactiveSeller = makeActor({ isActive: false });
    const manager = makeActor({ uid: 'uid-mgr', role: 'manager', locationId: 'all' });
    const superAdmin = makeActor({ uid: 'uid-sa', role: 'super_admin', locationId: 'all' });

    // Un vendeur ne peut jamais enregistrer une vente dans une autre boutique
    assert.equal(canActorRecordSaleAtLocation(vb1, 'boutique_1'), true);
    assert.equal(canActorRecordSaleAtLocation(vb1, 'boutique_2'), false);
    assert.equal(canActorRecordSaleAtLocation(vb1, 'depot_principal'), false);

    assert.equal(canActorRecordSaleAtLocation(vb2, 'boutique_2'), true);
    assert.equal(canActorRecordSaleAtLocation(vb2, 'boutique_1'), false);

    assert.equal(canActorRecordSaleAtLocation(vDepot, 'depot_principal'), true);
    assert.equal(canActorRecordSaleAtLocation(vDepot, 'boutique_1'), false);
    assert.equal(canActorRecordSaleAtLocation(vDepot, 'boutique_2'), false);

    assert.equal(canActorRecordSaleAtLocation(inactiveSeller, 'boutique_1'), false);
    assert.equal(canActorRecordSaleAtLocation(manager, 'boutique_2'), true);
    assert.equal(canActorRecordSaleAtLocation(superAdmin, 'depot_principal'), true);

    // Isolation en modification (< 30 min)
    const createdMs = Date.UTC(2026, 3, 15, 10, 0, 0);
    const b1Sale = makeSale({ locationId: 'boutique_1', sellerId: 'uid-vb1' });
    const depotSale = makeSale({ locationId: 'depot_principal', sellerId: 'uid-vd' });

    assert.equal(canActorEditSale(vb1, b1Sale, createdMs + 5 * 60 * 1000), true);
    assert.equal(canActorEditSale(vb2, b1Sale, createdMs + 5 * 60 * 1000), false);
    assert.equal(canActorEditSale(vDepot, depotSale, createdMs + 5 * 60 * 1000), true);
    assert.equal(
      canActorEditSale(
        makeActor({ uid: 'uid-vd-other', role: 'vendeur_depot', locationId: 'depot_principal' }),
        depotSale,
        createdMs + 5 * 60 * 1000
      ),
      false
    );
  });

  test('Verrouillage strict après 30 minutes et autorisations annulation / suppression', () => {
    const createdMs = Date.UTC(2026, 3, 15, 10, 0, 0);
    const sale = makeSale({ createdAt: Timestamp.fromMillis(createdMs) });

    // 29m59s -> encore modifiable (1 seconde restante)
    const beforeLimit = isSaleEditableWithin30Minutes(sale, createdMs + 30 * 60 * 1000 - 1000);
    assert.equal(beforeLimit.editable, true);
    assert.equal(beforeLimit.remainingSeconds, 1);

    // Exactement 30m00s -> verrouillé
    const atLimit = isSaleEditableWithin30Minutes(sale, createdMs + 30 * 60 * 1000);
    assert.equal(atLimit.editable, false);
    assert.equal(atLimit.remainingSeconds, 0);

    // 31m -> verrouillé même pour Super Admin
    const superAdmin = makeActor({ uid: 'uid-sa', role: 'super_admin', locationId: 'all' });
    assert.equal(canActorEditSale(superAdmin, sale, createdMs + 31 * 60 * 1000), false);

    // Vente annulée -> immédiatement verrouillée même à t + 1 min
    const cancelledSale = makeSale({ status: 'annulee', createdAt: Timestamp.fromMillis(createdMs) });
    assert.equal(isSaleEditableWithin30Minutes(cancelledSale, createdMs + 60 * 1000).editable, false);

    // Droits d'annulation vs suppression définitive
    const vb1 = makeActor({ role: 'vendeur_principal' });
    const vDepot = makeActor({ role: 'vendeur_depot' });
    const manager = makeActor({ role: 'manager', locationId: 'all' });

    assert.equal(canActorCancelSale(vb1), false);
    assert.equal(canActorCancelSale(vDepot), false);
    assert.equal(canActorCancelSale(manager), true);
    assert.equal(canActorCancelSale(superAdmin), true);

    assert.equal(canActorDeleteSale(vb1), false);
    assert.equal(canActorDeleteSale(vDepot), false);
    assert.equal(canActorDeleteSale(manager), false);
    assert.equal(canActorDeleteSale(superAdmin), true);
  });

  test('Rapports journaliers automatiques par date, vendeur et emplacement (excluant ventes annulées)', () => {
    const prod1 = makeProduct({ id: 'prod_001', reference: 'ART-00001', purchasePrice: 85000, sellingPrice: 120000 });
    const prod2 = makeProduct({
      id: 'prod_002',
      reference: 'ART-00002',
      name: 'Toner Noir XL',
      characteristics: '5000 pages haute capacité',
      purchasePrice: 12000,
      sellingPrice: 18500,
    });

    const day1 = Date.UTC(2026, 3, 15, 9, 30, 0);
    const day1Later = Date.UTC(2026, 3, 15, 16, 15, 0);

    const sales: Sale[] = [
      makeSale({
        id: 'vnt_1',
        saleNumber: 'VNT-2026-0001',
        locationId: 'boutique_1',
        sellerId: 'uid-vb1',
        sellerName: 'Awa Koné',
        sellerMatricule: 'VND-00003',
        createdAt: Timestamp.fromMillis(day1),
        items: [
          {
            productId: 'prod_001',
            reference: 'ART-00001',
            name: 'Imprimante Laser Pro',
            characteristics: 'Noir & Blanc · Wi-Fi · Recto-verso auto',
            quantity: 1,
            unitPrice: 120000,
            subtotal: 120000,
          },
        ],
        totalAmount: 120000,
      }),
      makeSale({
        id: 'vnt_2',
        saleNumber: 'VNT-2026-0002',
        locationId: 'boutique_1',
        sellerId: 'uid-vb1',
        sellerName: 'Awa Koné',
        sellerMatricule: 'VND-00003',
        createdAt: Timestamp.fromMillis(day1Later),
        items: [
          {
            productId: 'prod_001',
            reference: 'ART-00001',
            name: 'Imprimante Laser Pro',
            quantity: 2,
            unitPrice: 120000,
            subtotal: 240000,
          },
          {
            productId: 'prod_002',
            reference: 'ART-00002',
            name: 'Toner Noir XL',
            characteristics: '5000 pages haute capacité',
            quantity: 3,
            unitPrice: 18500,
            subtotal: 55500,
          },
        ],
        totalAmount: 295500,
      }),
      // Vente annulée du même vendeur : doit être exclue du chiffre d'affaires journalier
      makeSale({
        id: 'vnt_3_cancelled',
        saleNumber: 'VNT-2026-0003',
        locationId: 'boutique_1',
        sellerId: 'uid-vb1',
        sellerName: 'Awa Koné',
        sellerMatricule: 'VND-00003',
        createdAt: Timestamp.fromMillis(day1Later),
        status: 'annulee',
        cancellationReason: 'Erreur client',
        totalAmount: 500000,
      }),
      // Autre boutique, même jour
      makeSale({
        id: 'vnt_4',
        saleNumber: 'VNT-2026-0004',
        locationId: 'boutique_2',
        sellerId: 'uid-vb2',
        sellerName: 'Moussa Diallo',
        sellerMatricule: 'VND-00004',
        createdAt: Timestamp.fromMillis(day1),
        items: [
          {
            productId: 'prod_002',
            reference: 'ART-00002',
            name: 'Toner Noir XL',
            quantity: 4,
            unitPrice: 18500,
            subtotal: 74000,
          },
        ],
        totalAmount: 74000,
      }),
    ];

    const reports = buildDailySellerLocationReports(sales, [prod1, prod2]);
    assert.equal(reports.length, 2);

    const b1Report = reports.find((r) => r.locationId === 'boutique_1')!;
    assert.equal(b1Report.dateLabel, '15/04/2026');
    assert.equal(b1Report.sellerName, 'Awa Koné');
    assert.equal(b1Report.salesCount, 2);
    assert.equal(b1Report.totalUnitsSold, 6);
    assert.equal(b1Report.revenue, 415500);
    assert.equal(b1Report.estimatedMargin, 415500 - (3 * 85000 + 3 * 12000));
    assert.deepEqual(b1Report.saleNumbers, ['VNT-2026-0001', 'VNT-2026-0002']);

    const impLine = b1Report.items.find((i) => i.reference === 'ART-00001')!;
    assert.equal(impLine.quantitySold, 3);
    assert.equal(impLine.unitPrice, 120000);
    assert.equal(impLine.lineTotal, 360000);
    assert.equal(impLine.characteristics, 'Noir & Blanc · Wi-Fi · Recto-verso auto');

    const b2Report = reports.find((r) => r.locationId === 'boutique_2')!;
    assert.equal(b2Report.sellerName, 'Moussa Diallo');
    assert.equal(b2Report.salesCount, 1);
    assert.equal(b2Report.revenue, 74000);
    // Fallback catalogue pour caractéristiques absentes sur SaleItem
    assert.equal(b2Report.items[0].characteristics, '5000 pages haute capacité');
  });

  test('Cohérence firestore.rules et firebase-blueprint.json pour ventes, verrouillage 30 min et suppression contrôlée', () => {
    const rules = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf-8');
    const blueprint = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'firebase-blueprint.json'), 'utf-8')
    ) as { entities: Record<string, { properties: Record<string, unknown> }> };

    // Verrouillage serveur à 30 minutes
    assert.match(rules, /match \/sales\/\{saleId\}[\s\S]*?request\.time <= existing\(\)\.createdAt \+ duration\.value\(30, 'm'\)/);
    // Création limitée à l'emplacement autorisé
    assert.match(rules, /match \/sales\/\{saleId\}[\s\S]*?canAccessLocation\(incoming\(\)\.locationId\)/);
    // Annulation tracée avec motif >= 5 caractères
    assert.match(rules, /incoming\(\)\.status == 'annulee'[\s\S]*?incoming\(\)\.cancellationReason\.size\(\) >= 5/);
    // Suppression définitive exclusivement réservée au Super Administrateur
    assert.match(rules, /match \/sales\/\{saleId\}[\s\S]*?allow delete: if isValidId\(saleId\) && isSuperAdmin\(\);/);

    // Blueprint synchronisé
    assert.ok(blueprint.entities.Sale.properties.status);
    assert.ok(blueprint.entities.Sale.properties.cancellationReason);
    assert.ok(blueprint.entities.Sale.properties.cancelledAt);
  });

  test('Rapports journaliers officiels : établissement, règle des 30 minutes, suppression logique et règles serveur', async () => {
    const {
      buildDailyReportSnapshot,
      canActorDeleteDailyReport,
      canActorEditDailyReport,
      canActorEstablishDailyReport,
      isDailyReportEditableWithin30Minutes,
    } = await import('../src/utils/salesEngine');

    const prod1 = makeProduct({ id: 'prod_001', reference: 'ART-00001', sellingPrice: 120000 });
    const prod2 = makeProduct({
      id: 'prod_002',
      reference: 'ART-00002',
      name: 'Toner Noir XL',
      characteristics: '5000 pages haute capacité',
      sellingPrice: 18500,
    });

    const dayMs = Date.UTC(2026, 3, 15, 10, 0, 0);
    const sales: Sale[] = [
      makeSale({
        id: 'vnt_a',
        saleNumber: 'VNT-2026-0010',
        locationId: 'boutique_1',
        createdAt: Timestamp.fromMillis(dayMs),
        items: [
          {
            productId: 'prod_001',
            reference: 'ART-00001',
            name: 'Imprimante Laser Pro',
            characteristics: 'Noir & Blanc · Wi-Fi',
            quantity: 2,
            unitPrice: 120000,
            subtotal: 240000,
          },
        ],
        totalAmount: 240000,
      }),
      makeSale({
        id: 'vnt_b',
        saleNumber: 'VNT-2026-0011',
        locationId: 'boutique_1',
        createdAt: Timestamp.fromMillis(dayMs + 3600 * 1000),
        items: [
          {
            productId: 'prod_002',
            reference: 'ART-00002',
            name: 'Toner Noir XL',
            quantity: 4,
            unitPrice: 18500,
            subtotal: 74000,
          },
        ],
        totalAmount: 74000,
      }),
      makeSale({
        id: 'vnt_c_cancelled',
        saleNumber: 'VNT-2026-0012',
        locationId: 'boutique_1',
        status: 'annulee',
        createdAt: Timestamp.fromMillis(dayMs + 7200 * 1000),
        totalAmount: 999999,
      }),
    ];

    const snapshot = buildDailyReportSnapshot({
      sales,
      products: [prod1, prod2],
      dateKey: '2026-04-15',
      locationId: 'boutique_1',
    });

    assert.equal(snapshot.reportDateLabel, '15/04/2026');
    assert.equal(snapshot.salesCount, 2);
    assert.equal(snapshot.totalQuantity, 6);
    assert.equal(snapshot.totalAmount, 314000);
    assert.equal(snapshot.salesDetails.length, 2);
    assert.equal(snapshot.items.length, 2);
    assert.equal(snapshot.items[1].characteristics, '5000 pages haute capacité');

    const vb1 = makeActor({ uid: 'uid-vb1', role: 'vendeur_principal', locationId: 'boutique_1' });
    const vb2 = makeActor({ uid: 'uid-vb2', role: 'vendeur_principal', locationId: 'boutique_2' });
    const vDepot = makeActor({ uid: 'uid-vd', role: 'vendeur_depot', locationId: 'depot_principal' });
    const manager = makeActor({ uid: 'uid-mgr', role: 'manager', locationId: 'all' });
    const superAdmin = makeActor({ uid: 'uid-sa', role: 'super_admin', locationId: 'all' });

    assert.equal(canActorEstablishDailyReport(vb1, 'boutique_1'), true);
    assert.equal(canActorEstablishDailyReport(vb1, 'boutique_2'), false);
    assert.equal(canActorEstablishDailyReport(vDepot, 'depot_principal'), true);

    const createdMs = Date.UTC(2026, 3, 15, 18, 0, 0);
    const report = {
      locationId: 'boutique_1' as const,
      sellerId: 'uid-vb1',
      createdAt: Timestamp.fromMillis(createdMs),
      status: 'valide' as const,
    };

    // 29m59s -> modifiable
    assert.equal(
      isDailyReportEditableWithin30Minutes(report, createdMs + 30 * 60 * 1000 - 1000).editable,
      true
    );
    assert.equal(canActorEditDailyReport(vb1, report, createdMs + 15 * 60 * 1000), true);
    assert.equal(canActorEditDailyReport(vb2, report, createdMs + 15 * 60 * 1000), false);

    // >= 30m00s -> verrouillé même pour Super Admin
    assert.equal(
      isDailyReportEditableWithin30Minutes(report, createdMs + 30 * 60 * 1000).editable,
      false
    );
    assert.equal(canActorEditDailyReport(superAdmin, report, createdMs + 31 * 60 * 1000), false);

    // Rapport supprimé logiquement -> verrouillé immédiatement
    assert.equal(
      isDailyReportEditableWithin30Minutes(
        { ...report, status: 'supprime' },
        createdMs + 60 * 1000
      ).editable,
      false
    );

    // Suppression logique exclusivement Manager & Super Admin
    assert.equal(canActorDeleteDailyReport(vb1), false);
    assert.equal(canActorDeleteDailyReport(vDepot), false);
    assert.equal(canActorDeleteDailyReport(manager), true);
    assert.equal(canActorDeleteDailyReport(superAdmin), true);

    // Vérification serveur dans firestore.rules et firebase-blueprint.json
    const rules = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf-8');
    const blueprint = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'firebase-blueprint.json'), 'utf-8')
    ) as { entities: Record<string, { properties: Record<string, unknown> }> };

    assert.match(
      rules,
      /match \/daily_reports\/\{reportId\}[\s\S]*?request\.time <= existing\(\)\.createdAt \+ duration\.value\(30, 'm'\)/
    );
    assert.match(
      rules,
      /match \/daily_reports\/\{reportId\}[\s\S]*?\(isSuperAdmin\(\) \|\| isManager\(\)\)[\s\S]*?incoming\(\)\.status == 'supprime'[\s\S]*?incoming\(\)\.deletionReason\.size\(\) >= 5/
    );
    assert.match(rules, /match \/daily_reports\/\{reportId\}[\s\S]*?allow delete: if false;/);
    assert.ok(blueprint.entities.DailyReport.properties.status);
    assert.ok(blueprint.entities.DailyReport.properties.salesDetails);
    assert.ok(blueprint.entities.DailyReport.properties.deletionReason);
  });

  test('Simulation concurrence & double-décrémentation : OCC Firestore, ventes simultanées et idempotence clientSaleId', async () => {
    // Modèle fidèle d'une transaction optimiste Firestore (runTransaction) :
    // - lit le stock courant + sa version + existence de clientSaleId
    // - vérifie la non-négativité via computeValidatedStockBalance
    // - si une transaction concurrente a déjà modifié la version avant commit, réessaie sur le nouvel état.
    interface SimulatedDb {
      stockQty: number;
      stockVersion: number;
      salesById: Map<string, { qty: number }>;
    }

    async function runSimulatedSaleTx(
      db: SimulatedDb,
      saleId: string,
      qty: number,
      onReadBarrier?: () => Promise<void>
    ): Promise<'committed' | 'duplicate'> {
      for (let attempt = 0; attempt < 5; attempt++) {
        const snapVersion = db.stockVersion;
        const snapQty = db.stockQty;
        const alreadyExists = db.salesById.has(saleId);

        if (onReadBarrier && attempt === 0) {
          await onReadBarrier();
        }

        if (alreadyExists) {
          return 'duplicate';
        }

        const nextQty = computeValidatedStockBalance({
          currentQuantity: snapQty,
          delta: -qty,
          actorRole: 'vendeur_principal',
          operation: 'vente',
        });

        // Vérification atomique OCC (comme Firestore au commit)
        if (db.stockVersion !== snapVersion) {
          continue; // Conflit détecté -> retry automatique sur le nouvel état
        }

        db.stockQty = nextQty;
        db.stockVersion += 1;
        db.salesById.set(saleId, { qty });
        return 'committed';
      }
      throw new Error('Contention transactionnelle excessive');
    }

    // Cas 1 : Deux vendeurs lancent simultanément une vente de 6 unités sur un stock initial de 10
    const dbConflict: SimulatedDb = { stockQty: 10, stockVersion: 1, salesById: new Map() };
    let releaseBarrier!: () => void;
    let readsAtBarrier = 0;
    const barrierPromise = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });
    const waitBothReads = async () => {
      readsAtBarrier += 1;
      if (readsAtBarrier === 2) {
        releaseBarrier();
      } else {
        await barrierPromise;
      }
    };

    const [resA, resB] = await Promise.allSettled([
      runSimulatedSaleTx(dbConflict, 'vnt_sim_1', 6, waitBothReads),
      runSimulatedSaleTx(dbConflict, 'vnt_sim_2', 6, waitBothReads),
    ]);

    const fulfilledCount = [resA, resB].filter((r) => r.status === 'fulfilled').length;
    const rejectedCount = [resA, resB].filter((r) => r.status === 'rejected').length;
    assert.equal(fulfilledCount, 1);
    assert.equal(rejectedCount, 1);
    // Stock final strictement à 4, jamais négatif (-2 évité)
    assert.equal(dbConflict.stockQty, 4);
    assert.equal(dbConflict.salesById.size, 1);

    // Cas 2 : Deux ventes concurrentes compatibles (4 et 3 sur stock = 10) -> aucune perte de décrémentation
    const dbValid: SimulatedDb = { stockQty: 10, stockVersion: 1, salesById: new Map() };
    readsAtBarrier = 0;
    let releaseValid!: () => void;
    const validBarrier = new Promise<void>((resolve) => {
      releaseValid = resolve;
    });
    const waitBothValid = async () => {
      readsAtBarrier += 1;
      if (readsAtBarrier === 2) releaseValid();
      else await validBarrier;
    };

    await Promise.all([
      runSimulatedSaleTx(dbValid, 'vnt_ok_1', 4, waitBothValid),
      runSimulatedSaleTx(dbValid, 'vnt_ok_2', 3, waitBothValid),
    ]);
    assert.equal(dbValid.stockQty, 3);
    assert.equal(dbValid.salesById.size, 2);

    // Cas 3 : Soumission dupliquée (double-clic ou retry réseau avec le même clientSaleId)
    const first = await runSimulatedSaleTx(dbValid, 'vnt_idempotent', 2);
    const second = await runSimulatedSaleTx(dbValid, 'vnt_idempotent', 2);
    assert.equal(first, 'committed');
    assert.equal(second, 'duplicate');
    assert.equal(dbValid.stockQty, 1); // Décrémenté une seule fois (3 - 2 = 1)

    // Cas 4 : Atomicité multi-lignes sous concurrence (si l'article B échoue au retry, l'article A n'est pas débité)
    const multiStocks = new Map<string, { qty: number; ver: number }>([
      ['art_A', { qty: 10, ver: 1 }],
      ['art_B', { qty: 5, ver: 1 }],
    ]);
    const multiSales = new Map<string, Array<{ id: string; qty: number }>>();

    async function runMultiLineSale(
      saleId: string,
      lines: Array<{ id: string; qty: number }>,
      barrier?: () => Promise<void>
    ): Promise<void> {
      for (let attempt = 0; attempt < 5; attempt++) {
        const snapshots = lines.map((l) => {
          const entry = multiStocks.get(l.id)!;
          return { id: l.id, qty: entry.qty, ver: entry.ver, want: l.qty };
        });

        if (barrier && attempt === 0) await barrier();

        const nextBalances = snapshots.map((s) => ({
          id: s.id,
          ver: s.ver,
          next: computeValidatedStockBalance({
            currentQuantity: s.qty,
            delta: -s.want,
            actorRole: 'vendeur_principal',
            operation: 'vente',
          }),
        }));

        const conflict = nextBalances.some((nb) => multiStocks.get(nb.id)!.ver !== nb.ver);
        if (conflict) continue;

        for (const nb of nextBalances) {
          multiStocks.set(nb.id, { qty: nb.next, ver: nb.ver + 1 });
        }
        multiSales.set(saleId, lines);
        return;
      }
      throw new Error('Contention');
    }

    let multiReads = 0;
    let releaseMulti!: () => void;
    const multiBarrier = new Promise<void>((resolve) => {
      releaseMulti = resolve;
    });
    const waitMulti = async () => {
      multiReads += 1;
      if (multiReads === 2) releaseMulti();
      else await multiBarrier;
    };

    const multiOutcomes = await Promise.allSettled([
      runMultiLineSale(
        'vnt_m1',
        [
          { id: 'art_A', qty: 3 },
          { id: 'art_B', qty: 4 },
        ],
        waitMulti
      ),
      runMultiLineSale(
        'vnt_m2',
        [
          { id: 'art_A', qty: 2 },
          { id: 'art_B', qty: 3 },
        ],
        waitMulti
      ),
    ]);

    assert.equal(multiOutcomes.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(multiOutcomes.filter((r) => r.status === 'rejected').length, 1);
    // Seule 1 vente passe ; la vente concurrente annulée ne doit pas avoir débité art_A partiellement !
    assert.equal(multiSales.size, 1);
    const totalA = multiStocks.get('art_A')!.qty;
    const totalB = multiStocks.get('art_B')!.qty;
    assert.ok((totalA === 7 && totalB === 1) || (totalA === 8 && totalB === 2));
  });
});
