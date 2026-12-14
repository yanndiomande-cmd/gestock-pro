import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Ban,
  Clock,
  Edit2,
  Eye,
  Lock,
  Plus,
  Printer,
  ShoppingCart,
  Trash2,
  X,
} from 'lucide-react';
import { ConfirmModal } from '../components/ConfirmModal';
import { DataColumn, DataTable } from '../components/DataTable';
import {
  cancelSaleWithRestock,
  createSaleTransaction,
  deleteSaleWithRestock,
  updateSaleWithin30Minutes,
} from '../services/firestoreService';
import {
  LOCATION_LABELS,
  LocationId,
  PAYMENT_METHOD_LABELS,
  PaymentMethod,
  PaymentSplit,
  Product,
  Sale,
  SaleItem,
  StockLevel,
  UserLocationScope,
  UserProfile,
} from '../types';
import {
  formatCountdown,
  formatDateTimeFR,
  formatFCFA,
  generateDocId,
  getAbidjanDateKey,
} from '../utils/format';
import {
  formatSalePaymentSummary,
  normalizePaymentBreakdown,
} from '../utils/financeEngine';
import {
  canActorCancelSale,
  canActorDeleteSale,
  canActorEditSale,
  canActorRecordSaleAtLocation,
  computeSaleTotals,
  isSaleEditableWithin30Minutes,
} from '../utils/salesEngine';

interface VentesModuleProps {
  profile: UserProfile;
  products: Product[];
  stocks: StockLevel[];
  sales: Sale[];
  loading: boolean;
}

export const VentesModule: React.FC<VentesModuleProps> = ({
  profile,
  products,
  stocks,
  sales,
  loading,
}) => {
  const isGlobal = profile.role === 'super_admin' || profile.role === 'manager';
  const canCancelSales = canActorCancelSale(profile);
  const canDeleteSales = canActorDeleteSale(profile);

  const fixedLocation: LocationId =
    profile.role === 'vendeur_depot'
      ? 'depot_principal'
      : profile.locationId === 'boutique_1' || profile.locationId === 'boutique_2'
        ? profile.locationId
        : 'depot_principal';

  const [siteFilter, setSiteFilter] = useState<UserLocationScope>(
    isGlobal ? 'all' : fixedLocation
  );
  const [sellerFilter, setSellerFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'validee' | 'annulee'>('all');
  const [paymentFilter, setPaymentFilter] = useState<'all' | PaymentMethod>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [search, setSearch] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  // Horloge 1s pour le compte à rebours strict des 30 minutes
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  // Formulaire Nouvelle Vente / Modification (< 30 min)
  const [formOpen, setFormOpen] = useState(false);
  const [editingSale, setEditingSale] = useState<Sale | null>(null);
  const [saleLocation, setSaleLocation] = useState<LocationId>(fixedLocation);
  const [draftItems, setDraftItems] = useState<SaleItem[]>([]);
  const [selectedProdId, setSelectedProdId] = useState('');
  const [itemQty, setItemQty] = useState('1');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('especes');
  const [useSplitPayment, setUseSplitPayment] = useState(false);
  const [paymentSplits, setPaymentSplits] = useState<Array<{ method: PaymentMethod; amount: string }>>([
    { method: 'especes', amount: '' },
    { method: 'mobile_money', amount: '' },
  ]);
  const [customerName, setCustomerName] = useState('');
  const [notes, setNotes] = useState('');
  const [confirmSaveOpen, setConfirmSaveOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [pendingClientSaleId, setPendingClientSaleId] = useState<string>('');
  const submittingRef = useRef(false);

  // Modal Annulation tracée (Manager / Super Admin)
  const [cancelTarget, setCancelTarget] = useState<Sale | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelling, setCancelling] = useState(false);

  // Modal Suppression définitive (Super Admin uniquement, motif obligatoire)
  const [deleteTarget, setDeleteTarget] = useState<Sale | null>(null);
  const [deleteReason, setDeleteReason] = useState('');
  const [deleting, setDeleting] = useState(false);

  // Modals Consultation / Reçu imprimable
  const [detailSale, setDetailSale] = useState<Sale | null>(null);
  const [receiptSale, setReceiptSale] = useState<Sale | null>(null);

  const productMap = useMemo(() => {
    const map = new Map<string, Product>();
    for (const p of products) map.set(p.id, p);
    return map;
  }, [products]);

  const distinctSellers = useMemo(() => {
    const map = new Map<string, { id: string; label: string }>();
    for (const s of sales) {
      if (!map.has(s.sellerId)) {
        map.set(s.sellerId, {
          id: s.sellerId,
          label: `${s.sellerName} (${s.sellerMatricule})`,
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => a.label.localeCompare(b.label, 'fr'));
  }, [sales]);

  const availableProductsForSaleSite = useMemo(() => {
    const targetLoc = editingSale ? editingSale.locationId : saleLocation;
    const oldQtyByProd = new Map<string, number>();
    if (editingSale) {
      for (const it of editingSale.items) {
        oldQtyByProd.set(it.productId, (oldQtyByProd.get(it.productId) ?? 0) + it.quantity);
      }
    }

    return products
      .filter((p) => p.isActive)
      .map((p) => {
        const st = stocks.find((s) => s.locationId === targetLoc && s.productId === p.id);
        const available = (st?.quantity ?? 0) + (oldQtyByProd.get(p.id) ?? 0);
        return { product: p, available };
      })
      .filter((x) => x.available > 0);
  }, [products, stocks, saleLocation, editingSale]);

  const selectedProductEntry = useMemo(
    () => availableProductsForSaleSite.find((x) => x.product.id === selectedProdId) ?? null,
    [availableProductsForSaleSite, selectedProdId]
  );

  const filteredSales = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sales.filter((s) => {
      if (isGlobal && siteFilter !== 'all' && s.locationId !== siteFilter) return false;
      if (sellerFilter !== 'all' && s.sellerId !== sellerFilter) return false;
      const effectiveStatus = s.status === 'annulee' ? 'annulee' : 'validee';
      if (statusFilter !== 'all' && effectiveStatus !== statusFilter) return false;
      if (paymentFilter !== 'all' && s.paymentMethod !== paymentFilter) return false;

      if (dateFrom || dateTo) {
        const saleDateKey = getAbidjanDateKey(s.createdAt);
        if (!saleDateKey) return false;
        if (dateFrom && saleDateKey < dateFrom) return false;
        if (dateTo && saleDateKey > dateTo) return false;
      }

      if (q) {
        const matchHeader =
          s.saleNumber.toLowerCase().includes(q) ||
          s.sellerName.toLowerCase().includes(q) ||
          s.sellerMatricule.toLowerCase().includes(q) ||
          s.customerName.toLowerCase().includes(q);
        const matchItems = s.items.some(
          (it) =>
            it.name.toLowerCase().includes(q) ||
            it.reference.toLowerCase().includes(q) ||
            (it.characteristics ?? '').toLowerCase().includes(q)
        );
        if (!matchHeader && !matchItems) return false;
      }
      return true;
    });
  }, [sales, isGlobal, siteFilter, sellerFilter, statusFilter, paymentFilter, dateFrom, dateTo, search]);

  const summaryKpis = useMemo(() => {
    let validCount = 0;
    let cancelledCount = 0;
    let validRevenue = 0;
    let validUnits = 0;
    for (const s of filteredSales) {
      if (s.status === 'annulee') {
        cancelledCount += 1;
      } else {
        validCount += 1;
        validRevenue += s.totalAmount;
        validUnits += s.items.reduce((acc, it) => acc + it.quantity, 0);
      }
    }
    return { validCount, cancelledCount, validRevenue, validUnits };
  }, [filteredSales]);

  const openNewSaleModal = () => {
    setEditingSale(null);
    setSaleLocation(fixedLocation);
    setDraftItems([]);
    setSelectedProdId('');
    setItemQty('1');
    setPaymentMethod('especes');
    setUseSplitPayment(false);
    setPaymentSplits([
      { method: 'especes', amount: '' },
      { method: 'mobile_money', amount: '' },
    ]);
    setCustomerName('');
    setNotes('');
    setFormError(null);
    setPendingClientSaleId(generateDocId('vnt'));
    setFormOpen(true);
  };

  const openEditSaleModal = (sale: Sale) => {
    setEditingSale(sale);
    setSaleLocation(sale.locationId);
    setDraftItems(
      sale.items.map((i) => ({
        ...i,
        characteristics:
          i.characteristics || productMap.get(i.productId)?.characteristics || '',
      }))
    );
    setSelectedProdId('');
    setItemQty('1');
    setPaymentMethod(sale.paymentMethod);
    if (sale.paymentBreakdown && sale.paymentBreakdown.length > 1) {
      setUseSplitPayment(true);
      setPaymentSplits(
        sale.paymentBreakdown.map((sp) => ({
          method: sp.method,
          amount: String(sp.amount),
        }))
      );
    } else {
      setUseSplitPayment(false);
      setPaymentSplits([
        { method: sale.paymentMethod, amount: String(sale.totalAmount) },
        { method: 'mobile_money', amount: '' },
      ]);
    }
    setCustomerName(sale.customerName);
    setNotes(sale.notes);
    setFormError(null);
    setFormOpen(true);
  };

  const handleAddLine = () => {
    const found = availableProductsForSaleSite.find((x) => x.product.id === selectedProdId);
    if (!found) return;
    const qty = Math.max(1, Math.round(Number(itemQty || 1)));
    const existingQty = draftItems.find((i) => i.productId === found.product.id)?.quantity ?? 0;

    if (existingQty + qty > found.available) {
      setFormError(
        `Stock disponible insuffisant pour ${found.product.name} (disponible : ${found.available}, demandé : ${existingQty + qty}).`
      );
      return;
    }

    setFormError(null);
    setFeedback(null);
    const unitPrice = found.product.sellingPrice;
    if (existingQty > 0) {
      setDraftItems((prev) =>
        prev.map((i) =>
          i.productId === found.product.id
            ? {
                ...i,
                quantity: i.quantity + qty,
                subtotal: (i.quantity + qty) * i.unitPrice,
              }
            : i
        )
      );
    } else {
      setDraftItems((prev) => [
        ...prev,
        {
          productId: found.product.id,
          reference: found.product.reference,
          name: found.product.name,
          characteristics: found.product.characteristics || '',
          quantity: qty,
          unitPrice,
          unitPurchasePrice: found.product.purchasePrice,
          subtotal: qty * unitPrice,
        },
      ]);
    }
    setItemQty('1');
  };

  const handleConfirmSaveSale = async () => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSaving(true);
    setFeedback(null);
    try {
      const targetLocation = isGlobal ? saleLocation : fixedLocation;
      if (!editingSale && !canActorRecordSaleAtLocation(profile, targetLocation)) {
        throw new Error('Emplacement non autorisé pour ce vendeur.');
      }

      let customSplits: PaymentSplit[] | undefined;
      if (useSplitPayment) {
        const parsedSplits: PaymentSplit[] = paymentSplits.map((sp) => ({
          method: sp.method,
          amount: Math.round(Number(sp.amount || 0)),
        }));
        const normalized = normalizePaymentBreakdown(
          draftSummary.totalAmount,
          paymentMethod,
          parsedSplits
        );
        customSplits = normalized.breakdown;
      }

      if (editingSale) {
        await updateSaleWithin30Minutes(profile, editingSale, {
          items: draftItems,
          paymentMethod: customSplits ? customSplits[0].method : paymentMethod,
          paymentBreakdown: customSplits,
          customerName,
          notes,
        });
        setFeedback({
          type: 'success',
          text: `Vente ${editingSale.saleNumber} modifiée, stocks ajustés et opération journalisée.`,
        });
      } else {
        const created = await createSaleTransaction(profile, {
          locationId: targetLocation,
          items: draftItems,
          paymentMethod: customSplits ? customSplits[0].method : paymentMethod,
          paymentBreakdown: customSplits,
          customerName,
          notes,
          clientSaleId: pendingClientSaleId || undefined,
        });
        setReceiptSale(created);
        setFeedback({
          type: 'success',
          text: `Vente ${created.saleNumber} enregistrée (${formatFCFA(created.totalAmount)}). Modifiable pendant 30 minutes.`,
        });
      }
      setConfirmSaveOpen(false);
      setFormOpen(false);
      setEditingSale(null);
      setPendingClientSaleId('');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erreur lors de la sauvegarde.';
      const readable = msg.includes('PERMISSION_DENIED')
        ? 'Délai de modification de 30 minutes expiré ou permissions insuffisantes.'
        : msg;
      setFormError(readable);
      setFeedback({
        type: 'error',
        text: readable,
      });
      setConfirmSaveOpen(false);
    } finally {
      setSaving(false);
      submittingRef.current = false;
    }
  };

  const handleConfirmCancelSale = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancelTarget) return;
    setCancelling(true);
    setFeedback(null);
    try {
      await cancelSaleWithRestock(profile, cancelTarget, cancelReason);
      setFeedback({
        type: 'success',
        text: `Vente ${cancelTarget.saleNumber} annulée avec traçabilité : stock restitué et recette retirée.`,
      });
      setCancelTarget(null);
      setCancelReason('');
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erreur lors de l’annulation.',
      });
    } finally {
      setCancelling(false);
    }
  };

  const handleConfirmDeleteSale = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deleteTarget) return;
    setDeleting(true);
    setFeedback(null);
    try {
      await deleteSaleWithRestock(profile, deleteTarget, deleteReason);
      setFeedback({
        type: 'success',
        text: `Vente ${deleteTarget.saleNumber} supprimée définitivement avec restitution des stocks et audit.`,
      });
      setDeleteTarget(null);
      setDeleteReason('');
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erreur lors de la suppression.',
      });
    } finally {
      setDeleting(false);
    }
  };

  const draftSummary = useMemo(() => {
    if (draftItems.length === 0) return { totalAmount: 0, totalUnits: 0 };
    try {
      const c = computeSaleTotals(draftItems);
      return { totalAmount: c.totalAmount, totalUnits: c.totalUnits };
    } catch {
      return {
        totalAmount: draftItems.reduce((sum, i) => sum + i.quantity * i.unitPrice, 0),
        totalUnits: draftItems.reduce((sum, i) => sum + i.quantity, 0),
      };
    }
  }, [draftItems]);

  const columns: DataColumn<Sale>[] = [
    {
      key: 'number',
      header: 'Référence & Date',
      render: (s) => (
        <div>
          <div className="flex items-center gap-1.5">
            <span className="font-mono text-xs font-bold text-blue-800">{s.saleNumber}</span>
            {s.status === 'annulee' ? (
              <span className="rounded bg-red-50 px-1.5 py-0.5 text-[10px] font-semibold text-red-700">
                Annulée
              </span>
            ) : (
              <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-blue-800">
                Validée
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500">{formatDateTimeFR(s.createdAt)}</p>
        </div>
      ),
    },
    {
      key: 'site',
      header: 'Emplacement & Vendeur',
      render: (s) => (
        <div>
          <p className="text-xs font-semibold text-slate-900">{LOCATION_LABELS[s.locationId]}</p>
          <p className="text-xs text-slate-500">
            {s.sellerName} · <span className="font-mono">{s.sellerMatricule}</span>
          </p>
        </div>
      ),
    },
    {
      key: 'items',
      header: 'Articles & Caractéristiques',
      render: (s) => {
        const first = s.items[0];
        const firstChar =
          first?.characteristics || productMap.get(first?.productId || '')?.characteristics || '';
        const totalUnits = s.items.reduce((acc, it) => acc + it.quantity, 0);
        return (
          <div className="max-w-xs">
            <p className="truncate text-xs font-medium text-slate-800">
              {first ? `${first.name} (×${first.quantity})` : '—'}
              {s.items.length > 1 ? ` + ${s.items.length - 1} autre(s)` : ''}
            </p>
            <p className="truncate text-[11px] text-slate-500">
              {firstChar ? `${firstChar} · ` : ''}
              {totalUnits} unité(s) · {formatSalePaymentSummary(s)}
            </p>
          </div>
        );
      },
    },
    {
      key: 'total',
      header: 'Montant TTC',
      align: 'right',
      render: (s) => (
        <span
          className={`font-mono text-sm font-bold tabular-nums ${
            s.status === 'annulee' ? 'text-slate-400 line-through' : 'text-slate-900'
          }`}
        >
          {formatFCFA(s.totalAmount)}
        </span>
      ),
    },
    {
      key: 'window',
      header: 'Verrouillage 30 min',
      render: (s) => {
        if (s.status === 'annulee') {
          return (
            <div>
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-red-700">
                <Ban className="h-3.5 w-3.5" />
                Annulée
              </span>
              {s.cancellationReason && (
                <p className="max-w-[170px] truncate text-[11px] text-slate-500" title={s.cancellationReason}>
                  {s.cancellationReason}
                </p>
              )}
            </div>
          );
        }
        const { editable, remainingSeconds } = isSaleEditableWithin30Minutes(s, nowMs);
        if (editable) {
          return (
            <span className="inline-flex items-center gap-1 font-mono text-xs font-semibold text-blue-700 tabular-nums">
              <Clock className="h-3.5 w-3.5" />
              Modifiable ({formatCountdown(remainingSeconds)})
            </span>
          );
        }
        return (
          <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-500">
            <Lock className="h-3.5 w-3.5" />
            Verrouillé (&gt; 30 min)
          </span>
        );
      },
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (s) => {
        const canEditThisSale = canActorEditSale(profile, s, nowMs);
        const isCancelled = s.status === 'annulee';

        return (
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setDetailSale(s)}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <Eye className="h-3.5 w-3.5" />
              Détails
            </button>
            <button
              type="button"
              onClick={() => setReceiptSale(s)}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <Printer className="h-3.5 w-3.5" />
              Reçu
            </button>
            {canEditThisSale && (
              <button
                type="button"
                onClick={() => openEditSaleModal(s)}
                className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-800 hover:bg-blue-100 whitespace-nowrap"
              >
                <Edit2 className="h-3.5 w-3.5" />
                Modifier
              </button>
            )}
            {canCancelSales && !isCancelled && (
              <button
                type="button"
                onClick={() => {
                  setCancelTarget(s);
                  setCancelReason('');
                }}
                className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-red-50 px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-100 whitespace-nowrap"
              >
                <Ban className="h-3.5 w-3.5" />
                Annuler
              </button>
            )}
            {canDeleteSales && (
              <button
                type="button"
                onClick={() => {
                  setDeleteTarget(s);
                  setDeleteReason('');
                }}
                className="inline-flex items-center gap-1 rounded-md border border-red-300 bg-red-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-red-700 whitespace-nowrap"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Supprimer
              </button>
            )}
          </div>
        );
      },
    },
  ];

  return (
    <div className="space-y-6">
      <div className={receiptSale ? 'no-print space-y-6' : 'space-y-6'}>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-xl font-bold text-slate-900">Ventes &amp; Historique de Caisse</h2>
          <p className="mt-0.5 text-sm text-slate-600">
            Enregistrement par emplacement autorisé, décrémentation automatique du stock et verrouillage strict après 30 minutes.
          </p>
        </div>

        <button
          type="button"
          onClick={openNewSaleModal}
          className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-800 whitespace-nowrap shrink-0"
        >
          <Plus className="h-4 w-4" />
          Nouvelle vente
        </button>
      </div>

      {/* Synthèse sur le périmètre filtré */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-semibold text-slate-500">Ventes validées</p>
          <p className="mt-1.5 font-mono text-xl font-bold text-slate-900 tabular-nums">
            {summaryKpis.validCount}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-semibold text-slate-500">Chiffre d’affaires net</p>
          <p className="mt-1.5 font-mono text-xl font-bold text-blue-800 tabular-nums">
            {formatFCFA(summaryKpis.validRevenue)}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-semibold text-slate-500">Unités écoulées</p>
          <p className="mt-1.5 font-mono text-xl font-bold text-slate-900 tabular-nums">
            {summaryKpis.validUnits.toLocaleString('fr-FR')} u.
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-semibold text-slate-500">Ventes annulées (tracées)</p>
          <p className="mt-1.5 font-mono text-xl font-bold text-red-600 tabular-nums">
            {summaryKpis.cancelledCount}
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
        data={filteredSales}
        columns={columns}
        keyExtractor={(s) => s.id}
        loading={loading}
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="Rechercher N° vente, vendeur, client, article ou caractéristique..."
        emptyTitle="Aucune vente enregistrée"
        emptyDescription="Enregistrez une vente sur votre emplacement pour décrémenter le stock et générer le rapport journalier."
        emptyAction={
          <button
            type="button"
            onClick={openNewSaleModal}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800"
          >
            <ShoppingCart className="h-4 w-4" />
            Enregistrer une vente
          </button>
        }
        filterToolbar={
          <div className="flex flex-wrap items-center gap-2">
            {isGlobal && (
              <select
                aria-label="Filtrer par emplacement"
                value={siteFilter}
                onChange={(e) => setSiteFilter(e.target.value as UserLocationScope)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700"
              >
                <option value="all">Tous emplacements</option>
                <option value="depot_principal">Dépôt Principal</option>
                <option value="boutique_1">Boutique 1</option>
                <option value="boutique_2">Boutique 2</option>
              </select>
            )}
            <select
              aria-label="Filtrer par vendeur"
              value={sellerFilter}
              onChange={(e) => setSellerFilter(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700"
            >
              <option value="all">Tous les vendeurs</option>
              {distinctSellers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
            <select
              aria-label="Filtrer par statut"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'all' | 'validee' | 'annulee')}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700"
            >
              <option value="all">Tous statuts</option>
              <option value="validee">Validées</option>
              <option value="annulee">Annulées</option>
            </select>
            <select
              aria-label="Filtrer par mode de paiement"
              value={paymentFilter}
              onChange={(e) => setPaymentFilter(e.target.value as 'all' | PaymentMethod)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700"
            >
              <option value="all">Tous paiements</option>
              <option value="especes">Espèces</option>
              <option value="mobile_money">Mobile Money</option>
              <option value="virement">Virement bancaire</option>
              <option value="carte">Carte bancaire</option>
            </select>
            <input
              type="date"
              aria-label="Date de début"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700"
            />
            <input
              type="date"
              aria-label="Date de fin"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700"
            />
          </div>
        }
      />

      {/* Modal Nouvelle / Modifier Vente */}
      {formOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  {editingSale
                    ? `Modifier la vente ${editingSale.saleNumber}`
                    : 'Enregistrer une nouvelle vente'}
                </h3>
                <p className="text-xs text-slate-500">
                  Emplacement :{' '}
                  <strong>
                    {LOCATION_LABELS[editingSale ? editingSale.locationId : isGlobal ? saleLocation : fixedLocation]}
                  </strong>{' '}
                  · Vendeur : {profile.firstName} {profile.lastName} ({profile.matricule})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setFormOpen(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-4">
              {formError && (
                <div className="flex items-center justify-between rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
                  <span>{formError}</span>
                  <button
                    type="button"
                    onClick={() => setFormError(null)}
                    aria-label="Fermer l'alerte"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
              {isGlobal && !editingSale && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    Point de vente *
                  </label>
                  <select
                    value={saleLocation}
                    onChange={(e) => {
                      setSaleLocation(e.target.value as LocationId);
                      setDraftItems([]);
                      setSelectedProdId('');
                    }}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    <option value="depot_principal">Dépôt Principal</option>
                    <option value="boutique_1">Boutique 1</option>
                    <option value="boutique_2">Boutique 2</option>
                  </select>
                </div>
              )}

              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-2.5">
                <p className="text-xs font-semibold text-slate-700">Ajouter un article en stock</p>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <select
                    value={selectedProdId}
                    onChange={(e) => {
                      setSelectedProdId(e.target.value);
                      setFormError(null);
                    }}
                    className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    <option value="">Sélectionner un article disponible...</option>
                    {availableProductsForSaleSite.map(({ product, available }) => (
                      <option key={product.id} value={product.id}>
                        {product.reference} — {product.name} · {formatFCFA(product.sellingPrice)}{' '}
                        (Dispo: {available})
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    min="1"
                    value={itemQty}
                    onChange={(e) => {
                      setItemQty(e.target.value);
                      setFormError(null);
                    }}
                    className="w-24 rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm"
                    aria-label="Quantité vendue"
                  />
                  <button
                    type="button"
                    disabled={!selectedProdId}
                    onClick={handleAddLine}
                    className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
                  >
                    Ajouter
                  </button>
                </div>
                {selectedProductEntry && (
                  <div className="rounded-md border border-blue-200 bg-white px-3 py-2 text-xs text-slate-700">
                    <span className="font-semibold text-blue-800">Caractéristiques : </span>
                    {selectedProductEntry.product.characteristics || 'Aucune caractéristique renseignée'}
                  </div>
                )}
              </div>

              {draftItems.length > 0 && (
                <div className="overflow-hidden rounded-lg border border-slate-200">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-slate-600">
                      <tr>
                        <th className="px-3 py-2">Article &amp; Caractéristiques</th>
                        <th className="px-3 py-2 text-right">PU (FCFA)</th>
                        <th className="px-3 py-2 text-right">Qté</th>
                        <th className="px-3 py-2 text-right">Total article</th>
                        <th className="px-3 py-2 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {draftItems.map((it) => {
                        const maxAvail =
                          (stocks.find(
                            (s) =>
                              s.locationId ===
                                (editingSale
                                  ? editingSale.locationId
                                  : isGlobal
                                    ? saleLocation
                                    : fixedLocation) && s.productId === it.productId
                          )?.quantity ?? 0) +
                          (editingSale?.items.find((x) => x.productId === it.productId)?.quantity ?? 0);

                        return (
                          <tr key={it.productId}>
                            <td className="px-3 py-2">
                              <p className="font-medium text-slate-900">
                                <span className="font-mono text-blue-800">{it.reference}</span> ·{' '}
                                {it.name}
                              </p>
                              {it.characteristics && (
                                <p className="text-[11px] text-slate-500">{it.characteristics}</p>
                              )}
                            </td>
                            <td className="px-3 py-2 text-right font-mono tabular-nums">
                              {formatFCFA(it.unitPrice)}
                            </td>
                            <td className="px-3 py-2 text-right">
                              <input
                                type="number"
                                min="1"
                                max={Math.max(1, maxAvail)}
                                value={it.quantity}
                                onChange={(e) => {
                                  const nextQ = Math.max(
                                    1,
                                    Math.min(maxAvail, Math.round(Number(e.target.value || 1)))
                                  );
                                  setDraftItems((prev) =>
                                    prev.map((x) =>
                                      x.productId === it.productId
                                        ? {
                                            ...x,
                                            quantity: nextQ,
                                            subtotal: nextQ * x.unitPrice,
                                          }
                                        : x
                                    )
                                  );
                                }}
                                className="w-16 rounded border border-slate-300 px-2 py-1 text-right font-mono text-xs"
                              />
                            </td>
                            <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums">
                              {formatFCFA(it.quantity * it.unitPrice)}
                            </td>
                            <td className="px-3 py-2 text-right">
                              <button
                                type="button"
                                onClick={() =>
                                  setDraftItems((prev) =>
                                    prev.filter((x) => x.productId !== it.productId)
                                  )
                                }
                                className="text-red-600 hover:text-red-700"
                                aria-label="Retirer ligne"
                              >
                                <Trash2 className="inline h-3.5 w-3.5" />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-4 py-2.5 text-sm font-bold text-slate-900 tabular-nums">
                    <span>Montant total ({draftSummary.totalUnits} unité(s))</span>
                    <span className="font-mono text-blue-800">
                      {formatFCFA(draftSummary.totalAmount)}
                    </span>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <div className="flex items-center justify-between">
                    <label className="block text-xs font-semibold text-slate-700">
                      Mode de paiement *
                    </label>
                    <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-blue-700">
                      <input
                        type="checkbox"
                        checked={useSplitPayment}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setUseSplitPayment(checked);
                          setFormError(null);
                          if (checked && draftSummary.totalAmount > 0) {
                            setPaymentSplits([
                              { method: paymentMethod, amount: String(draftSummary.totalAmount) },
                              { method: paymentMethod === 'especes' ? 'mobile_money' : 'especes', amount: '0' },
                            ]);
                          }
                        }}
                        className="rounded border-slate-300 text-blue-700"
                      />
                      Paiement mixte (plusieurs modes)
                    </label>
                  </div>

                  {!useSplitPayment ? (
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
                  ) : (
                    <div className="mt-1.5 space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                      {paymentSplits.map((sp, idx) => (
                        <div key={idx} className="flex items-center gap-2">
                          <select
                            value={sp.method}
                            onChange={(e) =>
                              setPaymentSplits((prev) =>
                                prev.map((row, i) =>
                                  i === idx ? { ...row, method: e.target.value as PaymentMethod } : row
                                )
                              )
                            }
                            className="flex-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                          >
                            <option value="especes">Espèces</option>
                            <option value="mobile_money">Mobile Money</option>
                            <option value="virement">Virement bancaire</option>
                            <option value="carte">Carte bancaire</option>
                          </select>
                          <input
                            type="number"
                            min="1"
                            value={sp.amount}
                            onChange={(e) =>
                              setPaymentSplits((prev) =>
                                prev.map((row, i) =>
                                  i === idx ? { ...row, amount: e.target.value } : row
                                )
                              )
                            }
                            placeholder="FCFA"
                            className="w-28 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-right font-mono text-xs"
                          />
                          {paymentSplits.length > 2 && (
                            <button
                              type="button"
                              onClick={() =>
                                setPaymentSplits((prev) => prev.filter((_, i) => i !== idx))
                              }
                              className="text-red-600 hover:text-red-700"
                              aria-label="Supprimer mode"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      ))}
                      <div className="flex items-center justify-between pt-1 text-[11px]">
                        <button
                          type="button"
                          onClick={() =>
                            setPaymentSplits((prev) => [...prev, { method: 'carte', amount: '0' }])
                          }
                          className="font-semibold text-blue-700 hover:underline"
                        >
                          + Ajouter un mode
                        </button>
                        {(() => {
                          const sum = paymentSplits.reduce(
                            (acc, sp) => acc + Math.round(Number(sp.amount || 0)),
                            0
                          );
                          const diff = draftSummary.totalAmount - sum;
                          return (
                            <span
                              className={`font-mono font-semibold tabular-nums ${
                                diff === 0 ? 'text-blue-700' : 'text-red-600'
                              }`}
                            >
                              {diff === 0
                                ? 'Répartition équilibrée'
                                : `Reste à répartir : ${formatFCFA(diff)}`}
                            </span>
                          );
                        })()}
                      </div>
                    </div>
                  )}
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    Nom du client (optionnel)
                  </label>
                  <input
                    type="text"
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    placeholder="Client comptoir"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700">Notes</label>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Observation facultative..."
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div className="flex justify-end gap-3 border-t border-slate-200 pt-4">
                <button
                  type="button"
                  onClick={() => setFormOpen(false)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700"
                >
                  Annuler
                </button>
                <button
                  type="button"
                  disabled={draftItems.length === 0}
                  onClick={() => {
                    if (useSplitPayment) {
                      try {
                        normalizePaymentBreakdown(
                          draftSummary.totalAmount,
                          paymentMethod,
                          paymentSplits.map((sp) => ({
                            method: sp.method,
                            amount: Math.round(Number(sp.amount || 0)),
                          }))
                        );
                        setFormError(null);
                      } catch (err) {
                        setFormError(
                          err instanceof Error ? err.message : 'Répartition de paiement invalide.'
                        );
                        return;
                      }
                    }
                    setConfirmSaveOpen(true);
                  }}
                  className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
                >
                  {editingSale ? 'Enregistrer les modifications' : 'Valider la vente'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal Détails complets d'une vente */}
      {detailSale && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-base font-bold text-slate-900 font-mono">
                    {detailSale.saleNumber}
                  </h3>
                  {detailSale.status === 'annulee' ? (
                    <span className="rounded bg-red-50 px-2 py-0.5 text-xs font-semibold text-red-700">
                      Vente annulée
                    </span>
                  ) : (
                    <span className="rounded bg-blue-50 px-2 py-0.5 text-xs font-semibold text-blue-800">
                      Validée
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-500">
                  {formatDateTimeFR(detailSale.createdAt)} · {LOCATION_LABELS[detailSale.locationId]}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDetailSale(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-4 text-xs">
              <div className="grid grid-cols-1 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3 sm:grid-cols-3">
                <div>
                  <span className="text-slate-500">Vendeur</span>
                  <p className="font-semibold text-slate-900">
                    {detailSale.sellerName} ({detailSale.sellerMatricule})
                  </p>
                </div>
                <div>
                  <span className="text-slate-500">Client</span>
                  <p className="font-semibold text-slate-900">
                    {detailSale.customerName || 'Client comptoir'}
                  </p>
                </div>
                <div>
                  <span className="text-slate-500">Mode de paiement</span>
                  <p className="font-semibold text-slate-900">
                    {formatSalePaymentSummary(detailSale)}
                  </p>
                </div>
              </div>

              {detailSale.status === 'annulee' && (
                <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-red-800">
                  <p className="font-bold">Annulation enregistrée</p>
                  <p className="mt-0.5">
                    Par : {detailSale.cancelledByName || '—'} ·{' '}
                    {formatDateTimeFR(detailSale.cancelledAt)}
                  </p>
                  <p className="mt-0.5">Motif : {detailSale.cancellationReason || '—'}</p>
                </div>
              )}

              <div className="overflow-hidden rounded-lg border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-3 py-2">Réf &amp; Article</th>
                      <th className="px-3 py-2">Caractéristiques</th>
                      <th className="px-3 py-2 text-right">PU</th>
                      <th className="px-3 py-2 text-right">Qté</th>
                      <th className="px-3 py-2 text-right">Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {detailSale.items.map((it) => (
                      <tr key={it.productId}>
                        <td className="px-3 py-2">
                          <span className="font-mono font-semibold text-blue-800">
                            {it.reference}
                          </span>
                          <p className="font-medium text-slate-900">{it.name}</p>
                        </td>
                        <td className="px-3 py-2 text-slate-600">
                          {it.characteristics ||
                            productMap.get(it.productId)?.characteristics ||
                            '—'}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">
                          {formatFCFA(it.unitPrice)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">
                          {it.quantity}
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums">
                          {formatFCFA(it.subtotal)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div className="flex justify-between border-t border-slate-200 bg-slate-50 px-4 py-2.5 text-sm font-bold text-slate-900">
                  <span>Total de la vente</span>
                  <span className="font-mono text-blue-800">
                    {formatFCFA(detailSale.totalAmount)}
                  </span>
                </div>
              </div>

              {detailSale.notes && (
                <p className="text-slate-600">
                  <strong>Notes :</strong> {detailSale.notes}
                </p>
              )}

              <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
                <button
                  type="button"
                  onClick={() => {
                    const target = detailSale;
                    setDetailSale(null);
                    setReceiptSale(target);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <Printer className="h-3.5 w-3.5" />
                  Ouvrir le reçu
                </button>
                <button
                  type="button"
                  onClick={() => setDetailSale(null)}
                  className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800"
                >
                  Fermer
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      </div>

      {/* Modal Reçu Imprimable */}
      {receiptSale && (
        <div className="print-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="print-a4-sheet w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="no-print mb-4 flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-sm font-bold text-slate-900">Bordereau de vente</h3>
              <button
                type="button"
                onClick={() => setReceiptSale(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-4 text-xs text-slate-800">
              <div className="border-b border-dashed border-slate-300 pb-3 text-center">
                <p className="text-base font-bold text-[#0F2747]">GESTOCK PRO</p>
                <p className="font-semibold">{LOCATION_LABELS[receiptSale.locationId]}</p>
                <p className="mt-1 font-mono text-slate-600">{receiptSale.saleNumber}</p>
                <p className="font-mono text-slate-500">
                  {formatDateTimeFR(receiptSale.createdAt)} (Abidjan)
                </p>
                {receiptSale.status === 'annulee' && (
                  <p className="mt-1 font-bold text-red-600 uppercase">VENTE ANNULÉE</p>
                )}
              </div>

              <div className="space-y-1 text-xs">
                <p>
                  <strong>Vendeur :</strong> {receiptSale.sellerName} ({receiptSale.sellerMatricule})
                </p>
                <p>
                  <strong>Client :</strong> {receiptSale.customerName || 'Client comptoir'}
                </p>
                <p>
                  <strong>Règlement :</strong> {formatSalePaymentSummary(receiptSale)}
                </p>
              </div>

              <table className="w-full border-t border-b border-dashed border-slate-300 py-2">
                <thead>
                  <tr className="text-left text-[11px] text-slate-500">
                    <th className="py-1">Article</th>
                    <th className="py-1 text-right">PU</th>
                    <th className="py-1 text-right">Qté</th>
                    <th className="py-1 text-right">Montant</th>
                  </tr>
                </thead>
                <tbody>
                  {receiptSale.items.map((it) => {
                    const charText =
                      it.characteristics || productMap.get(it.productId)?.characteristics || '';
                    return (
                      <tr key={it.productId}>
                        <td className="py-1 pr-2">
                          {it.name}
                          <span className="block font-mono text-[10px] text-slate-500">
                            {productMap.get(it.productId)?.reference || it.reference}
                          </span>
                          {charText && (
                            <span className="block text-[10px] text-slate-500">{charText}</span>
                          )}
                        </td>
                        <td className="py-1 text-right font-mono tabular-nums">
                          {formatFCFA(it.unitPrice)}
                        </td>
                        <td className="py-1 text-right font-mono tabular-nums">{it.quantity}</td>
                        <td className="py-1 text-right font-mono tabular-nums">
                          {formatFCFA(it.subtotal)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>

              <div className="flex items-center justify-between text-sm font-bold text-slate-900">
                <span>TOTAL {receiptSale.status === 'annulee' ? '(ANNULÉ)' : 'PAYÉ'}</span>
                <span className="font-mono text-base tabular-nums">
                  {formatFCFA(receiptSale.totalAmount)}
                </span>
              </div>
            </div>

            <div className="no-print mt-6 flex justify-end gap-2 border-t border-slate-200 pt-4">
              <button
                type="button"
                onClick={() => setReceiptSale(null)}
                className="rounded-lg border border-slate-300 px-3.5 py-2 text-xs font-medium text-slate-700"
              >
                Fermer
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800"
              >
                <Printer className="h-3.5 w-3.5" />
                Imprimer le reçu
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Annulation tracée (Manager / Super Admin) */}
      {cancelTarget && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Annuler la vente {cancelTarget.saleNumber}
                </h3>
                <p className="text-xs text-slate-500">
                  {LOCATION_LABELS[cancelTarget.locationId]} · {formatFCFA(cancelTarget.totalAmount)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCancelTarget(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={(e) => void handleConfirmCancelSale(e)} className="mt-4 space-y-4">
              <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800">
                La vente restera visible dans l’historique avec le statut <strong>Annulée</strong>. Les quantités seront restituées au stock et la recette correspondante retirée de la trésorerie.
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Motif officiel d’annulation (min. 5 caractères) *
                </label>
                <textarea
                  required
                  minLength={5}
                  maxLength={300}
                  rows={3}
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                  placeholder="Ex. : Erreur de saisie client confirmée par le responsable..."
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div className="flex justify-end gap-3 border-t border-slate-200 pt-4">
                <button
                  type="button"
                  onClick={() => setCancelTarget(null)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700"
                >
                  Retour
                </button>
                <button
                  type="submit"
                  disabled={cancelling || cancelReason.trim().length < 5}
                  className="rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                >
                  {cancelling ? 'Annulation...' : 'Confirmer l’annulation'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Suppression définitive (Super Admin uniquement) */}
      {deleteTarget && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-red-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-base font-bold text-red-700">
                  Supprimer définitivement {deleteTarget.saleNumber}
                </h3>
                <p className="text-xs text-slate-500">
                  Action réservée au Super Administrateur · {formatFCFA(deleteTarget.totalAmount)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={(e) => void handleConfirmDeleteSale(e)} className="mt-4 space-y-4">
              <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800">
                Cette suppression effacera la fiche de vente après avoir restitué le stock (si non annulée), nettoyé les écritures financières liées et enregistré un journal d’audit permanent.
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Justification de suppression (min. 5 caractères) *
                </label>
                <textarea
                  required
                  minLength={5}
                  maxLength={300}
                  rows={3}
                  value={deleteReason}
                  onChange={(e) => setDeleteReason(e.target.value)}
                  placeholder="Ex. : Ticket de test ou doublon validé par la direction..."
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div className="flex justify-end gap-3 border-t border-slate-200 pt-4">
                <button
                  type="button"
                  onClick={() => setDeleteTarget(null)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={deleting || deleteReason.trim().length < 5}
                  className="rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                >
                  {deleting ? 'Suppression...' : 'Supprimer définitivement'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmModal
        open={confirmSaveOpen}
        title={editingSale ? 'Confirmer la modification de la vente' : 'Confirmer la vente'}
        description={
          editingSale
            ? `Vous allez mettre à jour ${editingSale.saleNumber} pour un nouveau total de ${formatFCFA(draftSummary.totalAmount)}. Les stocks seront ajustés automatiquement.`
            : `Montant total : ${formatFCFA(draftSummary.totalAmount)} (${
                useSplitPayment ? 'Paiement mixte' : PAYMENT_METHOD_LABELS[paymentMethod]
              }). Le stock de ${LOCATION_LABELS[isGlobal ? saleLocation : fixedLocation]} sera décrémenté immédiatement.`
        }
        confirmLabel={editingSale ? 'Confirmer la modification' : 'Encaisser et valider'}
        loading={saving}
        onConfirm={() => void handleConfirmSaveSale()}
        onCancel={() => setConfirmSaveOpen(false)}
      />
    </div>
  );
};
