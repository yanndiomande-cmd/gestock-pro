import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { Timestamp } from 'firebase/firestore';
import { Product, Sale, StockLevel } from '../src/types';
import { computeDashboardSnapshot } from '../src/utils/dashboardEngine';

function tsFromIso(iso: string): Timestamp {
  return Timestamp.fromDate(new Date(iso));
}

function makeProduct(overrides: Partial<Product>): Product {
  return {
    id: 'prod_1',
    reference: 'ART-000001',
    name: 'Article test',
    characteristics: '',
    category: 'Alimentaire',
    unit: 'unité',
    purchasePrice: 1000,
    sellingPrice: 1500,
    minStockThreshold: 3,
    maxStockThreshold: 20,
    barcode: null,
    imageUrl: null,
    isActive: true,
    createdBy: 'uid-admin',
    createdAt: tsFromIso('2026-12-01T08:00:00Z'),
    updatedAt: tsFromIso('2026-12-01T08:00:00Z'),
    ...overrides,
  };
}

function makeSale(overrides: Partial<Sale>): Sale {
  return {
    id: 'sale_1',
    saleNumber: 'VNT-2026-00001',
    locationId: 'boutique_1',
    sellerId: 'uid-v1',
    sellerName: 'Vendeur 1',
    sellerMatricule: 'MAT-001',
    items: [],
    totalAmount: 0,
    paymentMethod: 'especes',
    customerName: 'Client comptoir',
    notes: '',
    status: 'validee',
    editableUntil: tsFromIso('2026-12-12T15:30:00Z'),
    createdAt: tsFromIso('2026-12-12T12:00:00Z'),
    updatedAt: tsFromIso('2026-12-12T12:00:00Z'),
    lastEditedBy: null,
    ...overrides,
  };
}

function makeStock(overrides: Partial<StockLevel>): StockLevel {
  return {
    id: 'depot_principal_prod_1',
    locationId: 'depot_principal',
    productId: 'prod_1',
    productReference: 'ART-000001',
    productName: 'Article test',
    quantity: 10,
    reservedQuantity: 0,
    lastTransferId: null,
    updatedAt: tsFromIso('2026-12-12T09:00:00Z'),
    ...overrides,
  };
}

describe('GESTOCK PRO — Tableau de bord temps réel', () => {
  test('4 KPIs du jour (CA, Bénéfice, Nombre ventes, Alertes stock) + Top 5 + Alertes stock bas', () => {
    const refDate = new Date('2026-12-12T15:00:00Z');

    const sucre = makeProduct({
      id: 'p_sucre',
      reference: 'ART-000001',
      name: 'Sucre',
      purchasePrice: 1100,
      sellingPrice: 1500,
      minStockThreshold: 5,
      maxStockThreshold: 20,
    });
    const riz = makeProduct({
      id: 'p_riz',
      reference: 'ART-000002',
      name: 'Riz',
      purchasePrice: 3200,
      sellingPrice: 4000,
      minStockThreshold: 4,
      maxStockThreshold: 15,
    });
    const huile = makeProduct({
      id: 'p_huile',
      reference: 'ART-000003',
      name: 'Huile',
      purchasePrice: 1800,
      sellingPrice: 2300,
      minStockThreshold: 3,
      maxStockThreshold: 10,
    });
    const lait = makeProduct({
      id: 'p_lait',
      reference: 'ART-000004',
      name: 'Lait',
      purchasePrice: 500,
      sellingPrice: 800,
      minStockThreshold: 2,
      maxStockThreshold: 10,
    });
    const cafe = makeProduct({
      id: 'p_cafe',
      reference: 'ART-000005',
      name: 'Café',
      purchasePrice: 900,
      sellingPrice: 1300,
      minStockThreshold: 2,
      maxStockThreshold: 10,
    });
    const the = makeProduct({
      id: 'p_the',
      reference: 'ART-000006',
      name: 'Thé',
      purchasePrice: 400,
      sellingPrice: 700,
      minStockThreshold: 2,
      maxStockThreshold: 10,
    });
    const inactif = makeProduct({
      id: 'p_inactif',
      reference: 'ART-000007',
      name: 'Article archivé',
      isActive: false,
      minStockThreshold: 5,
    });

    const products = [sucre, riz, huile, lait, cafe, the, inactif];

    const todaySale1 = makeSale({
      id: 's_today_1',
      saleNumber: 'VNT-2026-00010',
      locationId: 'boutique_1',
      createdAt: tsFromIso('2026-12-12T10:15:00Z'),
      totalAmount: 11000,
      items: [
        // (1500 - 1100) * 2 = 800
        {
          productId: 'p_sucre',
          reference: 'ART-000001',
          name: 'Sucre',
          quantity: 2,
          unitPrice: 1500,
          unitPurchasePrice: 1100,
          subtotal: 3000,
        },
        // (4000 - 3200) * 2 = 1600
        {
          productId: 'p_riz',
          reference: 'ART-000002',
          name: 'Riz',
          quantity: 2,
          unitPrice: 4000,
          unitPurchasePrice: 3200,
          subtotal: 8000,
        },
      ],
    });

    const todaySale2 = makeSale({
      id: 's_today_2',
      saleNumber: 'VNT-2026-00011',
      locationId: 'boutique_2',
      createdAt: tsFromIso('2026-12-12T14:10:00Z'),
      totalAmount: 6900,
      items: [
        // Fallback sur prix d'achat catalogue (1800) => (2300 - 1800) * 3 = 1500
        {
          productId: 'p_huile',
          reference: 'ART-000003',
          name: 'Huile',
          quantity: 3,
          unitPrice: 2300,
          subtotal: 6900,
        },
      ],
    });

    const cancelledTodaySale = makeSale({
      id: 's_today_cancelled',
      saleNumber: 'VNT-2026-00012',
      locationId: 'boutique_1',
      status: 'annulee',
      createdAt: tsFromIso('2026-12-12T14:20:00Z'),
      totalAmount: 99999,
      items: [
        {
          productId: 'p_the',
          reference: 'ART-000006',
          name: 'Thé',
          quantity: 50,
          unitPrice: 700,
          unitPurchasePrice: 400,
          subtotal: 35000,
        },
      ],
    });

    const yesterdaySale = makeSale({
      id: 's_yesterday',
      saleNumber: 'VNT-2026-00009',
      locationId: 'boutique_1',
      createdAt: tsFromIso('2026-12-11T16:00:00Z'),
      totalAmount: 9600,
      items: [
        {
          productId: 'p_lait',
          reference: 'ART-000004',
          name: 'Lait',
          quantity: 6,
          unitPrice: 800,
          unitPurchasePrice: 500,
          subtotal: 4800,
        },
        {
          productId: 'p_cafe',
          reference: 'ART-000005',
          name: 'Café',
          quantity: 4,
          unitPrice: 1200,
          unitPurchasePrice: 900,
          subtotal: 4800,
        },
      ],
    });

    const stocks: StockLevel[] = [
      // Rupture sur Sucre au Dépôt + Sous seuil min sur Sucre en Boutique 1 (1 seul article unique en alerte !)
      makeStock({
        id: 'depot_principal_p_sucre',
        locationId: 'depot_principal',
        productId: 'p_sucre',
        productReference: 'ART-000001',
        productName: 'Sucre',
        quantity: 0,
      }),
      makeStock({
        id: 'boutique_1_p_sucre',
        locationId: 'boutique_1',
        productId: 'p_sucre',
        productReference: 'ART-000001',
        productName: 'Sucre',
        quantity: 2,
      }),
      // Riz en stock faible au Dépôt (4 <= min 4 + 2)
      makeStock({
        id: 'depot_principal_p_riz',
        locationId: 'depot_principal',
        productId: 'p_riz',
        productReference: 'ART-000002',
        productName: 'Riz',
        quantity: 5,
      }),
      // Huile en surstock (25 > max 10) -> NE doit PAS compter comme alerte stock bas
      makeStock({
        id: 'depot_principal_p_huile',
        locationId: 'depot_principal',
        productId: 'p_huile',
        productReference: 'ART-000003',
        productName: 'Huile',
        quantity: 25,
      }),
      // Lait normal (8)
      makeStock({
        id: 'depot_principal_p_lait',
        locationId: 'depot_principal',
        productId: 'p_lait',
        productReference: 'ART-000004',
        productName: 'Lait',
        quantity: 8,
      }),
      // Article archivé à 0 -> ignoré
      makeStock({
        id: 'depot_principal_p_inactif',
        locationId: 'depot_principal',
        productId: 'p_inactif',
        productReference: 'ART-000007',
        productName: 'Article archivé',
        quantity: 0,
      }),
    ];

    // Déduplication si todaySale1 apparaît deux fois
    const snap = computeDashboardSnapshot({
      sales: [todaySale1, todaySale1, todaySale2, cancelledTodaySale, yesterdaySale],
      stocks,
      products,
      scope: 'all',
      topProductsPeriod: 'all',
      referenceDate: refDate,
    });

    assert.equal(snap.todayRevenue, 17900); // 11000 + 6900
    assert.equal(snap.todayProfit, 3900); // 800 + 1600 + 1500
    assert.equal(snap.todaySalesCount, 2);
    assert.equal(snap.todayUnitsSold, 7); // 2 + 2 + 3

    // Alertes stock bas : 2 articles uniques (Sucre, Riz), 3 emplacements au total
    assert.equal(snap.lowStockAlertArticlesCount, 2);
    assert.equal(snap.lowStockAlertRowsCount, 3);
    assert.deepEqual(
      snap.lowStockAlerts.map((a) => `${a.stock.productId}:${a.alertKind}`),
      ['p_sucre:rupture', 'p_sucre:sous_seuil_min', 'p_riz:stock_faible']
    );

    // Top 5 articles (Global : Lait 6, Café 4, Huile 3, Riz 2, Sucre 2)
    assert.equal(snap.topSellingProducts.length, 5);
    assert.deepEqual(
      snap.topSellingProducts.map((p) => `${p.productId}:${p.quantitySold}`),
      ['p_lait:6', 'p_cafe:4', 'p_huile:3', 'p_riz:2', 'p_sucre:2']
    );

    // Mode Aujourd'hui pour Top 5
    const snapTodayOnly = computeDashboardSnapshot({
      sales: [todaySale1, todaySale2, yesterdaySale],
      stocks,
      products,
      scope: 'all',
      topProductsPeriod: 'today',
      referenceDate: refDate,
    });
    assert.deepEqual(
      snapTodayOnly.topSellingProducts.map((p) => `${p.productId}:${p.quantitySold}`),
      ['p_huile:3', 'p_riz:2', 'p_sucre:2']
    );

    // Mise à jour immédiate après une nouvelle vente sans recharger
    const newSale = makeSale({
      id: 's_today_3',
      saleNumber: 'VNT-2026-00013',
      locationId: 'boutique_1',
      createdAt: tsFromIso('2026-12-12T14:40:00Z'),
      totalAmount: 3000,
      items: [
        {
          productId: 'p_sucre',
          reference: 'ART-000001',
          name: 'Sucre',
          quantity: 2,
          unitPrice: 1500,
          unitPurchasePrice: 1100,
          subtotal: 3000,
        },
      ],
    });
    const afterSaleSnap = computeDashboardSnapshot({
      sales: [newSale, todaySale1, todaySale2, yesterdaySale],
      stocks,
      products,
      scope: 'all',
      topProductsPeriod: 'all',
      referenceDate: refDate,
    });
    assert.equal(afterSaleSnap.todayRevenue, 20900);
    assert.equal(afterSaleSnap.todayProfit, 4700);
    assert.equal(afterSaleSnap.todaySalesCount, 3);
    assert.equal(
      afterSaleSnap.topSellingProducts.find((p) => p.productId === 'p_sucre')?.quantitySold,
      4
    );
  });

  test('Menu en haut (Tableau de bord en 1ère position) & écoute Firestore temps réel', () => {
    const layoutSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/layouts/MainLayout.tsx'),
      'utf-8'
    );
    const appSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/App.tsx'),
      'utf-8'
    );
    const hookSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/hooks/useGestockData.ts'),
      'utf-8'
    );

    assert.match(
      layoutSource,
      /const navItems:\s*NavConfig\[\]\s*=\s*\[\s*\{\s*id:\s*'dashboard',\s*label:\s*'Tableau de bord'/
    );
    assert.match(appSource, /useState<AppSection>\('dashboard'\)/);
    assert.match(hookSource, /onSnapshot\(/);
    assert.match(hookSource, /serverTimestamps:\s*'estimate'/);
  });
});
