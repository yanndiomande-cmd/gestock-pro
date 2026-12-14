import React, { useMemo, useState } from 'react';
import {
  Download,
  ExternalLink,
  FileText,
  Plus,
  Printer,
  Receipt,
  Trash2,
  X,
} from 'lucide-react';
import { ConfirmModal } from '../components/ConfirmModal';
import { DataColumn, DataTable } from '../components/DataTable';
import { PageHeader } from '../components/PageHeader';
import { createFinanceEntry, deleteFinanceEntry } from '../services/firestoreService';
import {
  FinanceEntry,
  LOCATION_LABELS,
  LocationId,
  PAYMENT_METHOD_LABELS,
  PaymentMethod,
  UserLocationScope,
  UserProfile,
} from '../types';
import {
  EXPENSE_CATEGORIES,
  canActorRecordFinanceAtLocation,
  getAbidjanMonthPrefix,
} from '../utils/financeEngine';
import { exportExpensesToExcel } from '../utils/financeExport';
import {
  formatDateFR,
  formatDateTimeFR,
  formatFCFA,
  getAbidjanDateKey,
  toDate,
} from '../utils/format';

interface DepensesPageProps {
  profile: UserProfile;
  finances: FinanceEntry[];
  loading: boolean;
}

function formatTimeAbidjan(value: FinanceEntry['createdAt']): string {
  const d = toDate(value);
  if (!d || Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('fr-FR', {
    timeZone: 'Africa/Abidjan',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);
}

export const DepensesPage: React.FC<DepensesPageProps> = ({
  profile,
  finances,
  loading,
}) => {
  const isGlobal = profile.role === 'super_admin' || profile.role === 'manager';
  const fixedLocation: LocationId =
    profile.role === 'vendeur_depot'
      ? 'depot_principal'
      : profile.locationId === 'boutique_1' || profile.locationId === 'boutique_2'
        ? profile.locationId
        : 'depot_principal';

  const [siteFilter, setSiteFilter] = useState<UserLocationScope>(
    isGlobal ? 'all' : fixedLocation
  );
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [search, setSearch] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  // Modal création dépense
  const [showModal, setShowModal] = useState(false);
  const [entryLocation, setEntryLocation] = useState<LocationId>(fixedLocation);
  const [category, setCategory] = useState<string>(EXPENSE_CATEGORIES[2]);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('especes');
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  // Modal suppression (Manager / Super Admin)
  const [deleteTarget, setDeleteTarget] = useState<FinanceEntry | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Modal aperçu PDF (A4)
  const [printOpen, setPrintOpen] = useState(false);

  const canCreateHere = canActorRecordFinanceAtLocation(
    profile,
    isGlobal ? entryLocation : fixedLocation
  );

  // Dépenses opérationnelles uniquement (exclut les régularisations techniques de vente)
  const expensesOnly = useMemo(
    () => finances.filter((f) => f.type === 'depense' && !f.relatedSaleId),
    [finances]
  );

  const categoriesAvailable = useMemo(() => {
    const set = new Set<string>(EXPENSE_CATEGORIES);
    expensesOnly.forEach((e) => set.add(e.category));
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'fr'));
  }, [expensesOnly]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return expensesOnly.filter((f) => {
      const effectiveSite = isGlobal ? siteFilter : fixedLocation;
      if (effectiveSite !== 'all' && f.locationId !== effectiveSite) return false;
      if (categoryFilter !== 'all' && f.category !== categoryFilter) return false;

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
  }, [expensesOnly, isGlobal, siteFilter, fixedLocation, categoryFilter, dateFrom, dateTo, search]);

  const stats = useMemo(() => {
    const todayKey = getAbidjanDateKey(new Date());
    const monthPrefix = getAbidjanMonthPrefix(new Date());
    let totalAmount = 0;
    let todayAmount = 0;
    let monthAmount = 0;

    for (const f of filtered) {
      totalAmount += f.amount;
      const dKey = getAbidjanDateKey(f.createdAt);
      if (dKey === todayKey) todayAmount += f.amount;
      if (dKey.startsWith(monthPrefix)) monthAmount += f.amount;
    }

    const count = filtered.length;
    const avg = count > 0 ? Math.round(totalAmount / count) : 0;
    return { totalAmount, todayAmount, monthAmount, count, avg };
  }, [filtered]);

  const handleConfirmCreate = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      const targetLoc = isGlobal ? entryLocation : fixedLocation;
      const refNum = await createFinanceEntry(profile, {
        locationId: targetLoc,
        type: 'depense',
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
        text: `Dépense ${refNum} enregistrée sur ${LOCATION_LABELS[targetLoc]} (${formatFCFA(Number(amount))}).`,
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
        `Dépense ${deleteTarget.referenceNumber || deleteTarget.id} · ${deleteTarget.category} (${formatFCFA(deleteTarget.amount)})`
      );
      setDeleteTarget(null);
      setFeedback({ type: 'success', text: 'Dépense supprimée avec journalisation.' });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erreur lors de la suppression.',
      });
    } finally {
      setDeleting(false);
    }
  };

  const columns: DataColumn<FinanceEntry>[] = [
    {
      key: 'ref',
      header: 'Référence',
      render: (f) => (
        <span className="font-mono text-xs font-bold text-[#0F2747]">
          {f.referenceNumber || 'DEP-HIST'}
        </span>
      ),
    },
    {
      key: 'datetime',
      header: 'Date & Heure',
      render: (f) => (
        <div className="font-mono text-xs tabular-nums">
          <p className="font-semibold text-slate-900">{formatDateFR(f.createdAt)}</p>
          <p className="text-[11px] text-slate-500">{formatTimeAbidjan(f.createdAt)} (Abidjan)</p>
        </div>
      ),
    },
    {
      key: 'site',
      header: 'Emplacement',
      render: (f) => (
        <span className="text-xs font-semibold text-slate-800">
          {LOCATION_LABELS[f.locationId]}
        </span>
      ),
    },
    {
      key: 'category',
      header: 'Catégorie & Description',
      render: (f) => (
        <div className="max-w-xs">
          <p className="text-xs font-semibold text-red-700">{f.category}</p>
          <p className="text-xs text-slate-700">{f.description}</p>
          <p className="text-[11px] text-slate-500">
            Règlement : {PAYMENT_METHOD_LABELS[f.paymentMethod ?? 'especes']}
          </p>
        </div>
      ),
    },
    {
      key: 'amount',
      header: 'Montant (FCFA)',
      align: 'right',
      render: (f) => (
        <span className="font-mono text-sm font-bold text-red-600 tabular-nums">
          -{formatFCFA(f.amount)}
        </span>
      ),
    },
    {
      key: 'author',
      header: 'Auteur & Justificatif',
      render: (f) => (
        <div className="text-xs text-slate-600">
          <p className="font-medium text-slate-800">{f.createdByName}</p>
          {f.receiptUrl ? (
            <a
              href={f.receiptUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 font-medium text-blue-700 hover:underline"
            >
              Voir justificatif <ExternalLink className="h-3 w-3" />
            </a>
          ) : (
            <span className="text-[11px] text-slate-400">Sans pièce jointe</span>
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
            render: (f: FinanceEntry) => (
              <button
                type="button"
                onClick={() => setDeleteTarget(f)}
                className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-red-50 px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-100"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Supprimer
              </button>
            ),
          },
        ] as DataColumn<FinanceEntry>[])
      : []),
  ];

  const todayKey = getAbidjanDateKey(new Date());
  const monthPrefix = getAbidjanMonthPrefix(new Date());

  return (
    <div className="space-y-6">
      <div className={printOpen ? 'no-print space-y-6' : 'space-y-6'}>
        <PageHeader
          title="Gestion des Dépenses"
          description={
            isGlobal
              ? 'Enregistrement et contrôle consolidé des dépenses opérationnelles de tous les emplacements.'
              : `Enregistrement et suivi des dépenses de votre emplacement (${LOCATION_LABELS[fixedLocation]}).`
          }
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  exportExpensesToExcel({
                    expenses: filtered,
                    scope: isGlobal ? siteFilter : fixedLocation,
                    categoryFilter,
                  })
                }
                disabled={filtered.length === 0}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5 text-blue-700" />
                Exporter Excel
              </button>
              <button
                type="button"
                onClick={() => setPrintOpen(true)}
                disabled={filtered.length === 0}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                <FileText className="h-3.5 w-3.5 text-red-600" />
                Rapport PDF
              </button>
              {canCreateHere && (
                <button
                  type="button"
                  onClick={() => {
                    setEntryLocation(fixedLocation);
                    setPaymentMethod('especes');
                    setShowModal(true);
                  }}
                  className="inline-flex items-center gap-2 rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-red-700 whitespace-nowrap shrink-0"
                >
                  <Plus className="h-4 w-4" />
                  Nouvelle dépense
                </button>
              )}
            </div>
          }
        />

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-semibold text-slate-500">Total dépenses filtrées</p>
            <p className="mt-1.5 font-mono text-xl font-bold text-red-600 tabular-nums">
              {formatFCFA(stats.totalAmount)}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-semibold text-slate-500">Dépenses du jour</p>
            <p className="mt-1.5 font-mono text-xl font-bold text-slate-900 tabular-nums">
              {formatFCFA(stats.todayAmount)}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-semibold text-slate-500">Dépenses du mois</p>
            <p className="mt-1.5 font-mono text-xl font-bold text-slate-900 tabular-nums">
              {formatFCFA(stats.monthAmount)}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-semibold text-slate-500">Opérations · Coût moyen</p>
            <p className="mt-1.5 font-mono text-base font-bold text-slate-900 tabular-nums">
              {stats.count.toLocaleString('fr-FR')} · {formatFCFA(stats.avg)}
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
          data={filtered}
          columns={columns}
          keyExtractor={(f) => f.id}
          loading={loading}
          searchValue={search}
          onSearchChange={setSearch}
          searchPlaceholder="Rechercher N° DEP, description, catégorie ou auteur..."
          emptyTitle="Aucune dépense enregistrée"
          emptyDescription="Les charges opérationnelles et justificatifs apparaîtront ici."
          emptyAction={
            canCreateHere ? (
              <button
                type="button"
                onClick={() => setShowModal(true)}
                className="inline-flex items-center gap-2 rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700"
              >
                <Receipt className="h-4 w-4" />
                Enregistrer une dépense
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
                  <option value="all">Tous les emplacements</option>
                  <option value="depot_principal">Dépôt Principal</option>
                  <option value="boutique_1">Boutique 1</option>
                  <option value="boutique_2">Boutique 2</option>
                </select>
              )}
              <select
                aria-label="Filtrer par catégorie"
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700"
              >
                <option value="all">Toutes catégories</option>
                {categoriesAvailable.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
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
              <button
                type="button"
                onClick={() => {
                  setDateFrom(todayKey);
                  setDateTo(todayKey);
                }}
                className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
              >
                Aujourd’hui
              </button>
              <button
                type="button"
                onClick={() => {
                  setDateFrom(`${monthPrefix}-01`);
                  setDateTo(todayKey);
                }}
                className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
              >
                Ce mois
              </button>
              {(dateFrom || dateTo || categoryFilter !== 'all' || (isGlobal && siteFilter !== 'all')) && (
                <button
                  type="button"
                  onClick={() => {
                    setDateFrom('');
                    setDateTo('');
                    setCategoryFilter('all');
                    if (isGlobal) setSiteFilter('all');
                  }}
                  className="text-xs font-semibold text-blue-700 hover:underline"
                >
                  Réinitialiser
                </button>
              )}
            </div>
          }
        />

        {showModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
            <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
              <div className="flex items-center justify-between border-b border-slate-200 pb-3">
                <div>
                  <h3 className="text-base font-bold text-slate-900">Enregistrer une dépense</h3>
                  <p className="text-xs text-slate-500">
                    Référence automatique DEP-YYYY-XXXXX · Auteur : {profile.firstName}{' '}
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
                    <label className="block text-xs font-semibold text-slate-700">
                      Emplacement *
                    </label>
                    <select
                      value={entryLocation}
                      onChange={(e) => setEntryLocation(e.target.value as LocationId)}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                    >
                      <option value="depot_principal">Dépôt Principal</option>
                      <option value="boutique_1">Boutique 1</option>
                      <option value="boutique_2">Boutique 2</option>
                    </select>
                  </div>
                ) : (
                  <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
                    Emplacement imputé : <strong>{LOCATION_LABELS[fixedLocation]}</strong>
                  </div>
                )}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">
                      Catégorie *
                    </label>
                    <select
                      value={category}
                      onChange={(e) => setCategory(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                    >
                      {EXPENSE_CATEGORIES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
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
                    Montant (FCFA) *
                  </label>
                  <input
                    type="number"
                    min="1"
                    required
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    placeholder="Ex : 25000"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                  />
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
                    placeholder="Ex : Facture CIE Boutique 1 — Mois courant"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    Justificatif (image ou PDF, facultatif)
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
                    className="rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700"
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
          title="Confirmer la dépense"
          description={`Enregistrer une dépense de ${formatFCFA(Number(amount || 0))} (${category} · ${PAYMENT_METHOD_LABELS[paymentMethod]}) sur ${LOCATION_LABELS[isGlobal ? entryLocation : fixedLocation]} ?`}
          confirmLabel="Enregistrer"
          loading={saving}
          onConfirm={() => void handleConfirmCreate()}
          onCancel={() => setConfirmOpen(false)}
        />

        <ConfirmModal
          open={Boolean(deleteTarget)}
          variant="danger"
          title="Supprimer cette dépense"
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

      {/* Modal Rapport PDF (A4) des dépenses */}
      {printOpen && (
        <div className="print-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="print-a4-sheet max-h-[92vh] w-full max-w-4xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="no-print mb-4 flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-sm font-bold text-slate-900">
                Aperçu PDF A4 — État des dépenses opérationnelles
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

            <div className="space-y-4 text-xs text-slate-900">
              <div className="flex items-start justify-between border-b-2 border-[#0F2747] pb-3">
                <div>
                  <h2 className="text-lg font-bold text-[#0F2747]">GESTOCK PRO</h2>
                  <p className="text-xs font-semibold text-slate-600">
                    État analytique des dépenses opérationnelles
                  </p>
                </div>
                <div className="text-right font-mono text-[11px] text-slate-600">
                  <p>Édité le {formatDateTimeFR(new Date())} (Abidjan)</p>
                  <p>
                    Périmètre :{' '}
                    <strong>{LOCATION_LABELS[isGlobal ? siteFilter : fixedLocation]}</strong>
                  </p>
                  <p>
                    Période : {dateFrom || 'Début'} → {dateTo || "Aujourd'hui"}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
                <div>
                  <span className="text-[11px] text-slate-500">Total des dépenses</span>
                  <p className="font-mono text-sm font-bold text-red-700">
                    {formatFCFA(stats.totalAmount)}
                  </p>
                </div>
                <div>
                  <span className="text-[11px] text-slate-500">Nombre d’opérations</span>
                  <p className="font-mono text-sm font-bold text-slate-900">{stats.count}</p>
                </div>
                <div>
                  <span className="text-[11px] text-slate-500">Montant moyen</span>
                  <p className="font-mono text-sm font-bold text-slate-900">
                    {formatFCFA(stats.avg)}
                  </p>
                </div>
              </div>

              <table className="w-full border-collapse text-left text-[11px]">
                <thead>
                  <tr className="border-b border-slate-300 bg-slate-100 text-slate-700">
                    <th className="px-2 py-2">Référence</th>
                    <th className="px-2 py-2">Date &amp; Heure</th>
                    <th className="px-2 py-2">Emplacement</th>
                    <th className="px-2 py-2">Catégorie</th>
                    <th className="px-2 py-2">Description</th>
                    <th className="px-2 py-2">Auteur</th>
                    <th className="px-2 py-2 text-right">Montant (FCFA)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {filtered.map((f) => (
                    <tr key={f.id}>
                      <td className="px-2 py-1.5 font-mono font-semibold text-[#0F2747]">
                        {f.referenceNumber || 'DEP-HIST'}
                      </td>
                      <td className="px-2 py-1.5 font-mono">{formatDateTimeFR(f.createdAt)}</td>
                      <td className="px-2 py-1.5">{LOCATION_LABELS[f.locationId]}</td>
                      <td className="px-2 py-1.5 font-semibold">{f.category}</td>
                      <td className="px-2 py-1.5">{f.description}</td>
                      <td className="px-2 py-1.5">{f.createdByName}</td>
                      <td className="px-2 py-1.5 text-right font-mono font-bold text-red-700">
                        {formatFCFA(f.amount)}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-slate-400 bg-slate-50 font-bold">
                    <td colSpan={6} className="px-2 py-2 text-right">
                      TOTAL GÉNÉRAL ({filtered.length} opération(s))
                    </td>
                    <td className="px-2 py-2 text-right font-mono text-red-700">
                      {formatFCFA(stats.totalAmount)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
