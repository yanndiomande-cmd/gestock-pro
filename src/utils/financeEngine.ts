import {
  FinanceEntry,
  LOCATION_LABELS,
  LocationId,
  PAYMENT_METHOD_LABELS,
  PaymentMethod,
  PaymentSplit,
  Product,
  Sale,
  SaleItem,
  UserLocationScope,
  UserProfile,
} from '../types';
import { getAbidjanDateKey } from './format';

export const EXPENSE_CATEGORIES = [
  'Loyer',
  'Électricité & Eau',
  'Transport & Livraison',
  'Fournitures',
  'Salaires & Primes',
  'Entretien & Réparations',
  'Télécommunication',
  'Autre',
] as const;

export const TREASURY_CATEGORIES = [
  'Versement bancaire',
  'Fonds de caisse',
  'Autre',
] as const;

export function formatExpenseNumber(sequenceValue: number, year: number): string {
  const safeSeq = Math.max(1, Math.round(sequenceValue));
  return `DEP-${year}-${String(safeSeq).padStart(5, '0')}`;
}

export function formatFinanceNumber(sequenceValue: number, year: number): string {
  const safeSeq = Math.max(1, Math.round(sequenceValue));
  return `FIN-${year}-${String(safeSeq).padStart(5, '0')}`;
}

/**
 * Retourne les bornes YYYY-MM-DD (lundi -> dimanche) de la semaine courante à Abidjan.
 */
export function getAbidjanWeekRange(referenceDate: Date = new Date()): {
  startKey: string;
  endKey: string;
} {
  const todayKey = getAbidjanDateKey(referenceDate);
  const [y, m, d] = todayKey.split('-').map(Number);
  const utc = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  const dayOfWeek = utc.getUTCDay(); // 0 = Dimanche, 1 = Lundi, ...
  const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;

  const monday = new Date(utc);
  monday.setUTCDate(utc.getUTCDate() + diffToMonday);
  const sunday = new Date(monday);
  sunday.setUTCDate(monday.getUTCDate() + 6);

  const fmt = (dt: Date) =>
    `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(
      dt.getUTCDate()
    ).padStart(2, '0')}`;

  return { startKey: fmt(monday), endKey: fmt(sunday) };
}

export function getAbidjanMonthPrefix(referenceDate: Date = new Date()): string {
  return getAbidjanDateKey(referenceDate).slice(0, 7);
}

/**
 * Valide et normalise une répartition de paiement (simple ou multi-modes).
 * Retourne la liste consolidée et le mode principal (montant le plus élevé).
 */
export function normalizePaymentBreakdown(
  totalAmount: number,
  primaryMethod: PaymentMethod,
  customSplits?: PaymentSplit[]
): { primaryMethod: PaymentMethod; breakdown: PaymentSplit[] } {
  const safeTotal = Math.round(totalAmount);
  if (!customSplits || customSplits.length === 0) {
    return {
      primaryMethod,
      breakdown: safeTotal > 0 ? [{ method: primaryMethod, amount: safeTotal }] : [],
    };
  }

  const byMethod = new Map<PaymentMethod, number>();
  for (const split of customSplits) {
    const amt = Math.round(Number(split.amount));
    if (!Number.isFinite(amt) || amt <= 0) {
      throw new Error('Chaque ligne de mode de paiement doit avoir un montant strictement positif.');
    }
    byMethod.set(split.method, (byMethod.get(split.method) ?? 0) + amt);
  }

  const consolidated = Array.from(byMethod.entries()).map(([method, amount]) => ({
    method,
    amount,
  }));

  const sum = consolidated.reduce((acc, s) => acc + s.amount, 0);
  if (sum !== safeTotal) {
    throw new Error(
      `La somme des modes de paiement (${sum.toLocaleString('fr-FR')} FCFA) doit correspondre exactement au total de la vente (${safeTotal.toLocaleString('fr-FR')} FCFA).`
    );
  }

  const dominant = [...consolidated].sort((a, b) => b.amount - a.amount)[0];
  return {
    primaryMethod: dominant?.method ?? primaryMethod,
    breakdown: consolidated,
  };
}

export function getSalePaymentSplits(sale: Pick<Sale, 'paymentMethod' | 'paymentBreakdown' | 'totalAmount'>): PaymentSplit[] {
  if (Array.isArray(sale.paymentBreakdown) && sale.paymentBreakdown.length > 0) {
    return sale.paymentBreakdown;
  }
  return [{ method: sale.paymentMethod, amount: sale.totalAmount }];
}

export function formatSalePaymentSummary(
  sale: Pick<Sale, 'paymentMethod' | 'paymentBreakdown' | 'totalAmount'>
): string {
  const splits = getSalePaymentSplits(sale);
  if (splits.length <= 1) {
    return PAYMENT_METHOD_LABELS[sale.paymentMethod];
  }
  return splits
    .map((s) => `${PAYMENT_METHOD_LABELS[s.method]} (${s.amount.toLocaleString('fr-FR')} FCFA)`)
    .join(' + ');
}

/**
 * Détermine si un utilisateur peut enregistrer une dépense ou écriture financière sur un emplacement.
 */
export function canActorRecordFinanceAtLocation(
  actor: Pick<UserProfile, 'role' | 'locationId' | 'isActive'>,
  targetLocationId: LocationId
): boolean {
  if (!actor.isActive) return false;
  if (actor.role === 'super_admin' || actor.role === 'manager') return true;
  if (actor.role === 'vendeur_principal') return actor.locationId === targetLocationId;
  if (actor.role === 'vendeur_depot') return targetLocationId === 'depot_principal';
  return false;
}

/**
 * Coût d'achat unitaire historique d'une ligne de vente.
 * Priorité stricte à `item.unitPurchasePrice` figé à la vente, avec repli sur le catalogue pour l'historique antérieur.
 */
export function resolveHistoricalUnitPurchasePrice(
  item: Pick<SaleItem, 'productId' | 'unitPurchasePrice'>,
  productMap: Map<string, Product>
): number {
  if (typeof item.unitPurchasePrice === 'number' && Number.isFinite(item.unitPurchasePrice)) {
    return Math.max(0, Math.round(item.unitPurchasePrice));
  }
  return Math.max(0, Math.round(productMap.get(item.productId)?.purchasePrice ?? 0));
}

export interface FinancialDashboardFilters {
  scope: UserLocationScope;
  dateFrom?: string;
  dateTo?: string;
  productCategory?: string; // 'all' | category name
  productId?: string; // 'all' | productId
  expenseCategory?: string; // 'all' | expense category
}

export interface SiteFinancialPerformance {
  locationId: LocationId;
  label: string;
  siteType: 'depot' | 'boutique';
  salesCount: number;
  unitsSold: number;
  chiffreAffaires: number;
  cmv: number;
  margeCommerciale: number;
  margeRatePct: number;
  depenses: number;
  resultatOperationnel: number;
  shareOfCaPct: number;
}

export interface ProductFinancialRow {
  productId: string;
  reference: string;
  name: string;
  category: string;
  quantitySold: number;
  revenue: number;
  cmv: number;
  margin: number;
  marginPct: number;
}

export interface ExpenseCategoryBreakdown {
  category: string;
  count: number;
  amount: number;
  sharePct: number;
}

export interface FinancialDashboardSnapshot {
  todayKey: string;
  weekRange: { startKey: string; endKey: string };
  monthPrefix: string;
  // CA périodiques (indépendants du filtre de plage personnalisée, respectant le périmètre/catégorie/article)
  todayRevenue: number;
  weekRevenue: number;
  monthRevenue: number;
  // Compte de résultat filtré
  salesCount: number;
  unitsSold: number;
  chiffreAffaires: number;
  coutMarchandisesVendues: number;
  margeCommerciale: number;
  margeRatePct: number;
  totalDepenses: number;
  resultatOperationnel: number;
  isItemFiltered: boolean;
  // Encaissements & Trésorerie (strictement séparés du CA et du Résultat)
  encaissementsVentes: number;
  encaissementsByMethod: Record<PaymentMethod, number>;
  apportsCaisse: number;
  versementsBanque: number;
  soldeCaisseNet: number;
  // Performance comparée (Boutique 1, Boutique 2, Dépôt Principal)
  sitePerformance: SiteFinancialPerformance[];
  boutiquesTotal: {
    salesCount: number;
    unitsSold: number;
    chiffreAffaires: number;
    cmv: number;
    margeCommerciale: number;
    depenses: number;
    resultatOperationnel: number;
  };
  depotSummary: SiteFinancialPerformance;
  // Ventilations analytiques
  productPerformance: ProductFinancialRow[];
  expensesByCategory: ExpenseCategoryBreakdown[];
  filteredExpenses: FinanceEntry[];
  filteredValidSales: Sale[];
}

/**
 * Calcule le tableau de bord financier complet de GESTOCK PRO.
 * Règles comptables strictes :
 * 1. Les transferts ne sont JAMAIS inclus dans les ventes ou le chiffre d'affaires.
 * 2. Chaque vente validée est dédupliquée par `sale.id` (aucun double comptage) ; les ventes annulées sont exclues.
 * 3. Le CMV utilise le prix d'achat historique figé sur chaque ligne de vente (`unitPurchasePrice`).
 * 4. Les ventes du Dépôt sont distinguées de celles des Boutiques 1 et 2.
 * 5. Les écritures `recette_vente` ne sont jamais additionnées au CA (uniquement les ventes réelles), et les
 *    écritures de régularisation (`relatedSaleId != null`) ne sont pas comptées comme dépenses opérationnelles.
 */
export function computeFinancialDashboardSnapshot(params: {
  sales: Sale[];
  finances: FinanceEntry[];
  products: Product[];
  filters: FinancialDashboardFilters;
  referenceDate?: Date;
}): FinancialDashboardSnapshot {
  const { sales, finances, products, filters, referenceDate = new Date() } = params;

  const productMap = new Map<string, Product>();
  for (const p of products) {
    productMap.set(p.id, p);
  }

  const todayKey = getAbidjanDateKey(referenceDate);
  const weekRange = getAbidjanWeekRange(referenceDate);
  const monthPrefix = getAbidjanMonthPrefix(referenceDate);

  const dateFrom = (filters.dateFrom ?? '').trim();
  const dateTo = (filters.dateTo ?? '').trim();
  const productCategory = filters.productCategory ?? 'all';
  const productId = filters.productId ?? 'all';
  const expenseCategory = filters.expenseCategory ?? 'all';
  const isItemFiltered = productCategory !== 'all' || productId !== 'all';

  // Déduplication stricte des ventes validées
  const seenSaleIds = new Set<string>();
  const validUniqueSales: Sale[] = [];
  for (const sale of sales) {
    if (!sale || !sale.id || seenSaleIds.has(sale.id)) continue;
    seenSaleIds.add(sale.id);
    if (sale.status === 'annulee') continue;
    validUniqueSales.push(sale);
  }

  // Initialisation des performances par site (Boutiques vs Dépôt)
  const siteAcc = new Map<LocationId, SiteFinancialPerformance>();
  const allSites: LocationId[] = ['boutique_1', 'boutique_2', 'depot_principal'];
  for (const locId of allSites) {
    siteAcc.set(locId, {
      locationId: locId,
      label: LOCATION_LABELS[locId],
      siteType: locId === 'depot_principal' ? 'depot' : 'boutique',
      salesCount: 0,
      unitsSold: 0,
      chiffreAffaires: 0,
      cmv: 0,
      margeCommerciale: 0,
      margeRatePct: 0,
      depenses: 0,
      resultatOperationnel: 0,
      shareOfCaPct: 0,
    });
  }

  let todayRevenue = 0;
  let weekRevenue = 0;
  let monthRevenue = 0;

  let salesCount = 0;
  let unitsSold = 0;
  let chiffreAffaires = 0;
  let coutMarchandisesVendues = 0;

  let encaissementsVentes = 0;
  const encaissementsByMethod: Record<PaymentMethod, number> = {
    especes: 0,
    mobile_money: 0,
    virement: 0,
    carte: 0,
  };

  const productPerfMap = new Map<string, ProductFinancialRow>();
  const filteredValidSales: Sale[] = [];

  for (const sale of validUniqueSales) {
    const saleDateKey = getAbidjanDateKey(sale.createdAt);
    const matchesScope = filters.scope === 'all' || sale.locationId === filters.scope;

    // Lignes correspondant aux filtres catégorie / article
    const matchingItems: Array<{
      item: SaleItem;
      revenue: number;
      cogs: number;
      category: string;
    }> = [];

    for (const item of sale.items) {
      const prod = productMap.get(item.productId);
      const itemCat = prod?.category ?? 'Non classé';
      if (productCategory !== 'all' && itemCat !== productCategory) continue;
      if (productId !== 'all' && item.productId !== productId) continue;

      const lineRevenue = item.subtotal ?? item.quantity * item.unitPrice;
      const histPurchase = resolveHistoricalUnitPurchasePrice(item, productMap);
      const lineCogs = item.quantity * histPurchase;
      matchingItems.push({ item, revenue: lineRevenue, cogs: lineCogs, category: itemCat });
    }

    if (matchingItems.length === 0) continue;

    const saleFilteredRevenue = isItemFiltered
      ? matchingItems.reduce((sum, x) => sum + x.revenue, 0)
      : sale.totalAmount;
    const saleFilteredCogs = matchingItems.reduce((sum, x) => sum + x.cogs, 0);
    const saleFilteredUnits = matchingItems.reduce((sum, x) => sum + x.item.quantity, 0);

    // CA Jour / Semaine / Mois sur le périmètre sélectionné (hors filtre de plage)
    if (matchesScope && saleDateKey) {
      if (saleDateKey === todayKey) todayRevenue += saleFilteredRevenue;
      if (saleDateKey >= weekRange.startKey && saleDateKey <= weekRange.endKey) {
        weekRevenue += saleFilteredRevenue;
      }
      if (saleDateKey.startsWith(monthPrefix)) {
        monthRevenue += saleFilteredRevenue;
      }
    }

    // Filtre date personnalisé
    if (dateFrom && (!saleDateKey || saleDateKey < dateFrom)) continue;
    if (dateTo && (!saleDateKey || saleDateKey > dateTo)) continue;

    // Performance comparative par site (pour comparer Dépôt, Boutique 1 et Boutique 2 sur la période)
    const siteEntry = siteAcc.get(sale.locationId);
    if (siteEntry) {
      siteEntry.salesCount += 1;
      siteEntry.unitsSold += saleFilteredUnits;
      siteEntry.chiffreAffaires += saleFilteredRevenue;
      siteEntry.cmv += saleFilteredCogs;
    }

    if (!matchesScope) continue;

    filteredValidSales.push(sale);
    salesCount += 1;
    unitsSold += saleFilteredUnits;
    chiffreAffaires += saleFilteredRevenue;
    coutMarchandisesVendues += saleFilteredCogs;

    // Encaissements ventilés par mode de paiement (proportionnels si filtré par article/catégorie)
    const splits = getSalePaymentSplits(sale);
    if (!isItemFiltered || sale.totalAmount <= 0) {
      for (const sp of splits) {
        encaissementsVentes += sp.amount;
        encaissementsByMethod[sp.method] = (encaissementsByMethod[sp.method] ?? 0) + sp.amount;
      }
    } else {
      const ratio = saleFilteredRevenue / sale.totalAmount;
      for (const sp of splits) {
        const portion = Math.round(sp.amount * ratio);
        encaissementsVentes += portion;
        encaissementsByMethod[sp.method] = (encaissementsByMethod[sp.method] ?? 0) + portion;
      }
    }

    // Agrégation analytique par article
    for (const entry of matchingItems) {
      const existing = productPerfMap.get(entry.item.productId);
      if (existing) {
        existing.quantitySold += entry.item.quantity;
        existing.revenue += entry.revenue;
        existing.cmv += entry.cogs;
        existing.margin = existing.revenue - existing.cmv;
        existing.marginPct = existing.revenue > 0 ? (existing.margin / existing.revenue) * 100 : 0;
      } else {
        const margin = entry.revenue - entry.cogs;
        productPerfMap.set(entry.item.productId, {
          productId: entry.item.productId,
          reference: entry.item.reference,
          name: entry.item.name,
          category: entry.category,
          quantitySold: entry.item.quantity,
          revenue: entry.revenue,
          cmv: entry.cogs,
          margin,
          marginPct: entry.revenue > 0 ? (margin / entry.revenue) * 100 : 0,
        });
      }
    }
  }

  // Dépenses opérationnelles & mouvements de trésorerie
  const seenFinanceIds = new Set<string>();
  const filteredExpenses: FinanceEntry[] = [];
  const expenseCatMap = new Map<string, { count: number; amount: number }>();

  let totalDepenses = 0;
  let apportsCaisse = 0;
  let versementsBanque = 0;

  for (const fin of finances) {
    if (!fin || !fin.id || seenFinanceIds.has(fin.id)) continue;
    seenFinanceIds.add(fin.id);

    const finDateKey = getAbidjanDateKey(fin.createdAt);
    if (dateFrom && (!finDateKey || finDateKey < dateFrom)) continue;
    if (dateTo && (!finDateKey || finDateKey > dateTo)) continue;

    // Dépense opérationnelle (exclut les régularisations automatiques de vente)
    if (fin.type === 'depense' && !fin.relatedSaleId) {
      if (expenseCategory !== 'all' && fin.category !== expenseCategory) continue;

      const siteEntry = siteAcc.get(fin.locationId);
      if (siteEntry) {
        siteEntry.depenses += fin.amount;
      }

      if (filters.scope !== 'all' && fin.locationId !== filters.scope) continue;

      filteredExpenses.push(fin);
      totalDepenses += fin.amount;
      const catPrev = expenseCatMap.get(fin.category);
      if (catPrev) {
        catPrev.count += 1;
        catPrev.amount += fin.amount;
      } else {
        expenseCatMap.set(fin.category, { count: 1, amount: fin.amount });
      }
    } else if (fin.type === 'apport_caisse') {
      if (filters.scope === 'all' || fin.locationId === filters.scope) {
        apportsCaisse += fin.amount;
      }
    } else if (fin.type === 'versement_banque') {
      if (filters.scope === 'all' || fin.locationId === filters.scope) {
        versementsBanque += fin.amount;
      }
    }
  }

  const totalCaAllSites = Array.from(siteAcc.values()).reduce(
    (sum, s) => sum + s.chiffreAffaires,
    0
  );

  const sitePerformance = Array.from(siteAcc.values()).map((s) => {
    const margeCommerciale = s.chiffreAffaires - s.cmv;
    const resultatOperationnel = margeCommerciale - s.depenses;
    return {
      ...s,
      margeCommerciale,
      margeRatePct: s.chiffreAffaires > 0 ? (margeCommerciale / s.chiffreAffaires) * 100 : 0,
      resultatOperationnel,
      shareOfCaPct: totalCaAllSites > 0 ? (s.chiffreAffaires / totalCaAllSites) * 100 : 0,
    };
  });

  const b1 = sitePerformance.find((s) => s.locationId === 'boutique_1')!;
  const b2 = sitePerformance.find((s) => s.locationId === 'boutique_2')!;
  const depotSummary = sitePerformance.find((s) => s.locationId === 'depot_principal')!;

  const boutiquesTotal = {
    salesCount: b1.salesCount + b2.salesCount,
    unitsSold: b1.unitsSold + b2.unitsSold,
    chiffreAffaires: b1.chiffreAffaires + b2.chiffreAffaires,
    cmv: b1.cmv + b2.cmv,
    margeCommerciale: b1.margeCommerciale + b2.margeCommerciale,
    depenses: b1.depenses + b2.depenses,
    resultatOperationnel: b1.resultatOperationnel + b2.resultatOperationnel,
  };

  const margeCommerciale = chiffreAffaires - coutMarchandisesVendues;
  const margeRatePct = chiffreAffaires > 0 ? (margeCommerciale / chiffreAffaires) * 100 : 0;
  const resultatOperationnel = margeCommerciale - totalDepenses;
  const soldeCaisseNet = encaissementsVentes + apportsCaisse - totalDepenses - versementsBanque;

  const productPerformance = Array.from(productPerfMap.values()).sort(
    (a, b) => b.revenue - a.revenue
  );

  const expensesByCategory: ExpenseCategoryBreakdown[] = Array.from(expenseCatMap.entries())
    .map(([category, data]) => ({
      category,
      count: data.count,
      amount: data.amount,
      sharePct: totalDepenses > 0 ? (data.amount / totalDepenses) * 100 : 0,
    }))
    .sort((a, b) => b.amount - a.amount);

  return {
    todayKey,
    weekRange,
    monthPrefix,
    todayRevenue,
    weekRevenue,
    monthRevenue,
    salesCount,
    unitsSold,
    chiffreAffaires,
    coutMarchandisesVendues,
    margeCommerciale,
    margeRatePct,
    totalDepenses,
    resultatOperationnel,
    isItemFiltered,
    encaissementsVentes,
    encaissementsByMethod,
    apportsCaisse,
    versementsBanque,
    soldeCaisseNet,
    sitePerformance,
    boutiquesTotal,
    depotSummary,
    productPerformance,
    expensesByCategory,
    filteredExpenses,
    filteredValidSales,
  };
}
