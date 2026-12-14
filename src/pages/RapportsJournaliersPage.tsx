import React, { useEffect, useMemo, useState } from 'react';
import {
  Archive,
  Clock,
  Edit2,
  Eye,
  FileSpreadsheet,
  Lock,
  Plus,
  Printer,
  Trash2,
  X,
} from 'lucide-react';
import { ConfirmModal } from '../components/ConfirmModal';
import { DataColumn, DataTable } from '../components/DataTable';
import { Logo } from '../components/Logo';
import { PageHeader } from '../components/PageHeader';
import {
  createDailyReport,
  softDeleteDailyReport,
  updateDailyReportWithin30Minutes,
} from '../services/firestoreService';
import {
  DailyReport,
  DailyReportItemLine,
  DailyReportSaleSummary,
  FinanceEntry,
  LOCATION_LABELS,
  LocationId,
  LocationInfo,
  PAYMENT_METHOD_LABELS,
  Product,
  Sale,
  UserLocationScope,
  UserProfile,
} from '../types';
import {
  formatCountdown,
  formatDateTimeFR,
  formatFCFA,
  getAbidjanDateKey,
} from '../utils/format';
import {
  buildDailyReportSnapshot,
  buildDailySellerLocationReports,
  canActorDeleteDailyReport,
  canActorEditDailyReport,
  canActorEstablishDailyReport,
  DailySellerLocationReport,
  isDailyReportEditableWithin30Minutes,
} from '../utils/salesEngine';

interface RapportsJournaliersPageProps {
  profile: UserProfile;
  sales: Sale[];
  dailyReports: DailyReport[];
  finances: FinanceEntry[];
  products: Product[];
  locations: LocationInfo[];
  loading: boolean;
}

interface PrintableA4Data {
  reportNumber?: string;
  createdAtLabel?: string;
  dateKey: string;
  dateLabel: string;
  locationId: LocationId;
  locationName: string;
  locationAddress?: string;
  locationPhone?: string;
  sellerName: string;
  sellerMatricule: string;
  salesCount: number;
  totalQuantity: number;
  totalAmount: number;
  salesDetails: DailyReportSaleSummary[];
  items: DailyReportItemLine[];
  notes?: string;
  status?: 'valide' | 'supprime';
  deletionReason?: string | null;
  expensesForDay: number;
}

export const RapportsJournaliersPage: React.FC<RapportsJournaliersPageProps> = ({
  profile,
  sales,
  dailyReports,
  finances,
  products,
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

  const canDeleteReports = canActorDeleteDailyReport(profile);
  const canEstablishReports = canActorEstablishDailyReport(profile, fixedLocation) || isGlobal;

  const [activeTab, setActiveTab] = useState<'established' | 'auto'>('established');
  const [siteFilter, setSiteFilter] = useState<UserLocationScope>(
    isGlobal ? 'all' : fixedLocation
  );
  const [sellerFilter, setSellerFilter] = useState<string>('all');
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'valide' | 'supprime'>('all');
  const [search, setSearch] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  // Horloge 1s pour le verrouillage strict des 30 minutes
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  // Formulaire Établir / Modifier un rapport journalier
  const [formOpen, setFormOpen] = useState(false);
  const [editingReport, setEditingReport] = useState<DailyReport | null>(null);
  const [draftDateKey, setDraftDateKey] = useState(() => getAbidjanDateKey(new Date()));
  const [draftLocation, setDraftLocation] = useState<LocationId>(fixedLocation);
  const [draftNotes, setDraftNotes] = useState('');
  const [confirmSaveOpen, setConfirmSaveOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  // Modal Suppression logique (Manager & Super Admin uniquement)
  const [deleteTarget, setDeleteTarget] = useState<DailyReport | null>(null);
  const [deleteReason, setDeleteReason] = useState('');
  const [deleting, setDeleting] = useState(false);

  // Aperçu / Impression A4
  const [printData, setPrintData] = useState<PrintableA4Data | null>(null);

  const locationMap = useMemo(() => {
    const map = new Map<LocationId, LocationInfo>();
    for (const l of locations) map.set(l.id, l);
    return map;
  }, [locations]);

  const expensesByDateAndLocation = useMemo(() => {
    const map = new Map<string, number>();
    for (const f of finances) {
      if (f.type !== 'depense') continue;
      const dateKey = getAbidjanDateKey(f.createdAt);
      if (!dateKey) continue;
      const key = `${dateKey}_${f.locationId}`;
      map.set(key, (map.get(key) ?? 0) + f.amount);
    }
    return map;
  }, [finances]);

  // Aperçu temps réel utilisé lors de l'établissement ou modification (< 30 min) d'un rapport
  const draftSnapshot = useMemo(() => {
    const loc = editingReport ? editingReport.locationId : isGlobal ? draftLocation : fixedLocation;
    const dateKey = editingReport ? editingReport.reportDateKey : draftDateKey;
    const sellerScope =
      profile.role === 'vendeur_depot'
        ? editingReport
          ? editingReport.sellerId
          : profile.uid
        : null;
    return buildDailyReportSnapshot({
      sales,
      products,
      dateKey,
      locationId: loc,
      sellerIdFilter: sellerScope,
    });
  }, [sales, products, editingReport, isGlobal, draftLocation, fixedLocation, draftDateKey, profile]);

  const autoReports = useMemo(
    () => buildDailySellerLocationReports(sales, products),
    [sales, products]
  );

  const distinctSellers = useMemo(() => {
    const map = new Map<string, string>();
    for (const r of dailyReports) {
      if (!map.has(r.sellerId)) {
        map.set(r.sellerId, `${r.sellerName} (${r.sellerMatricule})`);
      }
    }
    for (const r of autoReports) {
      if (!map.has(r.sellerId)) {
        map.set(r.sellerId, `${r.sellerName} (${r.sellerMatricule})`);
      }
    }
    return Array.from(map.entries())
      .map(([id, label]) => ({ id, label }))
      .sort((a, b) => a.label.localeCompare(b.label, 'fr'));
  }, [dailyReports, autoReports]);

  const filteredEstablishedReports = useMemo(() => {
    const q = search.trim().toLowerCase();
    return dailyReports.filter((r) => {
      if (isGlobal && siteFilter !== 'all' && r.locationId !== siteFilter) return false;
      if (!isGlobal && r.locationId !== fixedLocation) return false;
      if (sellerFilter !== 'all' && r.sellerId !== sellerFilter) return false;
      if (statusFilter !== 'all' && r.status !== statusFilter) return false;
      if (selectedDate && r.reportDateKey !== selectedDate) return false;

      if (q) {
        const matchMeta =
          r.reportNumber.toLowerCase().includes(q) ||
          r.reportDateLabel.toLowerCase().includes(q) ||
          r.sellerName.toLowerCase().includes(q) ||
          r.sellerMatricule.toLowerCase().includes(q) ||
          r.locationName.toLowerCase().includes(q);
        const matchItems = r.items.some(
          (it) =>
            it.name.toLowerCase().includes(q) ||
            it.reference.toLowerCase().includes(q) ||
            it.characteristics.toLowerCase().includes(q)
        );
        if (!matchMeta && !matchItems) return false;
      }
      return true;
    });
  }, [
    dailyReports,
    isGlobal,
    siteFilter,
    fixedLocation,
    sellerFilter,
    statusFilter,
    selectedDate,
    search,
  ]);

  const filteredAutoReports = useMemo(() => {
    const q = search.trim().toLowerCase();
    return autoReports.filter((r) => {
      if (isGlobal && siteFilter !== 'all' && r.locationId !== siteFilter) return false;
      if (!isGlobal && r.locationId !== fixedLocation) return false;
      if (sellerFilter !== 'all' && r.sellerId !== sellerFilter) return false;
      if (selectedDate && r.dateKey !== selectedDate) return false;

      if (q) {
        const matchMeta =
          r.dateLabel.toLowerCase().includes(q) ||
          r.sellerName.toLowerCase().includes(q) ||
          r.sellerMatricule.toLowerCase().includes(q) ||
          LOCATION_LABELS[r.locationId].toLowerCase().includes(q);
        const matchItems = r.items.some(
          (it) =>
            it.name.toLowerCase().includes(q) ||
            it.reference.toLowerCase().includes(q) ||
            it.characteristics.toLowerCase().includes(q)
        );
        if (!matchMeta && !matchItems) return false;
      }
      return true;
    });
  }, [autoReports, isGlobal, siteFilter, fixedLocation, sellerFilter, selectedDate, search]);

  const kpis = useMemo(() => {
    const activeEstablished = filteredEstablishedReports.filter((r) => r.status !== 'supprime');
    let establishedRevenue = 0;
    let establishedUnits = 0;
    let establishedSales = 0;
    for (const r of activeEstablished) {
      establishedRevenue += r.totalAmount;
      establishedUnits += r.totalQuantity;
      establishedSales += r.salesCount;
    }

    let liveRevenue = 0;
    let liveUnits = 0;
    let liveSales = 0;
    for (const r of filteredAutoReports) {
      liveRevenue += r.revenue;
      liveUnits += r.totalUnitsSold;
      liveSales += r.salesCount;
    }

    return {
      establishedCount: activeEstablished.length,
      archivedCount: filteredEstablishedReports.filter((r) => r.status === 'supprime').length,
      liveCount: filteredAutoReports.length,
      displaySalesCount: activeTab === 'established' ? establishedSales : liveSales,
      displayUnits: activeTab === 'established' ? establishedUnits : liveUnits,
      displayRevenue: activeTab === 'established' ? establishedRevenue : liveRevenue,
    };
  }, [filteredEstablishedReports, filteredAutoReports, activeTab]);

  const openEstablishModal = () => {
    setEditingReport(null);
    setDraftDateKey(getAbidjanDateKey(new Date()));
    setDraftLocation(fixedLocation);
    setDraftNotes('');
    setFormOpen(true);
  };

  const openEditModal = (report: DailyReport) => {
    setEditingReport(report);
    setDraftDateKey(report.reportDateKey);
    setDraftLocation(report.locationId);
    setDraftNotes(report.notes || '');
    setFormOpen(true);
  };

  const handleConfirmSaveReport = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      if (editingReport) {
        await updateDailyReportWithin30Minutes(profile, editingReport, {
          salesIds: draftSnapshot.salesIds,
          salesDetails: draftSnapshot.salesDetails,
          items: draftSnapshot.items,
          salesCount: draftSnapshot.salesCount,
          totalQuantity: draftSnapshot.totalQuantity,
          totalAmount: draftSnapshot.totalAmount,
          notes: draftNotes,
        });
        setFeedback({
          type: 'success',
          text: `Rapport ${editingReport.reportNumber} mis à jour avec les ventes actuelles de la journée.`,
        });
      } else {
        const locInfo = locationMap.get(draftSnapshot.locationId);
        const created = await createDailyReport(profile, {
          reportDateKey: draftSnapshot.reportDateKey,
          reportDateLabel: draftSnapshot.reportDateLabel,
          locationId: draftSnapshot.locationId,
          locationName: locInfo?.name || LOCATION_LABELS[draftSnapshot.locationId],
          salesIds: draftSnapshot.salesIds,
          salesDetails: draftSnapshot.salesDetails,
          items: draftSnapshot.items,
          salesCount: draftSnapshot.salesCount,
          totalQuantity: draftSnapshot.totalQuantity,
          totalAmount: draftSnapshot.totalAmount,
          notes: draftNotes,
        });
        setFeedback({
          type: 'success',
          text: `Rapport journalier ${created.reportNumber} établi (${formatFCFA(created.totalAmount)}). Modifiable pendant 30 minutes.`,
        });
      }
      setConfirmSaveOpen(false);
      setFormOpen(false);
      setEditingReport(null);
      setActiveTab('established');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erreur lors de la sauvegarde.';
      setFeedback({
        type: 'error',
        text: msg.includes('PERMISSION_DENIED')
          ? 'Délai de modification de 30 minutes expiré ou permissions insuffisantes côté serveur.'
          : msg,
      });
      setConfirmSaveOpen(false);
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmSoftDelete = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deleteTarget) return;
    setDeleting(true);
    setFeedback(null);
    try {
      await softDeleteDailyReport(profile, deleteTarget, deleteReason);
      setFeedback({
        type: 'success',
        text: `Rapport ${deleteTarget.reportNumber} supprimé logiquement (conservé dans l’historique avec motif).`,
      });
      setDeleteTarget(null);
      setDeleteReason('');
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erreur lors de la suppression logique.',
      });
    } finally {
      setDeleting(false);
    }
  };

  const openPrintForEstablished = (r: DailyReport) => {
    const loc = locationMap.get(r.locationId);
    setPrintData({
      reportNumber: r.reportNumber,
      createdAtLabel: formatDateTimeFR(r.createdAt),
      dateKey: r.reportDateKey,
      dateLabel: r.reportDateLabel,
      locationId: r.locationId,
      locationName: r.locationName || loc?.name || LOCATION_LABELS[r.locationId],
      locationAddress: loc?.address,
      locationPhone: loc?.phone,
      sellerName: r.sellerName,
      sellerMatricule: r.sellerMatricule,
      salesCount: r.salesCount,
      totalQuantity: r.totalQuantity,
      totalAmount: r.totalAmount,
      salesDetails: r.salesDetails,
      items: r.items,
      notes: r.notes,
      status: r.status,
      deletionReason: r.deletionReason,
      expensesForDay: expensesByDateAndLocation.get(`${r.reportDateKey}_${r.locationId}`) ?? 0,
    });
  };

  const openPrintForAuto = (r: DailySellerLocationReport) => {
    const loc = locationMap.get(r.locationId);
    const matchingSales = sales
      .filter(
        (s) =>
          s.status !== 'annulee' &&
          s.locationId === r.locationId &&
          s.sellerId === r.sellerId &&
          getAbidjanDateKey(s.createdAt) === r.dateKey
      )
      .sort((a, b) => a.saleNumber.localeCompare(b.saleNumber, 'fr'));

    setPrintData({
      dateKey: r.dateKey,
      dateLabel: r.dateLabel,
      locationId: r.locationId,
      locationName: loc?.name || LOCATION_LABELS[r.locationId],
      locationAddress: loc?.address,
      locationPhone: loc?.phone,
      sellerName: r.sellerName,
      sellerMatricule: r.sellerMatricule,
      salesCount: r.salesCount,
      totalQuantity: r.totalUnitsSold,
      totalAmount: r.revenue,
      salesDetails: matchingSales.map((s) => ({
        saleId: s.id,
        saleNumber: s.saleNumber,
        createdAtLabel: formatDateTimeFR(s.createdAt),
        sellerName: s.sellerName,
        customerName: s.customerName || 'Client comptoir',
        paymentMethod: s.paymentMethod,
        totalAmount: s.totalAmount,
        itemsCount: s.items.reduce((acc, it) => acc + it.quantity, 0),
      })),
      items: r.items.map((it) => ({
        productId: it.productId,
        reference: it.reference,
        name: it.name,
        characteristics: it.characteristics,
        quantitySold: it.quantitySold,
        unitPrice: it.unitPrice,
        subtotal: it.lineTotal,
      })),
      status: 'valide',
      expensesForDay: expensesByDateAndLocation.get(`${r.dateKey}_${r.locationId}`) ?? 0,
    });
  };

  const establishedColumns: DataColumn<DailyReport>[] = [
    {
      key: 'ref',
      header: 'Référence & Date',
      render: (r) => (
        <div>
          <div className="flex items-center gap-1.5">
            <span className="font-mono text-xs font-bold text-blue-800">{r.reportNumber}</span>
            {r.status === 'supprime' ? (
              <span className="rounded bg-red-50 px-1.5 py-0.5 text-[10px] font-semibold text-red-700">
                Supprimé (archivé)
              </span>
            ) : (
              <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-blue-800">
                Validé
              </span>
            )}
          </div>
          <p className="font-mono text-xs text-slate-600">
            Journée : {r.reportDateLabel} · Créé {formatDateTimeFR(r.createdAt)}
          </p>
        </div>
      ),
    },
    {
      key: 'seller',
      header: 'Vendeur & Emplacement',
      render: (r) => (
        <div>
          <p className="text-xs font-semibold text-slate-900">{r.locationName}</p>
          <p className="text-xs text-slate-500">
            {r.sellerName} · <span className="font-mono">{r.sellerMatricule}</span>
          </p>
        </div>
      ),
    },
    {
      key: 'stats',
      header: 'Ventes & Quantités',
      align: 'right',
      render: (r) => (
        <div className="font-mono text-xs tabular-nums">
          <p className="font-semibold text-slate-900">{r.salesCount} vente(s)</p>
          <p className="text-slate-500">{r.totalQuantity} unité(s)</p>
        </div>
      ),
    },
    {
      key: 'total',
      header: 'Total général',
      align: 'right',
      render: (r) => (
        <span
          className={`font-mono text-sm font-bold tabular-nums ${
            r.status === 'supprime' ? 'text-slate-400 line-through' : 'text-blue-800'
          }`}
        >
          {formatFCFA(r.totalAmount)}
        </span>
      ),
    },
    {
      key: 'lock',
      header: 'Règle des 30 min',
      render: (r) => {
        if (r.status === 'supprime') {
          return (
            <div>
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-red-700">
                <Archive className="h-3.5 w-3.5" />
                Archivé ({r.deletedByName || 'Responsable'})
              </span>
              {r.deletionReason && (
                <p className="max-w-[180px] truncate text-[11px] text-slate-500" title={r.deletionReason}>
                  {r.deletionReason}
                </p>
              )}
            </div>
          );
        }
        const { editable, remainingSeconds } = isDailyReportEditableWithin30Minutes(r, nowMs);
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
      render: (r) => {
        const canEdit = canActorEditDailyReport(profile, r, nowMs);
        return (
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={() => openPrintForEstablished(r)}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <Printer className="h-3.5 w-3.5" />
              Format A4
            </button>
            {canEdit && (
              <button
                type="button"
                onClick={() => openEditModal(r)}
                className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-800 hover:bg-blue-100 whitespace-nowrap"
              >
                <Edit2 className="h-3.5 w-3.5" />
                Modifier
              </button>
            )}
            {canDeleteReports && r.status !== 'supprime' && (
              <button
                type="button"
                onClick={() => {
                  setDeleteTarget(r);
                  setDeleteReason('');
                }}
                className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-red-50 px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-100 whitespace-nowrap"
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

  const autoColumns: DataColumn<DailySellerLocationReport>[] = [
    {
      key: 'date',
      header: 'Date (JJ/MM/AAAA)',
      render: (r) => (
        <span className="font-mono text-xs font-bold text-slate-900">{r.dateLabel}</span>
      ),
    },
    {
      key: 'seller',
      header: 'Vendeur',
      render: (r) => (
        <div>
          <p className="text-xs font-semibold text-slate-900">{r.sellerName}</p>
          <p className="font-mono text-[11px] text-slate-500">{r.sellerMatricule}</p>
        </div>
      ),
    },
    {
      key: 'site',
      header: 'Emplacement',
      render: (r) => (
        <span className="text-xs font-medium text-slate-800">{LOCATION_LABELS[r.locationId]}</span>
      ),
    },
    {
      key: 'articles',
      header: 'Articles vendus',
      render: (r) => (
        <div className="max-w-xs space-y-0.5">
          {r.items.slice(0, 2).map((it) => (
            <p key={`${it.productId}_${it.unitPrice}`} className="truncate text-xs text-slate-700">
              <span className="font-mono text-blue-800">{it.reference}</span> · {it.name} (×
              {it.quantitySold})
            </p>
          ))}
          {r.items.length > 2 && (
            <p className="text-[11px] font-medium text-slate-500">
              + {r.items.length - 2} autre(s) référence(s)
            </p>
          )}
        </div>
      ),
    },
    {
      key: 'qty',
      header: 'Qtés vendues',
      align: 'right',
      render: (r) => (
        <span className="font-mono text-xs font-semibold text-slate-800 tabular-nums">
          {r.totalUnitsSold} u.
        </span>
      ),
    },
    {
      key: 'count',
      header: 'Nb ventes',
      align: 'right',
      render: (r) => (
        <span className="font-mono text-xs font-semibold text-slate-900 tabular-nums">
          {r.salesCount}
        </span>
      ),
    },
    {
      key: 'rev',
      header: 'Chiffre d’affaires',
      align: 'right',
      render: (r) => (
        <span className="font-mono text-sm font-bold text-blue-800 tabular-nums">
          {formatFCFA(r.revenue)}
        </span>
      ),
    },
    {
      key: 'actions',
      header: 'Détail / A4',
      align: 'right',
      render: (r) => (
        <button
          type="button"
          onClick={() => openPrintForAuto(r)}
          className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-800 hover:bg-blue-100 whitespace-nowrap"
        >
          <Eye className="h-3.5 w-3.5" />
          Aperçu A4
        </button>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <div className={printData ? 'no-print space-y-6' : 'space-y-6'}>
        <PageHeader
          title="Rapports journaliers"
          description="Établissement des rapports journaliers officiels (modifiables 30 min côté serveur, suppression logique uniquement) et impression A4."
          actions={
            canEstablishReports && (
              <button
                type="button"
                onClick={openEstablishModal}
                className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-800 whitespace-nowrap shrink-0"
              >
                <Plus className="h-4 w-4" />
                Établir un rapport journalier
              </button>
            )
          }
        />

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-semibold text-slate-500">
              {activeTab === 'established' ? 'Rapports établis actifs' : 'Synthèses journalières'}
            </p>
            <p className="mt-1.5 font-mono text-xl font-bold text-slate-900 tabular-nums">
              {activeTab === 'established' ? kpis.establishedCount : kpis.liveCount}
            </p>
            {activeTab === 'established' && kpis.archivedCount > 0 && (
              <p className="mt-0.5 text-[11px] text-slate-500">
                + {kpis.archivedCount} archivé(s) logiquement
              </p>
            )}
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-semibold text-slate-500">Ventes incluses</p>
            <p className="mt-1.5 font-mono text-xl font-bold text-slate-900 tabular-nums">
              {kpis.displaySalesCount}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-semibold text-slate-500">Quantités vendues</p>
            <p className="mt-1.5 font-mono text-xl font-bold text-slate-900 tabular-nums">
              {kpis.displayUnits.toLocaleString('fr-FR')} u.
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-semibold text-slate-500">Total général</p>
            <p className="mt-1.5 font-mono text-xl font-bold text-blue-800 tabular-nums">
              {formatFCFA(kpis.displayRevenue)}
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

        <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-3">
          <button
            type="button"
            onClick={() => setActiveTab('established')}
            className={`rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors ${
              activeTab === 'established'
                ? 'bg-blue-700 text-white'
                : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            Rapports journaliers établis ({dailyReports.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('auto')}
            className={`rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors ${
              activeTab === 'auto'
                ? 'bg-blue-700 text-white'
                : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            Consolidation temps réel par vendeur ({autoReports.length})
          </button>
        </div>

        {activeTab === 'established' ? (
          <DataTable
            data={filteredEstablishedReports}
            columns={establishedColumns}
            keyExtractor={(r) => r.id}
            loading={loading}
            searchValue={search}
            onSearchChange={setSearch}
            searchPlaceholder="Rechercher N° rapport, date, vendeur, matricule ou article..."
            emptyTitle="Aucun rapport journalier établi"
            emptyDescription="Cliquez sur « Établir un rapport journalier » pour enregistrer le bilan officiel de la journée avec date serveur."
            emptyAction={
              canEstablishReports ? (
                <button
                  type="button"
                  onClick={openEstablishModal}
                  className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800"
                >
                  <Plus className="h-4 w-4" />
                  Établir un rapport journalier
                </button>
              ) : undefined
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
                    <option value="depot_principal">Dépôt principal</option>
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
                  onChange={(e) => setStatusFilter(e.target.value as 'all' | 'valide' | 'supprime')}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700"
                >
                  <option value="all">Tous statuts (avec archivés)</option>
                  <option value="valide">Validés uniquement</option>
                  <option value="supprime">Supprimés logiquement</option>
                </select>
                <input
                  type="date"
                  aria-label="Filtrer par date"
                  value={selectedDate}
                  onChange={(e) => setSelectedDate(e.target.value)}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700"
                />
                {selectedDate && (
                  <button
                    type="button"
                    onClick={() => setSelectedDate('')}
                    className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
                  >
                    Toutes dates
                  </button>
                )}
              </div>
            }
          />
        ) : (
          <DataTable
            data={filteredAutoReports}
            columns={autoColumns}
            keyExtractor={(r) => r.id}
            loading={loading}
            searchValue={search}
            onSearchChange={setSearch}
            searchPlaceholder="Rechercher date, vendeur, matricule ou article..."
            emptyTitle="Aucune vente consolidée disponible"
            emptyDescription="Les synthèses temps réel apparaissent automatiquement dès qu’une vente est validée."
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
                    <option value="depot_principal">Dépôt principal</option>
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
                <input
                  type="date"
                  aria-label="Filtrer par date"
                  value={selectedDate}
                  onChange={(e) => setSelectedDate(e.target.value)}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700"
                />
                {selectedDate && (
                  <button
                    type="button"
                    onClick={() => setSelectedDate('')}
                    className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
                  >
                    Toutes dates
                  </button>
                )}
              </div>
            }
          />
        )}
      </div>

      {/* Modal Établir / Modifier un Rapport Journalier */}
      {formOpen && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  {editingReport
                    ? `Modifier le rapport ${editingReport.reportNumber} (< 30 min)`
                    : 'Établir le rapport journalier'}
                </h3>
                <p className="text-xs text-slate-500">
                  Date serveur enregistrée à la création · Modifiable 30 minutes puis verrouillé côté serveur.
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
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    Date du rapport *
                  </label>
                  <input
                    type="date"
                    disabled={Boolean(editingReport)}
                    value={draftDateKey}
                    onChange={(e) => setDraftDateKey(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm disabled:bg-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    Emplacement *
                  </label>
                  {isGlobal && !editingReport ? (
                    <select
                      value={draftLocation}
                      onChange={(e) => setDraftLocation(e.target.value as LocationId)}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                    >
                      <option value="depot_principal">Dépôt principal</option>
                      <option value="boutique_1">Boutique 1</option>
                      <option value="boutique_2">Boutique 2</option>
                    </select>
                  ) : (
                    <input
                      type="text"
                      readOnly
                      value={LOCATION_LABELS[draftSnapshot.locationId]}
                      className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-100 px-3 py-2 text-sm text-slate-700"
                    />
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 rounded-lg border border-blue-200 bg-blue-50/70 p-4 sm:grid-cols-3">
                <div>
                  <span className="text-xs text-slate-600">Ventes de la journée</span>
                  <p className="font-mono text-lg font-bold text-slate-900">
                    {draftSnapshot.salesCount}
                  </p>
                </div>
                <div>
                  <span className="text-xs text-slate-600">Quantités vendues</span>
                  <p className="font-mono text-lg font-bold text-slate-900">
                    {draftSnapshot.totalQuantity} unité(s)
                  </p>
                </div>
                <div>
                  <span className="text-xs text-slate-600">Total général</span>
                  <p className="font-mono text-lg font-bold text-blue-800">
                    {formatFCFA(draftSnapshot.totalAmount)}
                  </p>
                </div>
              </div>

              {draftSnapshot.items.length === 0 ? (
                <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-6 text-center text-xs text-slate-600">
                  Aucune vente validée enregistrée pour le {draftSnapshot.reportDateLabel} sur{' '}
                  {draftSnapshot.locationName}. Vous pouvez tout de même établir un rapport de clôture à 0 FCFA si nécessaire.
                </div>
              ) : (
                <div className="overflow-hidden rounded-lg border border-slate-200">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-slate-600">
                      <tr>
                        <th className="px-3 py-2">Réf &amp; Article</th>
                        <th className="px-3 py-2">Caractéristiques</th>
                        <th className="px-3 py-2 text-right">Qté</th>
                        <th className="px-3 py-2 text-right">PU</th>
                        <th className="px-3 py-2 text-right">Total</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {draftSnapshot.items.map((it) => (
                        <tr key={`${it.productId}_${it.unitPrice}`}>
                          <td className="px-3 py-2">
                            <span className="font-mono font-semibold text-blue-800">
                              {it.reference}
                            </span>{' '}
                            · {it.name}
                          </td>
                          <td className="px-3 py-2 text-slate-500">
                            {it.characteristics || '—'}
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums">
                            {it.quantitySold}
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums">
                            {formatFCFA(it.unitPrice)}
                          </td>
                          <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums">
                            {formatFCFA(it.subtotal)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Observations / Remarques de caisse (optionnel)
                </label>
                <textarea
                  rows={2}
                  maxLength={500}
                  value={draftNotes}
                  onChange={(e) => setDraftNotes(e.target.value)}
                  placeholder="Ex. : Caisse vérifiée en fin de journée, aucun écart..."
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
                  onClick={() => setConfirmSaveOpen(true)}
                  className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800"
                >
                  {editingReport ? 'Mettre à jour le rapport' : 'Valider le rapport journalier'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal Suppression Logique (Manager / Super Admin uniquement) */}
      {deleteTarget && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Supprimer logiquement {deleteTarget.reportNumber}
                </h3>
                <p className="text-xs text-slate-500">
                  {deleteTarget.locationName} · {deleteTarget.reportDateLabel} ·{' '}
                  {formatFCFA(deleteTarget.totalAmount)}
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
            <form onSubmit={(e) => void handleConfirmSoftDelete(e)} className="mt-4 space-y-4">
              <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800">
                Suppression logique uniquement : le rapport restera conservé dans l’historique avec le statut <strong>Supprimé (archivé)</strong>, son auteur et votre motif.
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Motif obligatoire de suppression (min. 5 caractères) *
                </label>
                <textarea
                  required
                  minLength={5}
                  maxLength={300}
                  rows={3}
                  value={deleteReason}
                  onChange={(e) => setDeleteReason(e.target.value)}
                  placeholder="Ex. : Rapport établi en doublon après régularisation..."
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
                  {deleting ? 'Archivage...' : 'Confirmer la suppression logique'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmModal
        open={confirmSaveOpen}
        title={
          editingReport
            ? `Confirmer la modification de ${editingReport.reportNumber}`
            : 'Confirmer l’établissement du rapport journalier'
        }
        description={
          editingReport
            ? `Le rapport sera actualisé (${draftSnapshot.salesCount} vente(s), total ${formatFCFA(draftSnapshot.totalAmount)}).`
            : `Rapport du ${draftSnapshot.reportDateLabel} pour ${draftSnapshot.locationName} : ${draftSnapshot.salesCount} vente(s), ${draftSnapshot.totalQuantity} unité(s), total général ${formatFCFA(draftSnapshot.totalAmount)}. Modifiable pendant 30 minutes.`
        }
        confirmLabel={editingReport ? 'Mettre à jour' : 'Enregistrer le rapport'}
        loading={saving}
        onConfirm={() => void handleConfirmSaveReport()}
        onCancel={() => setConfirmSaveOpen(false)}
      />

      {/* Modal Rapport Imprimable Format A4 */}
      {printData && (
        <div className="print-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="print-a4-sheet max-h-[92vh] w-full max-w-4xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-8 shadow-xl">
            <div className="no-print mb-5 flex items-center justify-between border-b border-slate-200 pb-3">
              <div className="flex items-center gap-2">
                <FileSpreadsheet className="h-4 w-4 text-blue-700" />
                <h3 className="text-sm font-bold text-slate-900">
                  Aperçu A4 avant impression — Rapport journalier
                </h3>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800"
                >
                  <Printer className="h-3.5 w-3.5" />
                  Imprimer (A4)
                </button>
                <button
                  type="button"
                  onClick={() => setPrintData(null)}
                  className="rounded-lg border border-slate-300 p-1.5 text-slate-500 hover:bg-slate-100"
                  aria-label="Fermer l’aperçu"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Feuille A4 structurée */}
            <div className="space-y-6 text-xs text-slate-900">
              {/* En-tête : Logo + Nom de la boutique + Date & Référence */}
              <div className="flex flex-col justify-between gap-4 border-b-2 border-[#0F2747] pb-4 sm:flex-row sm:items-start">
                <div className="space-y-1.5">
                  <Logo variant="dark" />
                  <p className="text-sm font-bold text-slate-900">{printData.locationName}</p>
                  {printData.locationAddress && (
                    <p className="text-[11px] text-slate-600">{printData.locationAddress}</p>
                  )}
                  {printData.locationPhone && (
                    <p className="font-mono text-[11px] text-slate-600">
                      Tél : {printData.locationPhone}
                    </p>
                  )}
                </div>

                <div className="text-left sm:text-right">
                  <p className="text-base font-extrabold tracking-tight text-[#0F2747] uppercase">
                    Rapport Journalier des Ventes
                  </p>
                  {printData.reportNumber && (
                    <p className="mt-1 font-mono text-sm font-bold text-blue-800">
                      N° {printData.reportNumber}
                    </p>
                  )}
                  <p className="mt-1 font-mono text-xs font-semibold text-slate-800">
                    Date de journée : {printData.dateLabel}
                  </p>
                  {printData.createdAtLabel && (
                    <p className="font-mono text-[11px] text-slate-500">
                      Établi le : {printData.createdAtLabel} (Abidjan)
                    </p>
                  )}
                  {printData.status === 'supprime' && (
                    <p className="mt-1 inline-block rounded border border-red-300 bg-red-50 px-2 py-0.5 text-[11px] font-bold text-red-700 uppercase">
                      RAPPORT SUPPRIMÉ LOGIQUEMENT
                    </p>
                  )}
                </div>
              </div>

              {/* Informations Vendeur & Résumé */}
              <div className="grid grid-cols-2 gap-3 rounded-lg border border-slate-300 bg-slate-50 p-3.5 sm:grid-cols-4">
                <div>
                  <span className="text-[11px] text-slate-500">Vendeur</span>
                  <p className="font-bold text-slate-900">{printData.sellerName}</p>
                  <p className="font-mono text-[11px] text-slate-600">
                    {printData.sellerMatricule}
                  </p>
                </div>
                <div>
                  <span className="text-[11px] text-slate-500">Boutique / Emplacement</span>
                  <p className="font-bold text-slate-900">{printData.locationName}</p>
                </div>
                <div>
                  <span className="text-[11px] text-slate-500">Nombre de ventes</span>
                  <p className="font-mono text-sm font-bold text-slate-900">
                    {printData.salesCount} vente(s)
                  </p>
                  <p className="font-mono text-[11px] text-slate-600">
                    {printData.totalQuantity} unité(s)
                  </p>
                </div>
                <div>
                  <span className="text-[11px] text-slate-500">Total général</span>
                  <p className="font-mono text-base font-extrabold text-blue-800">
                    {formatFCFA(printData.totalAmount)}
                  </p>
                </div>
              </div>

              {printData.status === 'supprime' && printData.deletionReason && (
                <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800">
                  <strong>Motif d’archivage :</strong> {printData.deletionReason}
                </div>
              )}

              {/* Détails des ventes de la journée */}
              <div>
                <h4 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-700">
                  1. Détails des ventes de la journée
                </h4>
                <div className="overflow-hidden rounded-lg border border-slate-300">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-100 text-slate-700">
                      <tr>
                        <th className="px-3 py-2">Référence vente</th>
                        <th className="px-3 py-2">Date &amp; Heure</th>
                        <th className="px-3 py-2">Client</th>
                        <th className="px-3 py-2">Paiement</th>
                        <th className="px-3 py-2 text-right">Qté</th>
                        <th className="px-3 py-2 text-right">Montant</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {printData.salesDetails.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="px-3 py-4 text-center text-slate-500">
                            Aucune vente enregistrée sur cette journée.
                          </td>
                        </tr>
                      ) : (
                        printData.salesDetails.map((sd) => (
                          <tr key={sd.saleId}>
                            <td className="px-3 py-1.5 font-mono font-semibold text-blue-800">
                              {sd.saleNumber}
                            </td>
                            <td className="px-3 py-1.5 font-mono text-[11px] text-slate-600">
                              {sd.createdAtLabel}
                            </td>
                            <td className="px-3 py-1.5">{sd.customerName}</td>
                            <td className="px-3 py-1.5">
                              {PAYMENT_METHOD_LABELS[sd.paymentMethod]}
                            </td>
                            <td className="px-3 py-1.5 text-right font-mono tabular-nums">
                              {sd.itemsCount}
                            </td>
                            <td className="px-3 py-1.5 text-right font-mono font-semibold tabular-nums">
                              {formatFCFA(sd.totalAmount)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Détails par article, quantités et prix unitaires */}
              <div>
                <h4 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-700">
                  2. Récapitulatif par article (Quantités &amp; Prix unitaires)
                </h4>
                <div className="overflow-hidden rounded-lg border border-slate-300">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-100 text-slate-700">
                      <tr>
                        <th className="px-3 py-2">Réf.</th>
                        <th className="px-3 py-2">Désignation &amp; Caractéristiques</th>
                        <th className="px-3 py-2 text-right">Quantité</th>
                        <th className="px-3 py-2 text-right">Prix unitaire</th>
                        <th className="px-3 py-2 text-right">Total article</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {printData.items.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="px-3 py-4 text-center text-slate-500">
                            Aucun article vendu.
                          </td>
                        </tr>
                      ) : (
                        printData.items.map((it) => (
                          <tr key={`${it.productId}_${it.unitPrice}`}>
                            <td className="px-3 py-1.5 font-mono font-semibold text-blue-800">
                              {it.reference}
                            </td>
                            <td className="px-3 py-1.5">
                              <p className="font-semibold text-slate-900">{it.name}</p>
                              {it.characteristics && (
                                <p className="text-[11px] text-slate-600">{it.characteristics}</p>
                              )}
                            </td>
                            <td className="px-3 py-1.5 text-right font-mono font-semibold tabular-nums">
                              {it.quantitySold}
                            </td>
                            <td className="px-3 py-1.5 text-right font-mono tabular-nums">
                              {formatFCFA(it.unitPrice)}
                            </td>
                            <td className="px-3 py-1.5 text-right font-mono font-bold tabular-nums">
                              {formatFCFA(it.subtotal)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                    <tfoot className="border-t-2 border-slate-300 bg-slate-50 font-bold">
                      <tr>
                        <td colSpan={2} className="px-3 py-2.5 text-right uppercase">
                          Total Général
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                          {printData.totalQuantity}
                        </td>
                        <td className="px-3 py-2.5 text-right text-slate-500">—</td>
                        <td className="px-3 py-2.5 text-right font-mono text-sm text-blue-800 tabular-nums">
                          {formatFCFA(printData.totalAmount)}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </div>

              {printData.notes && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
                  <strong>Observations :</strong> {printData.notes}
                </div>
              )}

              {/* Dépenses informatives + Cadre Signatures A4 */}
              <div className="flex items-center justify-between border-t border-slate-200 pt-2 text-[11px] text-slate-600">
                <span>
                  Dépenses enregistrées sur le site ({printData.dateLabel}) :{' '}
                  <strong className="font-mono text-red-600">
                    {formatFCFA(printData.expensesForDay)}
                  </strong>
                </span>
                <span>Document généré par GESTOCK PRO</span>
              </div>

              <div className="grid grid-cols-2 gap-8 pt-6">
                <div className="rounded-lg border border-slate-300 p-4">
                  <p className="font-bold uppercase text-slate-700">Signature du Vendeur</p>
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    {printData.sellerName} ({printData.sellerMatricule})
                  </p>
                  <div className="mt-10 border-t border-dashed border-slate-300 pt-1 text-[10px] text-slate-400">
                    Date et signature
                  </div>
                </div>
                <div className="rounded-lg border border-slate-300 p-4">
                  <p className="font-bold uppercase text-slate-700">
                    Visa Responsable / Direction
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500">Contrôle &amp; validation</p>
                  <div className="mt-10 border-t border-dashed border-slate-300 pt-1 text-[10px] text-slate-400">
                    Nom, cachet et signature
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
