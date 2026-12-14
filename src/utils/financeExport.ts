import * as XLSX from 'xlsx';
import {
  FinanceEntry,
  LOCATION_LABELS,
  PAYMENT_METHOD_LABELS,
  PaymentMethod,
  UserLocationScope,
} from '../types';
import { formatDateFR, formatDateTimeFR, getAbidjanDateKey } from './format';
import { FinancialDashboardSnapshot, formatSalePaymentSummary } from './financeEngine';

function sanitizeFileDate(): string {
  return getAbidjanDateKey(new Date()) || 'export';
}

/**
 * Exporte le journal filtré des dépenses en fichier Excel (.xlsx) multi-onglets.
 */
export function exportExpensesToExcel(params: {
  expenses: FinanceEntry[];
  scope: UserLocationScope;
  categoryFilter: string;
}): void {
  const { expenses, scope, categoryFilter } = params;
  const wb = XLSX.utils.book_new();

  const rows = expenses.map((e) => ({
    'Référence': e.referenceNumber || e.id,
    'Date': formatDateFR(e.createdAt),
    'Date & Heure (Abidjan)': formatDateTimeFR(e.createdAt),
    'Emplacement': LOCATION_LABELS[e.locationId],
    'Catégorie': e.category,
    'Description': e.description,
    'Montant (FCFA)': e.amount,
    'Mode de règlement': e.paymentMethod ? PAYMENT_METHOD_LABELS[e.paymentMethod] : 'Espèces',
    'Auteur': e.createdByName,
    'Justificatif': e.receiptUrl ? 'Oui' : 'Non',
  }));

  const totalAmount = expenses.reduce((sum, e) => sum + e.amount, 0);
  rows.push({
    'Référence': 'TOTAL',
    'Date': '',
    'Date & Heure (Abidjan)': '',
    'Emplacement': LOCATION_LABELS[scope],
    'Catégorie': categoryFilter === 'all' ? 'Toutes catégories' : categoryFilter,
    'Description': `${expenses.length} dépense(s)`,
    'Montant (FCFA)': totalAmount,
    'Mode de règlement': '',
    'Auteur': '',
    'Justificatif': '',
  });

  const wsList = XLSX.utils.json_to_sheet(rows);
  wsList['!cols'] = [
    { wch: 18 },
    { wch: 12 },
    { wch: 20 },
    { wch: 18 },
    { wch: 22 },
    { wch: 36 },
    { wch: 16 },
    { wch: 18 },
    { wch: 22 },
    { wch: 12 },
  ];
  XLSX.utils.book_append_sheet(wb, wsList, 'Dépenses');

  // Feuille synthèse par site & catégorie
  const byCat = new Map<string, number>();
  for (const e of expenses) {
    byCat.set(e.category, (byCat.get(e.category) ?? 0) + e.amount);
  }
  const summaryRows = Array.from(byCat.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([cat, amt]) => ({
      'Catégorie': cat,
      'Total (FCFA)': amt,
      'Part (%)': totalAmount > 0 ? Number(((amt / totalAmount) * 100).toFixed(1)) : 0,
    }));
  const wsSummary = XLSX.utils.json_to_sheet(
    summaryRows.length > 0 ? summaryRows : [{ Catégorie: 'Aucune donnée', 'Total (FCFA)': 0, 'Part (%)': 0 }]
  );
  XLSX.utils.book_append_sheet(wb, wsSummary, 'Synthèse Catégories');

  XLSX.writeFile(wb, `GESTOCK_PRO_Depenses_${sanitizeFileDate()}.xlsx`);
}

/**
 * Exporte le tableau de bord financier complet en classeur Excel (.xlsx) à 5 onglets.
 */
export function exportFinancialDashboardToExcel(params: {
  snapshot: FinancialDashboardSnapshot;
  scope: UserLocationScope;
  dateFrom?: string;
  dateTo?: string;
  productCategory?: string;
  productLabel?: string;
}): void {
  const { snapshot, scope, dateFrom, dateTo, productCategory, productLabel } = params;
  const wb = XLSX.utils.book_new();

  // 1. Synthèse Financière (distinction stricte CA / Encaissements / Marge / Résultat)
  const summaryRows = [
    { Indicateur: 'Périmètre analysé', Valeur: LOCATION_LABELS[scope], Unité: '' },
    {
      Indicateur: 'Période filtrée',
      Valeur: `${dateFrom || 'Début'} → ${dateTo || "Aujourd'hui"}`,
      Unité: '',
    },
    {
      Indicateur: 'Filtre catégorie / article',
      Valeur: `${productCategory && productCategory !== 'all' ? productCategory : 'Toutes'} · ${productLabel || 'Tous les articles'}`,
      Unité: '',
    },
    { Indicateur: "Chiffre d'affaires du jour", Valeur: snapshot.todayRevenue, Unité: 'FCFA' },
    { Indicateur: "Chiffre d'affaires de la semaine", Valeur: snapshot.weekRevenue, Unité: 'FCFA' },
    { Indicateur: "Chiffre d'affaires du mois", Valeur: snapshot.monthRevenue, Unité: 'FCFA' },
    { Indicateur: "Chiffre d'affaires (période filtrée)", Valeur: snapshot.chiffreAffaires, Unité: 'FCFA' },
    {
      Indicateur: 'Coût des marchandises vendues (CMV historique)',
      Valeur: snapshot.coutMarchandisesVendues,
      Unité: 'FCFA',
    },
    { Indicateur: 'Marge commerciale (CA - CMV)', Valeur: snapshot.margeCommerciale, Unité: 'FCFA' },
    {
      Indicateur: 'Taux de marge commerciale',
      Valeur: Number(snapshot.margeRatePct.toFixed(2)),
      Unité: '%',
    },
    { Indicateur: 'Dépenses opérationnelles', Valeur: snapshot.totalDepenses, Unité: 'FCFA' },
    {
      Indicateur: 'Résultat opérationnel (Marge - Dépenses)',
      Valeur: snapshot.resultatOperationnel,
      Unité: 'FCFA',
    },
    {
      Indicateur: 'Encaissements sur ventes (Trésorerie)',
      Valeur: snapshot.encaissementsVentes,
      Unité: 'FCFA',
    },
    { Indicateur: 'Apports en caisse', Valeur: snapshot.apportsCaisse, Unité: 'FCFA' },
    { Indicateur: 'Versements en banque', Valeur: snapshot.versementsBanque, Unité: 'FCFA' },
    { Indicateur: 'Solde de caisse net', Valeur: snapshot.soldeCaisseNet, Unité: 'FCFA' },
  ];
  const wsSummary = XLSX.utils.json_to_sheet(summaryRows);
  wsSummary['!cols'] = [{ wch: 44 }, { wch: 24 }, { wch: 10 }];
  XLSX.utils.book_append_sheet(wb, wsSummary, 'Synthèse Financière');

  // 2. Performance par Site (Boutiques vs Dépôt)
  const siteRows = snapshot.sitePerformance.map((s) => ({
    'Emplacement': s.label,
    'Type': s.siteType === 'depot' ? 'Dépôt' : 'Boutique',
    'Nb Ventes': s.salesCount,
    'Unités Vendues': s.unitsSold,
    "Chiffre d'affaires (FCFA)": s.chiffreAffaires,
    'CMV Historique (FCFA)': s.cmv,
    'Marge Commerciale (FCFA)': s.margeCommerciale,
    'Marge (%)': Number(s.margeRatePct.toFixed(1)),
    'Dépenses (FCFA)': s.depenses,
    'Résultat Opérationnel (FCFA)': s.resultatOperationnel,
    'Part du CA (%)': Number(s.shareOfCaPct.toFixed(1)),
  }));
  const wsSites = XLSX.utils.json_to_sheet(siteRows);
  wsSites['!cols'] = [
    { wch: 20 },
    { wch: 12 },
    { wch: 12 },
    { wch: 14 },
    { wch: 22 },
    { wch: 20 },
    { wch: 22 },
    { wch: 12 },
    { wch: 16 },
    { wch: 24 },
    { wch: 14 },
  ];
  XLSX.utils.book_append_sheet(wb, wsSites, 'Performance Sites');

  // 3. Performance par Article
  const prodRows = snapshot.productPerformance.map((p) => ({
    'Référence': p.reference,
    'Article': p.name,
    'Catégorie': p.category,
    'Qté Vendue': p.quantitySold,
    "Chiffre d'affaires (FCFA)": p.revenue,
    'CMV Historique (FCFA)': p.cmv,
    'Marge Commerciale (FCFA)': p.margin,
    'Marge (%)': Number(p.marginPct.toFixed(1)),
  }));
  const wsProd = XLSX.utils.json_to_sheet(
    prodRows.length > 0
      ? prodRows
      : [{ Référence: 'Aucune vente sur la période', Article: '', Catégorie: '', 'Qté Vendue': 0, "Chiffre d'affaires (FCFA)": 0, 'CMV Historique (FCFA)': 0, 'Marge Commerciale (FCFA)': 0, 'Marge (%)': 0 }]
  );
  wsProd['!cols'] = [
    { wch: 14 },
    { wch: 30 },
    { wch: 18 },
    { wch: 12 },
    { wch: 22 },
    { wch: 20 },
    { wch: 22 },
    { wch: 12 },
  ];
  XLSX.utils.book_append_sheet(wb, wsProd, 'Articles & Marges');

  // 4. Encaissements par Mode de Paiement & Ventes
  const paymentRows = (Object.keys(PAYMENT_METHOD_LABELS) as PaymentMethod[]).map((method) => ({
    'Mode de paiement': PAYMENT_METHOD_LABELS[method],
    'Montant encaissé (FCFA)': snapshot.encaissementsByMethod[method] ?? 0,
    'Part (%)':
      snapshot.encaissementsVentes > 0
        ? Number((((snapshot.encaissementsByMethod[method] ?? 0) / snapshot.encaissementsVentes) * 100).toFixed(1))
        : 0,
  }));
  const wsPayments = XLSX.utils.json_to_sheet(paymentRows);
  XLSX.utils.book_append_sheet(wb, wsPayments, 'Modes de Paiement');

  // 5. Dépenses Opérationnelles
  const expenseRows = snapshot.filteredExpenses.map((e) => ({
    'Référence': e.referenceNumber || e.id,
    'Date & Heure': formatDateTimeFR(e.createdAt),
    'Emplacement': LOCATION_LABELS[e.locationId],
    'Catégorie': e.category,
    'Description': e.description,
    'Montant (FCFA)': e.amount,
    'Auteur': e.createdByName,
  }));
  const wsExpenses = XLSX.utils.json_to_sheet(
    expenseRows.length > 0
      ? expenseRows
      : [{ Référence: 'Aucune dépense sur la période', 'Date & Heure': '', Emplacement: '', Catégorie: '', Description: '', 'Montant (FCFA)': 0, Auteur: '' }]
  );
  XLSX.utils.book_append_sheet(wb, wsExpenses, 'Dépenses');

  // 6. Ventes Validées (sans transferts ni doublons)
  const saleRows = snapshot.filteredValidSales.map((s) => ({
    'N° Vente': s.saleNumber,
    'Date & Heure': formatDateTimeFR(s.createdAt),
    'Emplacement': LOCATION_LABELS[s.locationId],
    'Vendeur': s.sellerName,
    'Montant CA (FCFA)': s.totalAmount,
    'Paiement': formatSalePaymentSummary(s),
    'Client': s.customerName || 'Client comptoir',
  }));
  const wsSales = XLSX.utils.json_to_sheet(
    saleRows.length > 0
      ? saleRows
      : [{ 'N° Vente': 'Aucune vente sur la période', 'Date & Heure': '', Emplacement: '', Vendeur: '', 'Montant CA (FCFA)': 0, Paiement: '', Client: '' }]
  );
  XLSX.utils.book_append_sheet(wb, wsSales, 'Ventes Validées');

  XLSX.writeFile(wb, `GESTOCK_PRO_Finances_${sanitizeFileDate()}.xlsx`);
}
