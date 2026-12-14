import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { Timestamp } from 'firebase/firestore';
import { FinanceEntry, Product, Sale, UserProfile } from '../src/types';
import {
  canActorRecordFinanceAtLocation,
  computeFinancialDashboardSnapshot,
  formatExpenseNumber,
  formatFinanceNumber,
  formatSalePaymentSummary,
  normalizePaymentBreakdown,
} from '../src/utils/financeEngine';

function tsFromIso(iso: string): Timestamp {
  return Timestamp.fromDate(new Date(iso));
}

function makeUser(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    uid: 'uid-admin',
    matricule: 'VND-00001',
    firstName: 'Kouadio',
    lastName: 'Admin',
    email: 'admin@gestock.ci',
    phone: '+225 07 00 00 01',
    role: 'super_admin',
    locationId: 'all',
    isActive: true,
    createdBy: 'system',
    createdAt: tsFromIso('2026-06-01T08:00:00Z'),
    updatedAt: tsFromIso('2026-06-01T08:00:00Z'),
    ...overrides,
  };
}

function makeProduct(overrides: Partial<Product> = {}): Product {
  return {
    id: 'prod_1',
    reference: 'ART-00001',
    name: 'Laptop Pro 15',
    characteristics: '16 Go / 512 Go',
    category: 'Informatique',
    unit: 'unité',
    purchasePrice: 400000, // Prix catalogue actuel (peut évoluer après la vente)
    sellingPrice: 500000,
    minStockThreshold: 2,
    maxStockThreshold: 20,
    barcode: null,
    imageUrl: null,
    isActive: true,
    createdBy: 'uid-admin',
    createdAt: tsFromIso('2026-05-01T08:00:00Z'),
    updatedAt: tsFromIso('2026-06-01T08:00:00Z'),
    ...overrides,
  };
}

describe('GESTOCK PRO — Module Dépenses & Finances', () => {
  test('Génération automatique des références DEP-2026-00001 et FIN-2026-00001', () => {
    assert.equal(formatExpenseNumber(1, 2026), 'DEP-2026-00001');
    assert.equal(formatExpenseNumber(42, 2026), 'DEP-2026-00042');
    assert.equal(formatFinanceNumber(1, 2026), 'FIN-2026-00001');
    assert.equal(formatFinanceNumber(125, 2026), 'FIN-2026-00125');
  });

  test('Permissions RBAC sur les dépenses et mouvements financiers', () => {
    const admin = makeUser({ role: 'super_admin', locationId: 'all' });
    const manager = makeUser({ role: 'manager', locationId: 'all' });
    const vpB1 = makeUser({ role: 'vendeur_principal', locationId: 'boutique_1' });
    const vpDepot = makeUser({ role: 'vendeur_depot', locationId: 'depot_principal' });
    const inactive = makeUser({ role: 'vendeur_principal', locationId: 'boutique_1', isActive: false });

    assert.equal(canActorRecordFinanceAtLocation(admin, 'boutique_1'), true);
    assert.equal(canActorRecordFinanceAtLocation(admin, 'depot_principal'), true);
    assert.equal(canActorRecordFinanceAtLocation(manager, 'boutique_2'), true);

    assert.equal(canActorRecordFinanceAtLocation(vpB1, 'boutique_1'), true);
    assert.equal(canActorRecordFinanceAtLocation(vpB1, 'boutique_2'), false);
    assert.equal(canActorRecordFinanceAtLocation(vpB1, 'depot_principal'), false);

    assert.equal(canActorRecordFinanceAtLocation(vpDepot, 'depot_principal'), true);
    assert.equal(canActorRecordFinanceAtLocation(vpDepot, 'boutique_1'), false);

    assert.equal(canActorRecordFinanceAtLocation(inactive, 'boutique_1'), false);
  });

  test('Validation et consolidation des paiements multiples (split payment)', () => {
    const res = normalizePaymentBreakdown(500000, 'especes', [
      { method: 'especes', amount: 150000 },
      { method: 'mobile_money', amount: 250000 },
      { method: 'especes', amount: 100000 },
    ]);

    assert.equal(res.primaryMethod, 'especes');
    assert.deepEqual(res.breakdown, [
      { method: 'especes', amount: 250000 },
      { method: 'mobile_money', amount: 250000 },
    ]);

    assert.throws(() =>
      normalizePaymentBreakdown(500000, 'especes', [
        { method: 'especes', amount: 200000 },
        { method: 'mobile_money', amount: 200000 },
      ])
    );

    assert.throws(() =>
      normalizePaymentBreakdown(500000, 'especes', [{ method: 'especes', amount: 0 }])
    );

    const summary = formatSalePaymentSummary({
      paymentMethod: res.primaryMethod,
      paymentBreakdown: res.breakdown,
      totalAmount: 500000,
    });
    assert.match(summary, /Espèces/);
    assert.match(summary, /Mobile Money/);
  });

  test('Calculs financiers stricts : CMV historique, non double-comptage, distinction CA / Encaissements / Résultat & Boutiques vs Dépôt', () => {
    // Le catalogue a un nouveau prix d'achat à 400 000, mais la vente historique avait coûté 300 000
    const laptop = makeProduct({
      id: 'prod_1',
      reference: 'ART-00001',
      name: 'Laptop Pro',
      category: 'Informatique',
      purchasePrice: 400000,
      sellingPrice: 500000,
    });
    const printer = makeProduct({
      id: 'prod_2',
      reference: 'ART-00002',
      name: 'Imprimante Laser',
      category: 'Bureautique',
      purchasePrice: 80000,
      sellingPrice: 120000,
    });

    const refDate = new Date('2026-06-10T15:00:00Z'); // Mercredi 10 juin 2026

    // Vente 1 (Boutique 1, aujourd'hui) : 2 Laptops vendus à 500 000 (coût historique 300 000), paiement mixte
    const saleB1: Sale = {
      id: 'vnt_1',
      saleNumber: 'VNT-2026-0001',
      locationId: 'boutique_1',
      sellerId: 'u1',
      sellerName: 'Awa Koné',
      sellerMatricule: 'VND-00003',
      items: [
        {
          productId: 'prod_1',
          reference: 'ART-00001',
          name: 'Laptop Pro',
          characteristics: '',
          quantity: 2,
          unitPrice: 500000,
          unitPurchasePrice: 300000, // Coût historique figé!
          subtotal: 1000000,
        },
      ],
      totalAmount: 1000000,
      paymentMethod: 'especes',
      paymentBreakdown: [
        { method: 'especes', amount: 600000 },
        { method: 'mobile_money', amount: 400000 },
      ],
      customerName: 'Entreprise Alpha',
      notes: '',
      status: 'validee',
      createdAt: tsFromIso('2026-06-10T10:00:00Z'),
      updatedAt: tsFromIso('2026-06-10T10:00:00Z'),
      editableUntil: tsFromIso('2026-06-10T10:30:00Z'),
      lastEditedBy: null,
    };

    // Vente 2 (Dépôt Principal, même semaine, lundi 8 juin) : 3 Imprimantes à 120 000 (coût 80 000)
    const saleDepot: Sale = {
      id: 'vnt_2',
      saleNumber: 'VNT-2026-0002',
      locationId: 'depot_principal',
      sellerId: 'u2',
      sellerName: 'Moussa Diallo',
      sellerMatricule: 'VND-00004',
      items: [
        {
          productId: 'prod_2',
          reference: 'ART-00002',
          name: 'Imprimante Laser',
          characteristics: '',
          quantity: 3,
          unitPrice: 120000,
          unitPurchasePrice: 80000,
          subtotal: 360000,
        },
      ],
      totalAmount: 360000,
      paymentMethod: 'virement',
      customerName: 'Grossiste Beta',
      notes: '',
      status: 'validee',
      createdAt: tsFromIso('2026-06-08T11:00:00Z'),
      updatedAt: tsFromIso('2026-06-08T11:00:00Z'),
      editableUntil: tsFromIso('2026-06-08T11:30:00Z'),
      lastEditedBy: null,
    };

    // Vente 3 (Boutique 2, même mois, 2 juin) : 1 Imprimante, puis une vente annulée qui doit être exclue
    const saleB2: Sale = {
      id: 'vnt_3',
      saleNumber: 'VNT-2026-0003',
      locationId: 'boutique_2',
      sellerId: 'u3',
      sellerName: 'Yao Paul',
      sellerMatricule: 'VND-00005',
      items: [
        {
          productId: 'prod_2',
          reference: 'ART-00002',
          name: 'Imprimante Laser',
          characteristics: '',
          quantity: 1,
          unitPrice: 120000,
          unitPurchasePrice: 80000,
          subtotal: 120000,
        },
      ],
      totalAmount: 120000,
      paymentMethod: 'carte',
      customerName: '',
      notes: '',
      status: 'validee',
      createdAt: tsFromIso('2026-06-02T09:00:00Z'),
      updatedAt: tsFromIso('2026-06-02T09:00:00Z'),
      editableUntil: tsFromIso('2026-06-02T09:30:00Z'),
      lastEditedBy: null,
    };

    const cancelledSale: Sale = {
      ...saleB1,
      id: 'vnt_cancelled',
      saleNumber: 'VNT-2026-0004',
      status: 'annulee',
      totalAmount: 999999,
    };

    const finances: FinanceEntry[] = [
      // Ne doit jamais être additionnée au CA (non double-comptage)
      {
        id: 'fin_vnt_1',
        locationId: 'boutique_1',
        type: 'recette_vente',
        category: 'Vente commerciale',
        amount: 1000000,
        description: 'Recette vente VNT-2026-0001',
        relatedSaleId: 'vnt_1',
        receiptUrl: null,
        createdBy: 'u1',
        createdByName: 'Awa Koné',
        createdAt: tsFromIso('2026-06-10T10:00:00Z'),
      },
      // Régularisation automatique de vente : NE DOIT PAS être comptée en dépense opérationnelle
      {
        id: 'fin_reg_1',
        locationId: 'boutique_1',
        type: 'depense',
        category: 'Régularisation vente',
        amount: 50000,
        description: 'Ajustement vente',
        relatedSaleId: 'vnt_1',
        receiptUrl: null,
        createdBy: 'u1',
        createdByName: 'Awa Koné',
        createdAt: tsFromIso('2026-06-10T10:05:00Z'),
      },
      // Vraies dépenses opérationnelles
      {
        id: 'dep_1',
        referenceNumber: 'DEP-2026-00001',
        locationId: 'boutique_1',
        type: 'depense',
        category: 'Électricité & Eau',
        amount: 45000,
        paymentMethod: 'especes',
        description: 'Facture CIE Boutique 1',
        relatedSaleId: null,
        receiptUrl: null,
        createdBy: 'u1',
        createdByName: 'Awa Koné',
        createdAt: tsFromIso('2026-06-10T12:00:00Z'),
      },
      {
        id: 'dep_2',
        referenceNumber: 'DEP-2026-00002',
        locationId: 'depot_principal',
        type: 'depense',
        category: 'Transport & Livraison',
        amount: 25000,
        paymentMethod: 'especes',
        description: 'Carburant camionnette',
        relatedSaleId: null,
        receiptUrl: null,
        createdBy: 'u2',
        createdByName: 'Moussa Diallo',
        createdAt: tsFromIso('2026-06-08T14:00:00Z'),
      },
      // Mouvements de trésorerie
      {
        id: 'fin_app_1',
        referenceNumber: 'FIN-2026-00001',
        locationId: 'boutique_1',
        type: 'apport_caisse',
        category: 'Fonds de caisse',
        amount: 100000,
        description: 'Fond de caisse initial',
        relatedSaleId: null,
        receiptUrl: null,
        createdBy: 'uid-admin',
        createdByName: 'Admin',
        createdAt: tsFromIso('2026-06-10T08:00:00Z'),
      },
      {
        id: 'fin_vers_1',
        referenceNumber: 'FIN-2026-00002',
        locationId: 'boutique_1',
        type: 'versement_banque',
        category: 'Versement bancaire',
        amount: 500000,
        description: 'Remise banque soir',
        relatedSaleId: null,
        receiptUrl: null,
        createdBy: 'uid-admin',
        createdByName: 'Admin',
        createdAt: tsFromIso('2026-06-10T17:00:00Z'),
      },
    ];

    const snap = computeFinancialDashboardSnapshot({
      // Passer saleB1 deux fois pour vérifier la déduplication stricte
      sales: [saleB1, saleB1, saleDepot, saleB2, cancelledSale],
      finances,
      products: [laptop, printer],
      filters: { scope: 'all' },
      referenceDate: refDate,
    });

    // CA périodiques
    assert.equal(snap.todayRevenue, 1000000);
    assert.equal(snap.weekRevenue, 1360000); // 1 000 000 + 360 000
    assert.equal(snap.monthRevenue, 1480000); // 1 000 000 + 360 000 + 120 000

    // Compte de résultat global (avec CMV historique 2*300k + 3*80k + 1*80k = 920k)
    assert.equal(snap.chiffreAffaires, 1480000);
    assert.equal(snap.coutMarchandisesVendues, 920000);
    assert.equal(snap.margeCommerciale, 560000);
    assert.equal(snap.totalDepenses, 70000); // 45 000 + 25 000 (régularisation exclue)
    assert.equal(snap.resultatOperationnel, 490000); // 560 000 - 70 000

    // Encaissements & Trésorerie (séparés)
    assert.equal(snap.encaissementsVentes, 1480000);
    assert.equal(snap.encaissementsByMethod.especes, 600000);
    assert.equal(snap.encaissementsByMethod.mobile_money, 400000);
    assert.equal(snap.encaissementsByMethod.virement, 360000);
    assert.equal(snap.encaissementsByMethod.carte, 120000);
    assert.equal(snap.apportsCaisse, 100000);
    assert.equal(snap.versementsBanque, 500000);
    assert.equal(snap.soldeCaisseNet, 1480000 + 100000 - 70000 - 500000);

    // Distinction Boutiques vs Dépôt
    assert.equal(snap.boutiquesTotal.chiffreAffaires, 1120000);
    assert.equal(snap.boutiquesTotal.cmv, 680000);
    assert.equal(snap.boutiquesTotal.margeCommerciale, 440000);
    assert.equal(snap.boutiquesTotal.depenses, 45000);
    assert.equal(snap.boutiquesTotal.resultatOperationnel, 395000);

    assert.equal(snap.depotSummary.chiffreAffaires, 360000);
    assert.equal(snap.depotSummary.cmv, 240000);
    assert.equal(snap.depotSummary.margeCommerciale, 120000);
    assert.equal(snap.depotSummary.depenses, 25000);
    assert.equal(snap.depotSummary.resultatOperationnel, 95000);

    // Filtrage par catégorie d'article ("Informatique")
    const infoSnap = computeFinancialDashboardSnapshot({
      sales: [saleB1, saleDepot, saleB2],
      finances,
      products: [laptop, printer],
      filters: { scope: 'all', productCategory: 'Informatique' },
      referenceDate: refDate,
    });
    assert.equal(infoSnap.chiffreAffaires, 1000000);
    assert.equal(infoSnap.coutMarchandisesVendues, 600000);
    assert.equal(infoSnap.margeCommerciale, 400000);
    assert.equal(infoSnap.isItemFiltered, true);

    // Filtrage par site (Dépôt Principal uniquement)
    const depotSnap = computeFinancialDashboardSnapshot({
      sales: [saleB1, saleDepot, saleB2],
      finances,
      products: [laptop, printer],
      filters: { scope: 'depot_principal' },
      referenceDate: refDate,
    });
    assert.equal(depotSnap.chiffreAffaires, 360000);
    assert.equal(depotSnap.totalDepenses, 25000);
    assert.equal(depotSnap.resultatOperationnel, 95000);
  });

  test('Vérification statique Firestore Rules, Blueprint, Services et Exports', () => {
    const rules = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
    assert.match(rules, /expenses_seq/);
    assert.match(rules, /finances_seq/);
    assert.match(rules, /unitPurchasePrice/);
    assert.match(rules, /paymentBreakdown/);

    const blueprint = fs.readFileSync(path.resolve('firebase-blueprint.json'), 'utf8');
    assert.match(blueprint, /coût d'achat historique/);
    assert.match(blueprint, /paymentBreakdown/);
    assert.match(blueprint, /referenceNumber/);

    const serviceSrc = fs.readFileSync(path.resolve('src/services/firestoreService.ts'), 'utf8');
    assert.match(serviceSrc, /formatExpenseNumber/);
    assert.match(serviceSrc, /formatFinanceNumber/);
    assert.match(serviceSrc, /purchasePriceByProduct/);

    const depensesSrc = fs.readFileSync(path.resolve('src/pages/DepensesPage.tsx'), 'utf8');
    assert.match(depensesSrc, /exportExpensesToExcel/);
    assert.match(depensesSrc, /print-a4-sheet/);

    const financesSrc = fs.readFileSync(path.resolve('src/modules/FinancesModule.tsx'), 'utf8');
    assert.match(financesSrc, /exportFinancialDashboardToExcel/);
    assert.match(financesSrc, /computeFinancialDashboardSnapshot/);
    assert.match(financesSrc, /print-a4-sheet/);
  });
});
