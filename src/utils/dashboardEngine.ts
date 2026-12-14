import {
  LocationId,
  Product,
  Sale,
  StockLevel,
  UserLocationScope,
} from '../types';
import { resolveHistoricalUnitPurchasePrice } from './financeEngine';
import { getAbidjanDateKey } from './format';
import {
  buildProductLookupMaps,
  buildStockLookupMap,
  evaluateStockAlertStatus,
  resolveProductForStock,
  StockAlertKind,
} from './stockGuards';

export type TopSellingPeriod = 'all' | 'today';

export interface TopSellingProductRow {
  productId: string;
  reference: string;
  name: string;
  category: string;
  unit: string;
  quantitySold: number;
  revenue: number;
  profit: number;
  salesCount: number;
}

export interface LowStockAlertItem {
  stock: StockLevel;
  product: Product | undefined;
  minThreshold: number;
  maxThreshold: number | null;
  alertKind: Exclude<StockAlertKind, 'normal' | 'surstock_max'>;
}

export interface DashboardSnapshot {
  todayKey: string;
  todayRevenue: number;
  todayProfit: number;
  todaySalesCount: number;
  todayUnitsSold: number;
  lowStockAlertArticlesCount: number;
  lowStockAlertRowsCount: number;
  topSellingProducts: TopSellingProductRow[];
  lowStockAlerts: LowStockAlertItem[];
}

const LOW_ALERT_PRIORITY: Record<LowStockAlertItem['alertKind'], number> = {
  rupture: 0,
  sous_seuil_min: 1,
  stock_faible: 2,
};

/**
 * Calcule les indicateurs temps réel du Tableau de bord pour AUJOURD'HUI
 * ainsi que le Top 5 des articles les plus vendus et la liste des alertes stock bas.
 */
export function computeDashboardSnapshot(params: {
  sales: Sale[];
  stocks: StockLevel[];
  products: Product[];
  scope: UserLocationScope;
  topProductsPeriod?: TopSellingPeriod;
  referenceDate?: Date;
}): DashboardSnapshot {
  const {
    sales,
    stocks,
    products,
    scope,
    topProductsPeriod = 'all',
    referenceDate = new Date(),
  } = params;

  const todayKey = getAbidjanDateKey(referenceDate);

  const { byId: productMap, byReference: productByRefMap } = buildProductLookupMaps(products);

  // Déduplication stricte des ventes validées dans le périmètre actif
  const seenSaleIds = new Set<string>();
  let todayRevenue = 0;
  let todayProfit = 0;
  let todaySalesCount = 0;
  let todayUnitsSold = 0;

  const productAgg = new Map<
    string,
    TopSellingProductRow & { seenSales: Set<string> }
  >();

  for (const sale of sales) {
    if (!sale || !sale.id || seenSaleIds.has(sale.id)) continue;
    seenSaleIds.add(sale.id);
    if (sale.status === 'annulee') continue;
    if (scope !== 'all' && sale.locationId !== scope) continue;

    const saleDateKey = getAbidjanDateKey(sale.createdAt);
    const isToday = Boolean(saleDateKey) && saleDateKey === todayKey;

    if (isToday) {
      todaySalesCount += 1;
      todayRevenue += Number.isFinite(sale.totalAmount) ? sale.totalAmount : 0;
    }

    const includeInTop = topProductsPeriod === 'all' || isToday;

    for (const item of sale.items) {
      const qty = Number.isFinite(item.quantity) ? Math.max(0, item.quantity) : 0;
      const sellUnit = Number.isFinite(item.unitPrice) ? item.unitPrice : 0;
      const purchaseUnit = resolveHistoricalUnitPurchasePrice(item, productMap);
      const lineRevenue = Number.isFinite(item.subtotal) ? item.subtotal : sellUnit * qty;
      const lineProfit = (sellUnit - purchaseUnit) * qty;

      if (isToday) {
        todayUnitsSold += qty;
        todayProfit += lineProfit;
      }

      if (includeInTop && qty > 0) {
        const prod = productMap.get(item.productId);
        const existing = productAgg.get(item.productId);
        if (existing) {
          existing.quantitySold += qty;
          existing.revenue += lineRevenue;
          existing.profit += lineProfit;
          existing.seenSales.add(sale.id);
          existing.salesCount = existing.seenSales.size;
        } else {
          const seen = new Set<string>([sale.id]);
          productAgg.set(item.productId, {
            productId: item.productId,
            reference: prod?.reference || item.reference,
            name: prod?.name || item.name,
            category: prod?.category || '—',
            unit: prod?.unit || 'unité',
            quantitySold: qty,
            revenue: lineRevenue,
            profit: lineProfit,
            salesCount: 1,
            seenSales: seen,
          });
        }
      }
    }
  }

  const topSellingProducts: TopSellingProductRow[] = Array.from(productAgg.values())
    .sort((a, b) => {
      if (b.quantitySold !== a.quantitySold) return b.quantitySold - a.quantitySold;
      if (b.revenue !== a.revenue) return b.revenue - a.revenue;
      return a.name.localeCompare(b.name, 'fr');
    })
    .slice(0, 5)
    .map(({ seenSales: _seen, ...row }) => row);

  // Évaluation des stocks bas (rupture, sous_seuil_min, stock_faible)
  const canonicalStocks = Array.from(buildStockLookupMap(stocks).values());
  const lowStockAlerts: LowStockAlertItem[] = [];
  const alertedProductIds = new Set<string>();

  for (const stock of canonicalStocks) {
    if (scope !== 'all' && stock.locationId !== scope) continue;
    const product = resolveProductForStock(stock, productMap, productByRefMap);
    if (product && product.isActive === false) continue;

    const minThreshold = product?.minStockThreshold ?? 5;
    const maxThreshold = product?.maxStockThreshold ?? null;
    const status = evaluateStockAlertStatus(stock.quantity, minThreshold, maxThreshold);

    if (status === 'rupture' || status === 'sous_seuil_min' || status === 'stock_faible') {
      alertedProductIds.add(stock.productId);
      lowStockAlerts.push({
        stock: {
          ...stock,
          productReference: product?.reference || stock.productReference,
          productName: product?.name || stock.productName,
        },
        product,
        minThreshold,
        maxThreshold,
        alertKind: status,
      });
    }
  }

  lowStockAlerts.sort((a, b) => {
    const prioDiff = LOW_ALERT_PRIORITY[a.alertKind] - LOW_ALERT_PRIORITY[b.alertKind];
    if (prioDiff !== 0) return prioDiff;
    if (a.stock.quantity !== b.stock.quantity) return a.stock.quantity - b.stock.quantity;
    const nameDiff = a.stock.productName.localeCompare(b.stock.productName, 'fr');
    if (nameDiff !== 0) return nameDiff;
    return (a.stock.locationId as LocationId).localeCompare(b.stock.locationId as LocationId);
  });

  return {
    todayKey,
    todayRevenue,
    todayProfit,
    todaySalesCount,
    todayUnitsSold,
    lowStockAlertArticlesCount: alertedProductIds.size,
    lowStockAlertRowsCount: lowStockAlerts.length,
    topSellingProducts,
    lowStockAlerts,
  };
}
