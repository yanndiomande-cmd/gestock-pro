import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Bell,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Eye,
  Printer,
  Plus,
  ShieldCheck,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { ConfirmModal } from '../components/ConfirmModal';
import { DataColumn, DataTable } from '../components/DataTable';
import { Logo } from '../components/Logo';
import {
  createTransferFromDepot,
  decideTransferReception,
  reconcileTransferDiscrepancy,
} from '../services/firestoreService';
import {
  LOCATION_LABELS,
  LocationInfo,
  Product,
  StockLevel,
  TRANSFER_STATUS_LABELS,
  Transfer,
  TransferItem,
  TransferStatus,
  UserProfile,
} from '../types';
import { formatDateTimeFR, formatFCFA, generateDocId } from '../utils/format';
import {
  canActorCreateTransfer,
  canActorDecideTransferReception,
  canActorReconcileTransfer,
  ReconciliationLineInput,
} from '../utils/transferEngine';

interface TransfertsModuleProps {
  profile: UserProfile;
  products: Product[];
  stocks: StockLevel[];
  transfers: Transfer[];
  locations: LocationInfo[];
  loading: boolean;
}

const RECONCILIATION_LABELS: Record<NonNullable<Transfer['reconciliationStatus']>, string> = {
  non_requis: 'Conforme',
  en_attente_rapprochement: 'Rapprochement physique requis',
  rapproche: 'Rapproché',
};

export const TransfertsModule: React.FC<TransfertsModuleProps> = ({
  profile,
  products,
  stocks,
  transfers,
  locations,
  loading,
}) => {
  const isManager = profile.role === 'manager';
  const isVendeurPrincipal = profile.role === 'vendeur_principal';
  const canCreate = canActorCreateTransfer(profile);

  const [statusFilter, setStatusFilter] = useState<'all' | TransferStatus>('all');
  const [search, setSearch] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  // Create Transfer Modal (Manager ONLY)
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [destination, setDestination] = useState<'boutique_1' | 'boutique_2'>('boutique_1');
  const [draftItems, setDraftItems] = useState<TransferItem[]>([]);
  const [selectedProdId, setSelectedProdId] = useState('');
  const [itemQty, setItemQty] = useState('1');
  const [notes, setNotes] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);
  const [confirmCreateOpen, setConfirmCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const creatingLockRef = useRef(false);
  const pendingClientTransferIdRef = useRef<string | null>(null);

  // Detail & Printable PDF Receipt Modals
  const [detailTransfer, setDetailTransfer] = useState<Transfer | null>(null);
  const [printTransfer, setPrintTransfer] = useState<Transfer | null>(null);

  // Reception Inspection Modal (Vendeur Principal ONLY)
  const [receptionTarget, setReceptionTarget] = useState<Transfer | null>(null);
  const [receptionDecision, setReceptionDecision] = useState<'valide' | 'rejete'>('valide');
  const [receivedQtyMap, setReceivedQtyMap] = useState<Record<string, string>>({});
  const [returnedQtyMap, setReturnedQtyMap] = useState<Record<string, string>>({});
  const [anomalyComment, setAnomalyComment] = useState('');
  const [rejectionReason, setRejectionReason] = useState('');
  const [receptionError, setReceptionError] = useState<string | null>(null);
  const [deciding, setDeciding] = useState(false);
  const decidingLockRef = useRef(false);

  // Physical Reconciliation Modal (Manager / Super Admin)
  const [reconcileTarget, setReconcileTarget] = useState<Transfer | null>(null);
  const [reconcileInputs, setReconcileInputs] = useState<
    Record<string, { returned: string; lost: string }>
  >({});
  const [reconciliationNote, setReconciliationNote] = useState('');
  const [reconcileError, setReconcileError] = useState<string | null>(null);
  const [reconciling, setReconciling] = useState(false);
  const reconcilingLockRef = useRef(false);

  const locationMap = useMemo(() => {
    const map = new Map<string, LocationInfo>();
    for (const loc of locations) {
      map.set(loc.id, loc);
    }
    return map;
  }, [locations]);

  const productById = useMemo(() => {
    const map = new Map<string, Product>();
    for (const p of products) {
      map.set(p.id, p);
    }
    return map;
  }, [products]);

  const depotStockByProduct = useMemo(() => {
    const map = new Map<string, StockLevel>();
    for (const st of stocks) {
      if (st.locationId === 'depot_principal') {
        map.set(st.productId, st);
      }
    }
    return map;
  }, [stocks]);

  const availableDepotProducts = useMemo(() => {
    return products
      .filter((p) => p.isActive && (depotStockByProduct.get(p.id)?.quantity ?? 0) > 0)
      .map((p) => ({
        product: p,
        available: depotStockByProduct.get(p.id)?.quantity ?? 0,
      }));
  }, [products, depotStockByProduct]);

  const pendingReceptionsForMe = useMemo(() => {
    if (!isVendeurPrincipal) return [];
    return transfers.filter((t) => canActorDecideTransferReception(profile, t));
  }, [transfers, isVendeurPrincipal, profile]);

  const pendingReconciliations = useMemo(() => {
    return transfers.filter((t) => canActorReconcileTransfer(profile, t));
  }, [transfers, profile]);

  const stats = useMemo(() => {
    let pending = 0;
    let validated = 0;
    let rejected = 0;
    let awaitingRec = 0;
    for (const t of transfers) {
      if (t.status === 'en_attente') pending += 1;
      else if (t.status === 'valide') validated += 1;
      else if (t.status === 'rejete') rejected += 1;
      if (t.reconciliationStatus === 'en_attente_rapprochement') awaitingRec += 1;
    }
    return { total: transfers.length, pending, validated, rejected, awaitingRec };
  }, [transfers]);

  const filteredTransfers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return transfers.filter((t) => {
      if (statusFilter !== 'all' && t.status !== statusFilter) return false;
      if (
        q &&
        !t.transferNumber.toLowerCase().includes(q) &&
        !t.createdByName.toLowerCase().includes(q) &&
        !LOCATION_LABELS[t.destinationLocationId].toLowerCase().includes(q) &&
        !t.items.some(
          (it) =>
            it.name.toLowerCase().includes(q) || it.reference.toLowerCase().includes(q)
        )
      ) {
        return false;
      }
      return true;
    });
  }, [transfers, statusFilter, search]);

  const openCreateModal = () => {
    setCreateError(null);
    pendingClientTransferIdRef.current = generateDocId('trf');
    setShowCreateModal(true);
  };

  const handleAddDraftItem = () => {
    const found = availableDepotProducts.find((x) => x.product.id === selectedProdId);
    if (!found) return;
    const qty = Math.max(1, Math.round(Number(itemQty || 1)));
    const alreadyInDraft = draftItems.find((i) => i.productId === found.product.id)?.quantity ?? 0;

    if (alreadyInDraft + qty > found.available) {
      setCreateError(
        `Stock disponible au Dépôt insuffisant pour ${found.product.name} (disponible : ${found.available} ${found.product.unit}).`
      );
      return;
    }

    setCreateError(null);
    if (alreadyInDraft > 0) {
      setDraftItems((prev) =>
        prev.map((i) =>
          i.productId === found.product.id ? { ...i, quantity: i.quantity + qty } : i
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
          unitPrice: found.product.sellingPrice,
        },
      ]);
    }
    setItemQty('1');
  };

  const handleUpdateDraftItemQty = (productId: string, rawVal: string) => {
    const parsed = Math.round(Number(rawVal));
    const available = depotStockByProduct.get(productId)?.quantity ?? 0;
    if (!Number.isFinite(parsed) || parsed < 1) {
      setCreateError('La quantité transférée doit être supérieure ou égale à 1.');
      return;
    }
    if (parsed > available) {
      setCreateError(`Quantité maximale disponible au Dépôt : ${available}.`);
      return;
    }
    setCreateError(null);
    setDraftItems((prev) =>
      prev.map((it) => (it.productId === productId ? { ...it, quantity: parsed } : it))
    );
  };

  const handleConfirmCreateTransfer = async () => {
    if (creatingLockRef.current) return;
    creatingLockRef.current = true;
    setCreating(true);
    setCreateError(null);
    setFeedback(null);

    try {
      const clientTransferId = pendingClientTransferIdRef.current || generateDocId('trf');
      pendingClientTransferIdRef.current = clientTransferId;

      const trfNum = await createTransferFromDepot(
        profile,
        destination,
        draftItems,
        notes,
        clientTransferId
      );
      pendingClientTransferIdRef.current = null;
      setConfirmCreateOpen(false);
      setShowCreateModal(false);
      setDraftItems([]);
      setNotes('');
      setSelectedProdId('');
      setFeedback({
        type: 'success',
        text: `Bon de transfert ${trfNum} créé (statut EN ATTENTE) vers ${LOCATION_LABELS[destination]}. Le stock du Dépôt a été réservé.`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erreur lors de la création du transfert.';
      setCreateError(msg);
      setFeedback({ type: 'error', text: msg });
      setConfirmCreateOpen(false);
    } finally {
      creatingLockRef.current = false;
      setCreating(false);
    }
  };

  const openReceptionModal = (transfer: Transfer, initialDecision: 'valide' | 'rejete') => {
    const nextReceived: Record<string, string> = {};
    const nextReturned: Record<string, string> = {};
    for (const item of transfer.items) {
      nextReceived[item.productId] = initialDecision === 'valide' ? String(item.quantity) : '0';
      nextReturned[item.productId] = String(item.quantity);
    }
    setReceptionDecision(initialDecision);
    setReceivedQtyMap(nextReceived);
    setReturnedQtyMap(nextReturned);
    setAnomalyComment('');
    setRejectionReason('');
    setReceptionError(null);
    setReceptionTarget(transfer);
  };

  const receptionComputed = useMemo(() => {
    if (!receptionTarget) return { totalSent: 0, totalReceived: 0, totalReturned: 0, missing: 0 };
    let totalSent = 0;
    let totalReceived = 0;
    let totalReturned = 0;
    for (const item of receptionTarget.items) {
      totalSent += item.quantity;
      const rec = Math.max(0, Math.round(Number(receivedQtyMap[item.productId] ?? 0)) || 0);
      const ret = Math.max(0, Math.round(Number(returnedQtyMap[item.productId] ?? 0)) || 0);
      totalReceived += rec;
      totalReturned += ret;
    }
    const missing =
      receptionDecision === 'valide'
        ? Math.max(0, totalSent - totalReceived)
        : Math.max(0, totalSent - totalReturned);
    return { totalSent, totalReceived, totalReturned, missing };
  }, [receptionTarget, receptionDecision, receivedQtyMap, returnedQtyMap]);

  const handleSubmitReception = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!receptionTarget || decidingLockRef.current) return;
    decidingLockRef.current = true;
    setDeciding(true);
    setReceptionError(null);
    setFeedback(null);

    try {
      const receivedQuantitiesByProductId: Record<string, number> = {};
      const returnedQuantitiesByProductId: Record<string, number> = {};

      for (const item of receptionTarget.items) {
        const rec = Math.round(Number(receivedQtyMap[item.productId] ?? 0));
        if (!Number.isFinite(rec) || rec < 0 || rec > item.quantity) {
          throw new Error(
            `Quantité reçue invalide pour ${item.name} (${item.reference}) : entre 0 et ${item.quantity}.`
          );
        }
        receivedQuantitiesByProductId[item.productId] = rec;

        if (receptionDecision === 'rejete') {
          const ret = Math.round(Number(returnedQtyMap[item.productId] ?? 0));
          if (!Number.isFinite(ret) || ret < 0 || ret > item.quantity) {
            throw new Error(
              `Quantité retournée invalide pour ${item.name} (${item.reference}) : entre 0 et ${item.quantity}.`
            );
          }
          returnedQuantitiesByProductId[item.productId] = ret;
        }
      }

      const updated = await decideTransferReception(profile, receptionTarget, {
        decision: receptionDecision,
        receivedQuantitiesByProductId,
        returnedQuantitiesByProductId,
        anomalyComment,
        rejectionReason,
      });

      setReceptionTarget(null);
      if (receptionDecision === 'valide') {
        setPrintTransfer(updated);
        setFeedback({
          type: 'success',
          text: updated.hasDiscrepancy
            ? `Réception ${updated.transferNumber} enregistrée (${updated.receivedItemsCount}/${updated.totalItemsCount} unités). Écart signalé pour rapprochement physique.`
            : `Transfert ${updated.transferNumber} validé (Effectué). Stock boutique crédité et reçu A4 généré.`,
        });
      } else {
        setFeedback({
          type: 'success',
          text: `Transfert ${updated.transferNumber} rejeté. Les quantités retournées ont réintégré le Dépôt Principal et un rapprochement physique a été ouvert.`,
        });
      }
    } catch (err) {
      setReceptionError(
        err instanceof Error ? err.message : 'Impossible de finaliser le contrôle de réception.'
      );
    } finally {
      decidingLockRef.current = false;
      setDeciding(false);
    }
  };

  const openReconciliationModal = (transfer: Transfer) => {
    const initial: Record<string, { returned: string; lost: string }> = {};
    for (const item of transfer.items) {
      const accounted =
        transfer.status === 'valide'
          ? (item.receivedQuantity ?? item.quantity)
          : (item.returnedQuantity ?? item.quantity);
      const gap = Math.max(0, item.quantity - accounted);
      initial[item.productId] = {
        returned: String(gap),
        lost: '0',
      };
    }
    setReconcileInputs(initial);
    setReconciliationNote('');
    setReconcileError(null);
    setReconcileTarget(transfer);
  };

  const handleSubmitReconciliation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reconcileTarget || reconcilingLockRef.current) return;
    reconcilingLockRef.current = true;
    setReconciling(true);
    setReconcileError(null);
    setFeedback(null);

    try {
      const byProductId: Record<string, ReconciliationLineInput> = {};
      for (const item of reconcileTarget.items) {
        const entry = reconcileInputs[item.productId] || { returned: '0', lost: '0' };
        byProductId[item.productId] = {
          returnedToDepotQty: Math.round(Number(entry.returned || 0)),
          lostOrDamagedQty: Math.round(Number(entry.lost || 0)),
        };
      }

      await reconcileTransferDiscrepancy(
        profile,
        reconcileTarget,
        byProductId,
        reconciliationNote
      );

      setFeedback({
        type: 'success',
        text: `Rapprochement physique clôturé pour ${reconcileTarget.transferNumber}. Les quantités en attente ont été réconciliées sans perte silencieuse.`,
      });
      setReconcileTarget(null);
    } catch (err) {
      setReconcileError(
        err instanceof Error ? err.message : 'Impossible d’enregistrer le rapprochement physique.'
      );
    } finally {
      reconcilingLockRef.current = false;
      setReconciling(false);
    }
  };

  const columns: DataColumn<Transfer>[] = [
    {
      key: 'number',
      header: 'N° Transfert',
      render: (t) => (
        <div>
          <p className="font-mono text-xs font-bold text-blue-800">{t.transferNumber}</p>
          <p className="text-xs text-slate-500">{formatDateTimeFR(t.createdAt)}</p>
        </div>
      ),
    },
    {
      key: 'route',
      header: 'Itinéraire & Manager',
      render: (t) => (
        <div>
          <p className="text-sm font-medium text-slate-800">
            Dépôt Principal →{' '}
            <strong className="text-slate-900">{LOCATION_LABELS[t.destinationLocationId]}</strong>
          </p>
          <p className="text-xs text-slate-500">Expédié par {t.createdByName}</p>
        </div>
      ),
    },
    {
      key: 'qty',
      header: 'Expédié / Reçu',
      align: 'right',
      render: (t) => (
        <div className="font-mono text-xs tabular-nums">
          <p className="font-semibold text-slate-900">
            {t.totalItemsCount} u. expédiées
            {t.receivedItemsCount !== null && t.receivedItemsCount !== undefined && (
              <span
                className={
                  t.hasDiscrepancy ? 'ml-1.5 text-red-600' : 'ml-1.5 text-blue-700'
                }
              >
                ({t.receivedItemsCount} reçues)
              </span>
            )}
          </p>
          <p className="text-slate-500">{formatFCFA(t.totalValue)}</p>
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Statut & Réception',
      render: (t) => (
        <div className="space-y-0.5">
          <span
            className={`inline-block text-xs font-bold uppercase tracking-wide ${
              t.status === 'valide'
                ? 'text-blue-700'
                : t.status === 'rejete'
                  ? 'text-red-600'
                  : 'text-amber-700'
            }`}
          >
            {TRANSFER_STATUS_LABELS[t.status]}
          </span>
          {t.validatedByName && (
            <p className="text-xs text-slate-500">
              Par {t.validatedByName} · {formatDateTimeFR(t.validatedAt)}
            </p>
          )}
          {t.reconciliationStatus === 'en_attente_rapprochement' && (
            <p className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-700">
              <AlertTriangle className="h-3 w-3" />
              Rapprochement physique requis
            </p>
          )}
          {t.reconciliationStatus === 'rapproche' && (
            <p className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600">
              <CheckCircle2 className="h-3 w-3 text-blue-700" />
              Rapproché ({t.reconciledByName})
            </p>
          )}
        </div>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (t) => {
        const canDecide = canActorDecideTransferReception(profile, t);
        const canReconcile = canActorReconcileTransfer(profile, t);

        return (
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setDetailTransfer(t)}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <Eye className="h-3.5 w-3.5" />
              Détails
            </button>
            {t.status !== 'en_attente' && (
              <button
                type="button"
                onClick={() => setPrintTransfer(t)}
                className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-800 hover:bg-blue-100 whitespace-nowrap"
              >
                <Printer className="h-3.5 w-3.5" />
                Reçu PDF
              </button>
            )}
            {canDecide && (
              <>
                <button
                  type="button"
                  onClick={() => openReceptionModal(t, 'valide')}
                  className="inline-flex items-center gap-1 rounded-md bg-blue-700 px-2.5 py-1 text-xs font-semibold text-white hover:bg-blue-800 whitespace-nowrap"
                >
                  <Check className="h-3.5 w-3.5" />
                  Réceptionner
                </button>
                <button
                  type="button"
                  onClick={() => openReceptionModal(t, 'rejete')}
                  className="inline-flex items-center gap-1 rounded-md bg-red-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-red-700 whitespace-nowrap"
                >
                  <XCircle className="h-3.5 w-3.5" />
                  Rejeter
                </button>
              </>
            )}
            {canReconcile && (
              <button
                type="button"
                onClick={() => openReconciliationModal(t)}
                className="inline-flex items-center gap-1 rounded-md border border-red-300 bg-red-50 px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-100 whitespace-nowrap"
              >
                <ClipboardCheck className="h-3.5 w-3.5" />
                Rapprocher
              </button>
            )}
          </div>
        );
      },
    },
  ];

  const draftTotalValue = draftItems.reduce((s, i) => s + i.quantity * i.unitPrice, 0);
  const draftTotalQty = draftItems.reduce((s, i) => s + i.quantity, 0);

  const depotLoc = locationMap.get('depot_principal');
  const resolveItemCharacteristics = (item: TransferItem) =>
    item.characteristics || productById.get(item.productId)?.characteristics || '—';

  return (
    <div className="space-y-6">
      <div className={printTransfer ? 'no-print space-y-6' : 'space-y-6'}>
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-xl font-bold text-slate-900">
              Transferts de marchandises (Dépôt → Boutiques)
            </h2>
            <p className="mt-0.5 text-sm text-slate-600">
              {isManager
                ? 'Créez les bons de transfert vers Boutique 1 et Boutique 2. Le Manager ne peut jamais valider une réception.'
                : isVendeurPrincipal
                  ? `Contrôlez et réceptionnez les marchandises expédiées vers ${LOCATION_LABELS[profile.locationId]}.`
                  : 'Supervision des transferts inter-sites, réservations Dépôt et rapprochements physiques.'}
            </p>
          </div>

          {canCreate && (
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-800 whitespace-nowrap shrink-0"
            >
              <Plus className="h-4 w-4" />
              Nouveau transfert
            </button>
          )}
        </div>

        {/* KPI Synthèse */}
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-medium text-slate-500">Total bons de transfert</p>
            <p className="mt-1 font-mono text-2xl font-bold text-slate-900 tabular-nums">
              {stats.total}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-medium text-slate-500">En attente de réception</p>
            <p className="mt-1 font-mono text-2xl font-bold text-amber-700 tabular-nums">
              {stats.pending}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-medium text-slate-500">Effectués (validés)</p>
            <p className="mt-1 font-mono text-2xl font-bold text-blue-700 tabular-nums">
              {stats.validated}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-medium text-slate-500">Rapprochements à traiter</p>
            <p className="mt-1 font-mono text-2xl font-bold text-red-600 tabular-nums">
              {stats.awaitingRec}
            </p>
          </div>
        </div>

        {/* Notification directe pour le Vendeur Principal destinataire */}
        {isVendeurPrincipal && pendingReceptionsForMe.length > 0 && (
          <div className="rounded-xl border border-blue-200 bg-blue-50 p-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-start gap-3">
                <Bell className="mt-0.5 h-5 w-5 shrink-0 text-blue-700" />
                <div>
                  <p className="text-sm font-bold text-blue-950">
                    {pendingReceptionsForMe.length} transfert(s) en attente de contrôle pour{' '}
                    {LOCATION_LABELS[profile.locationId]}
                  </p>
                  <p className="text-xs text-blue-800">
                    Vérifiez les quantités réellement livrées avant d’accepter ou de rejeter chaque bon.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => openReceptionModal(pendingReceptionsForMe[0], 'valide')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-800 whitespace-nowrap shrink-0"
              >
                <Check className="h-3.5 w-3.5" />
                Contrôler {pendingReceptionsForMe[0].transferNumber}
              </button>
            </div>
          </div>
        )}

        {/* Alerte de rapprochement physique pour Manager / Super Admin */}
        {pendingReconciliations.length > 0 && (
          <div className="rounded-xl border border-red-200 bg-red-50 p-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-start gap-3">
                <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-red-600" />
                <div>
                  <p className="text-sm font-bold text-red-900">
                    {pendingReconciliations.length} transfert(s) nécessitent un rapprochement physique
                  </p>
                  <p className="text-xs text-red-800">
                    Des unités rejetées ou manquantes restent isolées en réservation au Dépôt jusqu’à justification (retour Dépôt ou avarie confirmée).
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => openReconciliationModal(pendingReconciliations[0])}
                className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-red-700 whitespace-nowrap shrink-0"
              >
                <ClipboardCheck className="h-3.5 w-3.5" />
                Rapprocher {pendingReconciliations[0].transferNumber}
              </button>
            </div>
          </div>
        )}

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
          data={filteredTransfers}
          columns={columns}
          keyExtractor={(t) => t.id}
          loading={loading}
          searchValue={search}
          onSearchChange={setSearch}
          searchPlaceholder="Rechercher par N° TRF, article, créateur ou boutique..."
          emptyTitle="Aucun transfert enregistré"
          emptyDescription="Les bons de transfert entre le Dépôt Principal et les boutiques apparaîtront ici."
          emptyAction={
            canCreate ? (
              <button
                type="button"
                onClick={openCreateModal}
                className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800"
              >
                <ArrowLeftRight className="h-4 w-4" />
                Créer un transfert
              </button>
            ) : undefined
          }
          filterToolbar={
            <div className="flex flex-wrap items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 p-1">
              {(
                [
                  { id: 'all', label: 'Tous' },
                  { id: 'en_attente', label: 'En attente' },
                  { id: 'valide', label: 'Effectués' },
                  { id: 'rejete', label: 'Rejetés' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setStatusFilter(opt.id)}
                  className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                    statusFilter === opt.id
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          }
        />
      </div>

      {/* Modal Nouveau Transfert (Manager) */}
      {showCreateModal && canCreate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Créer un transfert depuis le Dépôt Principal
                </h3>
                <p className="text-xs text-slate-500">
                  Numérotation automatique <span className="font-mono font-semibold">TRF-YYYY-00001</span> · Réservation immédiate au Dépôt, entrée boutique bloquée jusqu’à validation.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  pendingClientTransferIdRef.current = null;
                  setShowCreateModal(false);
                }}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-4">
              {createError && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
                  {createError}
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Boutique destinataire *
                </label>
                <select
                  value={destination}
                  onChange={(e) => setDestination(e.target.value as 'boutique_1' | 'boutique_2')}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  <option value="boutique_1">Boutique 1</option>
                  <option value="boutique_2">Boutique 2</option>
                </select>
              </div>

              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                <p className="text-xs font-semibold text-slate-700">Ajouter un article du Dépôt</p>
                <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                  <select
                    value={selectedProdId}
                    onChange={(e) => setSelectedProdId(e.target.value)}
                    className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    <option value="">Sélectionner un article disponible...</option>
                    {availableDepotProducts.map(({ product, available }) => (
                      <option key={product.id} value={product.id}>
                        {product.reference} — {product.name} (Dispo: {available} {product.unit})
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    min="1"
                    value={itemQty}
                    onChange={(e) => setItemQty(e.target.value)}
                    className="w-24 rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm"
                    aria-label="Quantité à transférer"
                  />
                  <button
                    type="button"
                    disabled={!selectedProdId}
                    onClick={handleAddDraftItem}
                    className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
                  >
                    Ajouter
                  </button>
                </div>
              </div>

              {draftItems.length > 0 && (
                <div className="overflow-hidden rounded-lg border border-slate-200">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-slate-600">
                      <tr>
                        <th className="px-3 py-2">Article &amp; Caractéristiques</th>
                        <th className="px-3 py-2 text-right">Qté</th>
                        <th className="px-3 py-2 text-right">Valeur (FCFA)</th>
                        <th className="px-3 py-2 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {draftItems.map((item) => (
                        <tr key={item.productId}>
                          <td className="px-3 py-2">
                            <p className="font-medium text-slate-900">
                              <span className="font-mono text-blue-800">{item.reference}</span> ·{' '}
                              {item.name}
                            </p>
                            {item.characteristics && (
                              <p className="text-[11px] text-slate-500">{item.characteristics}</p>
                            )}
                          </td>
                          <td className="px-3 py-2 text-right">
                            <input
                              type="number"
                              min={1}
                              max={depotStockByProduct.get(item.productId)?.quantity ?? item.quantity}
                              value={item.quantity}
                              onChange={(e) =>
                                handleUpdateDraftItemQty(item.productId, e.target.value)
                              }
                              className="w-20 rounded border border-slate-300 px-2 py-1 text-right font-mono text-xs font-semibold tabular-nums"
                              aria-label={`Quantité ${item.name}`}
                            />
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums">
                            {formatFCFA(item.quantity * item.unitPrice)}
                          </td>
                          <td className="px-3 py-2 text-right">
                            <button
                              type="button"
                              onClick={() =>
                                setDraftItems((prev) =>
                                  prev.filter((x) => x.productId !== item.productId)
                                )
                              }
                              className="text-red-600 hover:text-red-700"
                              aria-label="Retirer"
                            >
                              <Trash2 className="inline h-3.5 w-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <div className="flex justify-between border-t border-slate-200 bg-slate-50 px-3 py-2 text-xs font-bold text-slate-900 tabular-nums">
                    <span>Total : {draftTotalQty} unité(s)</span>
                    <span>{formatFCFA(draftTotalValue)}</span>
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Observation / Instructions de transport
                </label>
                <textarea
                  rows={2}
                  maxLength={400}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Ex : Livraison véhicule matin, colis scellés..."
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div className="flex justify-end gap-3 border-t border-slate-200 pt-4">
                <button
                  type="button"
                  onClick={() => {
                    pendingClientTransferIdRef.current = null;
                    setShowCreateModal(false);
                  }}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700"
                >
                  Annuler
                </button>
                <button
                  type="button"
                  disabled={draftItems.length === 0 || creating}
                  onClick={() => setConfirmCreateOpen(true)}
                  className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
                >
                  Expédier le transfert
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal Contrôle de Réception (Vendeur Principal destinataire) */}
      {receptionTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="font-mono text-base font-bold text-slate-900">
                  Contrôle de réception — {receptionTarget.transferNumber}
                </h3>
                <p className="text-xs text-slate-500">
                  Expédié par {receptionTarget.createdByName} le{' '}
                  {formatDateTimeFR(receptionTarget.createdAt)} · Destination :{' '}
                  {LOCATION_LABELS[receptionTarget.destinationLocationId]}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReceptionTarget(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitReception} className="mt-4 space-y-4">
              {receptionError && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
                  {receptionError}
                </div>
              )}

              {receptionTarget.notes && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
                  <strong>Observation du Manager :</strong> {receptionTarget.notes}
                </div>
              )}

              {/* Sélecteur d'action */}
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setReceptionDecision('valide');
                    const reset: Record<string, string> = {};
                    for (const it of receptionTarget.items) {
                      reset[it.productId] = String(it.quantity);
                    }
                    setReceivedQtyMap(reset);
                    setReceptionError(null);
                  }}
                  className={`flex items-center justify-center gap-2 rounded-lg border px-4 py-2.5 text-xs font-bold transition-colors ${
                    receptionDecision === 'valide'
                      ? 'border-blue-700 bg-blue-50 text-blue-900'
                      : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <CheckCircle2 className="h-4 w-4 text-blue-700" />
                  Accepter la réception (Effectué)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setReceptionDecision('rejete');
                    const resetRec: Record<string, string> = {};
                    const resetRet: Record<string, string> = {};
                    for (const it of receptionTarget.items) {
                      resetRec[it.productId] = '0';
                      resetRet[it.productId] = String(it.quantity);
                    }
                    setReceivedQtyMap(resetRec);
                    setReturnedQtyMap(resetRet);
                    setReceptionError(null);
                  }}
                  className={`flex items-center justify-center gap-2 rounded-lg border px-4 py-2.5 text-xs font-bold transition-colors ${
                    receptionDecision === 'rejete'
                      ? 'border-red-600 bg-red-50 text-red-900'
                      : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <XCircle className="h-4 w-4 text-red-600" />
                  Rejeter le transfert (Rejeté)
                </button>
              </div>

              <div className="overflow-hidden rounded-lg border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-3 py-2">Article &amp; Caractéristiques</th>
                      <th className="px-3 py-2 text-right">Qté envoyée</th>
                      <th className="px-3 py-2 text-right">Qté réellement reçue</th>
                      {receptionDecision === 'rejete' && (
                        <th className="px-3 py-2 text-right">Qté retournée au Dépôt</th>
                      )}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {receptionTarget.items.map((item) => {
                      const recVal = Number(receivedQtyMap[item.productId] ?? 0);
                      const retVal = Number(returnedQtyMap[item.productId] ?? 0);
                      const hasGap =
                        receptionDecision === 'valide'
                          ? recVal < item.quantity
                          : retVal < item.quantity;

                      return (
                        <tr key={item.productId} className={hasGap ? 'bg-amber-50/40' : ''}>
                          <td className="px-3 py-2">
                            <p className="font-semibold text-slate-900">
                              <span className="font-mono text-blue-800">{item.reference}</span> ·{' '}
                              {item.name}
                            </p>
                            <p className="text-[11px] text-slate-500">
                              {resolveItemCharacteristics(item)}
                            </p>
                          </td>
                          <td className="px-3 py-2 text-right font-mono font-bold text-slate-900 tabular-nums">
                            {item.quantity}
                          </td>
                          <td className="px-3 py-2 text-right">
                            <input
                              type="number"
                              min={0}
                              max={item.quantity}
                              value={receivedQtyMap[item.productId] ?? '0'}
                              onChange={(e) =>
                                setReceivedQtyMap((prev) => ({
                                  ...prev,
                                  [item.productId]: e.target.value,
                                }))
                              }
                              className="w-24 rounded border border-slate-300 px-2 py-1 text-right font-mono text-xs font-bold tabular-nums"
                              aria-label={`Quantité reçue ${item.name}`}
                            />
                          </td>
                          {receptionDecision === 'rejete' && (
                            <td className="px-3 py-2 text-right">
                              <input
                                type="number"
                                min={0}
                                max={item.quantity}
                                value={returnedQtyMap[item.productId] ?? String(item.quantity)}
                                onChange={(e) =>
                                  setReturnedQtyMap((prev) => ({
                                    ...prev,
                                    [item.productId]: e.target.value,
                                  }))
                                }
                                className="w-24 rounded border border-slate-300 px-2 py-1 text-right font-mono text-xs font-bold tabular-nums"
                                aria-label={`Quantité retournée ${item.name}`}
                              />
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {receptionComputed.missing > 0 && (
                <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
                  <strong>Attention — Écart de {receptionComputed.missing} unité(s) :</strong>{' '}
                  {receptionDecision === 'valide'
                    ? 'Seules les quantités réellement reçues entreront en boutique. Les unités manquantes resteront bloquées en réservation Dépôt jusqu’au rapprochement physique.'
                    : 'Seules les quantités retournées seront remises au disponible Dépôt. Les unités non retournées resteront isolées pour rapprochement physique.'}
                </div>
              )}

              {receptionDecision === 'rejete' && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    Motif du rejet (obligatoire) *
                  </label>
                  <textarea
                    rows={2}
                    required
                    maxLength={400}
                    value={rejectionReason}
                    onChange={(e) => setRejectionReason(e.target.value)}
                    placeholder="Ex : Colis refusé, référence non conforme ou marchandise endommagée..."
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-red-600 focus:outline-none"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Commentaire d’anomalie / Observations de réception{' '}
                  {receptionDecision === 'valide' && receptionComputed.missing > 0
                    ? '(obligatoire car écart constaté) *'
                    : '(facultatif)'}
                </label>
                <textarea
                  rows={2}
                  maxLength={400}
                  required={receptionDecision === 'valide' && receptionComputed.missing > 0}
                  value={anomalyComment}
                  onChange={(e) => setAnomalyComment(e.target.value)}
                  placeholder="Précisez tout manquant, colis ouvert ou avarie constatée à la réception..."
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div className="flex justify-end gap-3 border-t border-slate-200 pt-4">
                <button
                  type="button"
                  onClick={() => setReceptionTarget(null)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={deciding}
                  className={`rounded-lg px-4 py-2 text-sm font-semibold text-white disabled:opacity-50 ${
                    receptionDecision === 'valide'
                      ? 'bg-blue-700 hover:bg-blue-800'
                      : 'bg-red-600 hover:bg-red-700'
                  }`}
                >
                  {deciding
                    ? 'Traitement...'
                    : receptionDecision === 'valide'
                      ? 'Valider la réception & Générer reçu PDF'
                      : 'Confirmer le rejet du transfert'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Rapprochement Physique (Manager / Super Admin) */}
      {reconcileTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="font-mono text-base font-bold text-slate-900">
                  Rapprochement physique — {reconcileTarget.transferNumber}
                </h3>
                <p className="text-xs text-slate-500">
                  Statut : {TRANSFER_STATUS_LABELS[reconcileTarget.status]} · Règle zéro perte silencieuse : toute unité manquante doit être soit réintégrée au Dépôt, soit confirmée en perte/avarie.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReconcileTarget(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitReconciliation} className="mt-4 space-y-4">
              {reconcileError && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
                  {reconcileError}
                </div>
              )}

              {(reconcileTarget.anomalyComment || reconcileTarget.rejectionReason) && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                  {reconcileTarget.rejectionReason && (
                    <p>
                      <strong>Motif rejet :</strong> {reconcileTarget.rejectionReason}
                    </p>
                  )}
                  {reconcileTarget.anomalyComment && (
                    <p>
                      <strong>Anomalie signalée :</strong> {reconcileTarget.anomalyComment}
                    </p>
                  )}
                </div>
              )}

              <div className="overflow-hidden rounded-lg border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-3 py-2">Article</th>
                      <th className="px-3 py-2 text-right">Expédiée</th>
                      <th className="px-3 py-2 text-right">Reçue</th>
                      <th className="px-3 py-2 text-right">Retournée (récept.)</th>
                      <th className="px-3 py-2 text-right">Écart à justifier</th>
                      <th className="px-3 py-2 text-right">Retour Dépôt</th>
                      <th className="px-3 py-2 text-right">Perte confirmée</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {reconcileTarget.items.map((item) => {
                      const accounted =
                        reconcileTarget.status === 'valide'
                          ? (item.receivedQuantity ?? item.quantity)
                          : (item.returnedQuantity ?? item.quantity);
                      const gap = Math.max(0, item.quantity - accounted);
                      const cur = reconcileInputs[item.productId] || { returned: '0', lost: '0' };

                      return (
                        <tr key={item.productId}>
                          <td className="px-3 py-2">
                            <p className="font-semibold text-slate-900">{item.name}</p>
                            <p className="font-mono text-[11px] text-blue-800">{item.reference}</p>
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums">
                            {item.quantity}
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums">
                            {item.receivedQuantity ?? 0}
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums">
                            {item.returnedQuantity ?? 0}
                          </td>
                          <td className="px-3 py-2 text-right font-mono font-bold text-red-700 tabular-nums">
                            {gap}
                          </td>
                          <td className="px-3 py-2 text-right">
                            {gap > 0 ? (
                              <input
                                type="number"
                                min={0}
                                max={gap}
                                value={cur.returned}
                                onChange={(e) => {
                                  const ret = Math.max(
                                    0,
                                    Math.min(gap, Math.round(Number(e.target.value || 0)))
                                  );
                                  setReconcileInputs((prev) => ({
                                    ...prev,
                                    [item.productId]: {
                                      returned: String(ret),
                                      lost: String(gap - ret),
                                    },
                                  }));
                                }}
                                className="w-20 rounded border border-slate-300 px-2 py-1 text-right font-mono text-xs font-semibold tabular-nums"
                                aria-label={`Retour dépôt ${item.name}`}
                              />
                            ) : (
                              <span className="font-mono text-slate-400">0</span>
                            )}
                          </td>
                          <td className="px-3 py-2 text-right">
                            {gap > 0 ? (
                              <input
                                type="number"
                                min={0}
                                max={gap}
                                value={cur.lost}
                                onChange={(e) => {
                                  const lost = Math.max(
                                    0,
                                    Math.min(gap, Math.round(Number(e.target.value || 0)))
                                  );
                                  setReconcileInputs((prev) => ({
                                    ...prev,
                                    [item.productId]: {
                                      returned: String(gap - lost),
                                      lost: String(lost),
                                    },
                                  }));
                                }}
                                className="w-20 rounded border border-slate-300 px-2 py-1 text-right font-mono text-xs font-semibold tabular-nums"
                                aria-label={`Perte confirmée ${item.name}`}
                              />
                            ) : (
                              <span className="font-mono text-slate-400">0</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Procès-verbal de rapprochement physique (obligatoire) *
                </label>
                <textarea
                  rows={2}
                  required
                  maxLength={400}
                  value={reconciliationNote}
                  onChange={(e) => setReconciliationNote(e.target.value)}
                  placeholder="Ex : Colis retrouvé et réintégré au Dépôt / 1 carton endommagé passé en perte..."
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div className="flex justify-end gap-3 border-t border-slate-200 pt-4">
                <button
                  type="button"
                  onClick={() => setReconcileTarget(null)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={reconciling}
                  className="rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                >
                  {reconciling ? 'Clôture...' : 'Clôturer le rapprochement physique'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Détails Transfert */}
      {detailTransfer && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="font-mono text-base font-bold text-slate-900">
                  {detailTransfer.transferNumber}
                </h3>
                <p className="text-xs text-slate-500">
                  Dépôt Principal → {LOCATION_LABELS[detailTransfer.destinationLocationId]} ·{' '}
                  {TRANSFER_STATUS_LABELS[detailTransfer.status]}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDetailTransfer(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3 text-sm">
              <div className="grid grid-cols-2 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
                <div>
                  <span className="font-semibold text-slate-800">Manager expéditeur :</span>{' '}
                  {detailTransfer.createdByName}
                  <br />
                  {formatDateTimeFR(detailTransfer.createdAt)}
                </div>
                <div>
                  <span className="font-semibold text-slate-800">Vendeur réceptionnaire :</span>{' '}
                  {detailTransfer.validatedByName || 'En attente'}
                  {detailTransfer.validatedAt && (
                    <>
                      <br />
                      {formatDateTimeFR(detailTransfer.validatedAt)}
                    </>
                  )}
                </div>
              </div>

              {detailTransfer.notes && (
                <p className="rounded-lg bg-slate-50 p-2.5 text-xs text-slate-700">
                  <strong>Observation expédition :</strong> {detailTransfer.notes}
                </p>
              )}

              {detailTransfer.anomalyComment && (
                <p className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900">
                  <strong>Commentaire d’anomalie :</strong> {detailTransfer.anomalyComment}
                </p>
              )}

              {detailTransfer.rejectionReason && (
                <p className="rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs text-red-700">
                  <strong>Motif du rejet :</strong> {detailTransfer.rejectionReason}
                </p>
              )}

              {detailTransfer.reconciliationStatus &&
                detailTransfer.reconciliationStatus !== 'non_requis' && (
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-xs text-slate-700">
                    <strong>Rapprochement physique :</strong>{' '}
                    {RECONCILIATION_LABELS[detailTransfer.reconciliationStatus]}
                    {detailTransfer.reconciledByName && (
                      <span>
                        {' '}
                        · Par {detailTransfer.reconciledByName} (
                        {formatDateTimeFR(detailTransfer.reconciledAt)})
                      </span>
                    )}
                    {detailTransfer.reconciliationNote && (
                      <p className="mt-1 text-slate-600">{detailTransfer.reconciliationNote}</p>
                    )}
                  </div>
                )}

              <div className="overflow-hidden rounded-lg border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-3 py-2">Réf.</th>
                      <th className="px-3 py-2">Article &amp; Caractéristiques</th>
                      <th className="px-3 py-2 text-right">Expédiée</th>
                      <th className="px-3 py-2 text-right">Reçue</th>
                      <th className="px-3 py-2 text-right">Valeur</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {detailTransfer.items.map((it) => (
                      <tr key={it.productId}>
                        <td className="px-3 py-2 font-mono text-blue-800">{it.reference}</td>
                        <td className="px-3 py-2">
                          <p className="font-medium text-slate-900">{it.name}</p>
                          <p className="text-[11px] text-slate-500">
                            {resolveItemCharacteristics(it)}
                          </p>
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums">
                          {it.quantity}
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums">
                          {it.receivedQuantity ?? '—'}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">
                          {formatFCFA(it.quantity * it.unitPrice)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
                {detailTransfer.status !== 'en_attente' && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = detailTransfer;
                      setDetailTransfer(null);
                      setPrintTransfer(target);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800"
                  >
                    <Printer className="h-4 w-4" />
                    Reçu PDF (A4)
                  </button>
                )}
                {canActorReconcileTransfer(profile, detailTransfer) && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = detailTransfer;
                      setDetailTransfer(null);
                      openReconciliationModal(target);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700"
                  >
                    <ClipboardCheck className="h-4 w-4" />
                    Rapprocher
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setDetailTransfer(null)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700"
                >
                  Fermer
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal Reçu PDF Imprimable Format A4 */}
      {printTransfer && (
        <div className="print-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="print-a4-sheet max-h-[92vh] w-full max-w-4xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-8 shadow-xl">
            <div className="no-print mb-5 flex items-center justify-between border-b border-slate-200 pb-3">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-blue-700" />
                <h3 className="text-sm font-bold text-slate-900">
                  Reçu officiel de transfert (Format A4 / PDF) — {printTransfer.transferNumber}
                </h3>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800"
                >
                  <Printer className="h-3.5 w-3.5" />
                  Imprimer / Enregistrer PDF
                </button>
                <button
                  type="button"
                  onClick={() => setPrintTransfer(null)}
                  className="rounded-lg border border-slate-300 p-1.5 text-slate-500 hover:bg-slate-100"
                  aria-label="Fermer le reçu"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Document A4 structuré */}
            <div className="space-y-6 text-xs text-slate-900">
              {/* En-tête */}
              <div className="flex flex-col justify-between gap-4 border-b-2 border-[#0F2747] pb-4 sm:flex-row sm:items-start">
                <div className="space-y-1">
                  <Logo variant="dark" />
                  <p className="text-xs font-semibold text-slate-700">
                    Gestion Multi-Sites · Dépôt &amp; Boutiques
                  </p>
                </div>
                <div className="text-left sm:text-right">
                  <p className="text-base font-extrabold tracking-tight text-[#0F2747] uppercase">
                    Reçu de Transfert de Marchandises
                  </p>
                  <p className="mt-1 font-mono text-sm font-bold text-blue-800">
                    Référence : {printTransfer.transferNumber}
                  </p>
                  <p className="mt-0.5 font-mono text-[11px] text-slate-600">
                    Émis le : {formatDateTimeFR(printTransfer.createdAt)} (Abidjan)
                  </p>
                  {printTransfer.validatedAt && (
                    <p className="font-mono text-[11px] text-slate-600">
                      Réceptionné le : {formatDateTimeFR(printTransfer.validatedAt)}
                    </p>
                  )}
                  <p
                    className={`mt-1 inline-block rounded border px-2 py-0.5 text-[11px] font-bold uppercase ${
                      printTransfer.status === 'valide'
                        ? 'border-blue-300 bg-blue-50 text-blue-800'
                        : printTransfer.status === 'rejete'
                          ? 'border-red-300 bg-red-50 text-red-700'
                          : 'border-amber-300 bg-amber-50 text-amber-800'
                    }`}
                  >
                    Statut : {TRANSFER_STATUS_LABELS[printTransfer.status]}
                  </p>
                </div>
              </div>

              {/* Dépôt, Boutique, Manager, Vendeur réceptionnaire */}
              <div className="grid grid-cols-1 gap-4 rounded-lg border border-slate-300 bg-slate-50 p-4 sm:grid-cols-2">
                <div>
                  <p className="text-[11px] font-bold uppercase text-slate-500">
                    Origine — Dépôt expéditeur
                  </p>
                  <p className="mt-0.5 text-sm font-bold text-slate-900">
                    {depotLoc?.name || LOCATION_LABELS.depot_principal}
                  </p>
                  {depotLoc?.address && (
                    <p className="text-[11px] text-slate-600">{depotLoc.address}</p>
                  )}
                  {depotLoc?.phone && (
                    <p className="font-mono text-[11px] text-slate-600">Tél : {depotLoc.phone}</p>
                  )}
                  <p className="mt-2 text-xs text-slate-700">
                    <strong>Manager expéditeur :</strong> {printTransfer.createdByName}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] font-bold uppercase text-slate-500">
                    Destination — Boutique réceptionnaire
                  </p>
                  <p className="mt-0.5 text-sm font-bold text-slate-900">
                    {locationMap.get(printTransfer.destinationLocationId)?.name ||
                      LOCATION_LABELS[printTransfer.destinationLocationId]}
                  </p>
                  {locationMap.get(printTransfer.destinationLocationId)?.address && (
                    <p className="text-[11px] text-slate-600">
                      {locationMap.get(printTransfer.destinationLocationId)?.address}
                    </p>
                  )}
                  {locationMap.get(printTransfer.destinationLocationId)?.phone && (
                    <p className="font-mono text-[11px] text-slate-600">
                      Tél : {locationMap.get(printTransfer.destinationLocationId)?.phone}
                    </p>
                  )}
                  <p className="mt-2 text-xs text-slate-700">
                    <strong>Vendeur réceptionnaire :</strong>{' '}
                    {printTransfer.validatedByName || 'En attente de réception'}
                  </p>
                </div>
              </div>

              {/* Tableau détaillé des articles */}
              <div className="overflow-hidden rounded-lg border border-slate-300">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-100 text-slate-700">
                    <tr>
                      <th className="px-3 py-2">Référence</th>
                      <th className="px-3 py-2">Article &amp; Caractéristiques</th>
                      <th className="px-3 py-2 text-right">Qté envoyée</th>
                      <th className="px-3 py-2 text-right">Qté reçue</th>
                      <th className="px-3 py-2 text-right">Écart</th>
                      <th className="px-3 py-2 text-right">Valeur reçue</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {printTransfer.items.map((item) => {
                      const received =
                        item.receivedQuantity !== null && item.receivedQuantity !== undefined
                          ? item.receivedQuantity
                          : printTransfer.status === 'valide'
                            ? item.quantity
                            : 0;
                      const gap = item.quantity - received;

                      return (
                        <tr key={item.productId}>
                          <td className="px-3 py-2 font-mono font-semibold text-blue-800">
                            {item.reference}
                          </td>
                          <td className="px-3 py-2">
                            <p className="font-semibold text-slate-900">{item.name}</p>
                            <p className="text-[11px] text-slate-600">
                              {resolveItemCharacteristics(item)}
                            </p>
                          </td>
                          <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums">
                            {item.quantity}
                          </td>
                          <td className="px-3 py-2 text-right font-mono font-bold text-blue-800 tabular-nums">
                            {received}
                          </td>
                          <td
                            className={`px-3 py-2 text-right font-mono font-semibold tabular-nums ${
                              gap > 0 ? 'text-red-600' : 'text-slate-500'
                            }`}
                          >
                            {gap}
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums">
                            {formatFCFA(received * item.unitPrice)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot className="border-t-2 border-slate-300 bg-slate-50 font-bold">
                    <tr>
                      <td colSpan={2} className="px-3 py-2.5 text-right uppercase">
                        Totaux du transfert
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                        {printTransfer.totalItemsCount}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-blue-800 tabular-nums">
                        {printTransfer.receivedItemsCount ??
                          (printTransfer.status === 'valide'
                            ? printTransfer.totalItemsCount
                            : 0)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                        {printTransfer.totalItemsCount -
                          (printTransfer.receivedItemsCount ??
                            (printTransfer.status === 'valide'
                              ? printTransfer.totalItemsCount
                              : 0))}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-sm text-blue-800 tabular-nums">
                        {formatFCFA(
                          printTransfer.receivedValue ??
                            (printTransfer.status === 'valide' ? printTransfer.totalValue : 0)
                        )}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>

              {/* Observations & Anomalies */}
              <div className="space-y-2">
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <strong>Observations d’expédition :</strong>{' '}
                  {printTransfer.notes || 'Aucune observation particulière.'}
                </div>
                {printTransfer.anomalyComment && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-900">
                    <strong>Commentaire d’anomalie à la réception :</strong>{' '}
                    {printTransfer.anomalyComment}
                  </div>
                )}
                {printTransfer.rejectionReason && (
                  <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-red-800">
                    <strong>Motif du rejet :</strong> {printTransfer.rejectionReason}
                  </div>
                )}
                {printTransfer.reconciliationStatus &&
                  printTransfer.reconciliationStatus !== 'non_requis' && (
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                      <strong>Statut du rapprochement physique :</strong>{' '}
                      {RECONCILIATION_LABELS[printTransfer.reconciliationStatus]}
                      {printTransfer.reconciliationNote && (
                        <span> — {printTransfer.reconciliationNote}</span>
                      )}
                    </div>
                  )}
              </div>

              {/* Signatures */}
              <div className="grid grid-cols-2 gap-8 pt-6">
                <div className="rounded-lg border border-slate-300 p-4">
                  <p className="font-bold uppercase text-slate-700">Signature du Manager (Dépôt)</p>
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    {printTransfer.createdByName}
                  </p>
                  <div className="mt-10 border-t border-dashed border-slate-300 pt-1 text-[10px] text-slate-400">
                    Date, cachet et signature expéditeur
                  </div>
                </div>
                <div className="rounded-lg border border-slate-300 p-4">
                  <p className="font-bold uppercase text-slate-700">
                    Signature du Vendeur Réceptionnaire
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    {printTransfer.validatedByName || 'En attente'}
                  </p>
                  <div className="mt-10 border-t border-dashed border-slate-300 pt-1 text-[10px] text-slate-400">
                    Bon pour réception conforme / réserves
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Création Transfert */}
      <ConfirmModal
        open={confirmCreateOpen}
        title="Confirmer l’expédition du transfert"
        description={`Vous allez expédier ${draftTotalQty} unité(s) (${formatFCFA(draftTotalValue)}) du Dépôt Principal vers ${LOCATION_LABELS[destination]}. Les quantités seront immédiatement réservées au Dépôt sans augmenter le stock de la boutique avant réception.`}
        confirmLabel="Confirmer et expédier"
        loading={creating}
        onConfirm={() => void handleConfirmCreateTransfer()}
        onCancel={() => setConfirmCreateOpen(false)}
      />
    </div>
  );
};
