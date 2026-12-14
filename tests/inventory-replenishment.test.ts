import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { Timestamp } from 'firebase/firestore';
import {
  BoutiqueTarget,
  DailyReport,
  InventoryRecord,
  Product,
  Sale,
  StockLevel,
  Transfer,
  UserProfile,
} from '../src/types';
import {
  buildBoutiqueReplenishmentAnalysis,
  buildInventoryAdjustmentPlan,
  canActorManageInventories,
  canActorViewSiteInventory,
  computeReplenishmentQuantity,
  formatInventoryNumber,
  validateAndNormalizeInventoryItems,
} from '../src/utils/inventoryEngine';

function tsFromMs(ms: number): Timestamp {
  return Timestamp.fromMillis(ms);
}

function makeUser(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    uid: 'uid-mgr',
    matricule: 'VND-00002',
    firstName: 'Kouassi',
    lastName: 'Jean',
    email: 'jean@gestock.ci',
    phone: '+225 07 00 00 02',
    role: 'manager',
    locationId: 'all',
    isActive: true,
    createdBy: 'uid-admin',
    createdAt: tsFromMs(1_700_000_000_000),
    updatedAt: tsFromMs(1_700_000_000_000),
    ...overrides,
  };
}

function makeProduct(overrides: Partial<Product> = {}): Product {
  return {
    id: 'prod_pc_01',
    reference: 'ART-00001',
    name: 'Ordinateur Portable Pro 15',
    characteristics: 'Core i7 · 16 Go RAM · SSD 512 Go',
    category: 'Informatique',
    unit: 'unité',
    purchasePrice: 350000,
    sellingPrice: 450000,
    minStockThreshold: 3,
    maxStockThreshold: 30,
    barcode: null,
    imageUrl: null,
    isActive: true,
    createdBy: 'uid-admin',
    createdAt: tsFromMs(1_700_000_000_000),
    updatedAt: tsFromMs(1_700_000_000_000),
    ...overrides,
  };
}

describe('GESTOCK PRO — Module Inventaire & Réapprovisionnement', () => {
  test('Numérotation automatique séquentielle INV-2026-00001', () => {
    assert.equal(formatInventoryNumber(1, 2026), 'INV-2026-00001');
    assert.equal(formatInventoryNumber(58, 2026), 'INV-2026-00058');
    assert.equal(formatInventoryNumber(0, 2026), 'INV-2026-00001');
  });

  test('Formule officielle de réapprovisionnement (exemple du cahier des charges + borne zéro)', () => {
    // Exemple exact : cible 10, stock actuel 6, en transit 2 => 2
    assert.equal(
      computeReplenishmentQuantity({
        targetQuantity: 10,
        availableStock: 6,
        inTransitQuantity: 2,
      }),
      2
    );

    // Résultat négatif => proposer 0
    assert.equal(
      computeReplenishmentQuantity({
        targetQuantity: 5,
        availableStock: 6,
        inTransitQuantity: 2,
      }),
      0
    );

    // Sans cible configurée (0) => 0
    assert.equal(
      computeReplenishmentQuantity({
        targetQuantity: 0,
        availableStock: 3,
        inTransitQuantity: 0,
      }),
      0
    );
  });

  test('Analyse de réapprovisionnement boutique depuis ventes, rapports journaliers, en-transit et dernier inventaire', () => {
    const t0 = Date.UTC(2026, 2, 1, 9, 0, 0);
    const tInv = Date.UTC(2026, 2, 10, 9, 0, 0);
    const tSaleAfter = Date.UTC(2026, 2, 12, 14, 0, 0);
    const tSaleBefore = Date.UTC(2026, 2, 5, 14, 0, 0);

    const pc = makeProduct({ id: 'prod_pc', reference: 'ART-00001', name: 'Ordinateur Pro' });
    const printer = makeProduct({
      id: 'prod_prt',
      reference: 'ART-00002',
      name: 'Imprimante Laser',
    });

    const stocks: StockLevel[] = [
      {
        id: 'boutique_1_prod_pc',
        locationId: 'boutique_1',
        productId: 'prod_pc',
        productReference: 'ART-00001',
        productName: 'Ordinateur Pro',
        quantity: 6,
        reservedQuantity: 0,
        updatedAt: tsFromMs(tSaleAfter),
      },
      {
        id: 'depot_principal_prod_pc',
        locationId: 'depot_principal',
        productId: 'prod_pc',
        productReference: 'ART-00001',
        productName: 'Ordinateur Pro',
        quantity: 12,
        reservedQuantity: 2,
        updatedAt: tsFromMs(tSaleAfter),
      },
      {
        id: 'boutique_1_prod_prt',
        locationId: 'boutique_1',
        productId: 'prod_prt',
        productReference: 'ART-00002',
        productName: 'Imprimante Laser',
        quantity: 1,
        reservedQuantity: 0,
        updatedAt: tsFromMs(tSaleAfter),
      },
      {
        id: 'depot_principal_prod_prt',
        locationId: 'depot_principal',
        productId: 'prod_prt',
        productReference: 'ART-00002',
        productName: 'Imprimante Laser',
        quantity: 2,
        reservedQuantity: 0,
        updatedAt: tsFromMs(tSaleAfter),
      },
    ];

    const targets: BoutiqueTarget[] = [
      {
        id: 'boutique_1_prod_pc',
        locationId: 'boutique_1',
        productId: 'prod_pc',
        productReference: 'ART-00001',
        productName: 'Ordinateur Pro',
        targetQuantity: 10,
        updatedBy: 'uid-mgr',
        updatedByName: 'Kouassi Jean',
        updatedAt: tsFromMs(t0),
      },
      {
        id: 'boutique_1_prod_prt',
        locationId: 'boutique_1',
        productId: 'prod_prt',
        productReference: 'ART-00002',
        productName: 'Imprimante Laser',
        targetQuantity: 6,
        updatedBy: 'uid-mgr',
        updatedByName: 'Kouassi Jean',
        updatedAt: tsFromMs(t0),
      },
    ];

    const inventories: InventoryRecord[] = [
      {
        id: 'inv_1',
        inventoryNumber: 'INV-2026-00001',
        locationId: 'boutique_1',
        status: 'cloture',
        items: [
          {
            productId: 'prod_pc',
            reference: 'ART-00001',
            name: 'Ordinateur Pro',
            theoreticalQty: 9,
            countedQty: 8,
            variance: -1,
            justification: 'Casse constatée',
          },
        ],
        totalItemsChecked: 1,
        discrepanciesCount: 1,
        notes: 'Inventaire mars',
        adjustmentsApplied: true,
        performedBy: 'uid-mgr',
        performedByName: 'Kouassi Jean',
        createdAt: tsFromMs(tInv),
        updatedAt: tsFromMs(tInv),
      },
    ];

    const transfers: Transfer[] = [
      {
        id: 'trf_pending',
        transferNumber: 'TRF-2026-00005',
        sourceLocationId: 'depot_principal',
        destinationLocationId: 'boutique_1',
        status: 'en_attente',
        items: [
          {
            productId: 'prod_pc',
            reference: 'ART-00001',
            name: 'Ordinateur Pro',
            quantity: 2,
            unitPrice: 450000,
          },
        ],
        totalItemsCount: 2,
        totalValue: 900000,
        notes: '',
        rejectionReason: null,
        createdBy: 'uid-mgr',
        createdByName: 'Kouassi Jean',
        createdAt: tsFromMs(tSaleAfter),
        validatedBy: null,
        validatedByName: null,
        validatedAt: null,
        updatedAt: tsFromMs(tSaleAfter),
      },
    ];

    const sales: Sale[] = [
      {
        id: 'sale_before',
        saleNumber: 'VNT-2026-00001',
        locationId: 'boutique_1',
        sellerId: 'uid-v1',
        sellerName: 'Koné',
        sellerMatricule: 'VND-00003',
        items: [
          {
            productId: 'prod_pc',
            reference: 'ART-00001',
            name: 'Ordinateur Pro',
            quantity: 5,
            unitPrice: 450000,
            subtotal: 2250000,
          },
        ],
        totalAmount: 2250000,
        paymentMethod: 'especes',
        customerName: '',
        notes: '',
        status: 'validee',
        editableUntil: tsFromMs(tSaleBefore),
        createdAt: tsFromMs(tSaleBefore),
        updatedAt: tsFromMs(tSaleBefore),
        lastEditedBy: null,
      },
      {
        id: 'sale_after',
        saleNumber: 'VNT-2026-00002',
        locationId: 'boutique_1',
        sellerId: 'uid-v1',
        sellerName: 'Koné',
        sellerMatricule: 'VND-00003',
        items: [
          {
            productId: 'prod_pc',
            reference: 'ART-00001',
            name: 'Ordinateur Pro',
            quantity: 2,
            unitPrice: 450000,
            subtotal: 900000,
          },
        ],
        totalAmount: 900000,
        paymentMethod: 'especes',
        customerName: '',
        notes: '',
        status: 'validee',
        editableUntil: tsFromMs(tSaleAfter),
        createdAt: tsFromMs(tSaleAfter),
        updatedAt: tsFromMs(tSaleAfter),
        lastEditedBy: null,
      },
      {
        id: 'sale_cancelled',
        saleNumber: 'VNT-2026-00003',
        locationId: 'boutique_1',
        sellerId: 'uid-v1',
        sellerName: 'Koné',
        sellerMatricule: 'VND-00003',
        items: [
          {
            productId: 'prod_pc',
            reference: 'ART-00001',
            name: 'Ordinateur Pro',
            quantity: 3,
            unitPrice: 450000,
            subtotal: 1350000,
          },
        ],
        totalAmount: 1350000,
        paymentMethod: 'especes',
        customerName: '',
        notes: '',
        status: 'annulee',
        editableUntil: tsFromMs(tSaleAfter),
        createdAt: tsFromMs(tSaleAfter),
        updatedAt: tsFromMs(tSaleAfter),
        lastEditedBy: null,
      },
    ];

    const dailyReports: DailyReport[] = [
      {
        id: 'rpt_after',
        reportNumber: 'RPT-2026-00001',
        reportDateKey: '2026-03-12',
        reportDateLabel: '12/03/2026',
        locationId: 'boutique_1',
        locationName: 'Boutique 1',
        sellerId: 'uid-v1',
        sellerName: 'Koné',
        sellerMatricule: 'VND-00003',
        salesIds: ['sale_after'],
        salesDetails: [],
        items: [
          {
            productId: 'prod_pc',
            reference: 'ART-00001',
            name: 'Ordinateur Pro',
            characteristics: '',
            quantitySold: 2,
            unitPrice: 450000,
            subtotal: 900000,
          },
        ],
        salesCount: 1,
        totalQuantity: 2,
        totalAmount: 900000,
        notes: '',
        status: 'valide',
        deletedAt: null,
        deletedBy: null,
        deletedByName: null,
        deletionReason: null,
        editableUntil: tsFromMs(tSaleAfter),
        createdAt: tsFromMs(tSaleAfter),
        updatedAt: tsFromMs(tSaleAfter),
        lastEditedBy: null,
      },
      {
        id: 'rpt_deleted',
        reportNumber: 'RPT-2026-00002',
        reportDateKey: '2026-03-12',
        reportDateLabel: '12/03/2026',
        locationId: 'boutique_1',
        locationName: 'Boutique 1',
        sellerId: 'uid-v1',
        sellerName: 'Koné',
        sellerMatricule: 'VND-00003',
        salesIds: [],
        salesDetails: [],
        items: [
          {
            productId: 'prod_pc',
            reference: 'ART-00001',
            name: 'Ordinateur Pro',
            characteristics: '',
            quantitySold: 99,
            unitPrice: 450000,
            subtotal: 99 * 450000,
          },
        ],
        salesCount: 1,
        totalQuantity: 99,
        totalAmount: 99 * 450000,
        notes: '',
        status: 'supprime',
        deletedAt: tsFromMs(tSaleAfter),
        deletedBy: 'uid-mgr',
        deletedByName: 'Kouassi Jean',
        deletionReason: 'Doublon',
        editableUntil: tsFromMs(tSaleAfter),
        createdAt: tsFromMs(tSaleAfter),
        updatedAt: tsFromMs(tSaleAfter),
        lastEditedBy: null,
      },
    ];

    const rows = buildBoutiqueReplenishmentAnalysis({
      boutiqueId: 'boutique_1',
      products: [pc, printer],
      stocks,
      transfers,
      sales,
      dailyReports,
      inventories,
      targets,
    });

    const pcRow = rows.find((r) => r.product.id === 'prod_pc')!;
    assert.equal(pcRow.targetQuantity, 10);
    assert.equal(pcRow.currentStock, 6);
    assert.equal(pcRow.inTransitQuantity, 2);
    assert.equal(pcRow.proposedTransferQty, 2); // 10 - 6 - 2 = 2
    assert.equal(pcRow.soldSinceCheckpoint, 2); // ignore sale_before et sale_cancelled
    assert.equal(pcRow.soldInDailyReportsSinceCheckpoint, 2); // ignore rpt_deleted
    assert.equal(pcRow.theoreticalFromLastInventory, 6); // 8 comptés - 2 vendus
    assert.equal(pcRow.checkpointLabel, 'Inventaire INV-2026-00001');
    assert.equal(pcRow.shortageAtDepot, false);

    const printerRow = rows.find((r) => r.product.id === 'prod_prt')!;
    assert.equal(printerRow.proposedTransferQty, 5); // 6 - 1 - 0 = 5
    assert.equal(printerRow.depotAvailableStock, 2);
    assert.equal(printerRow.fulfillableFromDepotQty, 2);
    assert.equal(printerRow.shortageAtDepot, true);
  });

  test('Validation obligatoire des justifications pour chaque écart d’inventaire', () => {
    assert.throws(
      () =>
        validateAndNormalizeInventoryItems([
          {
            productId: 'prod_pc',
            reference: 'ART-00001',
            name: 'Ordinateur Pro',
            theoreticalQty: 10,
            countedQty: 8,
            variance: -2,
            justification: '',
          },
        ]),
      /Justification obligatoire/i
    );

    assert.throws(
      () =>
        validateAndNormalizeInventoryItems([
          {
            productId: 'prod_pc',
            reference: 'ART-00001',
            name: 'Ordinateur Pro',
            theoreticalQty: 10,
            countedQty: -1,
            variance: -11,
            justification: 'Test',
          },
        ]),
      /supérieure ou égale à 0/i
    );

    const valid = validateAndNormalizeInventoryItems([
      {
        productId: 'prod_pc',
        reference: 'ART-00001',
        name: 'Ordinateur Pro',
        theoreticalQty: 10,
        countedQty: 10,
        variance: 0,
        justification: '',
      },
      {
        productId: 'prod_prt',
        reference: 'ART-00002',
        name: 'Imprimante Laser',
        theoreticalQty: 5,
        countedQty: 4,
        variance: -1,
        justification: 'Appareil endommagé en vitrine',
      },
    ]);

    assert.equal(valid.discrepanciesCount, 1);
    assert.equal(valid.normalizedItems[1].variance, -1);
    assert.equal(valid.normalizedItems[1].justification, 'Appareil endommagé en vitrine');
  });

  test('Régularisation explicite des stocks (jamais automatique, garde anti-négatif & anti-double validation)', () => {
    const manager = makeUser({ role: 'manager' });
    const superAdmin = makeUser({ uid: 'uid-sa', role: 'super_admin' });
    const vendeurB1 = makeUser({
      uid: 'uid-v1',
      role: 'vendeur_principal',
      locationId: 'boutique_1',
    });

    const closedInv = {
      status: 'cloture' as const,
      discrepanciesCount: 1,
      adjustmentsApplied: false,
      locationId: 'boutique_1' as const,
      items: [
        {
          productId: 'prod_pc',
          reference: 'ART-00001',
          name: 'Ordinateur Pro',
          theoreticalQty: 10,
          countedQty: 8,
          variance: -2,
          justification: 'Écart constaté lors du comptage',
        },
      ],
    };

    // Vendeur bloqué
    assert.throws(
      () =>
        buildInventoryAdjustmentPlan({
          actor: vendeurB1,
          inventory: closedInv,
          currentStocksByProductId: new Map([['prod_pc', 5]]),
        }),
      /Seul le Manager ou le Super Administrateur/i
    );

    // Double validation bloquée
    assert.throws(
      () =>
        buildInventoryAdjustmentPlan({
          actor: manager,
          inventory: { ...closedInv, adjustmentsApplied: true },
          currentStocksByProductId: new Map([['prod_pc', 5]]),
        }),
      /déjà été régularisés/i
    );

    // Garde anti-stock négatif pour Manager (stock actuel 1 + écart -2 = -1)
    assert.throws(
      () =>
        buildInventoryAdjustmentPlan({
          actor: manager,
          inventory: closedInv,
          currentStocksByProductId: new Map([['prod_pc', 1]]),
        }),
      /négatif/i
    );

    // Super Admin avec autorisation explicite autorisé
    const overridePlan = buildInventoryAdjustmentPlan({
      actor: superAdmin,
      inventory: closedInv,
      currentStocksByProductId: new Map([['prod_pc', 1]]),
      allowNegativeOverride: true,
      explicitAuthorizationReason: 'Régularisation audit annuel',
    });
    assert.equal(overridePlan[0].nextQty, -1);

    // Plan normal Manager (stock 6 + écart -2 = 4)
    const normalPlan = buildInventoryAdjustmentPlan({
      actor: manager,
      inventory: closedInv,
      currentStocksByProductId: new Map([['prod_pc', 6]]),
    });
    assert.equal(normalPlan.length, 1);
    assert.equal(normalPlan[0].previousQty, 6);
    assert.equal(normalPlan[0].delta, -2);
    assert.equal(normalPlan[0].nextQty, 4);
  });

  test('Contrôles RBAC Inventaires & Boutiques', () => {
    const manager = makeUser({ role: 'manager' });
    const superAdmin = makeUser({ role: 'super_admin' });
    const vb1 = makeUser({ role: 'vendeur_principal', locationId: 'boutique_1' });
    const vd = makeUser({ role: 'vendeur_depot', locationId: 'depot_principal' });

    assert.equal(canActorManageInventories(manager), true);
    assert.equal(canActorManageInventories(superAdmin), true);
    assert.equal(canActorManageInventories(vb1), false);
    assert.equal(canActorManageInventories(vd), false);

    assert.equal(canActorViewSiteInventory(vb1, 'boutique_1'), true);
    assert.equal(canActorViewSiteInventory(vb1, 'boutique_2'), false);
    assert.equal(canActorViewSiteInventory(vd, 'depot_principal'), false);
  });

  test('Cohérence Firestore Rules, Blueprint et firestoreService (traçabilité & pas de modification silencieuse)', () => {
    const rules = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
    const blueprint = fs.readFileSync(path.resolve('firebase-blueprint.json'), 'utf8');
    const service = fs.readFileSync(path.resolve('src/services/firestoreService.ts'), 'utf8');

    assert.match(rules, /match \/boutique_targets\/\{targetId\}/);
    assert.match(rules, /isValidBoutiqueTarget/);
    assert.match(rules, /inventories_seq/);
    assert.match(rules, /incoming\(\)\.adjustmentsApplied == false/);
    assert.match(rules, /incoming\(\)\.adjustmentsApplied == true/);
    assert.match(blueprint, /"BoutiqueTarget"/);
    assert.match(blueprint, /"\/boutique_targets\/\{targetId\}"/);
    assert.match(service, /upsertBoutiqueTargets/);
    assert.match(service, /applyInventoryStockAdjustments/);
    assert.match(service, /INVENTORY_ADJUSTMENTS_APPLIED/);
    assert.match(service, /BOUTIQUE_TARGET_UPDATED/);
  });
});
