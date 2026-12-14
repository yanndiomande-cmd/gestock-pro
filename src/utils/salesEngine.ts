import {
  DailyReport,
  DailyReportItemLine,
  DailyReportSaleSummary,
  LOCATION_LABELS,
  LocationId,
  Product,
  Sale,
  SaleItem,
  UserProfile,
} from '../types';
import {
  formatDateFR,
  formatDateTimeFR,
  getAbidjanDateKey,
  getRemainingEditSeconds,
} from './format';

export const SALE_EDIT_WINDOW_MS = 30 * 60 * 1000;

export interface ComputedSaleTotals {
  items: SaleItem[];
  totalAmount: number;
  totalUnits: number;
}

/**
 * Calcule le total par ligne (Quantité × Prix de vente unitaire) et le montant total de la vente.
 * Garantit des entiers strictement positifs pour les quantités et positifs ou nuls pour les prix.
 */
export function computeSaleTotals(items: SaleItem[]): ComputedSaleTotals {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('La vente doit contenir au moins un article.');
  }

  let totalAmount = 0;
  let totalUnits = 0;

  const normalizedItems: SaleItem[] = items.map((item) => {
    const qty = Math.round(Number(item.quantity));
    const unitPrice = Math.round(Number(item.unitPrice));

    if (!Number.isFinite(qty) || qty <= 0) {
      throw new Error(`La quantité vendue pour ${item.name} doit être supérieure ou égale à 1.`);
    }
    if (!Number.isFinite(unitPrice) || unitPrice < 0) {
      throw new Error(`Le prix unitaire pour ${item.name} est invalide.`);
    }

    const subtotal = qty * unitPrice;
    totalAmount += subtotal;
    totalUnits += qty;

    const rawPurchase =
      item.unitPurchasePrice !== undefined && item.unitPurchasePrice !== null
        ? Math.max(0, Math.round(Number(item.unitPurchasePrice)))
        : undefined;

    return {
      productId: item.productId,
      reference: item.reference,
      name: item.name,
      characteristics: (item.characteristics ?? '').trim().slice(0, 600),
      quantity: qty,
      unitPrice,
      ...(rawPurchase !== undefined && Number.isFinite(rawPurchase)
        ? { unitPurchasePrice: rawPurchase }
        : {}),
      subtotal,
    };
  });

  return {
    items: normalizedItems,
    totalAmount,
    totalUnits,
  };
}

export function canActorRecordSaleAtLocation(
  actor: Pick<UserProfile, 'role' | 'locationId' | 'isActive'>,
  targetLocationId: LocationId
): boolean {
  if (!actor.isActive) return false;
  if (actor.role === 'super_admin' || actor.role === 'manager') return true;
  if (actor.role === 'vendeur_principal') return actor.locationId === targetLocationId;
  if (actor.role === 'vendeur_depot') return targetLocationId === 'depot_principal';
  return false;
}

export function isSaleEditableWithin30Minutes(
  sale: Pick<Sale, 'createdAt' | 'status'>,
  nowMs: number = Date.now()
): { editable: boolean; remainingSeconds: number } {
  if (sale.status === 'annulee') {
    return { editable: false, remainingSeconds: 0 };
  }
  const remainingSeconds = getRemainingEditSeconds(sale.createdAt, nowMs);
  return {
    editable: remainingSeconds > 0,
    remainingSeconds,
  };
}

export function canActorEditSale(
  actor: Pick<UserProfile, 'uid' | 'role' | 'locationId' | 'isActive'>,
  sale: Pick<Sale, 'locationId' | 'sellerId' | 'createdAt' | 'status'>,
  nowMs: number = Date.now()
): boolean {
  if (!actor.isActive) return false;
  const { editable } = isSaleEditableWithin30Minutes(sale, nowMs);
  if (!editable) return false;

  if (actor.role === 'super_admin' || actor.role === 'manager') return true;
  if (actor.role === 'vendeur_principal') return actor.locationId === sale.locationId;
  if (actor.role === 'vendeur_depot') {
    return sale.locationId === 'depot_principal' && sale.sellerId === actor.uid;
  }
  return false;
}

export function canActorCancelSale(actor: Pick<UserProfile, 'role' | 'isActive'>): boolean {
  if (!actor.isActive) return false;
  return actor.role === 'super_admin' || actor.role === 'manager';
}

export function canActorDeleteSale(actor: Pick<UserProfile, 'role' | 'isActive'>): boolean {
  if (!actor.isActive) return false;
  return actor.role === 'super_admin';
}

// ============================================================================
// RAPPORTS JOURNALIERS OFFICIELS (PERSISTÉS DANS `daily_reports`)
// ============================================================================

export function canActorEstablishDailyReport(
  actor: Pick<UserProfile, 'role' | 'locationId' | 'isActive'>,
  targetLocationId: LocationId
): boolean {
  return canActorRecordSaleAtLocation(actor, targetLocationId);
}

export function isDailyReportEditableWithin30Minutes(
  report: Pick<DailyReport, 'createdAt' | 'status'>,
  nowMs: number = Date.now()
): { editable: boolean; remainingSeconds: number } {
  if (report.status === 'supprime') {
    return { editable: false, remainingSeconds: 0 };
  }
  const remainingSeconds = getRemainingEditSeconds(report.createdAt, nowMs);
  return {
    editable: remainingSeconds > 0,
    remainingSeconds,
  };
}

export function canActorEditDailyReport(
  actor: Pick<UserProfile, 'uid' | 'role' | 'locationId' | 'isActive'>,
  report: Pick<DailyReport, 'locationId' | 'sellerId' | 'createdAt' | 'status'>,
  nowMs: number = Date.now()
): boolean {
  if (!actor.isActive) return false;
  const { editable } = isDailyReportEditableWithin30Minutes(report, nowMs);
  if (!editable) return false;

  if (actor.role === 'super_admin' || actor.role === 'manager') return true;
  if (actor.role === 'vendeur_principal') return actor.locationId === report.locationId;
  if (actor.role === 'vendeur_depot') {
    return report.locationId === 'depot_principal' && report.sellerId === actor.uid;
  }
  return false;
}

/**
 * Seuls le Manager et le Super Administrateur peuvent supprimer (logiquement) un rapport journalier.
 */
export function canActorDeleteDailyReport(actor: Pick<UserProfile, 'role' | 'isActive'>): boolean {
  if (!actor.isActive) return false;
  return actor.role === 'super_admin' || actor.role === 'manager';
}

export interface DailyReportPayloadSnapshot {
  reportDateKey: string;
  reportDateLabel: string;
  locationId: LocationId;
  locationName: string;
  salesIds: string[];
  salesDetails: DailyReportSaleSummary[];
  items: DailyReportItemLine[];
  salesCount: number;
  totalQuantity: number;
  totalAmount: number;
}

/**
 * Construit le contenu structuré d'un rapport journalier pour une date (YYYY-MM-DD) et un emplacement,
 * incluant toutes les ventes validées de la journée, les quantités vendues et le total général.
 */
export function buildDailyReportSnapshot(params: {
  sales: Sale[];
  products: Product[];
  dateKey: string;
  locationId: LocationId;
  sellerIdFilter?: string | null;
}): DailyReportPayloadSnapshot {
  const { sales, products, dateKey, locationId, sellerIdFilter } = params;
  const productMap = new Map<string, Product>();
  for (const p of products) {
    productMap.set(p.id, p);
  }

  const matchingSales = sales
    .filter((s) => {
      if (s.status === 'annulee') return false;
      if (s.locationId !== locationId) return false;
      if (sellerIdFilter && s.sellerId !== sellerIdFilter) return false;
      return getAbidjanDateKey(s.createdAt) === dateKey;
    })
    .sort((a, b) => a.saleNumber.localeCompare(b.saleNumber, 'fr'));

  const itemLineMap = new Map<string, DailyReportItemLine>();
  const salesIds: string[] = [];
  const salesDetails: DailyReportSaleSummary[] = [];
  let totalQuantity = 0;
  let totalAmount = 0;

  for (const sale of matchingSales) {
    salesIds.push(sale.id);
    totalAmount += sale.totalAmount;
    const saleUnits = sale.items.reduce((acc, it) => acc + it.quantity, 0);

    salesDetails.push({
      saleId: sale.id,
      saleNumber: sale.saleNumber,
      createdAtLabel: formatDateTimeFR(sale.createdAt),
      sellerName: sale.sellerName,
      customerName: sale.customerName || 'Client comptoir',
      paymentMethod: sale.paymentMethod,
      totalAmount: sale.totalAmount,
      itemsCount: saleUnits,
    });

    for (const item of sale.items) {
      totalQuantity += item.quantity;
      const prod = productMap.get(item.productId);
      const characteristics =
        (item.characteristics && item.characteristics.trim()) ||
        prod?.characteristics ||
        '';
      const lineKey = `${item.productId}_${item.unitPrice}`;
      const existing = itemLineMap.get(lineKey);
      const lineSubtotal = item.quantity * item.unitPrice;
      if (existing) {
        existing.quantitySold += item.quantity;
        existing.subtotal += lineSubtotal;
      } else {
        itemLineMap.set(lineKey, {
          productId: item.productId,
          reference: item.reference,
          name: item.name,
          characteristics,
          quantitySold: item.quantity,
          unitPrice: item.unitPrice,
          subtotal: lineSubtotal,
        });
      }
    }
  }

  const [year, month, day] = dateKey.split('-');
  const fallbackLabel = year && month && day ? `${day}/${month}/${year}` : dateKey;
  const reportDateLabel =
    matchingSales[0] ? formatDateFR(matchingSales[0].createdAt) : fallbackLabel;

  return {
    reportDateKey: dateKey,
    reportDateLabel,
    locationId,
    locationName: LOCATION_LABELS[locationId],
    salesIds,
    salesDetails,
    items: Array.from(itemLineMap.values()).sort((a, b) =>
      a.reference.localeCompare(b.reference, 'fr')
    ),
    salesCount: matchingSales.length,
    totalQuantity,
    totalAmount,
  };
}

export interface DailyReportArticleLine {
  productId: string;
  reference: string;
  name: string;
  characteristics: string;
  unitPrice: number;
  quantitySold: number;
  lineTotal: number;
}

export interface DailySellerLocationReport {
  id: string;
  dateKey: string;
  dateLabel: string;
  locationId: LocationId;
  sellerId: string;
  sellerName: string;
  sellerMatricule: string;
  salesCount: number;
  totalUnitsSold: number;
  revenue: number;
  estimatedMargin: number;
  items: DailyReportArticleLine[];
  saleNumbers: string[];
}

/**
 * Génère automatiquement les synthèses journalières consolidées par (date, emplacement, vendeur).
 * Exclut les ventes annulées afin de refléter exactement le chiffre d'affaires réel.
 */
export function buildDailySellerLocationReports(
  sales: Sale[],
  products: Product[]
): DailySellerLocationReport[] {
  const productMap = new Map<string, Product>();
  for (const p of products) {
    productMap.set(p.id, p);
  }

  const buckets = new Map<
    string,
    DailySellerLocationReport & { lineMap: Map<string, DailyReportArticleLine> }
  >();

  for (const sale of sales) {
    if (sale.status === 'annulee') continue;
    const dateKey = getAbidjanDateKey(sale.createdAt);
    if (!dateKey) continue;
    const dateLabel = formatDateFR(sale.createdAt);
    const key = `${dateKey}_${sale.locationId}_${sale.sellerId}`;

    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        id: key,
        dateKey,
        dateLabel,
        locationId: sale.locationId,
        sellerId: sale.sellerId,
        sellerName: sale.sellerName,
        sellerMatricule: sale.sellerMatricule,
        salesCount: 0,
        totalUnitsSold: 0,
        revenue: 0,
        estimatedMargin: 0,
        items: [],
        saleNumbers: [],
        lineMap: new Map(),
      };
      buckets.set(key, bucket);
    }

    bucket.salesCount += 1;
    bucket.revenue += sale.totalAmount;
    bucket.saleNumbers.push(sale.saleNumber);

    let salePurchaseCost = 0;
    for (const item of sale.items) {
      const prod = productMap.get(item.productId);
      const purchasePrice =
        typeof item.unitPurchasePrice === 'number'
          ? item.unitPurchasePrice
          : prod?.purchasePrice ?? 0;
      const characteristics =
        (item.characteristics && item.characteristics.trim()) ||
        prod?.characteristics ||
        '';
      const lineTotal = item.quantity * item.unitPrice;
      salePurchaseCost += item.quantity * purchasePrice;
      bucket.totalUnitsSold += item.quantity;

      const lineKey = `${item.productId}_${item.unitPrice}`;
      const existingLine = bucket.lineMap.get(lineKey);
      if (existingLine) {
        existingLine.quantitySold += item.quantity;
        existingLine.lineTotal += lineTotal;
      } else {
        bucket.lineMap.set(lineKey, {
          productId: item.productId,
          reference: item.reference,
          name: item.name,
          characteristics,
          unitPrice: item.unitPrice,
          quantitySold: item.quantity,
          lineTotal,
        });
      }
    }

    bucket.estimatedMargin += sale.totalAmount - salePurchaseCost;
  }

  return Array.from(buckets.values())
    .map(({ lineMap, ...rest }) => ({
      ...rest,
      items: Array.from(lineMap.values()).sort((a, b) =>
        a.reference.localeCompare(b.reference, 'fr')
      ),
    }))
    .sort((a, b) => {
      const dateCmp = b.dateKey.localeCompare(a.dateKey);
      if (dateCmp !== 0) return dateCmp;
      return b.revenue - a.revenue;
    });
}
