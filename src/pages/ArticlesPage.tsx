import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Barcode,
  CheckCircle2,
  Download,
  Edit2,
  Eye,
  FileSpreadsheet,
  FolderPlus,
  Layers,
  PackagePlus,
  Plus,
  Printer,
  SlidersHorizontal,
  Trash2,
  TrendingUp,
  Upload,
  X,
} from 'lucide-react';
import { ConfirmModal } from '../components/ConfirmModal';
import { DataColumn, DataTable } from '../components/DataTable';
import { Logo } from '../components/Logo';
import { PageHeader } from '../components/PageHeader';
import {
  addStockEntry,
  adjustSiteStock,
  createCategory,
  createProductWithAutoRef,
  deleteProductWithCleanup,
  importProductsBatchFromExcel,
  restockDepotProduct,
  updateCategory,
  updateProductDetails,
} from '../services/firestoreService';
import {
  Category,
  LOCATION_LABELS,
  LocationId,
  MinStockFormulaMode,
  Product,
  StockLevel,
  StockMovement,
  StockMovementType,
  UserProfile,
} from '../types';
import {
  downloadArticleImportTemplateExcel,
  ExcelImportParseResult,
  exportArticlesAndStocksToExcel,
  parseArticlesImportWorkbook,
} from '../utils/articlesExport';
import {
  extractReadableErrorMessage,
  formatDateFR,
  formatDateTimeFR,
  formatFCFA,
} from '../utils/format';
import {
  buildIndependentSiteStocksSummary,
  buildStockLookupMap,
  canUserManageCatalogAndCategories,
  canUserViewLocationStock,
  computeMinThresholdFromFormula,
  DEFAULT_MIN_STOCK_OFFSET,
  evaluateStockAlertStatus,
  getAuthorizedLocationsForStockView,
  STOCK_ALERT_LABELS,
  StockAlertKind,
} from '../utils/stockGuards';

interface ArticlesPageProps {
  profile: UserProfile;
  categories: Category[];
  products: Product[];
  stocks: StockLevel[];
  movements: StockMovement[];
  loading: boolean;
}

type ArticlesTab = 'catalogue' | 'stocks' | 'movements' | 'categories';

const ALERT_BADGE_STYLES: Record<StockAlertKind, { label: string; className: string }> = {
  rupture: {
    label: STOCK_ALERT_LABELS.rupture,
    className: 'border border-red-300 bg-red-100 text-red-800',
  },
  sous_seuil_min: {
    label: STOCK_ALERT_LABELS.sous_seuil_min,
    className: 'border border-red-200 bg-red-50 text-red-700',
  },
  stock_faible: {
    label: STOCK_ALERT_LABELS.stock_faible,
    className: 'border border-amber-200 bg-amber-50 text-amber-800',
  },
  surstock_max: {
    label: STOCK_ALERT_LABELS.surstock_max,
    className: 'border border-blue-200 bg-blue-50 text-blue-800',
  },
  normal: {
    label: STOCK_ALERT_LABELS.normal,
    className: 'border border-emerald-200 bg-emerald-50 text-emerald-700',
  },
};

const MOVEMENT_LABELS: Record<StockMovementType, string> = {
  approvisionnement: 'Approvisionnement',
  transfert_sortie: 'Sortie transfert',
  transfert_entree: 'Entrée transfert',
  transfert_rejet_retour: 'Retour rejet transfert',
  vente: 'Vente',
  vente_modification: 'Modif. vente',
  vente_annulation: 'Annulation vente',
  ajustement: 'Ajustement',
};

export const ArticlesPage: React.FC<ArticlesPageProps> = ({
  profile,
  categories,
  products,
  stocks,
  movements,
  loading,
}) => {
  const canManage = canUserManageCatalogAndCategories(profile);
  const authorizedLocations = useMemo(
    () => getAuthorizedLocationsForStockView(profile),
    [profile]
  );

  const [tab, setTab] = useState<ArticlesTab>('catalogue');
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [stockAlertFilter, setStockAlertFilter] = useState<'all' | StockAlertKind>('all');
  const [movementSiteFilter, setMovementSiteFilter] = useState<'all' | LocationId>('all');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Create Product Modal
  const [showCreate, setShowCreate] = useState(false);
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [form, setForm] = useState({
    name: '',
    characteristics: '',
    category: 'Général',
    unit: 'pièce',
    barcode: '',
    purchasePrice: '',
    sellingPrice: '',
    minStockThreshold: '7',
    maxStockThreshold: '10',
    minStockFormula: 'max_minus_offset' as MinStockFormulaMode,
    minStockOffset: String(DEFAULT_MIN_STOCK_OFFSET),
    initialDepotQuantity: '0',
  });

  // Edit Product Modal
  const [editing, setEditing] = useState<Product | null>(null);
  const [editImageFile, setEditImageFile] = useState<File | null>(null);
  const [editForm, setEditForm] = useState({
    name: '',
    characteristics: '',
    category: '',
    unit: '',
    barcode: '',
    purchasePrice: '0',
    sellingPrice: '0',
    minStockThreshold: '5',
    maxStockThreshold: '',
    minStockFormula: 'custom' as MinStockFormulaMode,
    minStockOffset: String(DEFAULT_MIN_STOCK_OFFSET),
    isActive: true,
  });

  // Excel Import & A4 PDF Print Modals
  const [showImportModal, setShowImportModal] = useState(false);
  const [importFileName, setImportFileName] = useState('');
  const [importParseResult, setImportParseResult] = useState<ExcelImportParseResult | null>(null);
  const [importing, setImporting] = useState(false);
  const [showPdfPreview, setShowPdfPreview] = useState(false);

  // Fiche Article Detail Modal
  const [viewingProduct, setViewingProduct] = useState<Product | null>(null);

  // Entrée de stock (sélection article + quantité + emplacement)
  const [showStockEntryModal, setShowStockEntryModal] = useState(false);
  const [stockEntryForm, setStockEntryForm] = useState<{
    productId: string;
    locationId: LocationId;
    quantity: string;
    note: string;
  }>({
    productId: '',
    locationId: 'depot_principal',
    quantity: '1',
    note: '',
  });

  // Stock Adjustment / Restock Modals
  const [adjustTarget, setAdjustTarget] = useState<{
    product: Product;
    locationId: LocationId;
  } | null>(null);
  const [adjustDelta, setAdjustDelta] = useState('0');
  const [adjustNote, setAdjustNote] = useState('');
  const [allowNegativeOverride, setAllowNegativeOverride] = useState(false);
  const [negativeAuthReason, setNegativeAuthReason] = useState('');

  const [restockTarget, setRestockTarget] = useState<Product | null>(null);
  const [restockQty, setRestockQty] = useState('10');
  const [restockNote, setRestockNote] = useState('Approvisionnement fournisseur Dépôt');

  // Delete Article Confirmation Modal
  const [deleteTarget, setDeleteTarget] = useState<Product | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Categories Modals
  const [showCategoryModal, setShowCategoryModal] = useState(false);
  const [editingCategory, setEditingCategory] = useState<Category | null>(null);
  const [catForm, setCatForm] = useState({
    name: '',
    description: '',
    isActive: true,
  });

  const activeCategoryNames = useMemo(() => {
    const set = new Set<string>();
    categories.filter((c) => c.isActive).forEach((c) => set.add(c.name));
    if (set.size === 0) {
      products.forEach((p) => {
        if (p.category) set.add(p.category);
      });
    }
    if (set.size === 0) set.add('Général');
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'fr'));
  }, [categories, products]);

  const filterCategoryOptions = useMemo(() => {
    const set = new Set<string>();
    categories.forEach((c) => set.add(c.name));
    products.forEach((p) => {
      if (p.category) set.add(p.category);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'fr'));
  }, [categories, products]);

  const stockLookup = useMemo(() => buildStockLookupMap(stocks), [stocks]);

  const productCountByCategory = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of products) {
      map.set(p.category, (map.get(p.category) || 0) + 1);
    }
    return map;
  }, [products]);

  const getSiteQty = (productId: string, loc: LocationId): number =>
    stockLookup.get(`${loc}_${productId}`)?.quantity ?? 0;

  const totalVisibleStockByProduct = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of products) {
      let sum = 0;
      for (const loc of authorizedLocations) {
        sum += getSiteQty(p.id, loc);
      }
      map.set(p.id, sum);
    }
    return map;
  }, [products, authorizedLocations, stockLookup]);

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter((p) => {
      if (categoryFilter !== 'all' && p.category !== categoryFilter) return false;
      if (statusFilter === 'active' && !p.isActive) return false;
      if (statusFilter === 'inactive' && p.isActive) return false;
      if (
        q &&
        !p.reference.toLowerCase().includes(q) &&
        !p.name.toLowerCase().includes(q) &&
        !p.category.toLowerCase().includes(q) &&
        !(p.barcode || '').toLowerCase().includes(q) &&
        !(p.characteristics || '').toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [products, categoryFilter, statusFilter, search]);

  const filteredStockProducts = useMemo(() => {
    if (stockAlertFilter === 'all') return filteredProducts;
    return filteredProducts.filter((p) =>
      authorizedLocations.some((loc) => {
        const qty = getSiteQty(p.id, loc);
        return (
          evaluateStockAlertStatus(
            qty,
            p.minStockThreshold,
            p.maxStockThreshold ?? null
          ) === stockAlertFilter
        );
      })
    );
  }, [filteredProducts, stockAlertFilter, authorizedLocations, stockLookup]);

  const kpiSummary = useMemo(() => {
    let activeCount = 0;
    let totalUnits = 0;
    let alertSitesCount = 0;

    for (const p of products) {
      if (p.isActive) activeCount += 1;
      totalUnits += totalVisibleStockByProduct.get(p.id) ?? 0;
      for (const loc of authorizedLocations) {
        const st = stockLookup.get(`${loc}_${p.id}`);
        if (!st) continue;
        const kind = evaluateStockAlertStatus(
          st.quantity,
          p.minStockThreshold,
          p.maxStockThreshold ?? null
        );
        if (kind !== 'normal') alertSitesCount += 1;
      }
    }
    return {
      totalArticles: products.length,
      activeCount,
      inactiveCount: products.length - activeCount,
      totalUnits,
      alertSitesCount,
    };
  }, [products, totalVisibleStockByProduct, authorizedLocations, stockLookup]);

  const filteredMovements = useMemo(() => {
    const q = search.trim().toLowerCase();
    return movements.filter((m) => {
      if (!canUserViewLocationStock(profile, m.locationId)) return false;
      if (movementSiteFilter !== 'all' && m.locationId !== movementSiteFilter) return false;
      if (
        q &&
        !m.productReference.toLowerCase().includes(q) &&
        !m.productName.toLowerCase().includes(q) &&
        !m.note.toLowerCase().includes(q) &&
        !m.performedByName.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [movements, profile, movementSiteFilter, search]);

  const filteredCategories = useMemo(() => {
    const q = search.trim().toLowerCase();
    return categories.filter((c) => {
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.description.toLowerCase().includes(q)
      );
    });
  }, [categories, search]);

  const viewingProductMovements = useMemo(() => {
    if (!viewingProduct) return [];
    return movements
      .filter(
        (m) =>
          m.productId === viewingProduct.id &&
          canUserViewLocationStock(profile, m.locationId)
      )
      .slice(0, 20);
  }, [viewingProduct, movements, profile]);

  const openCreateProductModal = () => {
    setModalError(null);
    setForm({
      name: '',
      characteristics: '',
      category: activeCategoryNames[0] || 'Général',
      unit: 'pièce',
      barcode: '',
      purchasePrice: '',
      sellingPrice: '',
      minStockThreshold: '7',
      maxStockThreshold: '10',
      minStockFormula: 'max_minus_offset',
      minStockOffset: String(DEFAULT_MIN_STOCK_OFFSET),
      initialDepotQuantity: '0',
    });
    setImageFile(null);
    setShowCreate(true);
  };

  const openEditProductModal = (p: Product) => {
    setModalError(null);
    setEditing(p);
    setEditImageFile(null);
    setEditForm({
      name: p.name,
      characteristics: p.characteristics ?? '',
      category: p.category || activeCategoryNames[0] || 'Général',
      unit: p.unit || 'pièce',
      barcode: p.barcode ?? '',
      purchasePrice: String(p.purchasePrice),
      sellingPrice: String(p.sellingPrice),
      minStockThreshold: String(p.minStockThreshold),
      maxStockThreshold:
        p.maxStockThreshold !== undefined && p.maxStockThreshold !== null
          ? String(p.maxStockThreshold)
          : '',
      minStockFormula: p.minStockFormula ?? 'custom',
      minStockOffset: String(p.minStockOffset ?? DEFAULT_MIN_STOCK_OFFSET),
      isActive: p.isActive,
    });
  };

  const openStockEntryModal = (preselectedProduct?: Product, preselectedLocation: LocationId = 'depot_principal') => {
    setModalError(null);
    const defaultProd = preselectedProduct ?? products.find((p) => p.isActive) ?? products[0] ?? null;
    setStockEntryForm({
      productId: defaultProd?.id ?? '',
      locationId: preselectedLocation,
      quantity: '1',
      note: '',
    });
    setShowStockEntryModal(true);
  };

  const handleCreateProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setModalError(null);
    setFeedback(null);
    try {
      const maxVal =
        form.maxStockThreshold.trim() === '' ? null : Number(form.maxStockThreshold);
      const offsetVal = Number(form.minStockOffset || DEFAULT_MIN_STOCK_OFFSET);
      const computedMin =
        form.minStockFormula === 'max_minus_offset' && maxVal !== null
          ? computeMinThresholdFromFormula(maxVal, offsetVal)
          : Number(form.minStockThreshold || 0);
      const initDepotQty = Math.max(0, Math.round(Number(form.initialDepotQuantity || 0)));

      const refCode = await createProductWithAutoRef(profile, {
        name: form.name,
        characteristics: form.characteristics,
        category: form.category,
        unit: form.unit,
        barcode: form.barcode || null,
        purchasePrice: Number(form.purchasePrice || 0),
        sellingPrice: Number(form.sellingPrice || 0),
        minStockThreshold: computedMin,
        maxStockThreshold: maxVal,
        minStockFormula: form.minStockFormula,
        minStockOffset: offsetVal,
        initialDepotQuantity: initDepotQty,
        imageFile,
      });
      setShowCreate(false);
      setImageFile(null);
      setFeedback({
        type: 'success',
        text: `Article ${refCode} (${form.name.trim()}) créé avec un stock initial Dépôt de ${initDepotQty} ${form.unit}.`,
      });
    } catch (err) {
      const msg = extractReadableErrorMessage(err, 'Erreur lors de la création.');
      setModalError(msg);
      setFeedback({ type: 'error', text: msg });
    } finally {
      setSaving(false);
    }
  };

  const handleSaveEditProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    setSaving(true);
    setModalError(null);
    setFeedback(null);
    try {
      const maxVal =
        editForm.maxStockThreshold.trim() === '' ? null : Number(editForm.maxStockThreshold);
      const offsetVal = Number(editForm.minStockOffset || DEFAULT_MIN_STOCK_OFFSET);
      const computedMin =
        editForm.minStockFormula === 'max_minus_offset' && maxVal !== null
          ? computeMinThresholdFromFormula(maxVal, offsetVal)
          : Number(editForm.minStockThreshold || 0);

      await updateProductDetails(profile, editing, {
        name: editForm.name,
        characteristics: editForm.characteristics,
        category: editForm.category,
        unit: editForm.unit,
        barcode: editForm.barcode || null,
        purchasePrice: Number(editForm.purchasePrice || 0),
        sellingPrice: Number(editForm.sellingPrice || 0),
        minStockThreshold: computedMin,
        maxStockThreshold: maxVal,
        minStockFormula: editForm.minStockFormula,
        minStockOffset: offsetVal,
        isActive: editForm.isActive,
        imageFile: editImageFile,
      });
      setEditing(null);
      setEditImageFile(null);
      setFeedback({
        type: 'success',
        text: `Article ${editing.reference} (« ${editForm.name.trim()} » · ${Number(editForm.sellingPrice || 0).toLocaleString('fr-FR')} FCFA) enregistré dans Firestore.`,
      });
    } catch (err) {
      const msg = extractReadableErrorMessage(err, 'Erreur lors de la modification.');
      setModalError(msg);
      setFeedback({ type: 'error', text: msg });
    } finally {
      setSaving(false);
    }
  };

  const openDeleteProductModal = (p: Product) => {
    setDeleteError(null);
    setDeleteTarget(p);
  };

  const handleConfirmDeleteProduct = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError(null);
    setFeedback(null);
    try {
      await deleteProductWithCleanup(profile, deleteTarget);
      if (viewingProduct?.id === deleteTarget.id) {
        setViewingProduct(null);
      }
      if (editing?.id === deleteTarget.id) {
        setEditing(null);
      }
      setFeedback({
        type: 'success',
        text: `Article ${deleteTarget.reference} (« ${deleteTarget.name} ») supprimé définitivement.`,
      });
      setDeleteTarget(null);
    } catch (err) {
      const msg = extractReadableErrorMessage(err, 'Erreur lors de la suppression de l’article.');
      setDeleteError(msg);
      setFeedback({ type: 'error', text: msg });
    } finally {
      setDeleting(false);
    }
  };

  const handleSubmitStockEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetProduct = products.find((p) => p.id === stockEntryForm.productId);
    if (!targetProduct) {
      setModalError('Veuillez sélectionner un article.');
      return;
    }
    const qty = Math.round(Number(stockEntryForm.quantity || 0));
    if (!Number.isFinite(qty) || qty <= 0) {
      setModalError('La quantité doit être supérieure à 0.');
      return;
    }

    setSaving(true);
    setModalError(null);
    setFeedback(null);
    try {
      const nextQty = await addStockEntry(profile, {
        locationId: stockEntryForm.locationId,
        product: {
          id: targetProduct.id,
          reference: targetProduct.reference,
          name: targetProduct.name,
        },
        quantity: qty,
        note: stockEntryForm.note,
      });
      setShowStockEntryModal(false);
      setFeedback({
        type: 'success',
        text: `Entrée de stock validée : +${qty} ${targetProduct.unit} pour « ${targetProduct.name} » sur ${LOCATION_LABELS[stockEntryForm.locationId]} (stock actuel : ${nextQty}).`,
      });
    } catch (err) {
      const msg = extractReadableErrorMessage(err, 'Erreur lors de l’entrée de stock.');
      setModalError(msg);
      setFeedback({ type: 'error', text: msg });
    } finally {
      setSaving(false);
    }
  };

  const handleImportFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportFileName(file.name);
    try {
      const buf = await file.arrayBuffer();
      const parsed = parseArticlesImportWorkbook(buf, activeCategoryNames[0] || 'Général');
      setImportParseResult(parsed);
    } catch (err) {
      setImportParseResult({
        validRows: [],
        errors: [
          {
            rowIndex: 1,
            message:
              err instanceof Error ? err.message : 'Impossible de lire le fichier Excel.',
          },
        ],
      });
    }
  };

  const handleConfirmExcelImport = async () => {
    if (!importParseResult || importParseResult.validRows.length === 0) return;
    setImporting(true);
    setFeedback(null);
    try {
      const res = await importProductsBatchFromExcel(
        profile,
        importParseResult.validRows,
        categories
      );
      setShowImportModal(false);
      setImportParseResult(null);
      setImportFileName('');
      setFeedback({
        type: 'success',
        text: `${res.importedCount} article(s) importé(s) avec succès (${res.firstRef} → ${res.lastRef}).`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erreur lors de l’import Excel.',
      });
    } finally {
      setImporting(false);
    }
  };

  const handleSaveCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      if (editingCategory) {
        await updateCategory(profile, editingCategory, {
          name: catForm.name,
          description: catForm.description,
          isActive: catForm.isActive,
        });
        setFeedback({ type: 'success', text: `Catégorie « ${catForm.name} » mise à jour.` });
      } else {
        await createCategory(profile, {
          name: catForm.name,
          description: catForm.description,
        });
        setFeedback({ type: 'success', text: `Catégorie « ${catForm.name} » créée.` });
      }
      setShowCategoryModal(false);
      setEditingCategory(null);
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erreur sur la catégorie.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleToggleCategoryStatus = async (cat: Category) => {
    setFeedback(null);
    try {
      await updateCategory(profile, cat, {
        name: cat.name,
        description: cat.description,
        isActive: !cat.isActive,
      });
      setFeedback({
        type: 'success',
        text: `Catégorie « ${cat.name} » ${!cat.isActive ? 'activée' : 'désactivée'}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Impossible de modifier le statut.',
      });
    }
  };

  const handleSubmitAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustTarget) return;
    setSaving(true);
    setModalError(null);
    setFeedback(null);
    try {
      const finalQty = await adjustSiteStock(profile, {
        locationId: adjustTarget.locationId,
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
        text: `Stock ajusté sur ${LOCATION_LABELS[adjustTarget.locationId]} pour ${adjustTarget.product.reference} → nouveau solde : ${finalQty} ${adjustTarget.product.unit}.`,
      });
      setAdjustTarget(null);
      setAdjustDelta('0');
      setAdjustNote('');
      setAllowNegativeOverride(false);
      setNegativeAuthReason('');
    } catch (err) {
      const msg = extractReadableErrorMessage(err, 'Erreur lors de l’ajustement du stock.');
      setModalError(msg);
      setFeedback({ type: 'error', text: msg });
    } finally {
      setSaving(false);
    }
  };

  const handleRestockDepot = async (e: React.FormEvent) => {
    e.preventDefault();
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
      setFeedback({
        type: 'success',
        text: `Approvisionnement +${restockQty} ${restockTarget.unit} enregistré au Dépôt principal.`,
      });
      setRestockTarget(null);
    } catch (err) {
      const msg = extractReadableErrorMessage(err, 'Erreur d’approvisionnement.');
      setModalError(msg);
      setFeedback({ type: 'error', text: msg });
    } finally {
      setSaving(false);
    }
  };

  // ============================================================================
  // TABLE COLUMNS
  // ============================================================================

  const catalogueColumns: DataColumn<Product>[] = [
    {
      key: 'ref',
      header: 'Référence',
      render: (p) => (
        <div>
          <span className="font-mono text-xs font-bold text-blue-800">{p.reference}</span>
          {p.barcode && (
            <p className="mt-0.5 flex items-center gap-1 font-mono text-[11px] text-slate-500">
              <Barcode className="h-3 w-3" />
              {p.barcode}
            </p>
          )}
        </div>
      ),
    },
    {
      key: 'name',
      header: 'Article & Caractéristiques',
      render: (p) => (
        <div className="flex items-center gap-3">
          {p.imageUrl ? (
            <img
              src={p.imageUrl}
              alt={p.name}
              referrerPolicy="no-referrer"
              className="h-10 w-10 rounded-lg border border-slate-200 object-cover shrink-0"
            />
          ) : (
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-slate-100 font-mono text-[11px] font-bold text-slate-500">
              {p.reference.slice(-3)}
            </div>
          )}
          <div className="min-w-0">
            <p className="font-semibold text-slate-900">{p.name}</p>
            <p className="text-xs text-slate-500">
              {p.category} · {p.unit} · Créé le {formatDateFR(p.createdAt)}
            </p>
            {p.characteristics && (
              <p className="mt-0.5 max-w-xs truncate text-[11px] text-slate-500">
                {p.characteristics}
              </p>
            )}
          </div>
        </div>
      ),
    },
    {
      key: 'purchase',
      header: 'Prix achat',
      align: 'right',
      render: (p) => <span className="font-mono text-xs">{formatFCFA(p.purchasePrice)}</span>,
    },
    {
      key: 'selling',
      header: 'Prix vente',
      align: 'right',
      render: (p) => <span className="font-mono font-semibold">{formatFCFA(p.sellingPrice)}</span>,
    },
    {
      key: 'thresholds',
      header: 'Seuils Min / Max',
      align: 'right',
      render: (p) => (
        <span className="font-mono text-xs text-slate-600">
          {p.minStockThreshold} / {p.maxStockThreshold ? p.maxStockThreshold : '—'}
        </span>
      ),
    },
    {
      key: 'stock',
      header: 'Stock total',
      align: 'right',
      render: (p) => {
        const totalVisible = totalVisibleStockByProduct.get(p.id) ?? 0;
        return (
          <div className="text-right">
            <span className="font-mono font-semibold text-slate-900 tabular-nums">
              {totalVisible} {p.unit}
            </span>
          </div>
        );
      },
    },
    {
      key: 'status',
      header: 'Statut',
      render: (p) => (
        <span
          className={`inline-flex rounded-full px-2 py-0.5 text-xs font-semibold ${
            p.isActive ? 'bg-blue-50 text-blue-700' : 'bg-red-50 text-red-600'
          }`}
        >
          {p.isActive ? 'Actif' : 'Inactif'}
        </span>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (p: Product) => (
        <div className="flex items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={() => setViewingProduct(p)}
            className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-800 hover:bg-blue-100"
          >
            <Eye className="h-3.5 w-3.5" />
            Fiche
          </button>
          {canManage && (
            <>
              <button
                type="button"
                onClick={() => openStockEntryModal(p, 'depot_principal')}
                className="inline-flex items-center gap-1 rounded-md border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
              >
                <PackagePlus className="h-3.5 w-3.5" />
                + Stock
              </button>
              <button
                type="button"
                onClick={() => openEditProductModal(p)}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <Edit2 className="h-3.5 w-3.5" />
                Modifier
              </button>
              <button
                type="button"
                onClick={() => openDeleteProductModal(p)}
                className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-red-50 px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-100"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Supprimer
              </button>
            </>
          )}
        </div>
      ),
    },
  ];

  const stockMatrixColumns: DataColumn<Product>[] = [
    {
      key: 'ref',
      header: 'Référence',
      render: (p) => <span className="font-mono text-xs font-bold text-blue-800">{p.reference}</span>,
    },
    {
      key: 'name',
      header: 'Article',
      render: (p) => (
        <div>
          <p className="font-semibold text-slate-900">{p.name}</p>
          <p className="text-xs text-slate-500">
            {p.category} · Min {p.minStockThreshold} / Max {p.maxStockThreshold ?? '—'}
          </p>
        </div>
      ),
    },
    ...authorizedLocations.map((loc): DataColumn<Product> => ({
      key: loc,
      header: LOCATION_LABELS[loc],
      align: 'right',
      render: (p) => {
        const st = stockLookup.get(`${loc}_${p.id}`);
        const qty = st?.quantity ?? 0;
        const status = evaluateStockAlertStatus(
          qty,
          p.minStockThreshold,
          p.maxStockThreshold ?? null
        );
        const badge = ALERT_BADGE_STYLES[status];
        return (
          <div className="inline-flex flex-col items-end gap-0.5">
            <span
              className={`font-mono text-sm font-bold tabular-nums ${
                status === 'rupture' || status === 'sous_seuil_min'
                  ? 'text-red-600'
                  : status === 'stock_faible'
                    ? 'text-amber-700'
                    : status === 'surstock_max'
                      ? 'text-blue-800'
                      : 'text-slate-900'
              }`}
            >
              {qty} {p.unit}
            </span>
            {st?.reservedQuantity ? (
              <span className="font-mono text-[10px] text-slate-500">
                ({st.reservedQuantity} en transit)
              </span>
            ) : null}
            <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${badge.className}`}>
              {badge.label}
            </span>
          </div>
        );
      },
    })),
    {
      key: 'total',
      header: 'Stock total',
      align: 'right',
      render: (p) => (
        <span className="font-mono text-sm font-extrabold text-slate-900 tabular-nums">
          {totalVisibleStockByProduct.get(p.id) ?? 0} {p.unit}
        </span>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (p) => (
        <div className="flex items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={() => setViewingProduct(p)}
            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <Eye className="h-3.5 w-3.5" />
            Fiche
          </button>
          {canManage && (
            <>
              <button
                type="button"
                onClick={() => openStockEntryModal(p, 'depot_principal')}
                className="inline-flex items-center gap-1 rounded-md border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
              >
                <PackagePlus className="h-3.5 w-3.5" />
                + Stock
              </button>
              <button
                type="button"
                onClick={() => {
                  setModalError(null);
                  setAdjustTarget({ product: p, locationId: 'depot_principal' });
                  setAdjustDelta('0');
                  setAdjustNote('');
                  setAllowNegativeOverride(false);
                  setNegativeAuthReason('');
                }}
                className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-800 hover:bg-blue-100"
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                Ajuster
              </button>
            </>
          )}
        </div>
      ),
    },
  ];

  const movementColumns: DataColumn<StockMovement>[] = [
    {
      key: 'date',
      header: 'Horodatage',
      render: (m) => <span className="font-mono text-xs">{formatDateTimeFR(m.createdAt)}</span>,
    },
    {
      key: 'product',
      header: 'Article',
      render: (m) => (
        <div>
          <span className="font-mono text-xs font-bold text-blue-800">{m.productReference}</span>
          <p className="text-xs font-semibold text-slate-900">{m.productName}</p>
        </div>
      ),
    },
    {
      key: 'site',
      header: 'Emplacement & Type',
      render: (m) => (
        <div>
          <p className="text-xs font-semibold text-slate-800">{LOCATION_LABELS[m.locationId]}</p>
          <p className="text-xs text-slate-500">{MOVEMENT_LABELS[m.type]}</p>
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
      render: (m) => (
        <span className="font-mono text-xs text-slate-700">
          {m.balanceBefore} → <strong className="text-slate-900">{m.balanceAfter}</strong>
        </span>
      ),
    },
    {
      key: 'actor',
      header: 'Opérateur & Motif',
      render: (m) => (
        <div className="text-xs">
          <p className="font-medium text-slate-800">{m.performedByName}</p>
          <p className="text-slate-500">{m.note}</p>
        </div>
      ),
    },
  ];

  const categoryColumns: DataColumn<Category>[] = [
    {
      key: 'name',
      header: 'Catégorie',
      render: (c) => (
        <div>
          <p className="font-semibold text-slate-900">{c.name}</p>
          <p className="text-xs text-slate-500">{c.description || 'Aucune description'}</p>
        </div>
      ),
    },
    {
      key: 'count',
      header: 'Articles associés',
      align: 'right',
      render: (c) => (
        <span className="font-mono text-xs font-semibold text-slate-800">
          {productCountByCategory.get(c.name) ?? 0}
        </span>
      ),
    },
    {
      key: 'created',
      header: 'Créée le',
      render: (c) => <span className="font-mono text-xs">{formatDateFR(c.createdAt)}</span>,
    },
    {
      key: 'status',
      header: 'Statut',
      render: (c) => (
        <span
          className={`inline-flex rounded-full px-2 py-0.5 text-xs font-semibold ${
            c.isActive ? 'bg-blue-50 text-blue-700' : 'bg-red-50 text-red-600'
          }`}
        >
          {c.isActive ? 'Active' : 'Désactivée'}
        </span>
      ),
    },
    ...(canManage
      ? ([
          {
            key: 'actions',
            header: 'Actions',
            align: 'right',
            render: (c: Category) => (
              <div className="flex items-center justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setEditingCategory(c);
                    setCatForm({
                      name: c.name,
                      description: c.description,
                      isActive: c.isActive,
                    });
                    setShowCategoryModal(true);
                  }}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <Edit2 className="h-3.5 w-3.5" />
                  Modifier
                </button>
                <button
                  type="button"
                  onClick={() => void handleToggleCategoryStatus(c)}
                  className={`rounded-md border px-2.5 py-1 text-xs font-semibold ${
                    c.isActive
                      ? 'border-red-200 bg-red-50 text-red-600 hover:bg-red-100'
                      : 'border-blue-200 bg-blue-50 text-blue-800 hover:bg-blue-100'
                  }`}
                >
                  {c.isActive ? 'Désactiver' : 'Réactiver'}
                </button>
              </div>
            ),
          },
        ] as DataColumn<Category>[])
      : []),
  ];

  // Computed current stock for adjustTarget modal
  const currentAdjustQty = adjustTarget
    ? getSiteQty(adjustTarget.product.id, adjustTarget.locationId)
    : 0;
  const parsedDelta = Number(adjustDelta || 0);
  const projectedQty = currentAdjustQty + (Number.isFinite(parsedDelta) ? Math.round(parsedDelta) : 0);

  const createPreviewMin =
    form.minStockFormula === 'max_minus_offset'
      ? computeMinThresholdFromFormula(
          form.maxStockThreshold.trim() === '' ? null : Number(form.maxStockThreshold),
          Number(form.minStockOffset || DEFAULT_MIN_STOCK_OFFSET)
        )
      : Number(form.minStockThreshold || 0);

  const editPreviewMin =
    editForm.minStockFormula === 'max_minus_offset'
      ? computeMinThresholdFromFormula(
          editForm.maxStockThreshold.trim() === '' ? null : Number(editForm.maxStockThreshold),
          Number(editForm.minStockOffset || DEFAULT_MIN_STOCK_OFFSET)
        )
      : Number(editForm.minStockThreshold || 0);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Articles & Stocks multi-sites"
        description="Catalogue des articles (ART-000001), catégories, seuils configurables, import/export Excel & PDF et suivi indépendant des 3 emplacements."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {tab !== 'categories' && (
              <>
                <button
                  type="button"
                  onClick={() =>
                    exportArticlesAndStocksToExcel({
                      products: filteredProducts,
                      stocks,
                      movements: filteredMovements,
                      authorizedLocations,
                    })
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                >
                  <FileSpreadsheet className="h-4 w-4 text-emerald-700" />
                  Exporter Excel
                </button>
                <button
                  type="button"
                  onClick={() => setShowPdfPreview(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                >
                  <Printer className="h-4 w-4 text-blue-700" />
                  Exporter PDF (A4)
                </button>
              </>
            )}
            {canManage && tab !== 'categories' && (
              <button
                type="button"
                onClick={() => {
                  setImportParseResult(null);
                  setImportFileName('');
                  setShowImportModal(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-semibold text-blue-800 hover:bg-blue-100 whitespace-nowrap"
              >
                <Upload className="h-4 w-4" />
                Importer Excel
              </button>
            )}
            {canManage && tab === 'categories' && (
              <button
                type="button"
                onClick={() => {
                  setEditingCategory(null);
                  setCatForm({ name: '', description: '', isActive: true });
                  setShowCategoryModal(true);
                }}
                className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 whitespace-nowrap"
              >
                <FolderPlus className="h-4 w-4" />
                Nouvelle catégorie
              </button>
            )}
            {canManage && tab !== 'categories' && (
              <button
                type="button"
                onClick={() => openStockEntryModal()}
                disabled={products.length === 0}
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50 whitespace-nowrap"
              >
                <PackagePlus className="h-4 w-4" />
                Entrée de stock
              </button>
            )}
            {canManage && tab !== 'categories' && (
              <button
                type="button"
                onClick={openCreateProductModal}
                className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 whitespace-nowrap"
              >
                <Plus className="h-4 w-4" />
                Nouvel article
              </button>
            )}
          </div>
        }
      />

      {/* Bandeau KPI synthétique */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-semibold text-slate-500">Articles catalogue</p>
          <p className="mt-1.5 font-mono text-xl font-bold text-slate-900 tabular-nums">
            {kpiSummary.totalArticles}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-semibold text-slate-500">Actifs / Inactifs</p>
          <p className="mt-1.5 font-mono text-xl font-bold text-blue-800 tabular-nums">
            {kpiSummary.activeCount} <span className="text-sm font-normal text-slate-400">/ {kpiSummary.inactiveCount}</span>
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-semibold text-slate-500">Stock total ({authorizedLocations.length} site(s))</p>
          <p className="mt-1.5 font-mono text-xl font-bold text-slate-900 tabular-nums">
            {kpiSummary.totalUnits.toLocaleString('fr-FR')} unités
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-semibold text-slate-500">Alertes multi-sites</p>
          <p className="mt-1.5 font-mono text-xl font-bold text-red-600 tabular-nums">
            {kpiSummary.alertSitesCount}
          </p>
        </div>
      </div>

      {/* Onglets du module Articles & Stocks */}
      <div className="flex flex-wrap items-center gap-1 rounded-xl border border-slate-200 bg-white p-1.5">
        {(
          [
            { id: 'catalogue', label: `Catalogue (${products.length})` },
            { id: 'stocks', label: 'Stocks par emplacement' },
            { id: 'movements', label: `Mouvements (${filteredMovements.length})` },
            { id: 'categories', label: `Catégories (${categories.length})` },
          ] as Array<{ id: ArticlesTab; label: string }>
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
            className={`rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
              tab === item.id
                ? 'bg-blue-700 text-white'
                : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            {item.label}
          </button>
        ))}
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

      {tab === 'catalogue' && (
        <DataTable
          data={filteredProducts}
          columns={catalogueColumns}
          keyExtractor={(p) => p.id}
          loading={loading}
          searchValue={search}
          onSearchChange={setSearch}
          searchPlaceholder="Rechercher par référence, nom, code-barres ou caractéristiques..."
          emptyTitle="Aucun article enregistré"
          emptyDescription="Les articles créés apparaîtront ici avec leur référence automatique."
          emptyAction={
            canManage ? (
              <button
                type="button"
                onClick={openCreateProductModal}
                className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800"
              >
                <PackagePlus className="h-4 w-4" />
                Ajouter un article
              </button>
            ) : undefined
          }
          filterToolbar={
            <>
              <select
                aria-label="Catégorie"
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700"
              >
                <option value="all">Toutes catégories</option>
                {filterCategoryOptions.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <select
                aria-label="Statut"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as 'all' | 'active' | 'inactive')}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700"
              >
                <option value="all">Tous statuts</option>
                <option value="active">Actifs uniquement</option>
                <option value="inactive">Inactifs uniquement</option>
              </select>
            </>
          }
        />
      )}

      {tab === 'stocks' && (
        <DataTable
          data={filteredStockProducts}
          columns={stockMatrixColumns}
          keyExtractor={(p) => p.id}
          loading={loading}
          searchValue={search}
          onSearchChange={setSearch}
          searchPlaceholder="Rechercher un article par référence ou désignation..."
          emptyTitle="Aucun article à afficher"
          emptyDescription="Ajoutez des articles au catalogue ou ajustez les filtres d'alerte."
          filterToolbar={
            <>
              <select
                aria-label="Catégorie"
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700"
              >
                <option value="all">Toutes catégories</option>
                {filterCategoryOptions.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <select
                aria-label="État d’alerte stock"
                value={stockAlertFilter}
                onChange={(e) => setStockAlertFilter(e.target.value as 'all' | StockAlertKind)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700"
              >
                <option value="all">Tous états de stock (5 niveaux)</option>
                <option value="normal">{STOCK_ALERT_LABELS.normal}</option>
                <option value="stock_faible">{STOCK_ALERT_LABELS.stock_faible}</option>
                <option value="sous_seuil_min">{STOCK_ALERT_LABELS.sous_seuil_min}</option>
                <option value="rupture">{STOCK_ALERT_LABELS.rupture}</option>
                <option value="surstock_max">{STOCK_ALERT_LABELS.surstock_max}</option>
              </select>
            </>
          }
        />
      )}

      {tab === 'movements' && (
        <DataTable
          data={filteredMovements}
          columns={movementColumns}
          keyExtractor={(m) => m.id}
          loading={loading}
          searchValue={search}
          onSearchChange={setSearch}
          searchPlaceholder="Rechercher par référence, article, opérateur ou note..."
          emptyTitle="Aucun mouvement de stock"
          emptyDescription="Toutes les entrées, transferts, ventes et ajustements apparaissent ici."
          filterToolbar={
            authorizedLocations.length > 1 ? (
              <select
                aria-label="Emplacement"
                value={movementSiteFilter}
                onChange={(e) => setMovementSiteFilter(e.target.value as 'all' | LocationId)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700"
              >
                <option value="all">Tous sites autorisés</option>
                {authorizedLocations.map((loc) => (
                  <option key={loc} value={loc}>
                    {LOCATION_LABELS[loc]}
                  </option>
                ))}
              </select>
            ) : undefined
          }
        />
      )}

      {tab === 'categories' && (
        <DataTable
          data={filteredCategories}
          columns={categoryColumns}
          keyExtractor={(c) => c.id}
          loading={loading}
          searchValue={search}
          onSearchChange={setSearch}
          searchPlaceholder="Rechercher une catégorie..."
          emptyTitle="Aucune catégorie créée"
          emptyDescription="Créez vos catégories d’articles pour structurer le catalogue."
          emptyAction={
            canManage ? (
              <button
                type="button"
                onClick={() => {
                  setEditingCategory(null);
                  setCatForm({ name: '', description: '', isActive: true });
                  setShowCategoryModal(true);
                }}
                className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800"
              >
                <Layers className="h-4 w-4" />
                Créer une catégorie
              </button>
            ) : undefined
          }
        />
      )}

      {/* ===================================================================== */}
      {/* MODAL : CRÉATION D'ARTICLE                                            */}
      {/* ===================================================================== */}
      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto">
          <div className="my-8 w-full max-w-xl rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">Nouvel article</h3>
                <p className="text-xs text-slate-500">
                  La référence unique <span className="font-mono font-semibold">ART-000001</span> est
                  générée automatiquement côté serveur.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleCreateProduct} className="mt-4 space-y-3.5">
              {modalError && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
                  {modalError}
                </div>
              )}
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Nom de l’article (nomART) *
                </label>
                <input
                  type="text"
                  required
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Caractéristiques (caractART)
                </label>
                <textarea
                  rows={2}
                  maxLength={600}
                  value={form.characteristics}
                  onChange={(e) => setForm({ ...form, characteristics: e.target.value })}
                  placeholder="Dimensions, capacité, couleur, marque, conditionnement..."
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    Catégorie (catART) *
                  </label>
                  <select
                    required
                    value={form.category}
                    onChange={(e) => setForm({ ...form, category: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    {activeCategoryNames.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">Unité *</label>
                  <input
                    type="text"
                    required
                    value={form.unit}
                    onChange={(e) => setForm({ ...form, unit: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    Code-barres (facultatif)
                  </label>
                  <input
                    type="text"
                    maxLength={64}
                    value={form.barcode}
                    onChange={(e) => setForm({ ...form, barcode: e.target.value })}
                    placeholder="EAN / Code interne"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    Prix d’achat (prixACHT · FCFA) *
                  </label>
                  <input
                    type="number"
                    min="0"
                    required
                    value={form.purchasePrice}
                    onChange={(e) => setForm({ ...form, purchasePrice: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    Prix de vente (prixVENT · FCFA) *
                  </label>
                  <input
                    type="number"
                    min="0"
                    required
                    value={form.sellingPrice}
                    onChange={(e) => setForm({ ...form, sellingPrice: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                  />
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="text-xs font-semibold text-slate-700">
                    Formule du seuil minimum (qteMin)
                  </label>
                  <select
                    aria-label="Formule qteMin"
                    value={form.minStockFormula}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        minStockFormula: e.target.value as MinStockFormulaMode,
                      })
                    }
                    className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700"
                  >
                    <option value="max_minus_offset">
                      Automatique : qteMin = max(0, qteMax − écart)
                    </option>
                    <option value="custom">Personnalisé (saisie manuelle)</option>
                  </select>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">
                      Seuil maximum (qteMax)
                    </label>
                    <input
                      type="number"
                      min="0"
                      placeholder="Ex. 10"
                      value={form.maxStockThreshold}
                      onChange={(e) => setForm({ ...form, maxStockThreshold: e.target.value })}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm"
                    />
                  </div>
                  {form.minStockFormula === 'max_minus_offset' && (
                    <div>
                      <label className="block text-xs font-semibold text-slate-700">
                        Écart formule
                      </label>
                      <input
                        type="number"
                        min="0"
                        value={form.minStockOffset}
                        onChange={(e) => setForm({ ...form, minStockOffset: e.target.value })}
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm"
                      />
                    </div>
                  )}
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">
                      Seuil min (qteMin) *
                    </label>
                    <input
                      type="number"
                      min="0"
                      required
                      readOnly={form.minStockFormula === 'max_minus_offset'}
                      value={
                        form.minStockFormula === 'max_minus_offset'
                          ? String(createPreviewMin)
                          : form.minStockThreshold
                      }
                      onChange={(e) => setForm({ ...form, minStockThreshold: e.target.value })}
                      className={`mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm ${
                        form.minStockFormula === 'max_minus_offset'
                          ? 'bg-slate-100 text-slate-700'
                          : 'bg-white'
                      }`}
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">
                      Stock initial Dépôt
                    </label>
                    <input
                      type="number"
                      min="0"
                      required
                      value={form.initialDepotQuantity}
                      onChange={(e) => setForm({ ...form, initialDepotQuantity: e.target.value })}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm"
                    />
                  </div>
                </div>
                <p className="text-[11px] text-slate-500">
                  {form.minStockFormula === 'max_minus_offset'
                    ? `Calcul appliqué : qteMin = max(0, ${form.maxStockThreshold || 0} − ${form.minStockOffset || 0}) = ${createPreviewMin} (protection anti-négatif active).`
                    : 'Mode manuel : saisissez directement un seuil minimum ≥ 0.'}
                </p>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Image article (facultative)
                </label>
                <input
                  type="file"
                  accept="image/*"
                  onChange={(e) => setImageFile(e.target.files?.[0] ?? null)}
                  className="mt-1 block w-full text-xs text-slate-600 file:mr-3 file:rounded-lg file:border-0 file:bg-blue-50 file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-blue-700"
                />
              </div>

              <div className="flex justify-end gap-3 border-t border-slate-200 pt-4">
                <button
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
                >
                  {saving ? 'Création...' : 'Créer l’article'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL : MODIFICATION D'ARTICLE                                        */}
      {/* ===================================================================== */}
      {editing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto">
          <div className="my-8 w-full max-w-xl rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Modifier {editing.reference}
                </h3>
                <p className="text-xs text-slate-500">
                  Créé le {formatDateFR(editing.createdAt)} · Référence verrouillée
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleSaveEditProduct} className="mt-4 space-y-3.5">
              {modalError && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
                  {modalError}
                </div>
              )}
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Nom de l’article (nomART) *
                </label>
                <input
                  type="text"
                  required
                  value={editForm.name}
                  onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Caractéristiques (caractART)
                </label>
                <textarea
                  rows={2}
                  maxLength={600}
                  value={editForm.characteristics}
                  onChange={(e) => setEditForm({ ...editForm, characteristics: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700">Catégorie *</label>
                  <select
                    required
                    value={editForm.category}
                    onChange={(e) => setEditForm({ ...editForm, category: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    {Array.from(new Set([...activeCategoryNames, editForm.category])).map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">Unité *</label>
                  <input
                    type="text"
                    required
                    value={editForm.unit}
                    onChange={(e) => setEditForm({ ...editForm, unit: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">Code-barres</label>
                  <input
                    type="text"
                    maxLength={64}
                    value={editForm.barcode}
                    onChange={(e) => setEditForm({ ...editForm, barcode: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    Prix achat (FCFA) *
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
                    Prix vente (FCFA) *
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

              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="text-xs font-semibold text-slate-700">
                    Formule du seuil minimum (qteMin)
                  </label>
                  <select
                    aria-label="Formule qteMin édition"
                    value={editForm.minStockFormula}
                    onChange={(e) =>
                      setEditForm({
                        ...editForm,
                        minStockFormula: e.target.value as MinStockFormulaMode,
                      })
                    }
                    className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700"
                  >
                    <option value="max_minus_offset">
                      Automatique : qteMin = max(0, qteMax − écart)
                    </option>
                    <option value="custom">Personnalisé (saisie manuelle)</option>
                  </select>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">
                      Seuil max (qteMax)
                    </label>
                    <input
                      type="number"
                      min="0"
                      placeholder="Optionnel"
                      value={editForm.maxStockThreshold}
                      onChange={(e) =>
                        setEditForm({ ...editForm, maxStockThreshold: e.target.value })
                      }
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm"
                    />
                  </div>
                  {editForm.minStockFormula === 'max_minus_offset' && (
                    <div>
                      <label className="block text-xs font-semibold text-slate-700">
                        Écart formule
                      </label>
                      <input
                        type="number"
                        min="0"
                        value={editForm.minStockOffset}
                        onChange={(e) =>
                          setEditForm({ ...editForm, minStockOffset: e.target.value })
                        }
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm"
                      />
                    </div>
                  )}
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">
                      Seuil min (qteMin) *
                    </label>
                    <input
                      type="number"
                      min="0"
                      required
                      readOnly={editForm.minStockFormula === 'max_minus_offset'}
                      value={
                        editForm.minStockFormula === 'max_minus_offset'
                          ? String(editPreviewMin)
                          : editForm.minStockThreshold
                      }
                      onChange={(e) =>
                        setEditForm({ ...editForm, minStockThreshold: e.target.value })
                      }
                      className={`mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm ${
                        editForm.minStockFormula === 'max_minus_offset'
                          ? 'bg-slate-100 text-slate-700'
                          : 'bg-white'
                      }`}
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
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Remplacer l’image (optionnel)
                </label>
                <input
                  type="file"
                  accept="image/*"
                  onChange={(e) => setEditImageFile(e.target.files?.[0] ?? null)}
                  className="mt-1 block w-full text-xs text-slate-600 file:mr-3 file:rounded-lg file:border-0 file:bg-blue-50 file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-blue-700"
                />
              </div>

              <div className="flex justify-end gap-3 border-t border-slate-200 pt-4">
                <button
                  type="button"
                  onClick={() => setEditing(null)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
                >
                  {saving ? 'Enregistrement...' : 'Enregistrer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL : FICHE ARTICLE COMPLÈTE ("CONSULTER SA FICHE")                 */}
      {/* ===================================================================== */}
      {viewingProduct && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto">
          <div className="my-8 w-full max-w-3xl rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-start justify-between border-b border-slate-200 pb-4">
              <div className="flex items-center gap-4">
                {viewingProduct.imageUrl ? (
                  <img
                    src={viewingProduct.imageUrl}
                    alt={viewingProduct.name}
                    referrerPolicy="no-referrer"
                    className="h-16 w-16 rounded-xl border border-slate-200 object-cover shrink-0"
                  />
                ) : (
                  <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-slate-100 font-mono text-sm font-bold text-blue-800">
                    {viewingProduct.reference}
                  </div>
                )}
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-bold text-blue-800">
                      {viewingProduct.reference}
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                        viewingProduct.isActive
                          ? 'bg-blue-50 text-blue-700'
                          : 'bg-red-50 text-red-600'
                      }`}
                    >
                      {viewingProduct.isActive ? 'Actif' : 'Inactif'}
                    </span>
                    {viewingProduct.barcode && (
                      <span className="inline-flex items-center gap-1 rounded bg-slate-100 px-2 py-0.5 font-mono text-[11px] text-slate-700">
                        <Barcode className="h-3 w-3" />
                        {viewingProduct.barcode}
                      </span>
                    )}
                  </div>
                  <h3 className="mt-1 text-lg font-bold text-slate-900">{viewingProduct.name}</h3>
                  <p className="text-xs text-slate-500">
                    Catégorie : <strong className="text-slate-700">{viewingProduct.category}</strong> ·
                    Unité : <strong className="text-slate-700">{viewingProduct.unit}</strong> · Créé le{' '}
                    {formatDateFR(viewingProduct.createdAt)}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setViewingProduct(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 space-y-5">
              {/* Caractéristiques & Prix */}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5">
                  <p className="text-xs font-bold uppercase tracking-wide text-slate-500">
                    Caractéristiques (caractART)
                  </p>
                  <p className="mt-1.5 text-sm text-slate-800 whitespace-pre-line">
                    {viewingProduct.characteristics || 'Aucune caractéristique renseignée.'}
                  </p>
                </div>
                <div className="grid grid-cols-2 gap-3 rounded-lg border border-slate-200 bg-white p-3.5">
                  <div>
                    <p className="text-xs text-slate-500">Prix d’achat (prixACHT)</p>
                    <p className="mt-0.5 font-mono text-base font-bold text-slate-900">
                      {formatFCFA(viewingProduct.purchasePrice)}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-slate-500">Prix de vente (prixVENT)</p>
                    <p className="mt-0.5 font-mono text-base font-bold text-blue-800">
                      {formatFCFA(viewingProduct.sellingPrice)}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-slate-500">Marge unitaire</p>
                    <p className="mt-0.5 font-mono text-sm font-semibold text-slate-800">
                      {formatFCFA(viewingProduct.sellingPrice - viewingProduct.purchasePrice)}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-slate-500">Seuils configurés</p>
                    <p className="mt-0.5 font-mono text-sm font-semibold text-slate-800">
                      Min {viewingProduct.minStockThreshold} / Max{' '}
                      {viewingProduct.maxStockThreshold ?? 'Non défini'}
                    </p>
                  </div>
                </div>
              </div>

              {/* Stocks indépendants par emplacement */}
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <h4 className="text-xs font-bold uppercase tracking-wide text-slate-500">
                      Stock indépendant par emplacement
                    </h4>
                    <span className="rounded-md border border-blue-200 bg-blue-50 px-2 py-0.5 font-mono text-xs font-bold text-blue-800">
                      Stock total : {totalVisibleStockByProduct.get(viewingProduct.id) ?? 0}{' '}
                      {viewingProduct.unit}
                    </span>
                  </div>
                  {canManage && (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setModalError(null);
                          setRestockTarget(viewingProduct);
                          setRestockQty('10');
                          setRestockNote('Approvisionnement Dépôt depuis fiche article');
                        }}
                        className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-800 hover:bg-blue-100"
                      >
                        <TrendingUp className="h-3.5 w-3.5" />
                        Approvisionner Dépôt
                      </button>
                      <button
                        type="button"
                        onClick={() => openDeleteProductModal(viewingProduct)}
                        className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-red-50 px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-100"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Supprimer
                      </button>
                    </div>
                  )}
                </div>
                <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-3">
                  {buildIndependentSiteStocksSummary(viewingProduct, stocks, profile).map(
                    (site) => {
                      if (!site.authorized) {
                        return (
                          <div
                            key={site.locationId}
                            className="rounded-lg border border-slate-200 bg-slate-50 p-3 opacity-60"
                          >
                            <p className="text-xs font-semibold text-slate-500">
                              {LOCATION_LABELS[site.locationId]}
                            </p>
                            <p className="mt-1 text-xs text-slate-400">Accès restreint</p>
                          </div>
                        );
                      }
                      const badge = ALERT_BADGE_STYLES[site.alertKind];
                      return (
                        <div
                          key={site.locationId}
                          className="rounded-lg border border-slate-200 bg-white p-3"
                        >
                          <div className="flex items-center justify-between">
                            <p className="text-xs font-semibold text-slate-700">
                              {LOCATION_LABELS[site.locationId]}
                            </p>
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${badge.className}`}
                            >
                              {badge.label}
                            </span>
                          </div>
                          <p className="mt-1.5 font-mono text-xl font-bold text-slate-900">
                            {site.quantity} {viewingProduct.unit}
                          </p>
                          {site.reservedQuantity > 0 && (
                            <p className="font-mono text-[11px] text-slate-500">
                              +{site.reservedQuantity} en transit
                            </p>
                          )}
                          {canManage && (
                            <button
                              type="button"
                              onClick={() => {
                                setModalError(null);
                                setAdjustTarget({
                                  product: viewingProduct,
                                  locationId: site.locationId,
                                });
                                setAdjustDelta('0');
                                setAdjustNote('');
                                setAllowNegativeOverride(false);
                                setNegativeAuthReason('');
                              }}
                              className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-blue-700 hover:underline"
                            >
                              <SlidersHorizontal className="h-3 w-3" />
                              Ajuster ce site
                            </button>
                          )}
                        </div>
                      );
                    }
                  )}
                </div>
              </div>

              {/* Historique des mouvements de l'article */}
              <div>
                <h4 className="text-xs font-bold uppercase tracking-wide text-slate-500">
                  Derniers mouvements de cet article ({viewingProductMovements.length})
                </h4>
                <div className="mt-2 max-h-52 overflow-y-auto rounded-lg border border-slate-200 divide-y divide-slate-100">
                  {viewingProductMovements.length === 0 ? (
                    <p className="px-4 py-5 text-center text-xs text-slate-500">
                      Aucun mouvement enregistré pour cet article sur vos emplacements autorisés.
                    </p>
                  ) : (
                    viewingProductMovements.map((m) => (
                      <div
                        key={m.id}
                        className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs"
                      >
                        <div>
                          <p className="font-semibold text-slate-900">
                            {MOVEMENT_LABELS[m.type]} · {LOCATION_LABELS[m.locationId]}
                          </p>
                          <p className="text-slate-500">
                            {formatDateTimeFR(m.createdAt)} · {m.performedByName} · {m.note}
                          </p>
                        </div>
                        <div className="text-right font-mono">
                          <span
                            className={`font-bold ${
                              m.quantityDelta >= 0 ? 'text-blue-700' : 'text-red-600'
                            }`}
                          >
                            {m.quantityDelta > 0 ? `+${m.quantityDelta}` : m.quantityDelta}
                          </span>
                          <p className="text-[11px] text-slate-500">
                            {m.balanceBefore} → {m.balanceAfter}
                          </p>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL : AJUSTEMENT DE STOCK PAR EMPLACEMENT (ANTI-STOCK NÉGATIF)      */}
      {/* ===================================================================== */}
      {adjustTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">Ajustement de stock</h3>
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
              <div>
                <label className="block text-xs font-semibold text-slate-700">Emplacement *</label>
                <select
                  value={adjustTarget.locationId}
                  onChange={(e) =>
                    setAdjustTarget({
                      ...adjustTarget,
                      locationId: e.target.value as LocationId,
                    })
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  <option value="depot_principal">Dépôt principal</option>
                  <option value="boutique_1">Boutique 1</option>
                  <option value="boutique_2">Boutique 2</option>
                </select>
                <p className="mt-1 font-mono text-xs text-slate-600">
                  Solde actuel : <strong>{currentAdjustQty}</strong> {adjustTarget.product.unit}
                </p>
              </div>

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
                    projectedQty < 0 ? 'text-red-600' : 'text-blue-800'
                  }`}
                >
                  Solde projeté : {projectedQty} {adjustTarget.product.unit}
                </p>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Motif de l’ajustement *
                </label>
                <input
                  type="text"
                  required
                  minLength={3}
                  value={adjustNote}
                  onChange={(e) => setAdjustNote(e.target.value)}
                  placeholder="Ex. Régularisation inventaire, casse, retour client..."
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              {projectedQty < 0 && (
                <div className="rounded-lg border border-red-200 bg-red-50 p-3 space-y-2">
                  <div className="flex items-start gap-2 text-xs text-red-700">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>
                      Le stock projeté est négatif ({projectedQty}). Aucun stock ne peut devenir
                      négatif sans autorisation explicite du Super Administrateur.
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
                        Autoriser exceptionnellement le stock négatif (Super Admin)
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
                  {saving ? 'Validation...' : 'Valider ajustement'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL : APPROVISIONNER LE DÉPÔT                                       */}
      {/* ===================================================================== */}
      {restockTarget && (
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
            <form onSubmit={handleRestockDepot} className="mt-4 space-y-3.5">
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
                <label className="block text-xs font-semibold text-slate-700">Note / Bon de livraison</label>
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
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  {saving ? 'Enregistrement...' : 'Valider l’entrée'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL : ENTRÉE DE STOCK MULTI-SITES                                   */}
      {/* ===================================================================== */}
      {showStockEntryModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">Entrée de stock</h3>
                <p className="text-xs text-slate-500">
                  Augmentez le stock d’un article dans l’emplacement choisi.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowStockEntryModal(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleSubmitStockEntry} className="mt-4 space-y-3.5">
              {modalError && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
                  {modalError}
                </div>
              )}
              <div>
                <label className="block text-xs font-semibold text-slate-700">Article *</label>
                <select
                  required
                  value={stockEntryForm.productId}
                  onChange={(e) =>
                    setStockEntryForm({ ...stockEntryForm, productId: e.target.value })
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  <option value="">Sélectionner un article...</option>
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.reference} — {p.name} ({getSiteQty(p.id, stockEntryForm.locationId)} {p.unit})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700">Emplacement *</label>
                <select
                  required
                  value={stockEntryForm.locationId}
                  onChange={(e) =>
                    setStockEntryForm({
                      ...stockEntryForm,
                      locationId: e.target.value as LocationId,
                    })
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  <option value="depot_principal">Dépôt principal</option>
                  <option value="boutique_1">Boutique 1</option>
                  <option value="boutique_2">Boutique 2</option>
                </select>
                {stockEntryForm.productId && (
                  <p className="mt-1 font-mono text-xs text-slate-600">
                    Stock actuel sur {LOCATION_LABELS[stockEntryForm.locationId]} :{' '}
                    <strong>
                      {getSiteQty(stockEntryForm.productId, stockEntryForm.locationId)}
                    </strong>{' '}
                    {products.find((p) => p.id === stockEntryForm.productId)?.unit || ''}
                  </p>
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Quantité à ajouter *
                </label>
                <input
                  type="number"
                  min="1"
                  step="1"
                  required
                  value={stockEntryForm.quantity}
                  onChange={(e) =>
                    setStockEntryForm({ ...stockEntryForm, quantity: e.target.value })
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                />
                {stockEntryForm.productId && (
                  <p className="mt-1 font-mono text-xs font-semibold text-emerald-700">
                    Nouveau stock après entrée :{' '}
                    {getSiteQty(stockEntryForm.productId, stockEntryForm.locationId) +
                      Math.max(0, Math.round(Number(stockEntryForm.quantity || 0)))}{' '}
                    {products.find((p) => p.id === stockEntryForm.productId)?.unit || ''}
                  </p>
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Motif / Bon de livraison (optionnel)
                </label>
                <input
                  type="text"
                  maxLength={250}
                  value={stockEntryForm.note}
                  onChange={(e) =>
                    setStockEntryForm({ ...stockEntryForm, note: e.target.value })
                  }
                  placeholder="Ex. Réception fournisseur, réassort..."
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div className="flex justify-end gap-3 border-t border-slate-200 pt-4">
                <button
                  type="button"
                  onClick={() => setShowStockEntryModal(false)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  {saving ? 'Enregistrement...' : 'Valider l’entrée de stock'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL : CRÉER / MODIFIER UNE CATÉGORIE                                */}
      {/* ===================================================================== */}
      {showCategoryModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-base font-bold text-slate-900">
                {editingCategory ? `Modifier « ${editingCategory.name} »` : 'Nouvelle catégorie'}
              </h3>
              <button
                type="button"
                onClick={() => setShowCategoryModal(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleSaveCategory} className="mt-4 space-y-3.5">
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Nom de la catégorie *
                </label>
                <input
                  type="text"
                  required
                  minLength={2}
                  maxLength={80}
                  value={catForm.name}
                  onChange={(e) => setCatForm({ ...catForm, name: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">Description</label>
                <textarea
                  rows={2}
                  maxLength={300}
                  value={catForm.description}
                  onChange={(e) => setCatForm({ ...catForm, description: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              {editingCategory && (
                <label className="inline-flex items-center gap-2 text-sm font-medium text-slate-700">
                  <input
                    type="checkbox"
                    checked={catForm.isActive}
                    onChange={(e) => setCatForm({ ...catForm, isActive: e.target.checked })}
                    className="h-4 w-4 rounded border-slate-300 text-blue-700"
                  />
                  Catégorie active
                </label>
              )}
              <div className="flex justify-end gap-3 border-t border-slate-200 pt-4">
                <button
                  type="button"
                  onClick={() => setShowCategoryModal(false)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
                >
                  {saving ? 'Enregistrement...' : 'Enregistrer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL : IMPORT EXCEL D'ARTICLES (.xlsx / .xls / .csv)                 */}
      {/* ===================================================================== */}
      {showImportModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto">
          <div className="my-8 w-full max-w-3xl rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Importer des articles depuis Excel
                </h3>
                <p className="text-xs text-slate-500">
                  Les références <span className="font-mono font-semibold">ART-000001</span> et
                  catégories manquantes sont générées automatiquement.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowImportModal(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-blue-200 bg-blue-50 p-3.5">
                <div className="text-xs text-blue-900">
                  <p className="font-semibold">Modèle Excel GESTOCK PRO</p>
                  <p className="mt-0.5 text-blue-800">
                    Colonnes : nomART, caractART, catART, prixACHT, prixVENT, qteMax, qteMin,
                    formuleMin, stockInitialDepot.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => downloadArticleImportTemplateExcel()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-800"
                >
                  <Download className="h-3.5 w-3.5" />
                  Télécharger le modèle (.xlsx)
                </button>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Sélectionner le fichier Excel (.xlsx, .xls, .csv)
                </label>
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  onChange={(e) => void handleImportFileChange(e)}
                  className="mt-1.5 block w-full text-xs text-slate-600 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-100 file:px-3.5 file:py-2 file:text-xs file:font-semibold file:text-slate-700 hover:file:bg-slate-200"
                />
                {importFileName && (
                  <p className="mt-1 text-xs text-slate-500">Fichier chargé : {importFileName}</p>
                )}
              </div>

              {importParseResult && (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3">
                      <p className="text-xs font-semibold text-emerald-800">Lignes valides prêtes</p>
                      <p className="mt-0.5 font-mono text-lg font-bold text-emerald-900">
                        {importParseResult.validRows.length}
                      </p>
                    </div>
                    <div className="rounded-lg border border-red-200 bg-red-50 p-3">
                      <p className="text-xs font-semibold text-red-700">Lignes en erreur</p>
                      <p className="mt-0.5 font-mono text-lg font-bold text-red-800">
                        {importParseResult.errors.length}
                      </p>
                    </div>
                  </div>

                  {importParseResult.errors.length > 0 && (
                    <div className="max-h-32 overflow-y-auto rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700 space-y-1">
                      {importParseResult.errors.map((err, i) => (
                        <p key={`${err.rowIndex}_${i}`}>
                          <strong>Ligne {err.rowIndex} :</strong> {err.message}
                        </p>
                      ))}
                    </div>
                  )}

                  {importParseResult.validRows.length > 0 && (
                    <div className="max-h-56 overflow-x-auto rounded-lg border border-slate-200">
                      <table className="w-full text-left text-xs">
                        <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-600 uppercase">
                          <tr>
                            <th className="px-3 py-2">nomART</th>
                            <th className="px-3 py-2">catART</th>
                            <th className="px-3 py-2 text-right">prixACHT</th>
                            <th className="px-3 py-2 text-right">prixVENT</th>
                            <th className="px-3 py-2 text-right">Min / Max</th>
                            <th className="px-3 py-2 text-right">Dépôt init.</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {importParseResult.validRows.slice(0, 10).map((r) => (
                            <tr key={r.rowIndex}>
                              <td className="px-3 py-1.5 font-medium text-slate-900">{r.name}</td>
                              <td className="px-3 py-1.5 text-slate-600">{r.category}</td>
                              <td className="px-3 py-1.5 text-right font-mono">
                                {formatFCFA(r.purchasePrice)}
                              </td>
                              <td className="px-3 py-1.5 text-right font-mono">
                                {formatFCFA(r.sellingPrice)}
                              </td>
                              <td className="px-3 py-1.5 text-right font-mono">
                                {r.minStockThreshold} / {r.maxStockThreshold ?? '—'}
                              </td>
                              <td className="px-3 py-1.5 text-right font-mono font-semibold">
                                {r.initialDepotQuantity}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}

              <div className="flex justify-end gap-3 border-t border-slate-200 pt-4">
                <button
                  type="button"
                  onClick={() => setShowImportModal(false)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700"
                >
                  Annuler
                </button>
                <button
                  type="button"
                  disabled={
                    importing || !importParseResult || importParseResult.validRows.length === 0
                  }
                  onClick={() => void handleConfirmExcelImport()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
                >
                  <Upload className="h-4 w-4" />
                  {importing
                    ? 'Import en cours...'
                    : `Importer ${importParseResult?.validRows.length ?? 0} article(s)`}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL : EXPORT PDF (FORMAT A4 IMPRIMABLE)                             */}
      {/* ===================================================================== */}
      {showPdfPreview && (
        <div className="print-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="print-a4-sheet max-h-[92vh] w-full max-w-5xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-8 shadow-xl">
            <div className="no-print mb-5 flex items-center justify-between border-b border-slate-200 pb-3">
              <div className="flex items-center gap-2">
                <Printer className="h-4 w-4 text-blue-700" />
                <h3 className="text-sm font-bold text-slate-900">
                  Aperçu PDF (Format A4) — Catalogue & État des stocks
                </h3>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800"
                >
                  <Printer className="h-3.5 w-3.5" />
                  Imprimer / Enregistrer en PDF
                </button>
                <button
                  type="button"
                  onClick={() => setShowPdfPreview(false)}
                  className="rounded-lg border border-slate-300 p-1.5 text-slate-500 hover:bg-slate-100"
                  aria-label="Fermer l’aperçu PDF"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="space-y-5 text-xs text-slate-900">
              <div className="flex flex-col justify-between gap-4 border-b-2 border-[#0F2747] pb-4 sm:flex-row sm:items-start">
                <div className="space-y-1">
                  <Logo variant="dark" />
                  <p className="text-xs font-semibold text-slate-700">
                    Inventaire catalogue & stocks multi-sites
                  </p>
                </div>
                <div className="text-left sm:text-right">
                  <p className="text-base font-extrabold tracking-tight text-[#0F2747] uppercase">
                    Liste des Articles & Stocks
                  </p>
                  <p className="mt-1 font-mono text-xs text-slate-700">
                    Édité le {formatDateTimeFR(new Date())} (Abidjan)
                  </p>
                  <p className="text-xs text-slate-600">
                    Opérateur : {profile.firstName} {profile.lastName} ({profile.matricule})
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3 rounded-lg border border-slate-300 bg-slate-50 p-3">
                <div>
                  <span className="text-[11px] text-slate-500">Articles listés</span>
                  <p className="font-mono text-sm font-bold text-slate-900">
                    {filteredProducts.length}
                  </p>
                </div>
                <div>
                  <span className="text-[11px] text-slate-500">Emplacements affichés</span>
                  <p className="font-semibold text-slate-900">
                    {authorizedLocations.map((l) => LOCATION_LABELS[l]).join(' · ')}
                  </p>
                </div>
                <div>
                  <span className="text-[11px] text-slate-500">Stock total affiché</span>
                  <p className="font-mono text-sm font-bold text-blue-800">
                    {filteredProducts
                      .reduce((acc, p) => acc + (totalVisibleStockByProduct.get(p.id) ?? 0), 0)
                      .toLocaleString('fr-FR')}{' '}
                    unités
                  </p>
                </div>
              </div>

              <table className="w-full border-collapse text-left text-[11px]">
                <thead>
                  <tr className="border-b-2 border-slate-800 bg-slate-100 text-[10px] font-bold uppercase text-slate-700">
                    <th className="px-2 py-2">Réf.</th>
                    <th className="px-2 py-2">Article & Catégorie</th>
                    <th className="px-2 py-2 text-right">Achat</th>
                    <th className="px-2 py-2 text-right">Vente</th>
                    <th className="px-2 py-2 text-right">Min/Max</th>
                    {authorizedLocations.map((loc) => (
                      <th key={loc} className="px-2 py-2 text-right">
                        {LOCATION_LABELS[loc]}
                      </th>
                    ))}
                    <th className="px-2 py-2 text-right">Stock total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {filteredProducts.map((p) => {
                    const total = totalVisibleStockByProduct.get(p.id) ?? 0;
                    return (
                      <tr key={p.id}>
                        <td className="px-2 py-1.5 font-mono font-bold text-blue-800">
                          {p.reference}
                        </td>
                        <td className="px-2 py-1.5">
                          <p className="font-semibold text-slate-900">{p.name}</p>
                          <p className="text-[10px] text-slate-500">
                            {p.category} · {p.isActive ? 'Actif' : 'Inactif'}
                          </p>
                        </td>
                        <td className="px-2 py-1.5 text-right font-mono">
                          {formatFCFA(p.purchasePrice)}
                        </td>
                        <td className="px-2 py-1.5 text-right font-mono font-semibold">
                          {formatFCFA(p.sellingPrice)}
                        </td>
                        <td className="px-2 py-1.5 text-right font-mono">
                          {p.minStockThreshold}/{p.maxStockThreshold ?? '—'}
                        </td>
                        {authorizedLocations.map((loc) => {
                          const qty = getSiteQty(p.id, loc);
                          const stKind = evaluateStockAlertStatus(
                            qty,
                            p.minStockThreshold,
                            p.maxStockThreshold ?? null
                          );
                          return (
                            <td key={loc} className="px-2 py-1.5 text-right font-mono">
                              <span className="font-bold">{qty}</span>
                              {stKind !== 'normal' && (
                                <span className="block text-[9px] text-slate-600">
                                  {STOCK_ALERT_LABELS[stKind]}
                                </span>
                              )}
                            </td>
                          );
                        })}
                        <td className="px-2 py-1.5 text-right font-mono font-extrabold text-slate-900">
                          {total}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="Supprimer cet article ?"
        description={
          deleteTarget
            ? `Confirmez-vous la suppression définitive de ${deleteTarget.reference} (« ${deleteTarget.name} ») ?${
                (totalVisibleStockByProduct.get(deleteTarget.id) ?? 0) > 0
                  ? ` Attention : ${totalVisibleStockByProduct.get(deleteTarget.id)} ${deleteTarget.unit} actuellement en stock seront également retirées.`
                  : ''
              } Les ventes et mouvements passés restent conservés dans l’historique.`
            : ''
        }
        confirmLabel="Supprimer définitivement"
        variant="danger"
        loading={deleting}
        onConfirm={() => void handleConfirmDeleteProduct()}
        onCancel={() => {
          if (!deleting) {
            setDeleteTarget(null);
            setDeleteError(null);
          }
        }}
      >
        {deleteError && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
            {deleteError}
          </div>
        )}
      </ConfirmModal>
    </div>
  );
};
