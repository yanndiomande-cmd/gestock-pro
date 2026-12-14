import React, { useMemo, useState } from 'react';
import { AlertTriangle, ArrowUpCircle, RefreshCw, TrendingUp, X } from 'lucide-react';
import { ConfirmModal } from '../components/ConfirmModal';
import { DataColumn, DataTable } from '../components/DataTable';
import { PageHeader } from '../components/PageHeader';
import { restockDepotProduct, syncStaleStockProductNames } from '../services/firestoreService';
import {
  LOCATION_LABELS,
  Product,
  StockLevel,
  UserLocationScope,
  UserProfile,
} from '../types';
import { extractReadableErrorMessage, formatDateTimeFR } from '../utils/format';
import {
  buildProductLookupMaps,
  buildStockLookupMap,
  evaluateStockAlertStatus,
  resolveProductForStock,
  STOCK_ALERT_LABELS,
  StockAlertKind,
} from '../utils/stockGuards';

interface AlertesStockPageProps {
  profile: UserProfile;
  products: Product[];
  stocks: StockLevel[];
  loading: boolean;
}

interface AlertRow {
  stock: StockLevel;
  product: Product | undefined;
  displayName: string;
  displayReference: string;
  minThreshold: number;
  maxThreshold: number | null;
  alertKind: StockAlertKind;
}

type AlertFilterMode =
  | 'all'
  | 'low'
  | 'stock_faible'
  | 'sous_seuil_min'
  | 'rupture'
  | 'overstock';

export const AlertesStockPage: React.FC<AlertesStockPageProps> = ({
  profile,
  products,
  stocks,
  loading,
}) => {
  const isGlobal = profile.role === 'super_admin' || profile.role === 'manager';
  const [siteFilter, setSiteFilter] = useState<UserLocationScope>(
    isGlobal
      ? 'all'
      : profile.role === 'vendeur_depot'
        ? 'depot_principal'
        : profile.locationId
  );
  const [alertMode, setAlertMode] = useState<AlertFilterMode>('all');
  const [search, setSearch] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  // Restock modal (Depot only, Manager/SuperAdmin only)
  const [restockTarget, setRestockTarget] = useState<Product | null>(null);
  const [restockQty, setRestockQty] = useState('15');
  const [restockNote, setRestockNote] = useState('Réapprovisionnement suite alerte de stock');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [syncingNames, setSyncingNames] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const { byId: productMap, byReference: productByRefMap } = useMemo(
    () => buildProductLookupMaps(products),
    [products]
  );

  const canonicalStocks = useMemo(
    () => Array.from(buildStockLookupMap(stocks).values()),
    [stocks]
  );

  const staleStockEntries = useMemo(() => {
    const entries: Array<{ stock: StockLevel; product: Product }> = [];
    for (const stock of stocks) {
      const product = resolveProductForStock(stock, productMap, productByRefMap);
      if (
        product &&
        (stock.productName !== product.name || stock.productReference !== product.reference)
      ) {
        entries.push({ stock, product });
      }
    }
    return entries;
  }, [stocks, productMap, productByRefMap]);

  const allActiveAlerts = useMemo<AlertRow[]>(() => {
    return canonicalStocks
      .map((stock) => {
        const product = resolveProductForStock(stock, productMap, productByRefMap);
        const minThreshold = product?.minStockThreshold ?? 5;
        const maxThreshold = product?.maxStockThreshold ?? null;
        const alertKind = evaluateStockAlertStatus(stock.quantity, minThreshold, maxThreshold);
        return {
          stock,
          product,
          displayName: product?.name || stock.productName,
          displayReference: product?.reference || stock.productReference,
          minThreshold,
          maxThreshold,
          alertKind,
        };
      })
      .filter((row) => (!row.product || row.product.isActive) && row.alertKind !== 'normal');
  }, [canonicalStocks, productMap, productByRefMap]);

  const alertRows = useMemo<AlertRow[]>(() => {
    const q = search.trim().toLowerCase();
    return allActiveAlerts
      .filter((row) => {
        if (alertMode === 'rupture' && row.alertKind !== 'rupture') return false;
        if (alertMode === 'sous_seuil_min' && row.alertKind !== 'sous_seuil_min') return false;
        if (alertMode === 'stock_faible' && row.alertKind !== 'stock_faible') return false;
        if (
          alertMode === 'low' &&
          row.alertKind !== 'rupture' &&
          row.alertKind !== 'sous_seuil_min' &&
          row.alertKind !== 'stock_faible'
        ) {
          return false;
        }
        if (alertMode === 'overstock' && row.alertKind !== 'surstock_max') return false;
        if (isGlobal && siteFilter !== 'all' && row.stock.locationId !== siteFilter) return false;
        if (
          q &&
          !row.displayName.toLowerCase().includes(q) &&
          !row.displayReference.toLowerCase().includes(q)
        ) {
          return false;
        }
        return true;
      })
      .sort((a, b) => a.stock.quantity - b.stock.quantity);
  }, [allActiveAlerts, alertMode, isGlobal, siteFilter, search]);

  const summary = useMemo(() => {
    const scoped =
      isGlobal && siteFilter !== 'all'
        ? allActiveAlerts.filter((r) => r.stock.locationId === siteFilter)
        : allActiveAlerts;
    return {
      totalAlerts: scoped.length,
      zeroCount: scoped.filter((r) => r.alertKind === 'rupture').length,
      underMinCount: scoped.filter((r) => r.alertKind === 'sous_seuil_min').length,
      weakCount: scoped.filter((r) => r.alertKind === 'stock_faible').length,
      lowCount: scoped.filter(
        (r) =>
          r.alertKind === 'rupture' ||
          r.alertKind === 'sous_seuil_min' ||
          r.alertKind === 'stock_faible'
      ).length,
      overstockCount: scoped.filter((r) => r.alertKind === 'surstock_max').length,
    };
  }, [allActiveAlerts, isGlobal, siteFilter]);

  const handleConfirmRestock = async () => {
    if (!restockTarget) return;
    setSaving(true);
    setModalError(null);
    setFeedback(null);
    try {
      await restockDepotProduct(
        profile,
        {
          id: restockTarget.id,
          reference: restockTarget.reference,
          name: restockTarget.name,
        },
        Number(restockQty),
        restockNote
      );
      setConfirmOpen(false);
      setRestockTarget(null);
      setRestockQty('15');
      setFeedback({ type: 'success', text: 'Approvisionnement du Dépôt enregistré.' });
    } catch (err) {
      const msg = extractReadableErrorMessage(err, 'Erreur d’approvisionnement.');
      setModalError(msg);
      setFeedback({ type: 'error', text: msg });
      setConfirmOpen(false);
    } finally {
      setSaving(false);
    }
  };

  const handleSyncStaleNames = async () => {
    if (staleStockEntries.length === 0) return;
    setSyncingNames(true);
    setFeedback(null);
    try {
      const updated = await syncStaleStockProductNames(profile, staleStockEntries);
      setFeedback({
        type: 'success',
        text: `${updated} fiche(s) de stock synchronisée(s) avec le nom actuel des articles.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: extractReadableErrorMessage(err, 'Erreur lors de la synchronisation des noms.'),
      });
    } finally {
      setSyncingNames(false);
    }
  };

  const columns: DataColumn<AlertRow>[] = [
    {
      key: 'ref',
      header: 'Référence',
      render: (r) => (
        <span className="font-mono text-xs font-bold text-blue-800">{r.displayReference}</span>
      ),
    },
    {
      key: 'name',
      header: 'Article',
      render: (r) => (
        <div>
          <p className="font-semibold text-slate-900">{r.displayName}</p>
          <p className="text-xs text-slate-500">{r.product?.category || '—'}</p>
        </div>
      ),
    },
    {
      key: 'site',
      header: 'Emplacement',
      render: (r) => (
        <span className="text-xs font-medium text-slate-700">
          {LOCATION_LABELS[r.stock.locationId]}
        </span>
      ),
    },
    {
      key: 'alertType',
      header: 'Type d’alerte',
      render: (r) => {
        if (r.alertKind === 'rupture') {
          return (
            <span className="inline-flex rounded-full border border-red-300 bg-red-100 px-2 py-0.5 text-xs font-semibold text-red-800">
              {STOCK_ALERT_LABELS.rupture}
            </span>
          );
        }
        if (r.alertKind === 'sous_seuil_min') {
          return (
            <span className="inline-flex rounded-full border border-red-200 bg-red-50 px-2 py-0.5 text-xs font-semibold text-red-700">
              {STOCK_ALERT_LABELS.sous_seuil_min}
            </span>
          );
        }
        if (r.alertKind === 'stock_faible') {
          return (
            <span className="inline-flex rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-800">
              {STOCK_ALERT_LABELS.stock_faible}
            </span>
          );
        }
        return (
          <span className="inline-flex rounded-full border border-blue-200 bg-blue-50 px-2 py-0.5 text-xs font-semibold text-blue-800">
            {STOCK_ALERT_LABELS.surstock_max}
          </span>
        );
      },
    },
    {
      key: 'qty',
      header: 'Stock actuel',
      align: 'right',
      render: (r) => (
        <span
          className={`font-mono font-bold ${
            r.alertKind === 'surstock_max'
              ? 'text-blue-800'
              : r.alertKind === 'stock_faible'
                ? 'text-amber-700'
                : 'text-red-600'
          }`}
        >
          {r.stock.quantity}
        </span>
      ),
    },
    {
      key: 'threshold',
      header: 'Seuils Min / Max',
      align: 'right',
      render: (r) => (
        <span className="font-mono text-xs text-slate-600">
          Min {r.minThreshold} / Max {r.maxThreshold ?? '—'}
        </span>
      ),
    },
    {
      key: 'updated',
      header: 'Dernière MÀJ',
      render: (r) => (
        <span className="font-mono text-xs text-slate-500">
          {formatDateTimeFR(r.stock.updatedAt)}
        </span>
      ),
    },
    ...(isGlobal
      ? ([
          {
            key: 'actions',
            header: 'Action',
            align: 'right',
            render: (r: AlertRow) =>
              r.alertKind === 'surstock_max' ? (
                <span className="text-xs font-medium text-blue-700">
                  {r.stock.locationId === 'depot_principal'
                    ? 'Transfert / Écoulement conseillé'
                    : 'Surplus en boutique'}
                </span>
              ) : r.stock.locationId === 'depot_principal' && r.product ? (
                <button
                  type="button"
                  onClick={() => {
                    setModalError(null);
                    setRestockTarget(r.product!);
                  }}
                  className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-800 hover:bg-blue-100"
                >
                  <TrendingUp className="h-3.5 w-3.5" />
                  Approvisionner
                </button>
              ) : (
                <span className="text-xs text-slate-400">Transférer depuis dépôt</span>
              ),
          },
        ] as DataColumn<AlertRow>[])
      : []),
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Alertes de stock"
        description="Surveillance des seuils minimum (ruptures / stock bas) et des dépassements de seuil maximum configurés par le responsable."
        actions={
          isGlobal && staleStockEntries.length > 0 ? (
            <button
              type="button"
              disabled={syncingNames}
              onClick={() => void handleSyncStaleNames()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-semibold text-blue-800 hover:bg-blue-100 disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncingNames ? 'animate-spin' : ''}`} />
              {syncingNames
                ? 'Synchronisation...'
                : `Synchroniser les noms (${staleStockEntries.length})`}
            </button>
          ) : undefined
        }
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold text-slate-500">Total alertes actives</p>
            <AlertTriangle className="h-4 w-4 text-red-600" />
          </div>
          <p className="mt-1.5 font-mono text-xl font-bold text-slate-900 tabular-nums">
            {summary.totalAlerts}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-semibold text-slate-500">Ruptures totales (≤ 0)</p>
          <p className="mt-1.5 font-mono text-xl font-bold text-red-600 tabular-nums">
            {summary.zeroCount}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-semibold text-slate-500">Stock faible / Sous min.</p>
          <p className="mt-1.5 font-mono text-xl font-bold text-amber-700 tabular-nums">
            {summary.underMinCount + summary.weakCount}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500">
            {summary.underMinCount} sous min · {summary.weakCount} faible(s)
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold text-slate-500">Supérieur au maximum</p>
            <ArrowUpCircle className="h-4 w-4 text-blue-700" />
          </div>
          <p className="mt-1.5 font-mono text-xl font-bold text-blue-800 tabular-nums">
            {summary.overstockCount}
          </p>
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

      <DataTable
        data={alertRows}
        columns={columns}
        keyExtractor={(r) => r.stock.id}
        loading={loading}
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="Rechercher un article par référence ou nom..."
        emptyTitle="Aucune alerte de stock"
        emptyDescription="Tous les articles surveillés respectent leurs seuils minimum et maximum."
        filterToolbar={
          <>
            {isGlobal && (
              <select
                aria-label="Filtrer par site"
                value={siteFilter}
                onChange={(e) => setSiteFilter(e.target.value as UserLocationScope)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700"
              >
                <option value="all">Tous les sites</option>
                <option value="depot_principal">Dépôt principal</option>
                <option value="boutique_1">Boutique 1</option>
                <option value="boutique_2">Boutique 2</option>
              </select>
            )}
            <select
              aria-label="Type d’alerte"
              value={alertMode}
              onChange={(e) => setAlertMode(e.target.value as AlertFilterMode)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700"
            >
              <option value="all">Toutes alertes</option>
              <option value="low">Ruptures, Sous min. & Stock faible</option>
              <option value="rupture">Ruptures uniquement</option>
              <option value="sous_seuil_min">Stock sous le minimum</option>
              <option value="stock_faible">Stock faible</option>
              <option value="overstock">Stock supérieur au maximum</option>
            </select>
          </>
        }
      />

      {restockTarget && !confirmOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">Approvisionner le Dépôt</h3>
                <p className="text-xs text-slate-500">
                  {restockTarget.reference} · {restockTarget.name}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setRestockTarget(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setModalError(null);
                setConfirmOpen(true);
              }}
              className="mt-4 space-y-3.5"
            >
              {modalError && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
                  {modalError}
                </div>
              )}
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Quantité à ajouter ({restockTarget.unit}) *
                </label>
                <input
                  type="number"
                  min="1"
                  required
                  value={restockQty}
                  onChange={(e) => setRestockQty(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">Note</label>
                <input
                  type="text"
                  value={restockNote}
                  onChange={(e) => setRestockNote(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div className="flex justify-end gap-3 border-t border-slate-200 pt-4">
                <button
                  type="button"
                  onClick={() => setRestockTarget(null)}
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
        title="Confirmer l’approvisionnement"
        description={
          restockTarget
            ? `Ajouter +${restockQty} ${restockTarget.unit} de « ${restockTarget.name} » au Dépôt principal ?`
            : ''
        }
        confirmLabel="Valider"
        loading={saving}
        onConfirm={() => void handleConfirmRestock()}
        onCancel={() => setConfirmOpen(false)}
      />
    </div>
  );
};
