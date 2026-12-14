import * as XLSX from 'xlsx';
import {
  LOCATION_LABELS,
  LocationId,
  MinStockFormulaMode,
  Product,
  StockLevel,
  StockMovement,
  StockMovementType,
} from '../types';
import { formatDateFR, formatDateTimeFR, getAbidjanDateKey } from './format';
import {
  DEFAULT_MIN_STOCK_OFFSET,
  evaluateStockAlertStatus,
  STOCK_ALERT_LABELS,
  validateConfigurableThresholds,
} from './stockGuards';

export interface ParsedImportProductRow {
  rowIndex: number;
  name: string;
  characteristics: string;
  category: string;
  unit: string;
  purchasePrice: number;
  sellingPrice: number;
  minStockThreshold: number;
  maxStockThreshold: number | null;
  minStockFormula: MinStockFormulaMode;
  minStockOffset: number;
  initialDepotQuantity: number;
  barcode: string | null;
  isActive: boolean;
}

export interface ExcelImportParseResult {
  validRows: ParsedImportProductRow[];
  errors: Array<{ rowIndex: number; message: string }>;
}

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

function normalizeHeaderKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

function getField(row: Record<string, unknown>, aliases: string[]): unknown {
  const entries = Object.entries(row);
  for (const alias of aliases) {
    const normAlias = normalizeHeaderKey(alias);
    for (const [k, v] of entries) {
      if (normalizeHeaderKey(k) === normAlias) {
        return v;
      }
    }
  }
  return undefined;
}

function parseOptionalNonNegInt(raw: unknown): number | null {
  if (raw === undefined || raw === null) return null;
  const s = String(raw).trim().replace(/\s+/g, '');
  if (!s) return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return Number.NaN;
  return Math.round(n);
}

/**
 * Télécharge un modèle Excel (.xlsx) prêt à remplir pour l'import d'articles.
 */
export function downloadArticleImportTemplateExcel(): void {
  const wb = XLSX.utils.book_new();
  const sampleRows = [
    {
      nomART: 'Carton Papier A4 80g',
      caractART: 'Ramette 500 feuilles x 5, blanc extra',
      catART: 'Fournitures bureau',
      unite: 'carton',
      prixACHT: 12000,
      prixVENT: 15500,
      qteMax: 40,
      qteMin: '',
      formuleMin: 'AUTO',
      ecartFormule: 3,
      stockInitialDepot: 25,
      codeBarres: '6291041500213',
      statut: 'Actif',
    },
    {
      nomART: 'Imprimante Laser Réseau',
      caractART: 'Noir & Blanc, Wi-Fi, Recto-verso automatique',
      catART: 'Informatique',
      unite: 'unité',
      prixACHT: 85000,
      prixVENT: 120000,
      qteMax: 12,
      qteMin: 4,
      formuleMin: 'MANUEL',
      ecartFormule: 3,
      stockInitialDepot: 8,
      codeBarres: '',
      statut: 'Actif',
    },
  ];
  const ws = XLSX.utils.json_to_sheet(sampleRows);
  ws['!cols'] = [
    { wch: 28 },
    { wch: 36 },
    { wch: 20 },
    { wch: 12 },
    { wch: 14 },
    { wch: 14 },
    { wch: 12 },
    { wch: 12 },
    { wch: 14 },
    { wch: 14 },
    { wch: 18 },
    { wch: 18 },
    { wch: 12 },
  ];
  XLSX.utils.book_append_sheet(wb, ws, 'Articles');

  const guideRows = [
    { Colonne: 'nomART', Obligatoire: 'Oui', Description: "Nom de l'article (2 à 140 caractères)" },
    { Colonne: 'caractART', Obligatoire: 'Non', Description: 'Caractéristiques techniques (max 600 car.)' },
    { Colonne: 'catART', Obligatoire: 'Oui', Description: 'Catégorie (créée automatiquement si absente)' },
    { Colonne: 'unite', Obligatoire: 'Non (défaut: pièce)', Description: 'Unité (pièce, carton, unité, kg...)' },
    { Colonne: 'prixACHT', Obligatoire: 'Oui', Description: "Prix d'achat en FCFA (entier >= 0)" },
    { Colonne: 'prixVENT', Obligatoire: 'Oui', Description: 'Prix de vente en FCFA (entier >= 0)' },
    { Colonne: 'qteMax', Obligatoire: 'Non', Description: 'Seuil maximum configurable (entier >= 0)' },
    { Colonne: 'qteMin', Obligatoire: 'Non', Description: 'Si vide et formule AUTO, calculé via max(0, qteMax - ecartFormule)' },
    { Colonne: 'formuleMin', Obligatoire: 'Non (défaut: AUTO)', Description: 'AUTO (qteMax - écart) ou MANUEL' },
    { Colonne: 'ecartFormule', Obligatoire: 'Non (défaut: 3)', Description: 'Écart appliqué à qteMax - écart (défaut 3)' },
    { Colonne: 'stockInitialDepot', Obligatoire: 'Non (défaut: 0)', Description: 'Quantité initiale au Dépôt principal (>= 0)' },
    { Colonne: 'codeBarres', Obligatoire: 'Non', Description: 'Code-barres facultatif (max 64 car.)' },
    { Colonne: 'statut', Obligatoire: 'Non (défaut: Actif)', Description: 'Actif ou Inactif' },
  ];
  const wsGuide = XLSX.utils.json_to_sheet(guideRows);
  wsGuide['!cols'] = [{ wch: 20 }, { wch: 22 }, { wch: 56 }];
  XLSX.utils.book_append_sheet(wb, wsGuide, 'Guide Import');

  XLSX.writeFile(wb, 'GESTOCK_PRO_Modele_Import_Articles.xlsx');
}

/**
 * Analyse et valide un fichier Excel (.xlsx / .xls / .csv) d'articles avant import transactionnel.
 */
export function parseArticlesImportWorkbook(
  buffer: ArrayBuffer | Uint8Array,
  fallbackCategory: string = 'Général'
): ExcelImportParseResult {
  const wb = XLSX.read(buffer, { type: 'array' });
  const firstSheetName = wb.SheetNames[0];
  if (!firstSheetName) {
    return {
      validRows: [],
      errors: [{ rowIndex: 1, message: 'Le classeur Excel ne contient aucune feuille.' }],
    };
  }
  const sheet = wb.Sheets[firstSheetName];
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' });

  if (rawRows.length === 0) {
    return {
      validRows: [],
      errors: [{ rowIndex: 1, message: 'Aucune ligne de données trouvée dans la feuille.' }],
    };
  }

  const validRows: ParsedImportProductRow[] = [];
  const errors: Array<{ rowIndex: number; message: string }> = [];

  rawRows.forEach((raw, idx) => {
    const excelRowNum = idx + 2; // +1 header, +1 1-indexed
    const nameRaw = getField(raw, ['nomART', 'nom', 'designation', 'article', 'name']);
    const name = String(nameRaw ?? '').trim();

    if (!name) {
      errors.push({ rowIndex: excelRowNum, message: 'Nom article (nomART) manquant.' });
      return;
    }
    if (name.length < 2 || name.length > 140) {
      errors.push({
        rowIndex: excelRowNum,
        message: `« ${name} » : le nom doit contenir entre 2 et 140 caractères.`,
      });
      return;
    }

    const characteristics = String(
      getField(raw, ['caractART', 'caracteristiques', 'characteristics', 'description']) ?? ''
    )
      .trim()
      .slice(0, 600);

    const categoryRaw = String(
      getField(raw, ['catART', 'categorie', 'category']) ?? fallbackCategory
    ).trim();
    const category = categoryRaw.length >= 2 ? categoryRaw.slice(0, 80) : fallbackCategory;

    const unitRaw = String(getField(raw, ['unite', 'unit']) ?? 'pièce').trim();
    const unit = unitRaw.length >= 1 ? unitRaw.slice(0, 32) : 'pièce';

    const purchaseRaw = parseOptionalNonNegInt(
      getField(raw, ['prixACHT', 'prixachat', 'purchaseprice', 'coutachat'])
    );
    const sellingRaw = parseOptionalNonNegInt(
      getField(raw, ['prixVENT', 'prixvente', 'sellingprice', 'prix'])
    );

    if (purchaseRaw === null || Number.isNaN(purchaseRaw) || purchaseRaw < 0) {
      errors.push({
        rowIndex: excelRowNum,
        message: `« ${name} » : prix d'achat (prixACHT) invalide ou négatif.`,
      });
      return;
    }
    if (sellingRaw === null || Number.isNaN(sellingRaw) || sellingRaw < 0) {
      errors.push({
        rowIndex: excelRowNum,
        message: `« ${name} » : prix de vente (prixVENT) invalide ou négatif.`,
      });
      return;
    }

    const maxParsed = parseOptionalNonNegInt(
      getField(raw, ['qteMax', 'seuilmax', 'maxstockthreshold', 'max'])
    );
    const minParsed = parseOptionalNonNegInt(
      getField(raw, ['qteMin', 'seuilmin', 'minstockthreshold', 'min'])
    );

    if (maxParsed !== null && (Number.isNaN(maxParsed) || maxParsed < 0)) {
      errors.push({
        rowIndex: excelRowNum,
        message: `« ${name} » : seuil maximum (qteMax) invalide ou négatif.`,
      });
      return;
    }
    if (minParsed !== null && (Number.isNaN(minParsed) || minParsed < 0)) {
      errors.push({
        rowIndex: excelRowNum,
        message: `« ${name} » : seuil minimum (qteMin) invalide ou négatif.`,
      });
      return;
    }

    const offsetParsed = parseOptionalNonNegInt(
      getField(raw, ['ecartFormule', 'formuleecart', 'offset', 'minstockoffset'])
    );
    if (offsetParsed !== null && (Number.isNaN(offsetParsed) || offsetParsed < 0)) {
      errors.push({
        rowIndex: excelRowNum,
        message: `« ${name} » : écart de formule invalide ou négatif.`,
      });
      return;
    }
    const formulaOffset = offsetParsed ?? DEFAULT_MIN_STOCK_OFFSET;

    const formulaRaw = String(
      getField(raw, ['formuleMin', 'formule', 'minstockformula']) ?? ''
    )
      .trim()
      .toUpperCase();

    const useAutoFormula =
      formulaRaw === 'AUTO' ||
      formulaRaw === 'MAX_MINUS_OFFSET' ||
      (formulaRaw === '' && minParsed === null && maxParsed !== null && maxParsed > 0);

    try {
      const thresholds = validateConfigurableThresholds(
        minParsed ?? 0,
        maxParsed,
        {
          formulaMode: useAutoFormula && maxParsed !== null && maxParsed > 0 ? 'max_minus_offset' : 'custom',
          formulaOffset,
        }
      );

      const initialDepotParsed = parseOptionalNonNegInt(
        getField(raw, ['stockInitialDepot', 'stockdepot', 'stockinitial', 'initialdepotquantity'])
      );
      if (
        initialDepotParsed !== null &&
        (Number.isNaN(initialDepotParsed) || initialDepotParsed < 0)
      ) {
        errors.push({
          rowIndex: excelRowNum,
          message: `« ${name} » : le stock initial Dépôt ne peut pas être négatif.`,
        });
        return;
      }

      const barcodeRaw = String(
        getField(raw, ['codeBarres', 'codebarre', 'barcode']) ?? ''
      )
        .trim()
        .slice(0, 64);

      const statutRaw = String(getField(raw, ['statut', 'status', 'actif', 'isactive']) ?? 'actif')
        .trim()
        .toLowerCase();
      const isActive =
        statutRaw !== 'inactif' &&
        statutRaw !== 'false' &&
        statutRaw !== '0' &&
        statutRaw !== 'non';

      validRows.push({
        rowIndex: excelRowNum,
        name,
        characteristics,
        category,
        unit,
        purchasePrice: purchaseRaw,
        sellingPrice: sellingRaw,
        minStockThreshold: thresholds.min,
        maxStockThreshold: thresholds.max,
        minStockFormula: thresholds.formulaMode,
        minStockOffset: thresholds.formulaOffset,
        initialDepotQuantity: initialDepotParsed ?? 0,
        barcode: barcodeRaw || null,
        isActive,
      });
    } catch (err) {
      errors.push({
        rowIndex: excelRowNum,
        message: `« ${name} » : ${err instanceof Error ? err.message : 'Seuils invalides.'}`,
      });
    }
  });

  return { validRows, errors };
}

/**
 * Exporte le catalogue filtré, les stocks par emplacement + stock total et les mouvements en Excel (.xlsx).
 */
export function exportArticlesAndStocksToExcel(params: {
  products: Product[];
  stocks: StockLevel[];
  movements: StockMovement[];
  authorizedLocations: LocationId[];
}): void {
  const { products, stocks, movements, authorizedLocations } = params;
  const wb = XLSX.utils.book_new();

  const stockLookup = new Map<string, StockLevel>();
  for (const s of stocks) {
    stockLookup.set(`${s.locationId}_${s.productId}`, s);
  }

  // Onglet 1 : Catalogue & Stock Total
  const catalogueRows = products.map((p) => {
    const row: Record<string, string | number> = {
      'Référence (refART)': p.reference,
      'Article (nomART)': p.name,
      'Caractéristiques (caractART)': p.characteristics || '',
      'Catégorie (catART)': p.category,
      'Unité': p.unit,
      'Code-barres': p.barcode || '',
      'Prix achat (FCFA)': p.purchasePrice,
      'Prix vente (FCFA)': p.sellingPrice,
      'Marge unitaire (FCFA)': p.sellingPrice - p.purchasePrice,
      'Seuil min (qteMin)': p.minStockThreshold,
      'Seuil max (qteMax)': p.maxStockThreshold ?? '—',
    };

    let totalStock = 0;
    for (const loc of authorizedLocations) {
      const qty = stockLookup.get(`${loc}_${p.id}`)?.quantity ?? 0;
      row[`Stock ${LOCATION_LABELS[loc]}`] = qty;
      totalStock += qty;
    }
    row['Stock total'] = totalStock;
    row['Statut'] = p.isActive ? 'Actif' : 'Inactif';
    row['Date création'] = formatDateFR(p.createdAt);
    return row;
  });

  const wsCatalogue = XLSX.utils.json_to_sheet(
    catalogueRows.length > 0
      ? catalogueRows
      : [{ 'Référence (refART)': 'Aucun article filtré' }]
  );
  wsCatalogue['!cols'] = [
    { wch: 16 },
    { wch: 28 },
    { wch: 32 },
    { wch: 18 },
    { wch: 10 },
    { wch: 16 },
    { wch: 16 },
    { wch: 16 },
    { wch: 18 },
    { wch: 14 },
    { wch: 14 },
    ...authorizedLocations.map(() => ({ wch: 16 })),
    { wch: 14 },
    { wch: 10 },
    { wch: 14 },
  ];
  XLSX.utils.book_append_sheet(wb, wsCatalogue, 'Catalogue & Stock Total');

  // Onglet 2 : État des stocks & alertes par emplacement
  const stockAlertRows: Array<Record<string, string | number>> = [];
  for (const p of products) {
    for (const loc of authorizedLocations) {
      const st = stockLookup.get(`${loc}_${p.id}`);
      const qty = st?.quantity ?? 0;
      const reserved = st?.reservedQuantity ?? 0;
      const alertKind = evaluateStockAlertStatus(
        qty,
        p.minStockThreshold,
        p.maxStockThreshold ?? null
      );
      stockAlertRows.push({
        'Référence': p.reference,
        'Article': p.name,
        'Catégorie': p.category,
        'Emplacement': LOCATION_LABELS[loc],
        'Stock disponible': qty,
        'En transit': reserved,
        'Seuil Min': p.minStockThreshold,
        'Seuil Max': p.maxStockThreshold ?? '—',
        'État alerte': STOCK_ALERT_LABELS[alertKind],
        'Valeur vente (FCFA)': qty * p.sellingPrice,
      });
    }
  }
  const wsStocks = XLSX.utils.json_to_sheet(
    stockAlertRows.length > 0 ? stockAlertRows : [{ Référence: 'Aucune donnée' }]
  );
  wsStocks['!cols'] = [
    { wch: 14 },
    { wch: 28 },
    { wch: 18 },
    { wch: 18 },
    { wch: 15 },
    { wch: 12 },
    { wch: 11 },
    { wch: 11 },
    { wch: 26 },
    { wch: 18 },
  ];
  XLSX.utils.book_append_sheet(wb, wsStocks, 'Stocks & Alertes');

  // Onglet 3 : Mouvements de stock autorisés
  const movementRows = movements.map((m) => ({
    'Horodatage': formatDateTimeFR(m.createdAt),
    'Référence': m.productReference,
    'Article': m.productName,
    'Emplacement': LOCATION_LABELS[m.locationId],
    'Type': MOVEMENT_LABELS[m.type],
    'Variation': m.quantityDelta,
    'Solde avant': m.balanceBefore,
    'Solde après': m.balanceAfter,
    'Opérateur': m.performedByName,
    'Motif / Note': m.note,
  }));
  const wsMvts = XLSX.utils.json_to_sheet(
    movementRows.length > 0 ? movementRows : [{ Horodatage: 'Aucun mouvement' }]
  );
  wsMvts['!cols'] = [
    { wch: 18 },
    { wch: 14 },
    { wch: 26 },
    { wch: 18 },
    { wch: 20 },
    { wch: 11 },
    { wch: 12 },
    { wch: 12 },
    { wch: 20 },
    { wch: 36 },
  ];
  XLSX.utils.book_append_sheet(wb, wsMvts, 'Mouvements');

  const dateTag = getAbidjanDateKey(new Date()) || 'export';
  XLSX.writeFile(wb, `GESTOCK_PRO_Articles_Stocks_${dateTag}.xlsx`);
}
