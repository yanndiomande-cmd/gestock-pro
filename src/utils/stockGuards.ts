import {
  LocationId,
  MinStockFormulaMode,
  Product,
  StockLevel,
  UserProfile,
  UserRole,
} from '../types';

export type StockAlertKind =
  | 'normal'
  | 'stock_faible'
  | 'sous_seuil_min'
  | 'rupture'
  | 'surstock_max';

export const STOCK_ALERT_LABELS: Record<StockAlertKind, string> = {
  normal: 'Stock normal',
  stock_faible: 'Stock faible',
  sous_seuil_min: 'Stock sous le minimum',
  rupture: 'Rupture',
  surstock_max: 'Stock supérieur au maximum',
};

export const DEFAULT_MIN_STOCK_OFFSET = 3;

export function formatArticleReference(sequenceNumber: number): string {
  const safeSeq = Math.max(1, Math.round(sequenceNumber));
  return `ART-${String(safeSeq).padStart(6, '0')}`;
}

/**
 * Calcule le seuil minimum configurable par défaut : qteMin = max(0, qteMax - écart),
 * avec écart = 3 par défaut et garde-fou strict anti-valeur négative.
 */
export function computeMinThresholdFromFormula(
  maxStockThreshold: number | null | undefined,
  offset: number = DEFAULT_MIN_STOCK_OFFSET
): number {
  const safeOffset = Number.isFinite(offset) ? Math.max(0, Math.round(offset)) : DEFAULT_MIN_STOCK_OFFSET;
  if (
    maxStockThreshold === null ||
    maxStockThreshold === undefined ||
    !Number.isFinite(maxStockThreshold) ||
    maxStockThreshold <= 0
  ) {
    return 0;
  }
  return Math.max(0, Math.round(maxStockThreshold) - safeOffset);
}

export interface StockBalanceCheckInput {
  currentQuantity: number;
  delta: number;
  actorRole: UserRole;
  operation: 'vente' | 'transfert_sortie' | 'approvisionnement' | 'ajustement';
  allowNegativeOverride?: boolean;
  explicitAuthorizationReason?: string;
}

/**
 * Calcule le nouveau solde de stock et bloque toute valeur négative sans autorisation explicite.
 * - Ventes & transferts : stock négatif strictement interdit pour tous les rôles.
 * - Ajustements : stock négatif interdit par défaut ; uniquement autorisé pour un Super Administrateur
 *   avec `allowNegativeOverride === true` et un motif explicite d'au moins 5 caractères.
 */
export function computeValidatedStockBalance(input: StockBalanceCheckInput): number {
  const current = Math.round(input.currentQuantity);
  const delta = Math.round(input.delta);
  const nextBalance = current + delta;

  if (nextBalance >= 0) {
    return nextBalance;
  }

  const canExplicitlyAuthorizeNegative =
    input.operation === 'ajustement' &&
    input.actorRole === 'super_admin' &&
    input.allowNegativeOverride === true &&
    typeof input.explicitAuthorizationReason === 'string' &&
    input.explicitAuthorizationReason.trim().length >= 5;

  if (!canExplicitlyAuthorizeNegative) {
    throw new Error(
      `Opération refusée : le stock ne peut pas devenir négatif (actuel : ${current}, variation : ${delta}). Une autorisation explicite du Super Administrateur est requise.`
    );
  }

  return nextBalance;
}

export interface ThresholdFormulaOptions {
  formulaMode?: MinStockFormulaMode;
  formulaOffset?: number;
}

export function validateConfigurableThresholds(
  minStockThreshold: number,
  maxStockThreshold: number | null,
  options?: ThresholdFormulaOptions
): {
  min: number;
  max: number | null;
  formulaMode: MinStockFormulaMode;
  formulaOffset: number;
} {
  const formulaMode: MinStockFormulaMode = options?.formulaMode ?? 'custom';
  const rawOffset = options?.formulaOffset ?? DEFAULT_MIN_STOCK_OFFSET;
  if (!Number.isFinite(rawOffset) || Math.round(rawOffset) < 0) {
    throw new Error('L’écart de la formule du seuil minimum doit être positif ou nul.');
  }
  const formulaOffset = Math.round(rawOffset);

  let normalizedMax: number | null = null;
  if (maxStockThreshold !== null && maxStockThreshold !== undefined) {
    const parsedMax = Math.round(maxStockThreshold);
    if (!Number.isFinite(parsedMax) || parsedMax < 0) {
      throw new Error('Le seuil maximum doit être un entier positif ou nul.');
    }
    normalizedMax = parsedMax === 0 ? null : parsedMax;
  }

  let min: number;
  if (formulaMode === 'max_minus_offset' && normalizedMax !== null) {
    min = computeMinThresholdFromFormula(normalizedMax, formulaOffset);
  } else {
    min = Math.round(minStockThreshold);
    if (!Number.isFinite(min) || min < 0) {
      throw new Error('Le seuil minimum doit être un entier positif ou nul.');
    }
  }

  if (normalizedMax !== null && normalizedMax < min) {
    throw new Error(
      `Le seuil maximum (${normalizedMax}) ne peut pas être inférieur au seuil minimum (${min}).`
    );
  }

  return { min, max: normalizedMax, formulaMode, formulaOffset };
}

/**
 * Évalue les 5 états d'alerte indépendamment par emplacement :
 * 1. Rupture (<= 0)
 * 2. Stock supérieur au maximum (> qteMax si défini)
 * 3. Stock sous le minimum (0 < qte < qteMin si qteMin > 0)
 * 4. Stock faible (zone tampon proche du seuil minimum : qteMin <= qte <= qteMin + marge)
 * 5. Stock normal
 */
export function evaluateStockAlertStatus(
  quantity: number,
  minThreshold: number,
  maxThreshold?: number | null
): StockAlertKind {
  if (quantity <= 0) return 'rupture';
  if (typeof maxThreshold === 'number' && maxThreshold > 0 && quantity > maxThreshold) {
    return 'surstock_max';
  }
  if (minThreshold > 0 && quantity < minThreshold) {
    return 'sous_seuil_min';
  }
  if (minThreshold > 0) {
    const hasValidMax = typeof maxThreshold === 'number' && maxThreshold > minThreshold;
    const headroom = hasValidMax ? maxThreshold - minThreshold : null;
    const lowMargin =
      headroom !== null ? (headroom >= 4 ? 2 : headroom >= 2 ? 1 : 0) : 2;
    if (quantity >= minThreshold && quantity <= minThreshold + lowMargin) {
      return 'stock_faible';
    }
  }
  return 'normal';
}

export function canUserViewLocationStock(
  actor: Pick<UserProfile, 'role' | 'locationId'>,
  locationId: LocationId
): boolean {
  if (actor.role === 'super_admin' || actor.role === 'manager') return true;
  if (actor.role === 'vendeur_depot') return locationId === 'depot_principal';
  if (actor.role === 'vendeur_principal') return actor.locationId === locationId;
  return false;
}

export function canUserManageCatalogAndCategories(
  actor: Pick<UserProfile, 'role'>
): boolean {
  return actor.role === 'super_admin' || actor.role === 'manager';
}

export function getAuthorizedLocationsForStockView(
  actor: Pick<UserProfile, 'role' | 'locationId'>
): LocationId[] {
  const all: LocationId[] = ['depot_principal', 'boutique_1', 'boutique_2'];
  return all.filter((loc) => canUserViewLocationStock(actor, loc));
}

export function computeAuthorizedTotalStock(
  productId: string,
  stocks: StockLevel[],
  actor: Pick<UserProfile, 'role' | 'locationId'>
): number {
  const authorizedLocs = new Set(getAuthorizedLocationsForStockView(actor));
  let sum = 0;
  for (const s of stocks) {
    if (s.productId === productId && authorizedLocs.has(s.locationId)) {
      sum += s.quantity;
    }
  }
  return sum;
}

export function buildIndependentSiteStocksSummary(
  product: Product,
  stocks: StockLevel[],
  actor: Pick<UserProfile, 'role' | 'locationId'>
): Array<{
  locationId: LocationId;
  quantity: number;
  reservedQuantity: number;
  alertKind: StockAlertKind;
  authorized: boolean;
}> {
  const sites: LocationId[] = ['depot_principal', 'boutique_1', 'boutique_2'];
  return sites.map((loc) => {
    const authorized = canUserViewLocationStock(actor, loc);
    const match = stocks.find((s) => s.locationId === loc && s.productId === product.id);
    const qty = match?.quantity ?? 0;
    return {
      locationId: loc,
      quantity: authorized ? qty : 0,
      reservedQuantity: authorized ? match?.reservedQuantity ?? 0 : 0,
      alertKind: evaluateStockAlertStatus(
        qty,
        product.minStockThreshold,
        product.maxStockThreshold ?? null
      ),
      authorized,
    };
  });
}

export function sanitizeStockSnapshotFields(
  raw: Record<string, unknown> | null | undefined
): {
  quantity: number;
  reservedQuantity: number;
  lastTransferId: string | null;
} {
  const rawQty = raw ? Number(raw.quantity) : 0;
  const quantity = Number.isFinite(rawQty) ? Math.round(rawQty) : 0;

  const rawReserved = raw ? Number(raw.reservedQuantity) : 0;
  const reservedQuantity = Number.isFinite(rawReserved) ? Math.max(0, Math.round(rawReserved)) : 0;

  const rawLastTransfer = raw?.lastTransferId;
  const lastTransferId =
    typeof rawLastTransfer === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(rawLastTransfer)
      ? rawLastTransfer
      : null;

  return { quantity, reservedQuantity, lastTransferId };
}

export function buildStockLookupMap(stocks: StockLevel[]): Map<string, StockLevel> {
  const map = new Map<string, StockLevel>();
  for (const s of stocks) {
    const key = `${s.locationId}_${s.productId}`;
    const existing = map.get(key);
    const isCanonical = s.id === key;
    if (!existing || isCanonical) {
      map.set(key, s);
    }
  }
  return map;
}

export function buildProductLookupMaps(products: Product[]): {
  byId: Map<string, Product>;
  byReference: Map<string, Product>;
} {
  const byId = new Map<string, Product>();
  const byReference = new Map<string, Product>();
  for (const p of products) {
    byId.set(p.id, p);
    if (p.reference) {
      byReference.set(p.reference.trim().toUpperCase(), p);
    }
  }
  return { byId, byReference };
}

export function resolveProductForStock(
  stock: Pick<StockLevel, 'productId' | 'productReference'>,
  byId: Map<string, Product>,
  byReference?: Map<string, Product>
): Product | undefined {
  const direct = byId.get(stock.productId);
  if (direct) return direct;
  if (byReference && stock.productReference) {
    return byReference.get(stock.productReference.trim().toUpperCase());
  }
  return undefined;
}

