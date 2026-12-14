import React, { useMemo, useState } from 'react';
import {
  ArrowDownRight,
  ArrowUpRight,
  Building2,
  Download,
  ExternalLink,
  FileText,
  Info,
  Plus,
  Printer,
  Store,
  Trash2,
  Wallet,
  Warehouse,
  X,
} from 'lucide-react';
import { ConfirmModal } from '../components/ConfirmModal';
import { DataColumn, DataTable } from '../components/DataTable';
import { createFinanceEntry, deleteFinanceEntry } from '../services/firestoreService';
import {
  Category,
  FINANCE_TYPE_LABELS,
  FinanceEntry,
  FinanceEntryType,
  LOCATION_LABELS,
  LocationId,
  LocationInfo,
  PAYMENT_METHOD_LABELS,
  PaymentMethod,
  Product,
  Sale,
  UserLocationScope,
  UserProfile,
} from '../types';
import {
  EXPENSE_CATEGORIES,
  TREASURY_CATEGORIES,
  canActorRecordFinanceAtLocation,
  computeFinancialDashboardSnapshot,
  getAbidjanMonthPrefix,
  getAbidjanWeekRange,
} from '../utils/financeEngine';
import { exportFinancialDashboardToExcel } from '../utils/financeExport';
import { formatDateTimeFR, formatFCFA, getAbidjanDateKey } from '../utils/format';

interface FinancesModuleProps {
  profile: UserProfile;
  finances: FinanceEntry[];
  sales: Sale[];
  products: Product[];
  categories: Category[];
  locations: LocationInfo[];
  loading: boolean;
}

export const FinancesModule: React.FC<FinancesModuleProps> = ({
  profile,
  finances,
  sales,
  products,
  categories,
  locations,
  loading,
}) => {
  const isGlobal = profile.role === 'super_admin' || profile.role === 'manager';
  const fixedLocation: LocationId =
    profile.role === 'vendeur_depot'
      ? 'depot_principal'
      : profile.locationId === 'boutique_1' || profile.locationId === 'boutique_2'
        ? profile.locationId
        : 'depot_principal';

  // Filtres analytiques
  const [siteFilter, setSiteFilter] = useState<UserLocationScope>(
    isGlobal ? 'all' : fixedLocation
  );
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [productCategoryFilter, setProductCategoryFilter] = useState<string>('all');
  const [productIdFilter, setProductIdFilter] = useState<string>('all');
  const [expenseCategoryFilter, setExpenseCategoryFilter] = useState<string>('all');

  // Filtres du grand livre
  const [ledgerTypeFilter, setLedgerTypeFilter] = useState<'all' | FinanceEntryType>('all');
  const [search, setSearch] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  // Modal nouveau mouvement financier
  const [showModal, setShowModal] = useState(false);
  const [entryLocation, setEntryLocation] = useState<LocationId>(fixedLocation);
  const [entryType, setEntryType] = useState<FinanceEntryType>('depense');
  const [category, setCategory] = useState<string>(EXPENSE_CATEGORIES[2]);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('especes');
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  // Suppression (Manager / Super Admin)
  const [deleteTarget, setDeleteTarget] = useState<FinanceEntry | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Rapport PDF (A4)
  const [printOpen, setPrintOpen] = useState(false);

  const effectiveScope: UserLocationScope = isGlobal ? siteFilter : fixedLocation;

  const locationLabelMap = useMemo(() => {
    const map: Record<LocationId, string> = { ...LOCATION_LABELS };
    for (const loc of locations) {
      if (loc.name) map[loc.id] = loc.name;
    }
    return map;
  }, [locations]);

  const productCategoryOptions = useMemo(() => {
    const set = new Set<string>();
    for (const c of categories) {
      if (c.isActive) set.add(c.name);
    }
    for (const p of products) {
      if (p.category) set.add(p.category);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'fr'));
  }, [categories, products]);

  const selectableProducts = useMemo(() => {
    return products
      .filter(
        (p) => productCategoryFilter === 'all' || p.category === productCategoryFilter
      )
      .sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  }, [products, productCategoryFilter]);

  const expenseCategoryOptions = useMemo(() => {
    const set = new Set<string>(EXPENSE_CATEGORIES);
    for (const f of finances) {
      if (f.type === 'depense' && !f.relatedSaleId && f.category) {
        set.add(f.category);
      }
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'fr'));
  }, [finances]);

  const snapshot = useMemo(
    () =>
      computeFinancialDashboardSnapshot({
        sales,
        finances,
        products,
        filters: {
          scope: effectiveScope,
          dateFrom,
          dateTo,
          productCategory: productCategoryFilter,
          productId: productIdFilter,
          expenseCategory: expenseCategoryFilter,
        },
      }),
    [
      sales,
      finances,
      products,
      effectiveScope,
      dateFrom,
      dateTo,
      productCategoryFilter,
      productIdFilter,
      expenseCategoryFilter,
    ]
  );

  // Grand livre filtré (inclut recettes, dépenses, apports, versements)
  const ledgerEntries = useMemo(() => {
    const q = search.trim().toLowerCase();
    return finances.filter((f) => {
      if (effectiveScope !== 'all' && f.locationId !== effectiveScope) return false;
      if (ledgerTypeFilter !== 'all' && f.type !== ledgerTypeFilter) return false;
      if (expenseCategoryFilter !== 'all' && f.type === 'depense' && f.category !== expenseCategoryFilter) {
        return false;
      }
      if (dateFrom || dateTo) {
        const key = getAbidjanDateKey(f.createdAt);
        if (!key) return false;
        if (dateFrom && key < dateFrom) return false;
        if (dateTo && key > dateTo) return false;
      }
      if (
        q &&
        !(f.referenceNumber || f.id).toLowerCase().includes(q) &&
        !f.description.toLowerCase().includes(q) &&
        !f.category.toLowerCase().includes(q) &&
        !f.createdByName.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [
    finances,
    effectiveScope,
    ledgerTypeFilter,
    expenseCategoryFilter,
    dateFrom,
    dateTo,
    search,
  ]);

  const selectedProductLabel = useMemo(() => {
    if (productIdFilter === 'all') return 'Tous les articles';
    const found = products.find((p) => p.id === productIdFilter);
    return found ? `${found.reference} — ${found.name}` : 'Article sélectionné';
  }, [products, productIdFilter]);

  const canCreateEntry = canActorRecordFinanceAtLocation(
    profile,
    isGlobal ? entryLocation : fixedLocation
  );

  const handleConfirmCreate = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      const targetLoc = isGlobal ? entryLocation : fixedLocation;
      const refNum = await createFinanceEntry(profile, {
        locationId: targetLoc,
        type: entryType,
        category,
        amount: Number(amount),
        paymentMethod,
        description,
        receiptFile,
      });
      setConfirmOpen(false);
      setShowModal(false);
      setAmount('');
      setDescription('');
      setReceiptFile(null);
      setFeedback({
        type: 'success',
        text: `Mouvement ${refNum} enregistré (${FINANCE_TYPE_LABELS[entryType]} · ${formatFCFA(Number(amount))}).`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erreur lors de l’enregistrement.',
      });
      setConfirmOpen(false);
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setFeedback(null);
    try {
      await deleteFinanceEntry(
        profile,
        deleteTarget.id,
        deleteTarget.locationId,
        `${deleteTarget.referenceNumber || ''} ${FINANCE_TYPE_LABELS[deleteTarget.type]} (${formatFCFA(deleteTarget.amount)})`
      );
      setDeleteTarget(null);
      setFeedback({ type: 'success', text: 'Écriture financière supprimée.' });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erreur lors de la suppression.',
      });
    } finally {
      setDeleting(false);
    }
  };

  const todayKey = getAbidjanDateKey(new Date());
  const weekRange = getAbidjanWeekRange(new Date());
  const monthPrefix = getAbidjanMonthPrefix(new Date());

  const ledgerColumns: DataColumn<FinanceEntry>[] = [
    {
      key: 'ref',
      header: 'Référence & Date',
      render: (f) => (
        <div>
          <p className="font-mono text-xs font-bold text-[#0F2747]">
            {f.referenceNumber || (f.relatedSaleId ? 'VNT-AUTO' : 'FIN-HIST')}
          </p>
          <p className="font-mono text-[11px] text-slate-500">{formatDateTimeFR(f.createdAt)}</p>
        </div>
      ),
    },
    {
      key: 'site',
      header: 'Emplacement',
      render: (f) => (
        <span className="text-xs font-semibold text-slate-800">
          {locationLabelMap[f.locationId]}
        </span>
      ),
    },
    {
      key: 'type',
      header: 'Nature & Catégorie',
      render: (f) => (
        <div className="max-w-xs">
          <p
            className={`text-xs font-semibold ${
              f.type === 'recette_vente' || f.type === 'apport_caisse'
                ? 'text-blue-700'
                : 'text-red-600'
            }`}
          >
            {FINANCE_TYPE_LABELS[f.type]} · {f.category}
          </p>
          <p className="text-xs text-slate-600">{f.description}</p>
          {f.paymentMethod && (
            <p className="text-[11px] text-slate-400">
              Mode : {PAYMENT_METHOD_LABELS[f.paymentMethod]}
            </p>
          )}
        </div>
      ),
    },
    {
      key: 'amount',
      header: 'Montant (FCFA)',
      align: 'right',
      render: (f) => {
        const isInflow = f.type === 'recette_vente' || f.type === 'apport_caisse';
        return (
          <span
            className={`font-mono text-sm font-bold tabular-nums ${
              isInflow ? 'text-blue-800' : 'text-red-600'
            }`}
          >
            {isInflow ? '+' : '-'}
            {formatFCFA(f.amount)}
          </span>
        );
      },
    },
    {
      key: 'author',
      header: 'Auteur / Justificatif',
      render: (f) => (
        <div className="text-xs text-slate-600">
          <p className="font-medium text-slate-800">{f.createdByName}</p>
          {f.receiptUrl && (
            <a
              href={f.receiptUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-blue-700 hover:underline"
            >
              Justificatif <ExternalLink className="h-3 w-3" />
            </a>
          )}
        </div>
      ),
    },
    ...(isGlobal
      ? ([
          {
            key: 'actions',
            header: 'Actions',
            align: 'right',
            render: (f: FinanceEntry) =>
              !f.relatedSaleId ? (
                <button
                  type="button"
                  onClick={() => setDeleteTarget(f)}
                  className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-red-50 px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-100"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Supprimer
                </button>
              ) : (
                <span className="text-xs text-slate-400">Lié à une vente</span>
              ),
          },
        ] as DataColumn<FinanceEntry>[])
      : []),
  ];

  const hasActiveFilters =
    Boolean(dateFrom) ||
    Boolean(dateTo) ||
    (isGlobal && siteFilter !== 'all') ||
    productCategoryFilter !== 'all' ||
    productIdFilter !== 'all' ||
    expenseCategoryFilter !== 'all';

  return (
    <div className="space-y-6">
      <div className={printOpen ? 'no-print space-y-6' : 'space-y-6'}>
        {/* En-tête & Exports */}
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2 className="text-xl font-bold text-slate-900">
              Finances, Marges &amp; Trésorerie (FCFA)
            </h2>
            <p className="mt-0.5 text-sm text-slate-600">
              Compte de résultat commercial (CA, CMV historique, Marge, Résultat opérationnel) et suivi de trésorerie par site.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() =>
                exportFinancialDashboardToExcel({
                  snapshot,
                  scope: effectiveScope,
                  dateFrom,
                  dateTo,
                  productCategory: productCategoryFilter,
                  productLabel: selectedProductLabel,
                })
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <Download className="h-3.5 w-3.5 text-blue-700" />
              Exporter Excel
            </button>
            <button
              type="button"
              onClick={() => setPrintOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <FileText className="h-3.5 w-3.5 text-red-600" />
              Rapport PDF
            </button>
            {canCreateEntry && (
              <button
                type="button"
                onClick={() => {
                  setEntryLocation(fixedLocation);
                  setEntryType('depense');
                  setCategory(EXPENSE_CATEGORIES[2]);
                  setPaymentMethod('especes');
                  setShowModal(true);
                }}
                className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-blue-800 whitespace-nowrap shrink-0"
              >
                <Plus className="h-4 w-4" />
                Nouveau mouvement
              </button>
            )}
          </div>
        </div>

        {/* Barre de filtres multi-axes */}
        <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-xs font-semibold text-slate-500">Période rapide :</span>
              <button
                type="button"
                onClick={() => {
                  setDateFrom('');
                  setDateTo('');
                }}
                className={`rounded-md px-2.5 py-1 text-xs font-medium ${
                  !dateFrom && !dateTo
                    ? 'bg-blue-700 text-white'
                    : 'border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                }`}
              >
                Tout
              </button>
              <button
                type="button"
                onClick={() => {
                  setDateFrom(todayKey);
                  setDateTo(todayKey);
                }}
                className={`rounded-md px-2.5 py-1 text-xs font-medium ${
                  dateFrom === todayKey && dateTo === todayKey
                    ? 'bg-blue-700 text-white'
                    : 'border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                }`}
              >
                Aujourd’hui
              </button>
              <button
                type="button"
                onClick={() => {
                  setDateFrom(weekRange.startKey);
                  setDateTo(weekRange.endKey);
                }}
                className={`rounded-md px-2.5 py-1 text-xs font-medium ${
                  dateFrom === weekRange.startKey && dateTo === weekRange.endKey
                    ? 'bg-blue-700 text-white'
                    : 'border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                }`}
              >
                Cette semaine
              </button>
              <button
                type="button"
                onClick={() => {
                  setDateFrom(`${monthPrefix}-01`);
                  setDateTo(todayKey);
                }}
                className={`rounded-md px-2.5 py-1 text-xs font-medium ${
                  dateFrom === `${monthPrefix}-01` && dateTo === todayKey
                    ? 'bg-blue-700 text-white'
                    : 'border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                }`}
              >
                Ce mois
              </button>
            </div>

            {hasActiveFilters && (
              <button
                type="button"
                onClick={() => {
                  if (isGlobal) setSiteFilter('all');
                  setDateFrom('');
                  setDateTo('');
                  setProductCategoryFilter('all');
                  setProductIdFilter('all');
                  setExpenseCategoryFilter('all');
                }}
                className="text-xs font-semibold text-red-600 hover:underline"
              >
                Réinitialiser les filtres
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-6">
            <div>
              <label className="block text-[11px] font-semibold text-slate-500">Du</label>
              <input
                type="date"
                aria-label="Date de début"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-500">Au</label>
              <input
                type="date"
                aria-label="Date de fin"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-500">
                Boutique / Site
              </label>
              {isGlobal ? (
                <select
                  aria-label="Filtrer par site"
                  value={siteFilter}
                  onChange={(e) => setSiteFilter(e.target.value as UserLocationScope)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800"
                >
                  <option value="all">Tous les emplacements</option>
                  <option value="boutique_1">{locationLabelMap.boutique_1}</option>
                  <option value="boutique_2">{locationLabelMap.boutique_2}</option>
                  <option value="depot_principal">{locationLabelMap.depot_principal}</option>
                </select>
              ) : (
                <div className="mt-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-700">
                  {locationLabelMap[fixedLocation]}
                </div>
              )}
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-500">
                Catégorie article
              </label>
              <select
                aria-label="Filtrer par catégorie d'article"
                value={productCategoryFilter}
                onChange={(e) => {
                  setProductCategoryFilter(e.target.value);
                  setProductIdFilter('all');
                }}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
              >
                <option value="all">Toutes catégories</option>
                {productCategoryOptions.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-500">Article</label>
              <select
                aria-label="Filtrer par article"
                value={productIdFilter}
                onChange={(e) => setProductIdFilter(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
              >
                <option value="all">Tous les articles</option>
                {selectableProducts.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.reference} — {p.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-500">
                Catégorie dépense
              </label>
              <select
                aria-label="Filtrer par catégorie de dépense"
                value={expenseCategoryFilter}
                onChange={(e) => setExpenseCategoryFilter(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
              >
                <option value="all">Toutes dépenses</option>
                {expenseCategoryOptions.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {/* Bandeau Chiffre d'affaires du jour / semaine / mois */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-semibold text-slate-500">Chiffre d’affaires du jour</p>
            <p className="mt-1.5 font-mono text-xl font-bold text-[#0F2747] tabular-nums">
              {formatFCFA(snapshot.todayRevenue)}
            </p>
            <p className="mt-1 text-[11px] text-slate-500">
              {locationLabelMap[effectiveScope === 'all' ? 'depot_principal' : effectiveScope] &&
                (effectiveScope === 'all'
                  ? 'Consolidé tous emplacements'
                  : locationLabelMap[effectiveScope])}{' '}
              · hors transferts
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-semibold text-slate-500">
              Chiffre d’affaires de la semaine
            </p>
            <p className="mt-1.5 font-mono text-xl font-bold text-blue-800 tabular-nums">
              {formatFCFA(snapshot.weekRevenue)}
            </p>
            <p className="mt-1 font-mono text-[11px] text-slate-500">
              {weekRange.startKey} → {weekRange.endKey}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-semibold text-slate-500">Chiffre d’affaires du mois</p>
            <p className="mt-1.5 font-mono text-xl font-bold text-blue-800 tabular-nums">
              {formatFCFA(snapshot.monthRevenue)}
            </p>
            <p className="mt-1 font-mono text-[11px] text-slate-500">
              Mois {monthPrefix} · ventes validées
            </p>
          </div>
        </div>

        {/* Compte de Résultat Analytique (CA -> CMV -> Marge -> Dépenses -> Résultat) */}
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex flex-col gap-1 border-b border-slate-200 pb-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Compte de résultat opérationnel (période filtrée)
              </h3>
              <p className="text-xs text-slate-500">
                CMV basé sur le prix d’achat unitaire historique figé au moment de chaque vente. Transferts exclus.
              </p>
            </div>
            <span className="font-mono text-xs font-semibold text-slate-600 tabular-nums">
              {snapshot.salesCount} vente(s) · {snapshot.unitsSold.toLocaleString('fr-FR')} unité(s)
            </span>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
            <div className="rounded-lg border border-blue-200 bg-blue-50/40 p-3.5">
              <p className="text-[11px] font-semibold text-blue-900">1. Chiffre d’affaires (CA)</p>
              <p className="mt-1 font-mono text-lg font-bold text-blue-800 tabular-nums">
                {formatFCFA(snapshot.chiffreAffaires)}
              </p>
              <p className="mt-1 text-[11px] text-slate-600">Somme des ventes validées</p>
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5">
              <p className="text-[11px] font-semibold text-slate-600">
                2. Coût des marchandises vendues
              </p>
              <p className="mt-1 font-mono text-lg font-bold text-slate-900 tabular-nums">
                {formatFCFA(snapshot.coutMarchandisesVendues)}
              </p>
              <p className="mt-1 text-[11px] text-slate-500">Qté × Coût d’achat historique</p>
            </div>

            <div className="rounded-lg border border-blue-200 bg-white p-3.5">
              <p className="text-[11px] font-semibold text-slate-600">
                3. Marge commerciale (CA − CMV)
              </p>
              <p
                className={`mt-1 font-mono text-lg font-bold tabular-nums ${
                  snapshot.margeCommerciale < 0 ? 'text-red-600' : 'text-blue-800'
                }`}
              >
                {formatFCFA(snapshot.margeCommerciale)}
              </p>
              <p className="mt-1 font-mono text-[11px] font-semibold text-slate-600 tabular-nums">
                Taux de marge : {snapshot.margeRatePct.toFixed(1)} %
              </p>
            </div>

            <div className="rounded-lg border border-red-200 bg-red-50/40 p-3.5">
              <p className="text-[11px] font-semibold text-red-800">
                4. Dépenses opérationnelles
              </p>
              <p className="mt-1 font-mono text-lg font-bold text-red-600 tabular-nums">
                -{formatFCFA(snapshot.totalDepenses)}
              </p>
              <p className="mt-1 text-[11px] text-slate-600">
                {snapshot.filteredExpenses.length} charge(s) enregistrée(s)
              </p>
            </div>

            <div
              className={`rounded-lg border p-3.5 ${
                snapshot.resultatOperationnel < 0
                  ? 'border-red-300 bg-red-50'
                  : 'border-[#0F2747] bg-[#0F2747] text-white'
              }`}
            >
              <div className="flex items-center justify-between">
                <p
                  className={`text-[11px] font-semibold ${
                    snapshot.resultatOperationnel < 0 ? 'text-red-800' : 'text-blue-200'
                  }`}
                >
                  5. Résultat opérationnel
                </p>
                {snapshot.resultatOperationnel >= 0 ? (
                  <ArrowUpRight className="h-4 w-4 text-blue-300" />
                ) : (
                  <ArrowDownRight className="h-4 w-4 text-red-600" />
                )}
              </div>
              <p
                className={`mt-1 font-mono text-lg font-bold tabular-nums ${
                  snapshot.resultatOperationnel < 0 ? 'text-red-700' : 'text-white'
                }`}
              >
                {formatFCFA(snapshot.resultatOperationnel)}
              </p>
              <p
                className={`mt-1 text-[11px] ${
                  snapshot.resultatOperationnel < 0 ? 'text-red-700' : 'text-blue-200'
                }`}
              >
                Marge commerciale − Dépenses
              </p>
            </div>
          </div>

          {snapshot.isItemFiltered && (
            <div className="mt-3 flex items-start gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-900">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-blue-700" />
              <span>
                Filtre par catégorie ou article actif : le Chiffre d’affaires, le CMV et la Marge sont calculés uniquement sur les lignes d’articles sélectionnées, tandis que les Dépenses restent imputées à l’emplacement entier.
              </span>
            </div>
          )}
        </div>

        {/* Distinction stricte Encaissements & Trésorerie vs CA et Bénéfice */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="rounded-xl border border-slate-200 bg-white p-5 lg:col-span-7">
            <div className="border-b border-slate-200 pb-3">
              <h3 className="text-sm font-bold text-slate-900">
                Encaissements par mode de paiement
              </h3>
              <p className="text-xs text-slate-500">
                Ventilation réelle des paiements reçus sur les ventes validées (y compris paiements mixtes).
              </p>
            </div>
            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
              {(Object.keys(PAYMENT_METHOD_LABELS) as PaymentMethod[]).map((method) => {
                const amt = snapshot.encaissementsByMethod[method] ?? 0;
                const pct =
                  snapshot.encaissementsVentes > 0
                    ? (amt / snapshot.encaissementsVentes) * 100
                    : 0;
                return (
                  <div
                    key={method}
                    className="rounded-lg border border-slate-200 bg-slate-50 p-3"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-slate-700">
                        {PAYMENT_METHOD_LABELS[method]}
                      </span>
                      <span className="font-mono text-xs font-semibold text-blue-800 tabular-nums">
                        {pct.toFixed(1)} %
                      </span>
                    </div>
                    <p className="mt-1 font-mono text-base font-bold text-slate-900 tabular-nums">
                      {formatFCFA(amt)}
                    </p>
                    <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
                      <div
                        className="h-full bg-blue-700"
                        style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 lg:col-span-5">
            <div className="border-b border-slate-200 pb-3">
              <h3 className="text-sm font-bold text-slate-900">
                Trésorerie &amp; Solde de caisse net
              </h3>
              <p className="text-xs text-slate-500">
                Flux réels de caisse (distincts du Chiffre d’affaires et du Bénéfice comptable).
              </p>
            </div>
            <dl className="mt-4 space-y-2.5 text-xs">
              <div className="flex items-center justify-between">
                <dt className="text-slate-600">Encaissements sur ventes</dt>
                <dd className="font-mono font-semibold text-blue-800 tabular-nums">
                  +{formatFCFA(snapshot.encaissementsVentes)}
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-slate-600">Apports en caisse</dt>
                <dd className="font-mono font-semibold text-blue-700 tabular-nums">
                  +{formatFCFA(snapshot.apportsCaisse)}
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-slate-600">Dépenses opérationnelles décaissées</dt>
                <dd className="font-mono font-semibold text-red-600 tabular-nums">
                  -{formatFCFA(snapshot.totalDepenses)}
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-slate-600">Versements en banque</dt>
                <dd className="font-mono font-semibold text-slate-800 tabular-nums">
                  -{formatFCFA(snapshot.versementsBanque)}
                </dd>
              </div>
              <div className="flex items-center justify-between border-t border-slate-200 pt-2.5 text-sm font-bold">
                <dt className="text-slate-900">Solde de caisse net disponible</dt>
                <dd
                  className={`font-mono tabular-nums ${
                    snapshot.soldeCaisseNet < 0 ? 'text-red-600' : 'text-[#0F2747]'
                  }`}
                >
                  {formatFCFA(snapshot.soldeCaisseNet)}
                </dd>
              </div>
            </dl>
          </div>
        </div>

        {/* Performance comparée Boutiques vs Dépôt Principal */}
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex flex-col gap-1 border-b border-slate-200 pb-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Performance des Boutiques vs Dépôt Principal
              </h3>
              <p className="text-xs text-slate-500">
                Distinction stricte entre les ventes commerciales des boutiques et les ventes directes du Dépôt (les transferts internes ne sont pas comptés).
              </p>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-3">
            {snapshot.sitePerformance.map((site) => {
              const Icon = site.siteType === 'depot' ? Warehouse : Store;
              return (
                <div
                  key={site.locationId}
                  className={`rounded-xl border p-4 ${
                    site.siteType === 'depot'
                      ? 'border-slate-300 bg-slate-50/70'
                      : 'border-blue-200 bg-blue-50/20'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Icon
                        className={`h-4 w-4 ${
                          site.siteType === 'depot' ? 'text-slate-700' : 'text-blue-700'
                        }`}
                      />
                      <span className="text-sm font-bold text-slate-900">
                        {locationLabelMap[site.locationId]}
                      </span>
                    </div>
                    <span className="font-mono text-xs font-semibold text-slate-500 tabular-nums">
                      {site.shareOfCaPct.toFixed(1)} % du CA
                    </span>
                  </div>
                  <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
                    <div>
                      <span className="text-slate-500">Chiffre d’affaires</span>
                      <p className="font-mono font-bold text-blue-800 tabular-nums">
                        {formatFCFA(site.chiffreAffaires)}
                      </p>
                    </div>
                    <div>
                      <span className="text-slate-500">Marge commerciale</span>
                      <p className="font-mono font-bold text-slate-900 tabular-nums">
                        {formatFCFA(site.margeCommerciale)}
                      </p>
                    </div>
                    <div>
                      <span className="text-slate-500">Dépenses</span>
                      <p className="font-mono font-semibold text-red-600 tabular-nums">
                        -{formatFCFA(site.depenses)}
                      </p>
                    </div>
                    <div>
                      <span className="text-slate-500">Résultat op.</span>
                      <p
                        className={`font-mono font-bold tabular-nums ${
                          site.resultatOperationnel < 0 ? 'text-red-600' : 'text-[#0F2747]'
                        }`}
                      >
                        {formatFCFA(site.resultatOperationnel)}
                      </p>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-3 py-2.5">Emplacement</th>
                  <th className="px-3 py-2.5 text-right">Ventes</th>
                  <th className="px-3 py-2.5 text-right">Unités</th>
                  <th className="px-3 py-2.5 text-right">CA (FCFA)</th>
                  <th className="px-3 py-2.5 text-right">CMV hist.</th>
                  <th className="px-3 py-2.5 text-right">Marge</th>
                  <th className="px-3 py-2.5 text-right">Marge %</th>
                  <th className="px-3 py-2.5 text-right">Dépenses</th>
                  <th className="px-3 py-2.5 text-right">Résultat op.</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {snapshot.sitePerformance
                  .filter((s) => s.siteType === 'boutique')
                  .map((s) => (
                    <tr key={s.locationId} className="hover:bg-slate-50">
                      <td className="px-3 py-2 font-semibold text-slate-900">
                        {locationLabelMap[s.locationId]}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">
                        {s.salesCount}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">
                        {s.unitsSold}
                      </td>
                      <td className="px-3 py-2 text-right font-mono font-semibold text-blue-800 tabular-nums">
                        {formatFCFA(s.chiffreAffaires)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-slate-700 tabular-nums">
                        {formatFCFA(s.cmv)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono font-semibold text-slate-900 tabular-nums">
                        {formatFCFA(s.margeCommerciale)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">
                        {s.margeRatePct.toFixed(1)} %
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-red-600 tabular-nums">
                        -{formatFCFA(s.depenses)}
                      </td>
                      <td
                        className={`px-3 py-2 text-right font-mono font-bold tabular-nums ${
                          s.resultatOperationnel < 0 ? 'text-red-600' : 'text-[#0F2747]'
                        }`}
                      >
                        {formatFCFA(s.resultatOperationnel)}
                      </td>
                    </tr>
                  ))}
                <tr className="border-t border-blue-200 bg-blue-50/40 font-semibold">
                  <td className="px-3 py-2 text-blue-900 flex items-center gap-1.5">
                    <Building2 className="h-3.5 w-3.5 text-blue-700" />
                    Sous-total Boutiques (B1 + B2)
                  </td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums">
                    {snapshot.boutiquesTotal.salesCount}
                  </td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums">
                    {snapshot.boutiquesTotal.unitsSold}
                  </td>
                  <td className="px-3 py-2 text-right font-mono text-blue-800 tabular-nums">
                    {formatFCFA(snapshot.boutiquesTotal.chiffreAffaires)}
                  </td>
                  <td className="px-3 py-2 text-right font-mono text-slate-700 tabular-nums">
                    {formatFCFA(snapshot.boutiquesTotal.cmv)}
                  </td>
                  <td className="px-3 py-2 text-right font-mono text-slate-900 tabular-nums">
                    {formatFCFA(snapshot.boutiquesTotal.margeCommerciale)}
                  </td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums">
                    {snapshot.boutiquesTotal.chiffreAffaires > 0
                      ? (
                          (snapshot.boutiquesTotal.margeCommerciale /
                            snapshot.boutiquesTotal.chiffreAffaires) *
                          100
                        ).toFixed(1)
                      : '0.0'}{' '}
                    %
                  </td>
                  <td className="px-3 py-2 text-right font-mono text-red-600 tabular-nums">
                    -{formatFCFA(snapshot.boutiquesTotal.depenses)}
                  </td>
                  <td
                    className={`px-3 py-2 text-right font-mono font-bold tabular-nums ${
                      snapshot.boutiquesTotal.resultatOperationnel < 0
                        ? 'text-red-600'
                        : 'text-[#0F2747]'
                    }`}
                  >
                    {formatFCFA(snapshot.boutiquesTotal.resultatOperationnel)}
                  </td>
                </tr>
                <tr className="bg-slate-50 font-semibold">
                  <td className="px-3 py-2 text-slate-900">
                    {locationLabelMap.depot_principal} (Ventes directes)
                  </td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums">
                    {snapshot.depotSummary.salesCount}
                  </td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums">
                    {snapshot.depotSummary.unitsSold}
                  </td>
                  <td className="px-3 py-2 text-right font-mono text-blue-800 tabular-nums">
                    {formatFCFA(snapshot.depotSummary.chiffreAffaires)}
                  </td>
                  <td className="px-3 py-2 text-right font-mono text-slate-700 tabular-nums">
                    {formatFCFA(snapshot.depotSummary.cmv)}
                  </td>
                  <td className="px-3 py-2 text-right font-mono text-slate-900 tabular-nums">
                    {formatFCFA(snapshot.depotSummary.margeCommerciale)}
                  </td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums">
                    {snapshot.depotSummary.margeRatePct.toFixed(1)} %
                  </td>
                  <td className="px-3 py-2 text-right font-mono text-red-600 tabular-nums">
                    -{formatFCFA(snapshot.depotSummary.depenses)}
                  </td>
                  <td
                    className={`px-3 py-2 text-right font-mono font-bold tabular-nums ${
                      snapshot.depotSummary.resultatOperationnel < 0
                        ? 'text-red-600'
                        : 'text-[#0F2747]'
                    }`}
                  >
                    {formatFCFA(snapshot.depotSummary.resultatOperationnel)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        {/* Analyse par Article & Catégories de dépenses */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="rounded-xl border border-slate-200 bg-white p-5 lg:col-span-7">
            <div className="border-b border-slate-200 pb-3">
              <h3 className="text-sm font-bold text-slate-900">
                Rentabilité par article (CMV historique)
              </h3>
              <p className="text-xs text-slate-500">
                Classement des articles vendus sur le périmètre sélectionné.
              </p>
            </div>
            {snapshot.productPerformance.length === 0 ? (
              <p className="py-8 text-center text-xs text-slate-500">
                Aucune vente d’article ne correspond aux filtres sélectionnés.
              </p>
            ) : (
              <div className="mt-3 max-h-80 overflow-auto">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 border-b border-slate-200 bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-2.5 py-2">Article</th>
                      <th className="px-2.5 py-2 text-right">Qté</th>
                      <th className="px-2.5 py-2 text-right">CA</th>
                      <th className="px-2.5 py-2 text-right">CMV hist.</th>
                      <th className="px-2.5 py-2 text-right">Marge</th>
                      <th className="px-2.5 py-2 text-right">%</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {snapshot.productPerformance.slice(0, 20).map((row) => (
                      <tr key={row.productId} className="hover:bg-slate-50">
                        <td className="px-2.5 py-2">
                          <p className="font-semibold text-slate-900">{row.name}</p>
                          <p className="font-mono text-[11px] text-slate-500">
                            {row.reference} · {row.category}
                          </p>
                        </td>
                        <td className="px-2.5 py-2 text-right font-mono tabular-nums">
                          {row.quantitySold}
                        </td>
                        <td className="px-2.5 py-2 text-right font-mono text-blue-800 tabular-nums">
                          {formatFCFA(row.revenue)}
                        </td>
                        <td className="px-2.5 py-2 text-right font-mono text-slate-600 tabular-nums">
                          {formatFCFA(row.cmv)}
                        </td>
                        <td
                          className={`px-2.5 py-2 text-right font-mono font-semibold tabular-nums ${
                            row.margin < 0 ? 'text-red-600' : 'text-slate-900'
                          }`}
                        >
                          {formatFCFA(row.margin)}
                        </td>
                        <td className="px-2.5 py-2 text-right font-mono text-slate-600 tabular-nums">
                          {row.marginPct.toFixed(1)} %
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 lg:col-span-5">
            <div className="border-b border-slate-200 pb-3">
              <h3 className="text-sm font-bold text-slate-900">
                Répartition des dépenses par catégorie
              </h3>
              <p className="text-xs text-slate-500">
                Charges opérationnelles sur le périmètre et la période filtrés.
              </p>
            </div>
            {snapshot.expensesByCategory.length === 0 ? (
              <p className="py-8 text-center text-xs text-slate-500">
                Aucune dépense opérationnelle sur cette période.
              </p>
            ) : (
              <div className="mt-4 space-y-3">
                {snapshot.expensesByCategory.map((cat) => (
                  <div key={cat.category} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-slate-800">
                        {cat.category}{' '}
                        <span className="font-normal text-slate-500">({cat.count})</span>
                      </span>
                      <span className="font-mono font-bold text-red-600 tabular-nums">
                        {formatFCFA(cat.amount)}{' '}
                        <span className="text-[11px] font-normal text-slate-500">
                          ({cat.sharePct.toFixed(1)} %)
                        </span>
                      </span>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                      <div
                        className="h-full bg-red-600"
                        style={{ width: `${Math.min(100, Math.max(0, cat.sharePct))}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {feedback && (
          <div
            className={`flex items-center justify-between rounded-lg border px-4 py-3 text-sm ${
              feedback.type === 'success'
                ? 'border-blue-200 bg-blue-50 text-blue-800'
                : 'border-red-200 bg-red-50 text-red-700'
            }`}
          >
            <span>{feedback.text}</span>
            <button type="button" onClick={() => setFeedback(null)} aria-label="Fermer">
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* Grand Livre des mouvements financiers */}
        <DataTable
          data={ledgerEntries}
          columns={ledgerColumns}
          keyExtractor={(f) => f.id}
          loading={loading}
          searchValue={search}
          onSearchChange={setSearch}
          searchPlaceholder="Rechercher référence (DEP/FIN), description, catégorie ou auteur..."
          emptyTitle="Aucun mouvement financier"
          emptyDescription="Les recettes automatiques des ventes, dépenses et mouvements de caisse s’afficheront ici."
          emptyAction={
            canCreateEntry ? (
              <button
                type="button"
                onClick={() => setShowModal(true)}
                className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800"
              >
                <Wallet className="h-4 w-4" />
                Enregistrer un mouvement
              </button>
            ) : undefined
          }
          filterToolbar={
            <select
              aria-label="Filtrer par nature d'écriture"
              value={ledgerTypeFilter}
              onChange={(e) => setLedgerTypeFilter(e.target.value as 'all' | FinanceEntryType)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700"
            >
              <option value="all">Toutes natures</option>
              <option value="recette_vente">Recettes ventes</option>
              <option value="depense">Dépenses</option>
              <option value="versement_banque">Versements banque</option>
              <option value="apport_caisse">Apports caisse</option>
            </select>
          }
        />

        {/* Modal création mouvement financier */}
        {showModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
            <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
              <div className="flex items-center justify-between border-b border-slate-200 pb-3">
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    Enregistrer un mouvement financier
                  </h3>
                  <p className="text-xs text-slate-500">
                    Référence automatique DEP / FIN · Auteur : {profile.firstName}{' '}
                    {profile.lastName}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  setConfirmOpen(true);
                }}
                className="mt-4 space-y-3.5"
              >
                {isGlobal ? (
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">Site *</label>
                    <select
                      value={entryLocation}
                      onChange={(e) => setEntryLocation(e.target.value as LocationId)}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                    >
                      <option value="depot_principal">{locationLabelMap.depot_principal}</option>
                      <option value="boutique_1">{locationLabelMap.boutique_1}</option>
                      <option value="boutique_2">{locationLabelMap.boutique_2}</option>
                    </select>
                  </div>
                ) : (
                  <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
                    Emplacement imputé : <strong>{locationLabelMap[fixedLocation]}</strong>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">Type *</label>
                    <select
                      value={entryType}
                      onChange={(e) => {
                        const nextType = e.target.value as FinanceEntryType;
                        setEntryType(nextType);
                        if (nextType === 'depense') {
                          setCategory(EXPENSE_CATEGORIES[2]);
                        } else if (nextType === 'versement_banque') {
                          setCategory('Versement bancaire');
                        } else {
                          setCategory('Fonds de caisse');
                        }
                      }}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                    >
                      <option value="depense">Dépense</option>
                      <option value="versement_banque">Versement banque</option>
                      <option value="apport_caisse">Apport caisse</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">
                      Catégorie *
                    </label>
                    <select
                      value={category}
                      onChange={(e) => setCategory(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                    >
                      {(entryType === 'depense' ? EXPENSE_CATEGORIES : TREASURY_CATEGORIES).map(
                        (c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        )
                      )}
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">
                      Montant (FCFA) *
                    </label>
                    <input
                      type="number"
                      min="1"
                      required
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">
                      Mode de règlement *
                    </label>
                    <select
                      value={paymentMethod}
                      onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod)}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                    >
                      <option value="especes">Espèces</option>
                      <option value="mobile_money">Mobile Money</option>
                      <option value="virement">Virement bancaire</option>
                      <option value="carte">Carte bancaire</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    Description / Justification *
                  </label>
                  <input
                    type="text"
                    required
                    minLength={2}
                    maxLength={300}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Ex : Versement recette hebdomadaire ou carburant"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    Justificatif scanné (facultatif)
                  </label>
                  <input
                    type="file"
                    accept="image/*,application/pdf"
                    onChange={(e) => setReceiptFile(e.target.files?.[0] ?? null)}
                    className="mt-1 block w-full text-xs text-slate-600 file:mr-3 file:rounded-lg file:border-0 file:bg-blue-50 file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-blue-700"
                  />
                </div>

                <div className="flex justify-end gap-3 border-t border-slate-200 pt-4">
                  <button
                    type="button"
                    onClick={() => setShowModal(false)}
                    className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700"
                  >
                    Annuler
                  </button>
                  <button
                    type="submit"
                    className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800"
                  >
                    Continuer
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        <ConfirmModal
          open={confirmOpen}
          title="Confirmer l’écriture financière"
          description={`Enregistrer ${FINANCE_TYPE_LABELS[entryType].toLowerCase()} de ${formatFCFA(Number(amount || 0))} (${PAYMENT_METHOD_LABELS[paymentMethod]}) sur ${locationLabelMap[isGlobal ? entryLocation : fixedLocation]} ?`}
          confirmLabel="Enregistrer"
          loading={saving}
          onConfirm={() => void handleConfirmCreate()}
          onCancel={() => setConfirmOpen(false)}
        />

        <ConfirmModal
          open={Boolean(deleteTarget)}
          variant="danger"
          title="Supprimer cette écriture financière"
          description={
            deleteTarget
              ? `Supprimer définitivement « ${deleteTarget.referenceNumber || ''} ${deleteTarget.description} » (${formatFCFA(deleteTarget.amount)}) ?`
              : ''
          }
          confirmLabel="Supprimer"
          loading={deleting}
          onConfirm={() => void handleConfirmDelete()}
          onCancel={() => setDeleteTarget(null)}
        />
      </div>

      {/* Modal Rapport Financier PDF (A4) */}
      {printOpen && (
        <div className="print-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="print-a4-sheet max-h-[92vh] w-full max-w-4xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="no-print mb-4 flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-sm font-bold text-slate-900">
                Aperçu PDF A4 — Rapport Financier GESTOCK PRO
              </h3>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-800"
                >
                  <Printer className="h-3.5 w-3.5" />
                  Imprimer / Enregistrer en PDF
                </button>
                <button
                  type="button"
                  onClick={() => setPrintOpen(false)}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-700"
                >
                  Fermer
                </button>
              </div>
            </div>

            <div className="space-y-5 text-xs text-slate-900">
              <div className="flex items-start justify-between border-b-2 border-[#0F2747] pb-3">
                <div>
                  <h2 className="text-lg font-bold text-[#0F2747]">GESTOCK PRO</h2>
                  <p className="text-xs font-semibold text-slate-600">
                    Rapport Financier — Compte de Résultat, Trésorerie &amp; Performance Sites
                  </p>
                </div>
                <div className="text-right font-mono text-[11px] text-slate-600">
                  <p>Édité le {formatDateTimeFR(new Date())} (Abidjan)</p>
                  <p>
                    Périmètre :{' '}
                    <strong>
                      {effectiveScope === 'all'
                        ? 'Tous emplacements'
                        : locationLabelMap[effectiveScope]}
                    </strong>
                  </p>
                  <p>
                    Période : {dateFrom || 'Début'} → {dateTo || "Aujourd'hui"}
                  </p>
                </div>
              </div>

              {/* Synthèse CA périodiques */}
              <div className="grid grid-cols-3 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
                <div>
                  <span className="text-[11px] text-slate-500">CA du jour</span>
                  <p className="font-mono text-sm font-bold text-[#0F2747]">
                    {formatFCFA(snapshot.todayRevenue)}
                  </p>
                </div>
                <div>
                  <span className="text-[11px] text-slate-500">CA de la semaine</span>
                  <p className="font-mono text-sm font-bold text-blue-800">
                    {formatFCFA(snapshot.weekRevenue)}
                  </p>
                </div>
                <div>
                  <span className="text-[11px] text-slate-500">CA du mois</span>
                  <p className="font-mono text-sm font-bold text-blue-800">
                    {formatFCFA(snapshot.monthRevenue)}
                  </p>
                </div>
              </div>

              {/* Compte de résultat + Trésorerie */}
              <div className="grid grid-cols-2 gap-4">
                <table className="w-full border-collapse border border-slate-300 text-[11px]">
                  <thead>
                    <tr className="bg-slate-100">
                      <th colSpan={2} className="border-b border-slate-300 px-2.5 py-1.5 text-left font-bold">
                        Compte de résultat (période filtrée)
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    <tr>
                      <td className="px-2.5 py-1.5">Chiffre d’affaires ({snapshot.salesCount} ventes)</td>
                      <td className="px-2.5 py-1.5 text-right font-mono font-bold text-blue-800">
                        {formatFCFA(snapshot.chiffreAffaires)}
                      </td>
                    </tr>
                    <tr>
                      <td className="px-2.5 py-1.5">Coût des marchandises vendues (CMV hist.)</td>
                      <td className="px-2.5 py-1.5 text-right font-mono">
                        -{formatFCFA(snapshot.coutMarchandisesVendues)}
                      </td>
                    </tr>
                    <tr className="bg-slate-50 font-semibold">
                      <td className="px-2.5 py-1.5">
                        Marge commerciale ({snapshot.margeRatePct.toFixed(1)} %)
                      </td>
                      <td className="px-2.5 py-1.5 text-right font-mono">
                        {formatFCFA(snapshot.margeCommerciale)}
                      </td>
                    </tr>
                    <tr>
                      <td className="px-2.5 py-1.5">Dépenses opérationnelles</td>
                      <td className="px-2.5 py-1.5 text-right font-mono text-red-700">
                        -{formatFCFA(snapshot.totalDepenses)}
                      </td>
                    </tr>
                    <tr className="bg-[#0F2747] font-bold text-white">
                      <td className="px-2.5 py-1.5">Résultat opérationnel</td>
                      <td className="px-2.5 py-1.5 text-right font-mono">
                        {formatFCFA(snapshot.resultatOperationnel)}
                      </td>
                    </tr>
                  </tbody>
                </table>

                <table className="w-full border-collapse border border-slate-300 text-[11px]">
                  <thead>
                    <tr className="bg-slate-100">
                      <th colSpan={2} className="border-b border-slate-300 px-2.5 py-1.5 text-left font-bold">
                        Encaissements &amp; Trésorerie
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {(Object.keys(PAYMENT_METHOD_LABELS) as PaymentMethod[]).map((m) => (
                      <tr key={m}>
                        <td className="px-2.5 py-1.5">Encaissements {PAYMENT_METHOD_LABELS[m]}</td>
                        <td className="px-2.5 py-1.5 text-right font-mono">
                          {formatFCFA(snapshot.encaissementsByMethod[m] ?? 0)}
                        </td>
                      </tr>
                    ))}
                    <tr>
                      <td className="px-2.5 py-1.5">Apports caisse / Versements banque</td>
                      <td className="px-2.5 py-1.5 text-right font-mono">
                        +{formatFCFA(snapshot.apportsCaisse)} / -{formatFCFA(snapshot.versementsBanque)}
                      </td>
                    </tr>
                    <tr className="bg-slate-100 font-bold">
                      <td className="px-2.5 py-1.5">Solde de caisse net</td>
                      <td className="px-2.5 py-1.5 text-right font-mono">
                        {formatFCFA(snapshot.soldeCaisseNet)}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>

              {/* Comparatif Sites */}
              <div>
                <h4 className="mb-1.5 text-xs font-bold text-slate-900">
                  Performance comparée : Boutiques vs Dépôt Principal
                </h4>
                <table className="w-full border-collapse border border-slate-300 text-[11px]">
                  <thead>
                    <tr className="border-b border-slate-300 bg-slate-100">
                      <th className="px-2 py-1.5 text-left">Emplacement</th>
                      <th className="px-2 py-1.5 text-right">Ventes</th>
                      <th className="px-2 py-1.5 text-right">CA (FCFA)</th>
                      <th className="px-2 py-1.5 text-right">CMV hist.</th>
                      <th className="px-2 py-1.5 text-right">Marge</th>
                      <th className="px-2 py-1.5 text-right">Dépenses</th>
                      <th className="px-2 py-1.5 text-right">Résultat op.</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {snapshot.sitePerformance.map((s) => (
                      <tr key={s.locationId}>
                        <td className="px-2 py-1.5 font-semibold">
                          {locationLabelMap[s.locationId]}
                        </td>
                        <td className="px-2 py-1.5 text-right font-mono">{s.salesCount}</td>
                        <td className="px-2 py-1.5 text-right font-mono">
                          {formatFCFA(s.chiffreAffaires)}
                        </td>
                        <td className="px-2 py-1.5 text-right font-mono">{formatFCFA(s.cmv)}</td>
                        <td className="px-2 py-1.5 text-right font-mono">
                          {formatFCFA(s.margeCommerciale)}
                        </td>
                        <td className="px-2 py-1.5 text-right font-mono text-red-700">
                          -{formatFCFA(s.depenses)}
                        </td>
                        <td className="px-2 py-1.5 text-right font-mono font-bold">
                          {formatFCFA(s.resultatOperationnel)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Dépenses de la période */}
              {snapshot.filteredExpenses.length > 0 && (
                <div>
                  <h4 className="mb-1.5 text-xs font-bold text-slate-900">
                    Détail des dépenses opérationnelles ({snapshot.filteredExpenses.length})
                  </h4>
                  <table className="w-full border-collapse border border-slate-300 text-[11px]">
                    <thead>
                      <tr className="border-b border-slate-300 bg-slate-100">
                        <th className="px-2 py-1.5 text-left">Référence</th>
                        <th className="px-2 py-1.5 text-left">Date</th>
                        <th className="px-2 py-1.5 text-left">Site</th>
                        <th className="px-2 py-1.5 text-left">Catégorie</th>
                        <th className="px-2 py-1.5 text-left">Description</th>
                        <th className="px-2 py-1.5 text-right">Montant</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {snapshot.filteredExpenses.slice(0, 30).map((e) => (
                        <tr key={e.id}>
                          <td className="px-2 py-1 font-mono font-semibold">
                            {e.referenceNumber || 'DEP-HIST'}
                          </td>
                          <td className="px-2 py-1 font-mono">{formatDateTimeFR(e.createdAt)}</td>
                          <td className="px-2 py-1">{locationLabelMap[e.locationId]}</td>
                          <td className="px-2 py-1">{e.category}</td>
                          <td className="px-2 py-1">{e.description}</td>
                          <td className="px-2 py-1 text-right font-mono text-red-700">
                            {formatFCFA(e.amount)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
