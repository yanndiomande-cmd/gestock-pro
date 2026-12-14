import React, { useMemo, useState } from 'react';
import { Edit2, PackagePlus, Plus, TrendingUp, X } from 'lucide-react';
import { ConfirmModal } from '../components/ConfirmModal';
import { DataColumn, DataTable } from '../components/DataTable';
import {
  createProductWithAutoRef,
  restockDepotProduct,
  updateProductDetails,
} from '../services/firestoreService';
import {
  LOCATION_LABELS,
  LocationId,
  Product,
  StockLevel,
  StockMovement,
  UserLocationScope,
  UserProfile,
} from '../types';
import { formatDateTimeFR, formatFCFA } from '../utils/format';

interface CatalogueStockModuleProps {
  profile: UserProfile;
  products: Product[];
  stocks: StockLevel[];
  movements: StockMovement[];
  loading: boolean;
}

const MOVEMENT_LABELS: Record<StockMovement['type'], string> = {
  approvisionnement: 'Approvisionnement',
  transfert_sortie: 'Transfert expédié',
  transfert_entree: 'Réception transfert',
  transfert_rejet_retour: 'Retour transfert rejeté',
  vente: 'Vente',
  vente_modification: 'Ajustement vente (<30m)',
  vente_annulation: 'Annulation vente',
  ajustement: 'Ajustement',
};

export const CatalogueStockModule: React.FC<CatalogueStockModuleProps> = ({
  profile,
  products,
  stocks,
  movements,
  loading,
}) => {
  const canManageCatalog = profile.role === 'super_admin' || profile.role === 'manager';
  const isGlobal = canManageCatalog;
  const fixedLocation: LocationId =
    profile.role === 'vendeur_depot'
      ? 'depot_principal'
      : profile.locationId === 'boutique_1' || profile.locationId === 'boutique_2'
        ? profile.locationId
        : 'depot_principal';

  const [tab, setTab] = useState<'stocks' | 'movements'>('stocks');
  const [search, setSearch] = useState('');
  const [siteFilter, setSiteFilter] = useState<UserLocationScope>(
    isGlobal ? 'depot_principal' : fixedLocation
  );
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [lowOnly, setLowOnly] = useState(false);

  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  // Create Product Modal
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newProd, setNewProd] = useState({
    name: '',
    category: 'Général',
    unit: 'pièce',
    purchasePrice: '',
    sellingPrice: '',
    minStockThreshold: '5',
    initialDepotQuantity: '0',
  });
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [savingProduct, setSavingProduct] = useState(false);

  // Edit Product Modal
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [editForm, setEditForm] = useState({
    name: '',
    category: '',
    unit: '',
    purchasePrice: '0',
    sellingPrice: '0',
    minStockThreshold: '5',
    isActive: true,
  });

  // Restock Depot Modal + Confirm
  const [restockTarget, setRestockTarget] = useState<Product | null>(null);
  const [restockQty, setRestockQty] = useState('10');
  const [restockNote, setRestockNote] = useState('');
  const [confirmRestockOpen, setConfirmRestockOpen] = useState(false);
  const [restockSaving, setRestockSaving] = useState(false);

  const effectiveSite: LocationId = isGlobal
    ? siteFilter === 'all'
      ? 'depot_principal'
      : (siteFilter as LocationId)
    : fixedLocation;

  const categories = useMemo(() => {
    const set = new Set<string>();
    products.forEach((p) => {
      if (p.category) set.add(p.category);
    });
    return Array.from(set).sort();
  }, [products]);

  const stockIndex = useMemo(() => {
    const map = new Map<string, StockLevel>();
    for (const st of stocks) {
      map.set(`${st.locationId}_${st.productId}`, st);
    }
    return map;
  }, [stocks]);

  interface CatalogStockRow {
    product: Product;
    depotQty: number;
    depotReserved: number;
    b1Qty: number;
    b2Qty: number;
    scopedQty: number;
  }

  const catalogRows: CatalogStockRow[] = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products
      .filter((p) => {
        if (categoryFilter !== 'all' && p.category !== categoryFilter) return false;
        if (
          q &&
          !p.name.toLowerCase().includes(q) &&
          !p.reference.toLowerCase().includes(q) &&
          !p.category.toLowerCase().includes(q)
        ) {
          return false;
        }
        const depot = stockIndex.get(`depot_principal_${p.id}`);
        const b1 = stockIndex.get(`boutique_1_${p.id}`);
        const b2 = stockIndex.get(`boutique_2_${p.id}`);
        const scoped =
          siteFilter === 'all' && isGlobal
            ? (depot?.quantity ?? 0) + (b1?.quantity ?? 0) + (b2?.quantity ?? 0)
            : (stockIndex.get(`${effectiveSite}_${p.id}`)?.quantity ?? 0);

        if (lowOnly && scoped > p.minStockThreshold) return false;
        return true;
      })
      .map((p) => {
        const depot = stockIndex.get(`depot_principal_${p.id}`);
        const b1 = stockIndex.get(`boutique_1_${p.id}`);
        const b2 = stockIndex.get(`boutique_2_${p.id}`);
        const scopedQty =
          siteFilter === 'all' && isGlobal
            ? (depot?.quantity ?? 0) + (b1?.quantity ?? 0) + (b2?.quantity ?? 0)
            : (stockIndex.get(`${effectiveSite}_${p.id}`)?.quantity ?? 0);

        return {
          product: p,
          depotQty: depot?.quantity ?? 0,
          depotReserved: depot?.reservedQuantity ?? 0,
          b1Qty: b1?.quantity ?? 0,
          b2Qty: b2?.quantity ?? 0,
          scopedQty,
        };
      });
  }, [products, stockIndex, search, categoryFilter, lowOnly, siteFilter, isGlobal, effectiveSite]);

  const filteredMovements = useMemo(() => {
    const q = search.trim().toLowerCase();
    return movements.filter((m) => {
      if (isGlobal && siteFilter !== 'all' && m.locationId !== siteFilter) return false;
      if (
        q &&
        !m.productName.toLowerCase().includes(q) &&
        !m.productReference.toLowerCase().includes(q) &&
        !m.note.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [movements, search, isGlobal, siteFilter]);

  const handleCreateProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingProduct(true);
    setFeedback(null);
    try {
      const refCode = await createProductWithAutoRef(profile, {
        name: newProd.name,
        category: newProd.category,
        unit: newProd.unit,
        purchasePrice: Number(newProd.purchasePrice || 0),
        sellingPrice: Number(newProd.sellingPrice || 0),
        minStockThreshold: Number(newProd.minStockThreshold || 0),
        initialDepotQuantity: Number(newProd.initialDepotQuantity || 0),
        imageFile,
      });
      setShowCreateModal(false);
      setNewProd({
        name: '',
        category: 'Général',
        unit: 'pièce',
        purchasePrice: '',
        sellingPrice: '',
        minStockThreshold: '5',
        initialDepotQuantity: '0',
      });
      setImageFile(null);
      setFeedback({
        type: 'success',
        text: `Article créé avec la référence automatique ${refCode}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erreur lors de la création de l’article.',
      });
    } finally {
      setSavingProduct(false);
    }
  };

  const openEditModal = (p: Product) => {
    setEditingProduct(p);
    setEditForm({
      name: p.name,
      category: p.category,
      unit: p.unit,
      purchasePrice: String(p.purchasePrice),
      sellingPrice: String(p.sellingPrice),
      minStockThreshold: String(p.minStockThreshold),
      isActive: p.isActive,
    });
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingProduct) return;
    setSavingProduct(true);
    setFeedback(null);
    try {
      await updateProductDetails(profile, editingProduct, {
        name: editForm.name,
        characteristics: editingProduct.characteristics ?? '',
        category: editForm.category,
        unit: editForm.unit,
        purchasePrice: Number(editForm.purchasePrice || 0),
        sellingPrice: Number(editForm.sellingPrice || 0),
        minStockThreshold: Number(editForm.minStockThreshold || 0),
        maxStockThreshold: editingProduct.maxStockThreshold ?? null,
        barcode: editingProduct.barcode ?? null,
        isActive: editForm.isActive,
      });
      setEditingProduct(null);
      setFeedback({ type: 'success', text: 'Article mis à jour avec succès.' });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Échec de mise à jour.',
      });
    } finally {
      setSavingProduct(false);
    }
  };

  const handleConfirmRestock = async () => {
    if (!restockTarget) return;
    setRestockSaving(true);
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
      setConfirmRestockOpen(false);
      setRestockTarget(null);
      setRestockQty('10');
      setRestockNote('');
      setFeedback({
        type: 'success',
        text: `Approvisionnement du Dépôt Principal enregistré (+${restockQty} unités).`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erreur lors de l’approvisionnement.',
      });
    } finally {
      setRestockSaving(false);
    }
  };

  const stockColumns: DataColumn<CatalogStockRow>[] = [
    {
      key: 'ref',
      header: 'Référence',
      render: (r) => (
        <span className="font-mono text-xs font-semibold text-blue-800">{r.product.reference}</span>
      ),
    },
    {
      key: 'name',
      header: 'Article',
      render: (r) => (
        <div className="flex items-center gap-3">
          {r.product.imageUrl ? (
            <img
              src={r.product.imageUrl}
              alt={r.product.name}
              referrerPolicy="no-referrer"
              className="h-9 w-9 rounded-lg border border-slate-200 object-cover shrink-0"
            />
          ) : (
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-slate-100 font-mono text-[11px] font-bold text-slate-500">
              {r.product.reference.slice(-3)}
            </div>
          )}
          <div className="min-w-0">
            <p className="truncate font-semibold text-slate-900">{r.product.name}</p>
            <p className="text-xs text-slate-500">
              {r.product.category} · {r.product.unit}
              {!r.product.isActive ? ' · Inactif' : ''}
            </p>
          </div>
        </div>
      ),
    },
    {
      key: 'price',
      header: 'Prix vente',
      align: 'right',
      render: (r) => <span className="font-mono font-semibold">{formatFCFA(r.product.sellingPrice)}</span>,
    },
    ...(isGlobal
      ? ([
          {
            key: 'depot',
            header: 'Dépôt (Rés.)',
            align: 'right',
            render: (r: CatalogStockRow) => (
              <span
                className={`font-mono font-semibold ${
                  r.depotQty <= r.product.minStockThreshold ? 'text-red-600' : 'text-slate-900'
                }`}
              >
                {r.depotQty}
                {r.depotReserved > 0 ? ` (${r.depotReserved})` : ''}
              </span>
            ),
          },
          {
            key: 'b1',
            header: 'Boutique 1',
            align: 'right',
            render: (r: CatalogStockRow) => (
              <span
                className={`font-mono font-semibold ${
                  r.b1Qty <= r.product.minStockThreshold ? 'text-red-600' : 'text-slate-900'
                }`}
              >
                {r.b1Qty}
              </span>
            ),
          },
          {
            key: 'b2',
            header: 'Boutique 2',
            align: 'right',
            render: (r: CatalogStockRow) => (
              <span
                className={`font-mono font-semibold ${
                  r.b2Qty <= r.product.minStockThreshold ? 'text-red-600' : 'text-slate-900'
                }`}
              >
                {r.b2Qty}
              </span>
            ),
          },
        ] as DataColumn<CatalogStockRow>[])
      : ([
          {
            key: 'localQty',
            header: `Stock ${LOCATION_LABELS[fixedLocation]}`,
            align: 'right',
            render: (r: CatalogStockRow) => (
              <span
                className={`font-mono font-bold ${
                  r.scopedQty <= r.product.minStockThreshold ? 'text-red-600' : 'text-slate-900'
                }`}
              >
                {r.scopedQty} {r.product.unit}
              </span>
            ),
          },
        ] as DataColumn<CatalogStockRow>[])),
    {
      key: 'threshold',
      header: 'Seuil alerte',
      align: 'right',
      render: (r) => <span className="font-mono text-slate-500">{r.product.minStockThreshold}</span>,
    },
    ...(canManageCatalog
      ? ([
          {
            key: 'actions',
            header: 'Actions',
            align: 'right',
            render: (r: CatalogStockRow) => (
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setRestockTarget(r.product);
                    setRestockQty('10');
                    setRestockNote('');
                  }}
                  className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-800 hover:bg-blue-100 whitespace-nowrap"
                >
                  <TrendingUp className="h-3.5 w-3.5" />
                  Approvisionner
                </button>
                <button
                  type="button"
                  onClick={() => openEditModal(r.product)}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                >
                  <Edit2 className="h-3.5 w-3.5" />
                  Modifier
                </button>
              </div>
            ),
          },
        ] as DataColumn<CatalogStockRow>[])
      : []),
  ];

  const movementColumns: DataColumn<StockMovement>[] = [
    {
      key: 'date',
      header: 'Date',
      render: (m) => <span className="font-mono text-xs">{formatDateTimeFR(m.createdAt)}</span>,
    },
    {
      key: 'site',
      header: 'Emplacement',
      render: (m) => <span className="text-xs font-medium">{LOCATION_LABELS[m.locationId]}</span>,
    },
    {
      key: 'article',
      header: 'Article',
      render: (m) => (
        <div>
          <span className="font-mono text-xs text-blue-800">{m.productReference}</span> ·{' '}
          <span className="font-medium text-slate-900">{m.productName}</span>
        </div>
      ),
    },
    {
      key: 'type',
      header: 'Opération',
      render: (m) => (
        <div>
          <p className="text-xs font-semibold text-slate-800">{MOVEMENT_LABELS[m.type]}</p>
          <p className="text-xs text-slate-500">{m.note}</p>
        </div>
      ),
    },
    {
      key: 'delta',
      header: 'Variation',
      align: 'right',
      render: (m) => (
        <span
          className={`font-mono text-xs font-bold ${
            m.quantityDelta >= 0 ? 'text-blue-700' : 'text-red-600'
          }`}
        >
          {m.quantityDelta > 0 ? `+${m.quantityDelta}` : m.quantityDelta}
        </span>
      ),
    },
    {
      key: 'balance',
      header: 'Solde après',
      align: 'right',
      render: (m) => <span className="font-mono text-xs font-semibold">{m.balanceAfter}</span>,
    },
    {
      key: 'actor',
      header: 'Opérateur',
      render: (m) => <span className="text-xs text-slate-600">{m.performedByName}</span>,
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white p-1 self-start">
          <button
            type="button"
            onClick={() => setTab('stocks')}
            className={`rounded-md px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
              tab === 'stocks' ? 'bg-blue-700 text-white' : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            Catalogue &amp; Niveaux de Stock
          </button>
          <button
            type="button"
            onClick={() => setTab('movements')}
            className={`rounded-md px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
              tab === 'movements' ? 'bg-blue-700 text-white' : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            Historique des Mouvements ({movements.length})
          </button>
        </div>

        {canManageCatalog && (
          <button
            type="button"
            onClick={() => setShowCreateModal(true)}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-800 whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" />
            Nouvel article
          </button>
        )}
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

      {tab === 'stocks' ? (
        <DataTable
          data={catalogRows}
          columns={stockColumns}
          keyExtractor={(r) => r.product.id}
          loading={loading}
          searchValue={search}
          onSearchChange={setSearch}
          searchPlaceholder="Rechercher par référence (ART-...), nom ou catégorie..."
          emptyTitle="Aucun article trouvé"
          emptyDescription="Ajoutez un premier article au catalogue ou ajustez vos filtres."
          emptyAction={
            canManageCatalog ? (
              <button
                type="button"
                onClick={() => setShowCreateModal(true)}
                className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800"
              >
                <PackagePlus className="h-4 w-4" />
                Créer le premier article
              </button>
            ) : undefined
          }
          filterToolbar={
            <>
              {isGlobal && (
                <select
                  aria-label="Filtrer par site"
                  value={siteFilter}
                  onChange={(e) => setSiteFilter(e.target.value as UserLocationScope)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 focus:border-blue-700 focus:outline-none"
                >
                  <option value="all">Tous les sites</option>
                  <option value="depot_principal">Dépôt Principal</option>
                  <option value="boutique_1">Boutique 1</option>
                  <option value="boutique_2">Boutique 2</option>
                </select>
              )}
              <select
                aria-label="Filtrer par catégorie"
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 focus:border-blue-700 focus:outline-none"
              >
                <option value="all">Toutes catégories</option>
                {categories.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => setLowOnly(!lowOnly)}
                className={`rounded-lg border px-3 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
                  lowOnly
                    ? 'border-red-600 bg-red-600 text-white'
                    : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                Alertes stock bas
              </button>
            </>
          }
        />
      ) : (
        <DataTable
          data={filteredMovements}
          columns={movementColumns}
          keyExtractor={(m) => m.id}
          loading={loading}
          searchValue={search}
          onSearchChange={setSearch}
          searchPlaceholder="Rechercher un mouvement par article ou note..."
          emptyTitle="Aucun mouvement de stock"
          emptyDescription="Les entrées, transferts et sorties de vente apparaîtront ici."
          filterToolbar={
            isGlobal ? (
              <select
                aria-label="Filtrer par emplacement"
                value={siteFilter}
                onChange={(e) => setSiteFilter(e.target.value as UserLocationScope)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 focus:border-blue-700 focus:outline-none"
              >
                <option value="all">Tous les sites</option>
                <option value="depot_principal">Dépôt Principal</option>
                <option value="boutique_1">Boutique 1</option>
                <option value="boutique_2">Boutique 2</option>
              </select>
            ) : undefined
          }
        />
      )}

      {/* Modal Création Article */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">Nouvel article au catalogue</h3>
                <p className="text-xs text-slate-500">
                  La référence (ART-000001) est générée automatiquement.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleCreateProduct} className="mt-4 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700">Désignation *</label>
                <input
                  type="text"
                  required
                  value={newProd.name}
                  onChange={(e) => setNewProd({ ...newProd, name: e.target.value })}
                  placeholder="Ex : Riz parfumé 25 kg"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-700 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700">Catégorie *</label>
                  <input
                    type="text"
                    required
                    value={newProd.category}
                    onChange={(e) => setNewProd({ ...newProd, category: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-700 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">Unité *</label>
                  <input
                    type="text"
                    required
                    value={newProd.unit}
                    onChange={(e) => setNewProd({ ...newProd, unit: e.target.value })}
                    placeholder="pièce, carton, sac..."
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-700 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    Prix d’achat (FCFA) *
                  </label>
                  <input
                    type="number"
                    min="0"
                    required
                    value={newProd.purchasePrice}
                    onChange={(e) => setNewProd({ ...newProd, purchasePrice: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm focus:border-blue-700 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    Prix de vente (FCFA) *
                  </label>
                  <input
                    type="number"
                    min="0"
                    required
                    value={newProd.sellingPrice}
                    onChange={(e) => setNewProd({ ...newProd, sellingPrice: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm focus:border-blue-700 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    Seuil d’alerte stock
                  </label>
                  <input
                    type="number"
                    min="0"
                    required
                    value={newProd.minStockThreshold}
                    onChange={(e) => setNewProd({ ...newProd, minStockThreshold: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm focus:border-blue-700 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    Stock initial Dépôt Principal
                  </label>
                  <input
                    type="number"
                    min="0"
                    required
                    value={newProd.initialDepotQuantity}
                    onChange={(e) =>
                      setNewProd({ ...newProd, initialDepotQuantity: e.target.value })
                    }
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm focus:border-blue-700 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Photo de l’article (optionnelle)
                </label>
                <input
                  type="file"
                  accept="image/*"
                  onChange={(e) => setImageFile(e.target.files?.[0] ?? null)}
                  className="mt-1 block w-full text-xs text-slate-600 file:mr-3 file:rounded-lg file:border-0 file:bg-blue-50 file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-blue-700 hover:file:bg-blue-100"
                />
              </div>

              <div className="flex justify-end gap-3 border-t border-slate-200 pt-4">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={savingProduct}
                  className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
                >
                  {savingProduct ? 'Enregistrement...' : 'Créer l’article'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Modification Article */}
      {editingProduct && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Modifier {editingProduct.reference}
                </h3>
                <p className="text-xs text-slate-500">La référence automatique reste immuable.</p>
              </div>
              <button
                type="button"
                onClick={() => setEditingProduct(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveEdit} className="mt-4 space-y-3.5">
              <div>
                <label className="block text-xs font-semibold text-slate-700">Désignation</label>
                <input
                  type="text"
                  required
                  value={editForm.name}
                  onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700">Catégorie</label>
                  <input
                    type="text"
                    required
                    value={editForm.category}
                    onChange={(e) => setEditForm({ ...editForm, category: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">Unité</label>
                  <input
                    type="text"
                    required
                    value={editForm.unit}
                    onChange={(e) => setEditForm({ ...editForm, unit: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    Prix d’achat (FCFA)
                  </label>
                  <input
                    type="number"
                    min="0"
                    required
                    value={editForm.purchasePrice}
                    onChange={(e) => setEditForm({ ...editForm, purchasePrice: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    Prix de vente (FCFA)
                  </label>
                  <input
                    type="number"
                    min="0"
                    required
                    value={editForm.sellingPrice}
                    onChange={(e) => setEditForm({ ...editForm, sellingPrice: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700">Seuil alerte</label>
                  <input
                    type="number"
                    min="0"
                    required
                    value={editForm.minStockThreshold}
                    onChange={(e) =>
                      setEditForm({ ...editForm, minStockThreshold: e.target.value })
                    }
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                  />
                </div>
                <div className="flex items-end pb-2">
                  <label className="inline-flex items-center gap-2 text-sm font-medium text-slate-700">
                    <input
                      type="checkbox"
                      checked={editForm.isActive}
                      onChange={(e) => setEditForm({ ...editForm, isActive: e.target.checked })}
                      className="h-4 w-4 rounded border-slate-300 text-blue-700"
                    />
                    Article actif
                  </label>
                </div>
              </div>

              <div className="flex justify-end gap-3 border-t border-slate-200 pt-4">
                <button
                  type="button"
                  onClick={() => setEditingProduct(null)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={savingProduct}
                  className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
                >
                  Enregistrer
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Approvisionnement Dépôt */}
      {restockTarget && !confirmRestockOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Approvisionner le Dépôt Principal
                </h3>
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
                setConfirmRestockOpen(true);
              }}
              className="mt-4 space-y-4"
            >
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
                  Référence fournisseur / Note
                </label>
                <input
                  type="text"
                  value={restockNote}
                  onChange={(e) => setRestockNote(e.target.value)}
                  placeholder="Ex : Bon de livraison BL-402"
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
        open={confirmRestockOpen}
        title="Confirmer l’approvisionnement du Dépôt"
        description={
          restockTarget
            ? `Vous allez créditer +${restockQty} ${restockTarget.unit} de « ${restockTarget.name} » (${restockTarget.reference}) dans le stock du Dépôt Principal.`
            : ''
        }
        confirmLabel="Valider l’entrée en stock"
        loading={restockSaving}
        onConfirm={() => void handleConfirmRestock()}
        onCancel={() => setConfirmRestockOpen(false)}
      />
    </div>
  );
};
