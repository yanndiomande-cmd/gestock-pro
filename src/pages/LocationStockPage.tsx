import React, { useMemo, useState } from 'react';
import { Timestamp } from 'firebase/firestore';
import { AlertTriangle, SlidersHorizontal, TrendingUp, X } from 'lucide-react';
import { ConfirmModal } from '../components/ConfirmModal';
import { DataColumn, DataTable } from '../components/DataTable';
import { PageHeader } from '../components/PageHeader';
import { adjustSiteStock, restockDepotProduct } from '../services/firestoreService';
import {
  LOCATION_LABELS,
  LocationId,
  Product,
  Sale,
  StockLevel,
  StockMovement,
  UserProfile,
} from '../types';
import { extractReadableErrorMessage, formatFCFA } from '../utils/format';
import {
  buildProductLookupMaps,
  buildStockLookupMap,
  evaluateStockAlertStatus,
  resolveProductForStock,
  STOCK_ALERT_LABELS,
} from '../utils/stockGuards';

interface LocationStockPageProps {
  locationId: LocationId;
  profile: UserProfile;
  products: Product[];
  stocks: StockLevel[];
  movements: StockMovement[];
  sales: Sale[];
  loading: boolean;
}

export const LocationStockPage: React.FC<LocationStockPageProps> = ({
  locationId,
  profile,
  products,
  stocks,
  movements,
  sales,
  loading,
}) => {
  const isDepot = locationId === 'depot_principal';
  const canManage = profile.role === 'super_admin' || profile.role === 'manager';
  const canRestockDepot = isDepot && canManage;

  const [search, setSearch] = useState('');
  const [alertFilter, setAlertFilter] = useState<'all' | 'low' | 'overstock'>('all');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [restockTarget, setRestockTarget] = useState<Product | null>(null);
  const [restockQty, setRestockQty] = useState('10');
  const [restockNote, setRestockNote] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const [adjustTarget, setAdjustTarget] = useState<{ product: Product; currentQty: number } | null>(
    null
  );
  const [adjustDelta, setAdjustDelta] = useState('0');
  const [adjustNote, setAdjustNote] = useState('');
  const [allowNegativeOverride, setAllowNegativeOverride] = useState(false);
  const [negativeAuthReason, setNegativeAuthReason] = useState('');

  const { byId: productMap, byReference: productByRefMap } = useMemo(
    () => buildProductLookupMaps(products),
    [products]
  );

  const stockLookup = useMemo(() => buildStockLookupMap(stocks), [stocks]);

  const siteStocksList = useMemo(() => {
    const list: StockLevel[] = [];
    const seenProductIds = new Set<string>();
    for (const s of stockLookup.values()) {
      if (s.locationId === locationId) {
        const prod = resolveProductForStock(s, productMap, productByRefMap);
        list.push({
          ...s,
          productReference: prod?.reference || s.productReference,
          productName: prod?.name || s.productName,
        });
        seenProductIds.add(prod?.id || s.productId);
      }
    }
    if (isDepot) {
      for (const p of products) {
        if (!seenProductIds.has(p.id)) {
          list.push({
            id: `depot_principal_${p.id}`,
            locationId: 'depot_principal',
            productId: p.id,
            productReference: p.reference,
            productName: p.name,
            quantity: 0,
            reservedQuantity: 0,
            lastTransferId: null,
            updatedAt: p.updatedAt ?? Timestamp.now(),
          });
        }
      }
    }
    return list;
  }, [stockLookup, locationId, isDepot, products, productMap, productByRefMap]);

  const localStocks = useMemo(() => {
    const q = search.trim().toLowerCase();
    return siteStocksList.filter((s) => {
      const prod = productMap.get(s.productId);
      const status = evaluateStockAlertStatus(
        s.quantity,
        prod?.minStockThreshold ?? 5,
        prod?.maxStockThreshold ?? null
      );
      if (
        alertFilter === 'low' &&
        status !== 'rupture' &&
        status !== 'sous_seuil_min' &&
        status !== 'stock_faible'
      ) {
        return false;
      }
      if (alertFilter === 'overstock' && status !== 'surstock_max') {
        return false;
      }
      if (
        q &&
        !s.productName.toLowerCase().includes(q) &&
        !s.productReference.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [siteStocksList, productMap, alertFilter, search]);

  const siteSummary = useMemo(() => {
    const siteStocks = siteStocksList;
    const totalUnits = siteStocks.reduce((acc, s) => acc + s.quantity, 0);
    const totalReserved = siteStocks.reduce((acc, s) => acc + (s.reservedQuantity || 0), 0);
    const totalValue = siteStocks.reduce(
      (acc, s) => acc + s.quantity * (productMap.get(s.productId)?.sellingPrice ?? 0),
      0
    );
    const totalSales = sales
      .filter((s) => s.status !== 'annulee' && s.locationId === locationId)
      .reduce((acc, s) => acc + s.totalAmount, 0);
    return { totalUnits, totalReserved, totalValue, totalSales };
  }, [siteStocksList, sales, locationId, productMap]);

  const recentMovements = useMemo(
    () => movements.filter((m) => m.locationId === locationId).slice(0, 6),
    [movements, locationId]
  );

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
      setRestockQty('10');
      setRestockNote('');
      setFeedback({ type: 'success', text: 'Approvisionnement du dépôt enregistré.' });
    } catch (err) {
      const msg = extractReadableErrorMessage(err, 'Erreur d’approvisionnement.');
      setConfirmOpen(false);
      setModalError(msg);
      setFeedback({ type: 'error', text: msg });
    } finally {
      setSaving(false);
    }
  };

  const handleSubmitAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustTarget) return;
    setSaving(true);
    setModalError(null);
    setFeedback(null);
    try {
      const nextQty = await adjustSiteStock(profile, {
        locationId,
        product: {
          id: adjustTarget.product.id,
          reference: adjustTarget.product.reference,
          name: adjustTarget.product.name,
        },
        delta: Number(adjustDelta),
        note: adjustNote,
        allowNegativeOverride,
        explicitAuthorizationReason: negativeAuthReason,
      });
      setFeedback({
        type: 'success',
        text: `Ajustement validé pour ${adjustTarget.product.reference} → nouveau stock : ${nextQty} ${adjustTarget.product.unit}.`,
      });
      setAdjustTarget(null);
      setAdjustDelta('0');
      setAdjustNote('');
      setAllowNegativeOverride(false);
      setNegativeAuthReason('');
    } catch (err) {
      const msg = extractReadableErrorMessage(err, 'Erreur lors de l’ajustement.');
      setModalError(msg);
      setFeedback({ type: 'error', text: msg });
    } finally {
      setSaving(false);
    }
  };

  const columns: DataColumn<StockLevel>[] = [
    {
      key: 'ref',
      header: 'Référence',
      render: (s) => (
        <span className="font-mono text-xs font-bold text-blue-800">{s.productReference}</span>
      ),
    },
    {
      key: 'name',
      header: 'Article',
      render: (s) => {
        const prod = productMap.get(s.productId);
        return (
          <div>
            <p className="font-semibold text-slate-900">{s.productName}</p>
            <p className="text-xs text-slate-500">
              {prod?.category || '—'} · Min : {prod?.minStockThreshold ?? 5} / Max :{' '}
              {prod?.maxStockThreshold ?? '—'}
            </p>
          </div>
        );
      },
    },
    {
      key: 'qty',
      header: 'Disponible',
      align: 'right',
      render: (s) => {
        const prod = productMap.get(s.productId);
        const status = evaluateStockAlertStatus(
          s.quantity,
          prod?.minStockThreshold ?? 5,
          prod?.maxStockThreshold ?? null
        );
        return (
          <div className="inline-flex flex-col items-end gap-0.5">
            <span
              className={`font-mono font-bold ${
                status === 'rupture' || status === 'sous_seuil_min'
                  ? 'text-red-600'
                  : status === 'stock_faible'
                    ? 'text-amber-700'
                    : status === 'surstock_max'
                      ? 'text-blue-800'
                      : 'text-slate-900'
              }`}
            >
              {s.quantity}
            </span>
            {status !== 'normal' && (
              <span
                className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                  status === 'surstock_max'
                    ? 'bg-blue-50 text-blue-800'
                    : status === 'stock_faible'
                      ? 'bg-amber-50 text-amber-800'
                      : 'bg-red-50 text-red-600'
                }`}
              >
                {STOCK_ALERT_LABELS[status]}
              </span>
            )}
          </div>
        );
      },
    },
    ...(isDepot
      ? ([
          {
            key: 'reserved',
            header: 'En transfert',
            align: 'right',
            render: (s: StockLevel) => (
              <span className="font-mono text-xs text-slate-600">{s.reservedQuantity || 0}</span>
            ),
          },
        ] as DataColumn<StockLevel>[])
      : []),
    {
      key: 'val',
      header: 'Valeur stock',
      align: 'right',
      render: (s) => {
        const price = productMap.get(s.productId)?.sellingPrice ?? 0;
        return <span className="font-mono font-semibold">{formatFCFA(s.quantity * price)}</span>;
      },
    },
    ...(canManage
      ? ([
          {
            key: 'actions',
            header: 'Actions',
            align: 'right',
            render: (s: StockLevel) => {
              const prod = productMap.get(s.productId);
              if (!prod) return null;
              return (
                <div className="flex items-center justify-end gap-1.5">
                  {canRestockDepot && (
                    <button
                      type="button"
                      onClick={() => {
                        setModalError(null);
                        setRestockTarget(prod);
                      }}
                      className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-800 hover:bg-blue-100"
                    >
                      <TrendingUp className="h-3.5 w-3.5" />
                      Approvisionner
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setModalError(null);
                      setAdjustTarget({ product: prod, currentQty: s.quantity });
                      setAdjustDelta('0');
                      setAdjustNote('');
                      setAllowNegativeOverride(false);
                      setNegativeAuthReason('');
                    }}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                    Ajuster
                  </button>
                </div>
              );
            },
          },
        ] as DataColumn<StockLevel>[])
      : []),
  ];

  const projectedAdjustQty = adjustTarget
    ? adjustTarget.currentQty + (Number.isFinite(Number(adjustDelta)) ? Math.round(Number(adjustDelta)) : 0)
    : 0;

  return (
    <div className="space-y-6">
      <PageHeader
        title={LOCATION_LABELS[locationId]}
        description={
          isDepot
            ? 'Stock central, réserves en transfert et approvisionnement fournisseur.'
            : `Inventaire en rayon, valorisation et mouvements de ${LOCATION_LABELS[locationId]}.`
        }
        actions={
          canRestockDepot && (
            <select
              aria-label="Approvisionner un article au dépôt"
              value=""
              onChange={(e) => {
                const prod = products.find((p) => p.id === e.target.value);
                if (prod) {
                  setModalError(null);
                  setRestockTarget(prod);
                }
              }}
              className="rounded-lg bg-blue-700 px-3.5 py-2.5 text-xs font-semibold text-white hover:bg-blue-800 focus:outline-none"
            >
              <option value="">+ Approvisionner un article...</option>
              {products
                .filter((p) => p.isActive)
                .map((p) => (
                  <option key={p.id} value={p.id} className="bg-white text-slate-900">
                    {p.reference} — {p.name}
                  </option>
                ))}
            </select>
          )
        }
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-semibold text-slate-500">Unités disponibles</p>
          <p className="mt-1.5 font-mono text-xl font-bold text-slate-900 tabular-nums">
            {siteSummary.totalUnits.toLocaleString('fr-FR')}
            {isDepot && siteSummary.totalReserved > 0
              ? ` (+${siteSummary.totalReserved} en transit)`
              : ''}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-semibold text-slate-500">Valorisation du stock</p>
          <p className="mt-1.5 font-mono text-xl font-bold text-blue-800 tabular-nums">
            {formatFCFA(siteSummary.totalValue)}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-semibold text-slate-500">Ventes cumulées du site</p>
          <p className="mt-1.5 font-mono text-xl font-bold text-slate-900 tabular-nums">
            {formatFCFA(siteSummary.totalSales)}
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
        data={localStocks}
        columns={columns}
        keyExtractor={(s) => s.id}
        loading={loading}
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="Rechercher par référence ou désignation..."
        emptyTitle={`Aucun stock sur ${LOCATION_LABELS[locationId]}`}
        emptyDescription={
          isDepot
            ? 'Approvisionnez un article du catalogue pour démarrer le stock du dépôt.'
            : 'Les articles validés depuis les transferts du dépôt apparaîtront ici.'
        }
        filterToolbar={
          <select
            aria-label="Filtrer par seuil"
            value={alertFilter}
            onChange={(e) => setAlertFilter(e.target.value as 'all' | 'low' | 'overstock')}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700"
          >
            <option value="all">Tous les stocks</option>
            <option value="low">Ruptures, Sous min. & Stock faible</option>
            <option value="overstock">Stock supérieur au maximum</option>
          </select>
        }
      />

      <div className="rounded-xl border border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-5 py-3.5">
          <h3 className="text-sm font-bold text-slate-900">
            Derniers mouvements sur {LOCATION_LABELS[locationId]}
          </h3>
        </div>
        <div className="divide-y divide-slate-100">
          {recentMovements.length === 0 ? (
            <p className="px-5 py-6 text-center text-xs text-slate-500">
              Aucun mouvement enregistré sur cet emplacement.
            </p>
          ) : (
            recentMovements.map((m) => (
              <div key={m.id} className="flex items-center justify-between gap-3 px-5 py-3 text-xs">
                <div>
                  <p className="font-semibold text-slate-900">
                    {m.productReference} · {m.productName}
                  </p>
                  <p className="text-slate-500">
                    {m.performedByName} · {m.note}
                  </p>
                </div>
                <span
                  className={`font-mono font-bold tabular-nums ${
                    m.quantityDelta >= 0 ? 'text-blue-700' : 'text-red-600'
                  }`}
                >
                  {m.quantityDelta > 0 ? `+${m.quantityDelta}` : m.quantityDelta}
                </span>
              </div>
            ))
          )}
        </div>
      </div>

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
                <label className="block text-xs font-semibold text-slate-700">
                  Référence bon de livraison / Note
                </label>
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

      {adjustTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Ajuster stock · {LOCATION_LABELS[locationId]}
                </h3>
                <p className="text-xs text-slate-500">
                  {adjustTarget.product.reference} · {adjustTarget.product.name}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAdjustTarget(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleSubmitAdjustment} className="mt-4 space-y-3.5">
              {modalError && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
                  {modalError}
                </div>
              )}
              <p className="font-mono text-xs text-slate-600">
                Stock actuel : <strong>{adjustTarget.currentQty}</strong> {adjustTarget.product.unit}
              </p>
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Variation (+ entrée / − sortie) *
                </label>
                <input
                  type="number"
                  required
                  value={adjustDelta}
                  onChange={(e) => setAdjustDelta(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                />
                <p
                  className={`mt-1 font-mono text-xs font-semibold ${
                    projectedAdjustQty < 0 ? 'text-red-600' : 'text-blue-800'
                  }`}
                >
                  Solde projeté : {projectedAdjustQty} {adjustTarget.product.unit}
                </p>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">Motif *</label>
                <input
                  type="text"
                  required
                  minLength={3}
                  value={adjustNote}
                  onChange={(e) => setAdjustNote(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              {projectedAdjustQty < 0 && (
                <div className="rounded-lg border border-red-200 bg-red-50 p-3 space-y-2">
                  <div className="flex items-start gap-2 text-xs text-red-700">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>
                      Stock négatif interdit sans autorisation explicite du Super Administrateur.
                    </span>
                  </div>
                  {profile.role === 'super_admin' && (
                    <>
                      <label className="flex items-center gap-2 text-xs font-semibold text-red-800">
                        <input
                          type="checkbox"
                          checked={allowNegativeOverride}
                          onChange={(e) => setAllowNegativeOverride(e.target.checked)}
                          className="h-4 w-4 rounded border-red-300 text-red-600"
                        />
                        Autoriser exceptionnellement (Super Admin)
                      </label>
                      {allowNegativeOverride && (
                        <input
                          type="text"
                          required
                          minLength={5}
                          value={negativeAuthReason}
                          onChange={(e) => setNegativeAuthReason(e.target.value)}
                          placeholder="Justification officielle (min. 5 caractères)..."
                          className="w-full rounded-lg border border-red-300 bg-white px-3 py-1.5 text-xs"
                        />
                      )}
                    </>
                  )}
                </div>
              )}

              <div className="flex justify-end gap-3 border-t border-slate-200 pt-4">
                <button
                  type="button"
                  onClick={() => setAdjustTarget(null)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
                >
                  Valider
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
        confirmLabel="Valider l’entrée"
        loading={saving}
        onConfirm={() => void handleConfirmRestock()}
        onCancel={() => setConfirmOpen(false)}
      />
    </div>
  );
};
