import React, { useMemo, useRef, useState } from 'react';
import { Timestamp } from 'firebase/firestore';
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  ClipboardCheck,
  Eye,
  FileCheck2,
  PackageSearch,
  Plus,
  Printer,
  Save,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import { ConfirmModal } from '../components/ConfirmModal';
import { DataColumn, DataTable } from '../components/DataTable';
import { Logo } from '../components/Logo';
import { PageHeader } from '../components/PageHeader';
import {
  applyInventoryStockAdjustments,
  createInventoryRecord,
  createTransferFromDepot,
  upsertBoutiqueTargets,
} from '../services/firestoreService';
import {
  BoutiqueTarget,
  DailyReport,
  InventoryItemCount,
  InventoryRecord,
  LOCATION_LABELS,
  LocationId,
  LocationInfo,
  Product,
  Sale,
  StockLevel,
  Transfer,
  TransferItem,
  UserLocationScope,
  UserProfile,
} from '../types';
import { formatDateTimeFR, formatFCFA, generateDocId } from '../utils/format';
import {
  BoutiqueReplenishmentRow,
  buildBoutiqueReplenishmentAnalysis,
  canActorManageInventories,
  validateAndNormalizeInventoryItems,
} from '../utils/inventoryEngine';

interface InventairesPageProps {
  profile: UserProfile;
  inventories: InventoryRecord[];
  stocks: StockLevel[];
  products: Product[];
  sales: Sale[];
  dailyReports: DailyReport[];
  transfers: Transfer[];
  locations: LocationInfo[];
  boutiqueTargets: BoutiqueTarget[];
  loading: boolean;
}

type ActiveTab = 'replenishment' | 'inventories';

export const InventairesPage: React.FC<InventairesPageProps> = ({
  profile,
  inventories,
  stocks,
  products,
  sales,
  dailyReports,
  transfers,
  locations,
  boutiqueTargets,
  loading,
}) => {
  const isGlobal = profile.role === 'super_admin' || profile.role === 'manager';
  const canManage = canActorManageInventories(profile);
  const isManager = profile.role === 'manager';
  const isSuperAdmin = profile.role === 'super_admin';

  const [activeTab, setActiveTab] = useState<ActiveTab>('replenishment');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  // --------------------------------------------------------------------------
  // ONGLET 1 : RÉAPPROVISIONNEMENT & CIBLES BOUTIQUES
  // --------------------------------------------------------------------------
  const defaultBoutique: 'boutique_1' | 'boutique_2' =
    profile.role === 'vendeur_principal' && profile.locationId === 'boutique_2'
      ? 'boutique_2'
      : 'boutique_1';
  const [selectedBoutique, setSelectedBoutique] = useState<'boutique_1' | 'boutique_2'>(
    defaultBoutique
  );
  const activeBoutique: 'boutique_1' | 'boutique_2' =
    profile.role === 'vendeur_principal'
      ? profile.locationId === 'boutique_2'
        ? 'boutique_2'
        : 'boutique_1'
      : selectedBoutique;

  const [repSearch, setRepSearch] = useState('');
  const [showOnlyNeeds, setShowOnlyNeeds] = useState(false);
  const [targetDrafts, setTargetDrafts] = useState<Record<string, Record<string, string>>>({});
  const [savingTargets, setSavingTargets] = useState(false);

  // Sélection manuelle des besoins à transférer (validation Manager requise)
  const [selectedForTransfer, setSelectedForTransfer] = useState<Record<string, string>>({});
  const [transferModalOpen, setTransferModalOpen] = useState(false);
  const [transferNotes, setTransferNotes] = useState('');
  const [creatingTransfer, setCreatingTransfer] = useState(false);
  const transferLockRef = useRef(false);
  const pendingTransferIdRef = useRef<string | null>(null);

  // --------------------------------------------------------------------------
  // ONGLET 2 : INVENTAIRES PHYSIQUES & HISTORIQUE
  // --------------------------------------------------------------------------
  const [siteFilter, setSiteFilter] = useState<UserLocationScope>(
    isGlobal ? 'all' : profile.locationId
  );
  const [invSearch, setInvSearch] = useState('');

  // Modal nouvel inventaire
  const [showCreateInv, setShowCreateInv] = useState(false);
  const [invLocation, setInvLocation] = useState<LocationId>('depot_principal');
  const [invModalSearch, setInvModalSearch] = useState('');
  const [onlyDiscrepanciesInModal, setOnlyDiscrepanciesInModal] = useState(false);
  const [countedByProduct, setCountedByProduct] = useState<Record<string, string>>({});
  const [justificationByProduct, setJustificationByProduct] = useState<Record<string, string>>({});
  const [invNotes, setInvNotes] = useState('');
  const [invFormError, setInvFormError] = useState<string | null>(null);
  const [confirmCreateInvOpen, setConfirmCreateInvOpen] = useState(false);
  const [savingInv, setSavingInv] = useState(false);

  // Modales consultation, régularisation explicite & impression PDF A4
  const [detailInv, setDetailInv] = useState<InventoryRecord | null>(null);
  const [applyModalInv, setApplyModalInv] = useState<InventoryRecord | null>(null);
  const [negativeOverrideReason, setNegativeOverrideReason] = useState('');
  const [applyingAdjustments, setApplyingAdjustments] = useState(false);
  const [printInventory, setPrintInventory] = useState<InventoryRecord | null>(null);

  const productMap = useMemo(() => {
    const map = new Map<string, Product>();
    for (const p of products) map.set(p.id, p);
    return map;
  }, [products]);

  const locationMap = useMemo(() => {
    const map = new Map<LocationId, LocationInfo>();
    for (const loc of locations) map.set(loc.id, loc);
    return map;
  }, [locations]);

  // Cibles effectives en tenant compte des brouillons non encore enregistrés
  const effectiveTargets = useMemo<BoutiqueTarget[]>(() => {
    const draftsForSite = targetDrafts[activeBoutique] ?? {};
    const byKey = new Map<string, BoutiqueTarget>();
    for (const t of boutiqueTargets) {
      byKey.set(`${t.locationId}_${t.productId}`, t);
    }
    for (const [productId, rawVal] of Object.entries(draftsForSite)) {
      if (rawVal.trim() === '') continue;
      const parsed = Math.max(0, Math.round(Number(rawVal)));
      if (!Number.isFinite(parsed)) continue;
      const prod = productMap.get(productId);
      if (!prod) continue;
      const key = `${activeBoutique}_${productId}`;
      const existing = byKey.get(key);
      byKey.set(key, {
        id: key,
        locationId: activeBoutique,
        productId,
        productReference: prod.reference,
        productName: prod.name,
        targetQuantity: parsed,
        updatedBy: existing?.updatedBy ?? profile.uid,
        updatedByName: existing?.updatedByName ?? `${profile.firstName} ${profile.lastName}`,
        updatedAt: existing?.updatedAt ?? Timestamp.now(),
      });
    }
    return Array.from(byKey.values());
  }, [boutiqueTargets, targetDrafts, activeBoutique, productMap, profile]);

  const replenishmentRows = useMemo<BoutiqueReplenishmentRow[]>(() => {
    return buildBoutiqueReplenishmentAnalysis({
      boutiqueId: activeBoutique,
      products,
      stocks,
      transfers,
      sales,
      dailyReports,
      inventories,
      targets: effectiveTargets,
    });
  }, [
    activeBoutique,
    products,
    stocks,
    transfers,
    sales,
    dailyReports,
    inventories,
    effectiveTargets,
  ]);

  const filteredReplenishmentRows = useMemo(() => {
    const q = repSearch.trim().toLowerCase();
    return replenishmentRows.filter((row) => {
      if (showOnlyNeeds && row.proposedTransferQty <= 0) return false;
      if (
        q &&
        !row.product.name.toLowerCase().includes(q) &&
        !row.product.reference.toLowerCase().includes(q) &&
        !(row.product.characteristics || '').toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [replenishmentRows, repSearch, showOnlyNeeds]);

  const replenishmentKpis = useMemo(() => {
    let configuredTargets = 0;
    let totalProposed = 0;
    let rowsWithNeed = 0;
    let totalInTransit = 0;
    let depotShortages = 0;

    for (const r of replenishmentRows) {
      if (r.hasTargetConfigured) configuredTargets += 1;
      totalProposed += r.proposedTransferQty;
      if (r.proposedTransferQty > 0) rowsWithNeed += 1;
      totalInTransit += r.inTransitQuantity;
      if (r.shortageAtDepot) depotShortages += 1;
    }

    return {
      totalActive: replenishmentRows.length,
      configuredTargets,
      totalProposed,
      rowsWithNeed,
      totalInTransit,
      depotShortages,
      checkpointLabel: replenishmentRows[0]?.checkpointLabel ?? 'Depuis création',
    };
  }, [replenishmentRows]);

  const dirtyTargetEntries = useMemo(() => {
    const drafts = targetDrafts[activeBoutique] ?? {};
    const persistedMap = new Map<string, number>();
    for (const t of boutiqueTargets) {
      if (t.locationId === activeBoutique) {
        persistedMap.set(t.productId, t.targetQuantity);
      }
    }
    const entries: Array<{ product: Product; targetQuantity: number }> = [];
    for (const [productId, rawVal] of Object.entries(drafts)) {
      if (rawVal.trim() === '') continue;
      const num = Math.max(0, Math.round(Number(rawVal)));
      if (!Number.isFinite(num)) continue;
      const prev = persistedMap.get(productId);
      if (prev !== num) {
        const prod = productMap.get(productId);
        if (prod) entries.push({ product: prod, targetQuantity: num });
      }
    }
    return entries;
  }, [targetDrafts, activeBoutique, boutiqueTargets, productMap]);

  const handleTargetInputChange = (productId: string, val: string) => {
    setTargetDrafts((prev) => ({
      ...prev,
      [activeBoutique]: {
        ...(prev[activeBoutique] ?? {}),
        [productId]: val,
      },
    }));
  };

  const handleSaveTargets = async () => {
    if (!canManage || dirtyTargetEntries.length === 0) return;
    setSavingTargets(true);
    setFeedback(null);
    try {
      const count = await upsertBoutiqueTargets(profile, activeBoutique, dirtyTargetEntries);
      setTargetDrafts((prev) => {
        const next = { ...prev };
        delete next[activeBoutique];
        return next;
      });
      setFeedback({
        type: 'success',
        text: `${count} quantité(s) cible(s) enregistrée(s) pour ${LOCATION_LABELS[activeBoutique]}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Erreur lors de l’enregistrement des quantités cibles.',
      });
    } finally {
      setSavingTargets(false);
    }
  };

  const handleToggleTransferRow = (row: BoutiqueReplenishmentRow) => {
    const pid = row.product.id;
    setSelectedForTransfer((prev) => {
      const next = { ...prev };
      if (next[pid] !== undefined) {
        delete next[pid];
      } else {
        const initialQty =
          row.fulfillableFromDepotQty > 0
            ? row.fulfillableFromDepotQty
            : Math.min(1, Math.max(0, row.depotAvailableStock));
        if (initialQty > 0) {
          next[pid] = String(initialQty);
        }
      }
      return next;
    });
  };

  const handleSelectAllCalculatedNeeds = () => {
    const next: Record<string, string> = {};
    for (const row of replenishmentRows) {
      if (row.proposedTransferQty > 0 && row.depotAvailableStock > 0) {
        next[row.product.id] = String(row.fulfillableFromDepotQty);
      }
    }
    setSelectedForTransfer(next);
  };

  const selectedTransferDraftItems = useMemo<TransferItem[]>(() => {
    const items: TransferItem[] = [];
    for (const row of replenishmentRows) {
      const raw = selectedForTransfer[row.product.id];
      if (raw === undefined) continue;
      const qty = Math.round(Number(raw));
      if (!Number.isFinite(qty) || qty <= 0) continue;
      const capped = Math.min(qty, Math.max(0, row.depotAvailableStock));
      if (capped <= 0) continue;
      items.push({
        productId: row.product.id,
        reference: row.product.reference,
        name: row.product.name,
        characteristics: row.product.characteristics || '',
        quantity: capped,
        unitPrice: row.product.sellingPrice,
      });
    }
    return items;
  }, [replenishmentRows, selectedForTransfer]);

  const selectedTransferTotalUnits = useMemo(
    () => selectedTransferDraftItems.reduce((acc, it) => acc + it.quantity, 0),
    [selectedTransferDraftItems]
  );

  const selectedTransferTotalValue = useMemo(
    () => selectedTransferDraftItems.reduce((acc, it) => acc + it.quantity * it.unitPrice, 0),
    [selectedTransferDraftItems]
  );

  const handleOpenCreateTransferModal = () => {
    if (!isManager || selectedTransferDraftItems.length === 0) return;
    pendingTransferIdRef.current = generateDocId('trf');
    setTransferNotes(
      `Réapprovisionnement ${LOCATION_LABELS[activeBoutique]} selon stock cible (${replenishmentKpis.checkpointLabel})`
    );
    setTransferModalOpen(true);
  };

  const handleConfirmCreateTransfer = async () => {
    if (!isManager || transferLockRef.current || selectedTransferDraftItems.length === 0) return;
    transferLockRef.current = true;
    setCreatingTransfer(true);
    setFeedback(null);
    try {
      const transferId = pendingTransferIdRef.current || generateDocId('trf');
      pendingTransferIdRef.current = transferId;
      const trfNumber = await createTransferFromDepot(
        profile,
        activeBoutique,
        selectedTransferDraftItems,
        transferNotes,
        transferId
      );
      pendingTransferIdRef.current = null;
      setTransferModalOpen(false);
      setSelectedForTransfer({});
      setTransferNotes('');
      setFeedback({
        type: 'success',
        text: `Bon de transfert ${trfNumber} créé (EN ATTENTE) vers ${LOCATION_LABELS[activeBoutique]}. Stock réservé au Dépôt jusqu’à validation de réception.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error ? err.message : 'Erreur lors de la création du bon de transfert.',
      });
    } finally {
      transferLockRef.current = false;
      setCreatingTransfer(false);
    }
  };

  // --------------------------------------------------------------------------
  // ONGLET 2 : LOGIQUE INVENTAIRE PHYSIQUE
  // --------------------------------------------------------------------------
  const draftLines = useMemo<InventoryItemCount[]>(() => {
    const stockForSite = stocks.filter((s) => s.locationId === invLocation);
    const byProd = new Map<string, StockLevel>();
    for (const st of stockForSite) byProd.set(st.productId, st);

    const productIds = new Set<string>([
      ...stockForSite.map((s) => s.productId),
      ...products.filter((p) => p.isActive).map((p) => p.id),
    ]);

    return Array.from(productIds)
      .map((pid) => {
        const st = byProd.get(pid);
        const prod = productMap.get(pid);
        const theoreticalQty = st?.quantity ?? 0;
        const rawCounted = countedByProduct[pid];
        const countedQty =
          rawCounted !== undefined && rawCounted !== ''
            ? Math.max(0, Math.round(Number(rawCounted)))
            : theoreticalQty;
        const justification = justificationByProduct[pid] ?? '';
        return {
          productId: pid,
          reference: st?.productReference || prod?.reference || '—',
          name: st?.productName || prod?.name || 'Article',
          characteristics: prod?.characteristics || '',
          theoreticalQty,
          countedQty,
          variance: countedQty - theoreticalQty,
          justification,
        };
      })
      .sort((a, b) => a.reference.localeCompare(b.reference))
      .slice(0, 200);
  }, [stocks, products, productMap, invLocation, countedByProduct, justificationByProduct]);

  const visibleDraftLines = useMemo(() => {
    const q = invModalSearch.trim().toLowerCase();
    return draftLines.filter((line) => {
      if (onlyDiscrepanciesInModal && line.variance === 0) return false;
      if (
        q &&
        !line.name.toLowerCase().includes(q) &&
        !line.reference.toLowerCase().includes(q) &&
        !(line.characteristics || '').toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [draftLines, invModalSearch, onlyDiscrepanciesInModal]);

  const depotReservedInfoMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const st of stocks) {
      if (st.locationId === 'depot_principal') {
        map.set(st.productId, st.reservedQuantity ?? 0);
      }
    }
    return map;
  }, [stocks]);

  const openCreateInventoryModal = (initialSite: LocationId = 'depot_principal') => {
    setInvLocation(initialSite);
    setCountedByProduct({});
    setJustificationByProduct({});
    setInvNotes('');
    setInvModalSearch('');
    setOnlyDiscrepanciesInModal(false);
    setInvFormError(null);
    setShowCreateInv(true);
  };

  const handleSubmitInventoryDraft = (e: React.FormEvent) => {
    e.preventDefault();
    setInvFormError(null);
    try {
      validateAndNormalizeInventoryItems(draftLines);
      setConfirmCreateInvOpen(true);
    } catch (err) {
      setInvFormError(
        err instanceof Error
          ? err.message
          : 'Veuillez renseigner une justification pour chaque écart constaté.'
      );
    }
  };

  const handleConfirmCreateInventory = async () => {
    setSavingInv(true);
    setFeedback(null);
    setInvFormError(null);
    try {
      const invNum = await createInventoryRecord(profile, {
        locationId: invLocation,
        items: draftLines,
        notes: invNotes,
      });
      setConfirmCreateInvOpen(false);
      setShowCreateInv(false);
      setCountedByProduct({});
      setJustificationByProduct({});
      setInvNotes('');
      setFeedback({
        type: 'success',
        text: `Fiche d’inventaire ${invNum} enregistrée. Aucun stock physique n’a été modifié automatiquement.`,
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Erreur lors de la sauvegarde de l’inventaire.';
      setInvFormError(msg);
      setFeedback({ type: 'error', text: msg });
      setConfirmCreateInvOpen(false);
    } finally {
      setSavingInv(false);
    }
  };

  const filteredInventories = useMemo(() => {
    const q = invSearch.trim().toLowerCase();
    return inventories.filter((inv) => {
      if (isGlobal && siteFilter !== 'all' && inv.locationId !== siteFilter) return false;
      if (
        q &&
        !inv.inventoryNumber.toLowerCase().includes(q) &&
        !inv.performedByName.toLowerCase().includes(q) &&
        !LOCATION_LABELS[inv.locationId].toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [inventories, isGlobal, siteFilter, invSearch]);

  // Aperçu des régularisations pour la fiche sélectionnée
  const adjustmentPreview = useMemo(() => {
    if (!applyModalInv) return { lines: [], hasNegativeResult: false };
    const siteStockMap = new Map<string, number>();
    for (const st of stocks) {
      if (st.locationId === applyModalInv.locationId) {
        siteStockMap.set(st.productId, st.quantity);
      }
    }
    const lines = applyModalInv.items
      .filter((it) => it.variance !== 0)
      .map((it) => {
        const currentQty = siteStockMap.get(it.productId) ?? 0;
        const nextQty = currentQty + it.variance;
        return {
          ...it,
          currentQty,
          nextQty,
        };
      });
    return {
      lines,
      hasNegativeResult: lines.some((l) => l.nextQty < 0),
    };
  }, [applyModalInv, stocks]);

  const handleConfirmApplyAdjustments = async () => {
    if (!applyModalInv || !canManage) return;
    if (adjustmentPreview.hasNegativeResult && !isSuperAdmin) {
      setFeedback({
        type: 'error',
        text: 'Régularisation impossible : certains articles passeraient en stock négatif (autorisation Super Administrateur requise).',
      });
      return;
    }
    if (adjustmentPreview.hasNegativeResult && isSuperAdmin && negativeOverrideReason.trim().length < 5) {
      setFeedback({
        type: 'error',
        text: 'Saisissez un motif d’autorisation explicite (min. 5 caractères) pour valider un stock négatif.',
      });
      return;
    }

    setApplyingAdjustments(true);
    setFeedback(null);
    try {
      const count = await applyInventoryStockAdjustments(
        profile,
        applyModalInv,
        adjustmentPreview.hasNegativeResult
          ? {
              allowNegativeOverride: true,
              explicitAuthorizationReason: negativeOverrideReason.trim(),
            }
          : undefined
      );
      setApplyModalInv(null);
      setDetailInv(null);
      setNegativeOverrideReason('');
      setFeedback({
        type: 'success',
        text: `Régularisation de stock validée pour ${applyModalInv.inventoryNumber} (${count} mouvement(s) d’ajustement enregistré(s)).`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Erreur lors de la validation des régularisations de stock.',
      });
    } finally {
      setApplyingAdjustments(false);
    }
  };

  const inventoryColumns: DataColumn<InventoryRecord>[] = [
    {
      key: 'num',
      header: 'N° Inventaire',
      render: (inv) => (
        <span className="font-mono text-xs font-bold text-blue-800">{inv.inventoryNumber}</span>
      ),
    },
    {
      key: 'date',
      header: 'Date',
      render: (inv) => (
        <span className="font-mono text-xs tabular-nums">{formatDateTimeFR(inv.createdAt)}</span>
      ),
    },
    {
      key: 'site',
      header: 'Emplacement',
      render: (inv) => (
        <span className="text-xs font-medium text-slate-900">
          {LOCATION_LABELS[inv.locationId]}
        </span>
      ),
    },
    {
      key: 'checked',
      header: 'Articles',
      align: 'right',
      render: (inv) => (
        <span className="font-mono text-xs tabular-nums">{inv.totalItemsChecked}</span>
      ),
    },
    {
      key: 'disc',
      header: 'Écarts',
      align: 'right',
      render: (inv) => (
        <span
          className={`font-mono text-xs font-bold tabular-nums ${
            inv.discrepanciesCount > 0 ? 'text-red-600' : 'text-blue-700'
          }`}
        >
          {inv.discrepanciesCount}
        </span>
      ),
    },
    {
      key: 'stockStatus',
      header: 'Statut stock',
      render: (inv) => {
        if (inv.discrepanciesCount === 0) {
          return (
            <span className="inline-flex items-center gap-1 rounded border border-blue-200 bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-blue-800">
              <CheckCircle2 className="h-3 w-3" />
              Conforme
            </span>
          );
        }
        if (inv.adjustmentsApplied) {
          return (
            <span className="inline-flex items-center gap-1 rounded border border-slate-300 bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-800">
              <FileCheck2 className="h-3 w-3 text-blue-700" />
              Stock régularisé
            </span>
          );
        }
        return (
          <span className="inline-flex items-center gap-1 rounded border border-red-200 bg-red-50 px-2 py-0.5 text-[11px] font-semibold text-red-700">
            <AlertTriangle className="h-3 w-3" />
            À régulariser
          </span>
        );
      },
    },
    {
      key: 'actor',
      header: 'Réalisé par',
      render: (inv) => <span className="text-xs text-slate-700">{inv.performedByName}</span>,
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (inv) => (
        <div className="inline-flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setDetailInv(inv)}
            className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <Eye className="h-3.5 w-3.5" />
            Consulter
          </button>
          <button
            type="button"
            onClick={() => setPrintInventory(inv)}
            className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-800 hover:bg-blue-100"
            title="Imprimer le rapport PDF A4"
          >
            <Printer className="h-3.5 w-3.5" />
            PDF
          </button>
        </div>
      ),
    },
  ];

  const draftDiscrepancies = draftLines.filter((l) => l.variance !== 0).length;
  const unjustifiedDraftCount = draftLines.filter(
    (l) => l.variance !== 0 && (l.justification ?? '').trim().length < 3
  ).length;

  return (
    <>
      <div className={printInventory ? 'no-print space-y-6' : 'space-y-6'}>
        <PageHeader
          title="Inventaires & Réapprovisionnement"
          description="Contrôle des stocks boutiques depuis les rapports de vente, calcul des besoins par quantité cible et inventaires physiques traçables."
          actions={
            canManage && (
              <button
                type="button"
                onClick={() =>
                  openCreateInventoryModal(
                    activeTab === 'replenishment' ? activeBoutique : 'depot_principal'
                  )
                }
                className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-800 whitespace-nowrap shrink-0"
              >
                <Plus className="h-4 w-4" />
                Nouvel inventaire
              </button>
            )
          }
        />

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

        {/* Sélecteur d'onglets */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
          <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => setActiveTab('replenishment')}
              className={`inline-flex items-center gap-2 rounded-md px-4 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
                activeTab === 'replenishment'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <ArrowRightLeft className="h-3.5 w-3.5 text-blue-700" />
              Réapprovisionnement &amp; Cibles Boutiques
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('inventories')}
              className={`inline-flex items-center gap-2 rounded-md px-4 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
                activeTab === 'inventories'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <ClipboardCheck className="h-3.5 w-3.5 text-blue-700" />
              Inventaires physiques &amp; Historique ({inventories.length})
            </button>
          </div>

          {activeTab === 'replenishment' && isGlobal && (
            <div className="inline-flex rounded-lg border border-slate-200 bg-white p-1">
              {(['boutique_1', 'boutique_2'] as const).map((bid) => (
                <button
                  key={bid}
                  type="button"
                  onClick={() => {
                    setSelectedBoutique(bid);
                    setSelectedForTransfer({});
                  }}
                  className={`rounded-md px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                    activeBoutique === bid
                      ? 'bg-blue-700 text-white'
                      : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                  }`}
                >
                  {LOCATION_LABELS[bid]}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* ================================================================== */}
        {/* ONGLET 1 : RÉAPPROVISIONNEMENT & QUANTITÉS CIBLES                  */}
        {/* ================================================================== */}
        {activeTab === 'replenishment' && (
          <div className="space-y-5">
            {/* KPI Strip */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-xl border border-slate-200 bg-white p-4">
                <p className="text-xs font-medium text-slate-500">
                  Cibles configurées ({LOCATION_LABELS[activeBoutique]})
                </p>
                <p className="mt-1 font-mono text-2xl font-bold text-slate-900 tabular-nums">
                  {replenishmentKpis.configuredTargets}{' '}
                  <span className="text-sm font-medium text-slate-400">
                    / {replenishmentKpis.totalActive}
                  </span>
                </p>
                <p className="mt-1 text-[11px] text-slate-500">
                  Réf. : {replenishmentKpis.checkpointLabel}
                </p>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-4">
                <p className="text-xs font-medium text-slate-500">Besoin total à transférer</p>
                <p className="mt-1 font-mono text-2xl font-bold text-blue-700 tabular-nums">
                  {replenishmentKpis.totalProposed}{' '}
                  <span className="text-sm font-normal text-slate-500">unités</span>
                </p>
                <p className="mt-1 text-[11px] text-slate-500">
                  {replenishmentKpis.rowsWithNeed} article(s) sous le stock cible
                </p>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-4">
                <p className="text-xs font-medium text-slate-500">Déjà en transit</p>
                <p className="mt-1 font-mono text-2xl font-bold text-slate-900 tabular-nums">
                  {replenishmentKpis.totalInTransit}{' '}
                  <span className="text-sm font-normal text-slate-500">unités</span>
                </p>
                <p className="mt-1 text-[11px] text-slate-500">
                  Transferts EN ATTENTE déduits du besoin
                </p>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-4">
                <p className="text-xs font-medium text-slate-500">Contraintes Dépôt</p>
                <p
                  className={`mt-1 font-mono text-2xl font-bold tabular-nums ${
                    replenishmentKpis.depotShortages > 0 ? 'text-red-600' : 'text-slate-900'
                  }`}
                >
                  {replenishmentKpis.depotShortages}
                </p>
                <p className="mt-1 text-[11px] text-slate-500">
                  Article(s) où besoin &gt; stock Dépôt dispo
                </p>
              </div>
            </div>

            {/* Rappel formule & règle de validation */}
            <div className="flex flex-col justify-between gap-3 rounded-xl border border-blue-200 bg-blue-50/70 px-4 py-3 sm:flex-row sm:items-center">
              <div className="text-xs text-blue-950">
                <p className="font-semibold">
                  Formule : Quantité à transférer = Quantité cible − Stock disponible − Quantité
                  déjà en transit (0 si négatif)
                </p>
                <p className="mt-0.5 text-[11px] text-blue-800">
                  Le réapprovisionnement proposé n’est jamais automatique : le Manager sélectionne
                  les lignes et valide manuellement l’expédition.
                </p>
              </div>
              {isSuperAdmin && (
                <div className="rounded-md border border-blue-300 bg-white px-3 py-1.5 text-[11px] font-medium text-blue-900">
                  Mode direction : modification des cibles autorisée · Création de transfert
                  réservée au Manager du dépôt.
                </div>
              )}
            </div>

            {/* Barre d'outils & actions */}
            <div className="flex flex-col justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 lg:flex-row lg:items-center">
              <div className="flex flex-wrap items-center gap-3">
                <div className="relative">
                  <PackageSearch className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-400" />
                  <input
                    type="text"
                    value={repSearch}
                    onChange={(e) => setRepSearch(e.target.value)}
                    placeholder="Rechercher un article ou une référence..."
                    className="w-72 rounded-lg border border-slate-300 bg-white py-2 pr-3 pl-9 text-xs text-slate-800 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none"
                  />
                </div>
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700">
                  <input
                    type="checkbox"
                    checked={showOnlyNeeds}
                    onChange={(e) => setShowOnlyNeeds(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-blue-700"
                  />
                  Afficher uniquement les besoins &gt; 0
                </label>
              </div>

              {canManage && (
                <div className="flex flex-wrap items-center gap-2">
                  {dirtyTargetEntries.length > 0 && (
                    <button
                      type="button"
                      disabled={savingTargets}
                      onClick={() => void handleSaveTargets()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-blue-700 bg-white px-3.5 py-2 text-xs font-semibold text-blue-800 hover:bg-blue-50 disabled:opacity-50"
                    >
                      <Save className="h-3.5 w-3.5" />
                      {savingTargets
                        ? 'Enregistrement...'
                        : `Enregistrer cibles (${dirtyTargetEntries.length})`}
                    </button>
                  )}
                  {isManager && (
                    <>
                      <button
                        type="button"
                        onClick={handleSelectAllCalculatedNeeds}
                        disabled={replenishmentKpis.rowsWithNeed === 0}
                        className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                      >
                        Sélectionner tous les besoins
                      </button>
                      <button
                        type="button"
                        disabled={selectedTransferDraftItems.length === 0}
                        onClick={handleOpenCreateTransferModal}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
                      >
                        <ArrowRightLeft className="h-3.5 w-3.5" />
                        Créer un transfert ({selectedTransferDraftItems.length})
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>

            {/* Tableau Réapprovisionnement */}
            <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <tr>
                      {isManager && <th className="w-10 px-3 py-3 text-center">Sél.</th>}
                      <th className="px-3 py-3">Article &amp; Caractéristiques</th>
                      <th className="px-3 py-3 text-right">Stock cible</th>
                      <th className="px-3 py-3 text-right">Stock actuel</th>
                      <th className="px-3 py-3 text-right">Ventes / Théorique</th>
                      <th className="px-3 py-3 text-right">En transit</th>
                      <th className="px-3 py-3 text-right">Besoin calculé</th>
                      <th className="px-3 py-3 text-right">Dépôt dispo</th>
                      {isManager && <th className="px-3 py-3 text-right">Qté à transférer</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {loading ? (
                      <tr>
                        <td
                          colSpan={isManager ? 9 : 7}
                          className="px-4 py-10 text-center text-sm text-slate-500"
                        >
                          Chargement des données de réapprovisionnement...
                        </td>
                      </tr>
                    ) : filteredReplenishmentRows.length === 0 ? (
                      <tr>
                        <td
                          colSpan={isManager ? 9 : 7}
                          className="px-4 py-10 text-center text-sm text-slate-500"
                        >
                          Aucun article ne correspond aux critères sélectionnés.
                        </td>
                      </tr>
                    ) : (
                      filteredReplenishmentRows.map((row) => {
                        const pid = row.product.id;
                        const isChecked = selectedForTransfer[pid] !== undefined;
                        const draftTarget = targetDrafts[activeBoutique]?.[pid];
                        const displayedTarget =
                          draftTarget !== undefined ? draftTarget : String(row.targetQuantity);

                        return (
                          <tr
                            key={pid}
                            className={isChecked ? 'bg-blue-50/50' : 'hover:bg-slate-50/70'}
                          >
                            {isManager && (
                              <td className="px-3 py-2.5 text-center">
                                <input
                                  type="checkbox"
                                  checked={isChecked}
                                  disabled={row.depotAvailableStock <= 0}
                                  onChange={() => handleToggleTransferRow(row)}
                                  aria-label={`Sélectionner ${row.product.name}`}
                                  className="h-4 w-4 rounded border-slate-300 text-blue-700 disabled:opacity-40"
                                />
                              </td>
                            )}
                            <td className="px-3 py-2.5">
                              <p className="font-semibold text-slate-900">
                                <span className="font-mono text-blue-800">
                                  {row.product.reference}
                                </span>{' '}
                                · {row.product.name}
                              </p>
                              {row.product.characteristics && (
                                <p className="text-[11px] text-slate-500">
                                  {row.product.characteristics}
                                </p>
                              )}
                            </td>
                            <td className="px-3 py-2.5 text-right">
                              {canManage ? (
                                <input
                                  type="number"
                                  min={0}
                                  max={1000000}
                                  aria-label={`Stock cible ${row.product.name}`}
                                  value={displayedTarget}
                                  onChange={(e) => handleTargetInputChange(pid, e.target.value)}
                                  className="w-20 rounded border border-slate-300 bg-white px-2 py-1 text-right font-mono text-xs font-semibold tabular-nums focus:border-blue-600 focus:outline-none"
                                />
                              ) : (
                                <span className="font-mono font-semibold tabular-nums text-slate-800">
                                  {row.targetQuantity}
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono font-semibold tabular-nums text-slate-900">
                              {row.currentStock}
                            </td>
                            <td className="px-3 py-2.5 text-right">
                              <p className="font-mono font-semibold tabular-nums text-slate-800">
                                -{row.soldSinceCheckpoint} vendu(s)
                              </p>
                              <p className="text-[10px] text-slate-500 tabular-nums">
                                Rapports: {row.soldInDailyReportsSinceCheckpoint} · Théo:{' '}
                                {row.theoreticalFromLastInventory ?? row.theoreticalRemaining}
                              </p>
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-700">
                              {row.inTransitQuantity}
                            </td>
                            <td className="px-3 py-2.5 text-right">
                              <span
                                className={`inline-block rounded px-2 py-0.5 font-mono font-bold tabular-nums ${
                                  row.proposedTransferQty > 0
                                    ? 'bg-blue-50 text-blue-800'
                                    : 'text-slate-400'
                                }`}
                              >
                                {row.proposedTransferQty}
                              </span>
                            </td>
                            <td className="px-3 py-2.5 text-right">
                              <span
                                className={`font-mono font-semibold tabular-nums ${
                                  row.shortageAtDepot
                                    ? 'text-red-600'
                                    : row.depotAvailableStock === 0
                                      ? 'text-slate-400'
                                      : 'text-slate-800'
                                }`}
                              >
                                {row.depotAvailableStock}
                              </span>
                              {row.shortageAtDepot && (
                                <p className="text-[10px] font-medium text-red-600">
                                  Dépôt insuffisant
                                </p>
                              )}
                            </td>
                            {isManager && (
                              <td className="px-3 py-2.5 text-right">
                                <input
                                  type="number"
                                  min={1}
                                  max={Math.max(1, row.depotAvailableStock)}
                                  disabled={!isChecked}
                                  value={selectedForTransfer[pid] ?? ''}
                                  onChange={(e) =>
                                    setSelectedForTransfer((prev) => ({
                                      ...prev,
                                      [pid]: e.target.value,
                                    }))
                                  }
                                  placeholder="—"
                                  aria-label={`Quantité à transférer pour ${row.product.name}`}
                                  className="w-20 rounded border border-slate-300 bg-white px-2 py-1 text-right font-mono text-xs font-bold text-blue-800 tabular-nums disabled:bg-slate-100 disabled:text-slate-400"
                                />
                              </td>
                            )}
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* ================================================================== */}
        {/* ONGLET 2 : INVENTAIRES PHYSIQUES & HISTORIQUE                      */}
        {/* ================================================================== */}
        {activeTab === 'inventories' && (
          <DataTable
            data={filteredInventories}
            columns={inventoryColumns}
            keyExtractor={(i) => i.id}
            loading={loading}
            searchValue={invSearch}
            onSearchChange={setInvSearch}
            searchPlaceholder="Rechercher par numéro (INV-...), site ou responsable..."
            emptyTitle="Aucun inventaire enregistré"
            emptyDescription="Les fiches de comptage physique réalisées au Dépôt et dans les boutiques apparaîtront ici."
            emptyAction={
              canManage ? (
                <button
                  type="button"
                  onClick={() => openCreateInventoryModal('depot_principal')}
                  className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800"
                >
                  <ClipboardCheck className="h-4 w-4" />
                  Démarrer un inventaire
                </button>
              ) : undefined
            }
            filterToolbar={
              isGlobal ? (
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
              ) : undefined
            }
          />
        )}
      </div>

      {/* ==================================================================== */}
      {/* MODAL CRÉATION INVENTAIRE PHYSIQUE                                   */}
      {/* ==================================================================== */}
      {showCreateInv && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="flex max-h-[92vh] w-full max-w-5xl flex-col rounded-xl border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <div>
                <h3 className="text-base font-bold text-slate-900">Nouvel inventaire physique</h3>
                <p className="text-xs text-slate-500">
                  Comparez le stock théorique au comptage réel et justifiez obligatoirement chaque
                  écart avant clôture.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateInv(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form
              onSubmit={handleSubmitInventoryDraft}
              className="flex flex-1 flex-col overflow-hidden"
            >
              <div className="space-y-4 overflow-y-auto p-6">
                {invFormError && (
                  <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700">
                    {invFormError}
                  </div>
                )}

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">
                      Site inventorié *
                    </label>
                    <select
                      value={invLocation}
                      onChange={(e) => {
                        setInvLocation(e.target.value as LocationId);
                        setCountedByProduct({});
                        setJustificationByProduct({});
                        setInvFormError(null);
                      }}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                    >
                      <option value="depot_principal">Dépôt principal</option>
                      <option value="boutique_1">Boutique 1</option>
                      <option value="boutique_2">Boutique 2</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">
                      Observations générales
                    </label>
                    <input
                      type="text"
                      maxLength={400}
                      value={invNotes}
                      onChange={(e) => setInvNotes(e.target.value)}
                      placeholder="Ex : Inventaire mensuel de contrôle physique"
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                </div>

                <div className="flex flex-col justify-between gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3.5 py-2.5 text-xs text-blue-900 sm:flex-row sm:items-center">
                  <span>
                    <strong>Traçabilité stricte :</strong> la clôture enregistre l’inventaire sans
                    modifier le stock automatiquement. Toute régularisation nécessite une validation
                    explicite séparée.
                  </span>
                  {invLocation === 'depot_principal' && (
                    <span className="font-mono text-[11px] font-semibold">
                      Dépôt : stock disponible hors unités réservées en transit.
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <input
                    type="text"
                    value={invModalSearch}
                    onChange={(e) => setInvModalSearch(e.target.value)}
                    placeholder="Filtrer dans la fiche (nom ou référence)..."
                    className="w-72 rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                  />
                  <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700">
                    <input
                      type="checkbox"
                      checked={onlyDiscrepanciesInModal}
                      onChange={(e) => setOnlyDiscrepanciesInModal(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-blue-700"
                    />
                    Afficher uniquement les lignes avec écart
                  </label>
                </div>

                {visibleDraftLines.length === 0 ? (
                  <p className="rounded-lg border border-slate-200 bg-slate-50 p-6 text-center text-sm text-slate-500">
                    Aucun article ne correspond aux filtres dans cette fiche d’inventaire.
                  </p>
                ) : (
                  <div className="overflow-x-auto rounded-lg border border-slate-200">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                        <tr>
                          <th className="px-3 py-2.5">Réf.</th>
                          <th className="px-3 py-2.5">Article &amp; Caractéristiques</th>
                          <th className="px-3 py-2.5 text-right">Théorique</th>
                          <th className="px-3 py-2.5 text-right">Compté réel</th>
                          <th className="px-3 py-2.5 text-right">Écart</th>
                          <th className="px-3 py-2.5">Justification de l’écart</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {visibleDraftLines.map((line) => {
                          const hasVariance = line.variance !== 0;
                          const justifVal = justificationByProduct[line.productId] ?? '';
                          const missingJustif = hasVariance && justifVal.trim().length < 3;
                          const reservedAtDepot =
                            invLocation === 'depot_principal'
                              ? depotReservedInfoMap.get(line.productId) ?? 0
                              : 0;

                          return (
                            <tr
                              key={line.productId}
                              className={hasVariance ? 'bg-red-50/30' : undefined}
                            >
                              <td className="px-3 py-2 font-mono font-bold text-blue-800">
                                {line.reference}
                              </td>
                              <td className="px-3 py-2">
                                <p className="font-medium text-slate-900">{line.name}</p>
                                {line.characteristics && (
                                  <p className="text-[11px] text-slate-500">
                                    {line.characteristics}
                                  </p>
                                )}
                                {reservedAtDepot > 0 && (
                                  <p className="font-mono text-[10px] text-amber-700">
                                    + {reservedAtDepot} réservé(s) en transit
                                  </p>
                                )}
                              </td>
                              <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-600">
                                {line.theoreticalQty}
                              </td>
                              <td className="px-3 py-2 text-right">
                                <input
                                  type="number"
                                  min={0}
                                  aria-label={`Quantité comptée pour ${line.name}`}
                                  value={
                                    countedByProduct[line.productId] ?? String(line.theoreticalQty)
                                  }
                                  onChange={(e) =>
                                    setCountedByProduct((prev) => ({
                                      ...prev,
                                      [line.productId]: e.target.value,
                                    }))
                                  }
                                  className="w-20 rounded border border-slate-300 bg-white px-2 py-1 text-right font-mono text-xs tabular-nums"
                                />
                              </td>
                              <td
                                className={`px-3 py-2 text-right font-mono font-bold tabular-nums ${
                                  line.variance === 0
                                    ? 'text-slate-400'
                                    : line.variance > 0
                                      ? 'text-blue-700'
                                      : 'text-red-600'
                                }`}
                              >
                                {line.variance > 0 ? `+${line.variance}` : line.variance}
                              </td>
                              <td className="px-3 py-2">
                                <input
                                  type="text"
                                  maxLength={250}
                                  value={justifVal}
                                  onChange={(e) =>
                                    setJustificationByProduct((prev) => ({
                                      ...prev,
                                      [line.productId]: e.target.value,
                                    }))
                                  }
                                  placeholder={
                                    hasVariance
                                      ? 'Justification obligatoire (ex: casse, erreur saisie)...'
                                      : 'Optionnel si conforme'
                                  }
                                  aria-label={`Justification pour ${line.name}`}
                                  className={`w-full min-w-[220px] rounded border px-2.5 py-1 text-xs ${
                                    missingJustif
                                      ? 'border-red-400 bg-red-50 placeholder:text-red-500'
                                      : 'border-slate-300 bg-white'
                                  }`}
                                />
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-6 py-4">
                <p className="text-xs text-slate-600">
                  <span className="font-mono font-bold">{draftLines.length}</span> article(s) ·{' '}
                  <span
                    className={`font-mono font-bold ${
                      draftDiscrepancies > 0 ? 'text-red-600' : 'text-blue-700'
                    }`}
                  >
                    {draftDiscrepancies} écart(s)
                  </span>
                  {unjustifiedDraftCount > 0 && (
                    <span className="ml-2 font-semibold text-red-600">
                      ({unjustifiedDraftCount} sans justification)
                    </span>
                  )}
                </p>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setShowCreateInv(false)}
                    className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700"
                  >
                    Annuler
                  </button>
                  <button
                    type="submit"
                    disabled={draftLines.length === 0 || savingInv}
                    className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
                  >
                    Clôturer l’inventaire
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* MODAL DÉTAIL D'UNE FICHE D'INVENTAIRE                                */}
      {/* ==================================================================== */}
      {detailInv && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="flex max-h-[90vh] w-full max-w-4xl flex-col rounded-xl border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <div>
                <h3 className="font-mono text-base font-bold text-slate-900">
                  Fiche {detailInv.inventoryNumber}
                </h3>
                <p className="text-xs text-slate-500">
                  {LOCATION_LABELS[detailInv.locationId]} · {formatDateTimeFR(detailInv.createdAt)}{' '}
                  · Par {detailInv.performedByName}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDetailInv(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-4 overflow-y-auto p-6">
              {detailInv.discrepanciesCount > 0 && (
                <div
                  className={`flex items-start gap-2.5 rounded-lg border px-4 py-3 text-xs ${
                    detailInv.adjustmentsApplied
                      ? 'border-blue-200 bg-blue-50 text-blue-900'
                      : 'border-red-200 bg-red-50 text-red-800'
                  }`}
                >
                  {detailInv.adjustmentsApplied ? (
                    <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-blue-700" />
                  ) : (
                    <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                  )}
                  <div>
                    {detailInv.adjustmentsApplied ? (
                      <p>
                        <strong>Stock régularisé</strong> par{' '}
                        {detailInv.validatedByName || 'Responsable'} le{' '}
                        {formatDateTimeFR(detailInv.validatedAt)}. Les mouvements d’ajustement sont
                        archivés dans le journal.
                      </p>
                    ) : (
                      <p>
                        <strong>{detailInv.discrepanciesCount} écart(s) détecté(s)</strong> — le
                        stock réel n’a pas encore été modifié. Validez explicitement la
                        régularisation pour enregistrer les mouvements d’ajustement.
                      </p>
                    )}
                  </div>
                </div>
              )}

              {detailInv.notes && (
                <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
                  <strong>Observations :</strong> {detailInv.notes}
                </p>
              )}

              <div className="overflow-x-auto rounded-lg border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-3 py-2">Réf.</th>
                      <th className="px-3 py-2">Article &amp; Caractéristiques</th>
                      <th className="px-3 py-2 text-right">Théorique</th>
                      <th className="px-3 py-2 text-right">Compté</th>
                      <th className="px-3 py-2 text-right">Écart</th>
                      <th className="px-3 py-2">Justification</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {detailInv.items.map((item) => (
                      <tr key={item.productId}>
                        <td className="px-3 py-2 font-mono font-bold text-blue-800">
                          {item.reference}
                        </td>
                        <td className="px-3 py-2">
                          <p className="font-medium text-slate-900">{item.name}</p>
                          {(item.characteristics ||
                            productMap.get(item.productId)?.characteristics) && (
                            <p className="text-[11px] text-slate-500">
                              {item.characteristics ||
                                productMap.get(item.productId)?.characteristics}
                            </p>
                          )}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">
                          {item.theoreticalQty}
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums">
                          {item.countedQty}
                        </td>
                        <td
                          className={`px-3 py-2 text-right font-mono font-bold tabular-nums ${
                            item.variance === 0
                              ? 'text-slate-400'
                              : item.variance > 0
                                ? 'text-blue-700'
                                : 'text-red-600'
                          }`}
                        >
                          {item.variance > 0 ? `+${item.variance}` : item.variance}
                        </td>
                        <td className="px-3 py-2 text-slate-700">
                          {item.justification || (item.variance === 0 ? 'Conforme' : '—')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 px-6 py-4">
              <button
                type="button"
                onClick={() => {
                  const target = detailInv;
                  setDetailInv(null);
                  setPrintInventory(target);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-4 py-2 text-xs font-semibold text-blue-800 hover:bg-blue-100"
              >
                <Printer className="h-4 w-4" />
                Rapport PDF (A4)
              </button>

              {canManage &&
                detailInv.discrepanciesCount > 0 &&
                !detailInv.adjustmentsApplied && (
                  <button
                    type="button"
                    onClick={() => {
                      setNegativeOverrideReason('');
                      setApplyModalInv(detailInv);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700"
                  >
                    <ShieldCheck className="h-4 w-4" />
                    Valider &amp; régulariser le stock
                  </button>
                )}

              <button
                type="button"
                onClick={() => setDetailInv(null)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-medium text-slate-700"
              >
                Fermer
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* MODAL VALIDATION EXPLICITE DES RÉGULARISATIONS DE STOCK              */}
      {/* ==================================================================== */}
      {applyModalInv && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Validation de régularisation — {applyModalInv.inventoryNumber}
                </h3>
                <p className="text-xs text-slate-500">
                  Site : {LOCATION_LABELS[applyModalInv.locationId]} · Chaque ajustement générera un
                  mouvement de stock tracé.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setApplyModalInv(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-4">
              <div className="overflow-x-auto rounded-lg border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-3 py-2">Article</th>
                      <th className="px-3 py-2 text-right">Stock actuel</th>
                      <th className="px-3 py-2 text-right">Écart</th>
                      <th className="px-3 py-2 text-right">Stock après</th>
                      <th className="px-3 py-2">Justification</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {adjustmentPreview.lines.map((line) => (
                      <tr key={line.productId}>
                        <td className="px-3 py-2">
                          <span className="font-mono font-bold text-blue-800">
                            {line.reference}
                          </span>{' '}
                          · {line.name}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">
                          {line.currentQty}
                        </td>
                        <td
                          className={`px-3 py-2 text-right font-mono font-bold tabular-nums ${
                            line.variance > 0 ? 'text-blue-700' : 'text-red-600'
                          }`}
                        >
                          {line.variance > 0 ? `+${line.variance}` : line.variance}
                        </td>
                        <td
                          className={`px-3 py-2 text-right font-mono font-bold tabular-nums ${
                            line.nextQty < 0 ? 'text-red-600' : 'text-slate-900'
                          }`}
                        >
                          {line.nextQty}
                        </td>
                        <td className="px-3 py-2 text-slate-600">{line.justification}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {adjustmentPreview.hasNegativeResult && (
                <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800">
                  <p className="font-semibold">
                    Attention : une ou plusieurs régularisations entraînent un stock final négatif.
                  </p>
                  {isSuperAdmin ? (
                    <div className="mt-2">
                      <label className="block text-[11px] font-semibold text-red-900">
                        Motif d’autorisation exceptionnelle (Super Administrateur) *
                      </label>
                      <input
                        type="text"
                        value={negativeOverrideReason}
                        onChange={(e) => setNegativeOverrideReason(e.target.value)}
                        placeholder="Ex : Régularisation exceptionnelle suite audit physique"
                        className="mt-1 w-full rounded border border-red-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                      />
                    </div>
                  ) : (
                    <p className="mt-1">
                      Un Manager ne peut pas valider un stock négatif. Demandez l’intervention du
                      Super Administrateur.
                    </p>
                  )}
                </div>
              )}

              <div className="flex justify-end gap-3 border-t border-slate-200 pt-4">
                <button
                  type="button"
                  onClick={() => setApplyModalInv(null)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-medium text-slate-700"
                >
                  Annuler
                </button>
                <button
                  type="button"
                  disabled={
                    applyingAdjustments || (adjustmentPreview.hasNegativeResult && !isSuperAdmin)
                  }
                  onClick={() => void handleConfirmApplyAdjustments()}
                  className="rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                >
                  {applyingAdjustments
                    ? 'Régularisation...'
                    : 'Confirmer la régularisation des stocks'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* MODAL CONFIRMATION CRÉATION TRANSFERT DE RÉAPPROVISIONNEMENT         */}
      {/* ==================================================================== */}
      {transferModalOpen && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Valider le transfert de réapprovisionnement
                </h3>
                <p className="text-xs text-slate-500">
                  Dépôt Principal → {LOCATION_LABELS[activeBoutique]} · Numéro automatique{' '}
                  <span className="font-mono font-semibold">TRF-YYYY-00001</span> (statut EN
                  ATTENTE)
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTransferModalOpen(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-4">
              <div className="overflow-hidden rounded-lg border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-3 py-2">Article &amp; Caractéristiques</th>
                      <th className="px-3 py-2 text-right">Qté</th>
                      <th className="px-3 py-2 text-right">Valeur (FCFA)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {selectedTransferDraftItems.map((item) => (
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
                        <td className="px-3 py-2 text-right font-mono font-bold tabular-nums">
                          {item.quantity}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">
                          {formatFCFA(item.quantity * item.unitPrice)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="border-t border-slate-200 bg-slate-50 font-bold">
                    <tr>
                      <td className="px-3 py-2">Total à expédier</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">
                        {selectedTransferTotalUnits}
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-blue-800 tabular-nums">
                        {formatFCFA(selectedTransferTotalValue)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Observation / Instructions
                </label>
                <textarea
                  rows={2}
                  maxLength={400}
                  value={transferNotes}
                  onChange={(e) => setTransferNotes(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>

              <div className="flex justify-end gap-3 border-t border-slate-200 pt-4">
                <button
                  type="button"
                  onClick={() => setTransferModalOpen(false)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-medium text-slate-700"
                >
                  Annuler
                </button>
                <button
                  type="button"
                  disabled={creatingTransfer}
                  onClick={() => void handleConfirmCreateTransfer()}
                  className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
                >
                  {creatingTransfer
                    ? 'Création en cours...'
                    : 'Confirmer et créer le bon de transfert'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* MODAL RAPPORT D'INVENTAIRE PDF IMPRIMABLE FORMAT A4                  */}
      {/* ==================================================================== */}
      {printInventory && (
        <div className="print-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="print-a4-sheet max-h-[92vh] w-full max-w-4xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-8 shadow-xl">
            <div className="no-print mb-5 flex items-center justify-between border-b border-slate-200 pb-3">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-blue-700" />
                <h3 className="text-sm font-bold text-slate-900">
                  Rapport d’inventaire officiel (Format A4 / PDF) — {printInventory.inventoryNumber}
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
                  onClick={() => setPrintInventory(null)}
                  className="rounded-lg border border-slate-300 p-1.5 text-slate-500 hover:bg-slate-100"
                  aria-label="Fermer le rapport"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="space-y-6 text-xs text-slate-900">
              {/* En-tête A4 */}
              <div className="flex flex-col justify-between gap-4 border-b-2 border-[#0F2747] pb-4 sm:flex-row sm:items-start">
                <div className="space-y-1">
                  <Logo variant="dark" />
                  <p className="text-xs font-semibold text-slate-700">
                    Gestion Multi-Sites · Dépôt &amp; Boutiques
                  </p>
                  {locationMap.get(printInventory.locationId)?.address && (
                    <p className="text-[11px] text-slate-600">
                      {locationMap.get(printInventory.locationId)?.address}
                    </p>
                  )}
                  {locationMap.get(printInventory.locationId)?.phone && (
                    <p className="font-mono text-[11px] text-slate-600">
                      Tél : {locationMap.get(printInventory.locationId)?.phone}
                    </p>
                  )}
                </div>

                <div className="text-left sm:text-right">
                  <p className="text-base font-extrabold tracking-tight text-[#0F2747] uppercase">
                    Rapport d’Inventaire Physique
                  </p>
                  <p className="mt-1 font-mono text-sm font-bold text-blue-800">
                    N° : {printInventory.inventoryNumber}
                  </p>
                  <p className="mt-0.5 font-mono text-[11px] text-slate-600">
                    Date : {formatDateTimeFR(printInventory.createdAt)} (Abidjan)
                  </p>
                  <p className="text-[11px] text-slate-700">
                    <strong>Site :</strong>{' '}
                    {locationMap.get(printInventory.locationId)?.name ||
                      LOCATION_LABELS[printInventory.locationId]}
                  </p>
                  <p className="text-[11px] text-slate-700">
                    <strong>Responsable :</strong> {printInventory.performedByName}
                  </p>
                  <p
                    className={`mt-1 inline-block rounded border px-2 py-0.5 text-[11px] font-bold uppercase ${
                      printInventory.discrepanciesCount === 0
                        ? 'border-blue-300 bg-blue-50 text-blue-800'
                        : printInventory.adjustmentsApplied
                          ? 'border-slate-300 bg-slate-100 text-slate-800'
                          : 'border-red-300 bg-red-50 text-red-700'
                    }`}
                  >
                    {printInventory.discrepanciesCount === 0
                      ? 'Conforme (0 écart)'
                      : printInventory.adjustmentsApplied
                        ? `Stock régularisé (${printInventory.validatedByName || 'Validé'})`
                        : 'Écarts en attente de validation stock'}
                  </p>
                </div>
              </div>

              {/* Synthèse chiffrée */}
              <div className="grid grid-cols-2 gap-3 rounded-lg border border-slate-300 bg-slate-50 p-3 sm:grid-cols-4">
                <div>
                  <p className="text-[10px] font-bold uppercase text-slate-500">
                    Articles contrôlés
                  </p>
                  <p className="font-mono text-sm font-bold text-slate-900 tabular-nums">
                    {printInventory.totalItemsChecked}
                  </p>
                </div>
                <div>
                  <p className="text-[10px] font-bold uppercase text-slate-500">
                    Lignes avec écart
                  </p>
                  <p
                    className={`font-mono text-sm font-bold tabular-nums ${
                      printInventory.discrepanciesCount > 0 ? 'text-red-600' : 'text-blue-800'
                    }`}
                  >
                    {printInventory.discrepanciesCount}
                  </p>
                </div>
                <div>
                  <p className="text-[10px] font-bold uppercase text-slate-500">Total théorique</p>
                  <p className="font-mono text-sm font-bold text-slate-900 tabular-nums">
                    {printInventory.items.reduce((s, it) => s + it.theoreticalQty, 0)}
                  </p>
                </div>
                <div>
                  <p className="text-[10px] font-bold uppercase text-slate-500">
                    Total compté physique
                  </p>
                  <p className="font-mono text-sm font-bold text-blue-800 tabular-nums">
                    {printInventory.items.reduce((s, it) => s + it.countedQty, 0)}
                  </p>
                </div>
              </div>

              {/* Tableau des comptages & écarts */}
              <div className="overflow-hidden rounded-lg border border-slate-300">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-100 text-slate-700">
                    <tr>
                      <th className="px-3 py-2">Réf.</th>
                      <th className="px-3 py-2">Article &amp; Caractéristiques</th>
                      <th className="px-3 py-2 text-right">Théorique</th>
                      <th className="px-3 py-2 text-right">Compté</th>
                      <th className="px-3 py-2 text-right">Écart</th>
                      <th className="px-3 py-2">Justification de l’écart</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {printInventory.items.map((item) => (
                      <tr key={item.productId}>
                        <td className="px-3 py-2 font-mono font-semibold text-blue-800">
                          {item.reference}
                        </td>
                        <td className="px-3 py-2">
                          <p className="font-semibold text-slate-900">{item.name}</p>
                          {(item.characteristics ||
                            productMap.get(item.productId)?.characteristics) && (
                            <p className="text-[11px] text-slate-600">
                              {item.characteristics ||
                                productMap.get(item.productId)?.characteristics}
                            </p>
                          )}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">
                          {item.theoreticalQty}
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-bold tabular-nums">
                          {item.countedQty}
                        </td>
                        <td
                          className={`px-3 py-2 text-right font-mono font-bold tabular-nums ${
                            item.variance === 0
                              ? 'text-slate-400'
                              : item.variance > 0
                                ? 'text-blue-700'
                                : 'text-red-600'
                          }`}
                        >
                          {item.variance > 0 ? `+${item.variance}` : item.variance}
                        </td>
                        <td className="px-3 py-2 text-slate-700">
                          {item.justification || (item.variance === 0 ? 'Conforme' : '—')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <strong>Observations générales :</strong>{' '}
                {printInventory.notes || 'Aucune observation particulière.'}
              </div>

              {printInventory.adjustmentsApplied && printInventory.validatedAt && (
                <div className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-blue-900">
                  <strong>Validation de régularisation stock :</strong> Validée par{' '}
                  {printInventory.validatedByName || 'Responsable'} le{' '}
                  {formatDateTimeFR(printInventory.validatedAt)}.
                </div>
              )}

              {/* Signatures */}
              <div className="grid grid-cols-2 gap-8 pt-6">
                <div className="rounded-lg border border-slate-300 p-4">
                  <p className="font-bold uppercase text-slate-700">
                    Responsable d’inventaire
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    {printInventory.performedByName}
                  </p>
                  <div className="mt-10 border-t border-dashed border-slate-300 pt-1 text-[10px] text-slate-400">
                    Date, cachet et signature
                  </div>
                </div>
                <div className="rounded-lg border border-slate-300 p-4">
                  <p className="font-bold uppercase text-slate-700">
                    Direction / Vendeur du site
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    {printInventory.validatedByName || 'Visa de contrôle'}
                  </p>
                  <div className="mt-10 border-t border-dashed border-slate-300 pt-1 text-[10px] text-slate-400">
                    Bon pour accord et validation
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation clôture inventaire */}
      <ConfirmModal
        open={confirmCreateInvOpen}
        title="Clôturer la fiche d’inventaire"
        description={`Enregistrer l’inventaire physique sur ${LOCATION_LABELS[invLocation]} (${draftLines.length} article(s), ${draftDiscrepancies} écart(s)) ? Les quantités en stock ne seront pas modifiées automatiquement sans validation explicite.`}
        confirmLabel="Enregistrer l’inventaire"
        loading={savingInv}
        onConfirm={() => void handleConfirmCreateInventory()}
        onCancel={() => setConfirmCreateInvOpen(false)}
      />
    </>
  );
};
