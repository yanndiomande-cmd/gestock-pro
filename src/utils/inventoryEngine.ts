import {
  BoutiqueTarget,
  DailyReport,
  InventoryItemCount,
  InventoryRecord,
  LocationId,
  Product,
  Sale,
  StockLevel,
  Transfer,
  UserProfile,
} from '../types';
import { toDate } from './format';
import { computeValidatedStockBalance } from './stockGuards';

export function formatInventoryNumber(sequenceValue: number, year: number): string {
  const safeSeq = Math.max(1, Math.round(sequenceValue));
  return `INV-${year}-${String(safeSeq).padStart(5, '0')}`;
}

/**
 * Formule officielle GESTOCK PRO :
 * Quantité à transférer = Quantité cible - Stock disponible - Quantité déjà en transit.
 * Si le résultat est négatif, retourne 0.
 */
export function computeReplenishmentQuantity(params: {
  targetQuantity: number;
  availableStock: number;
  inTransitQuantity: number;
}): number {
  const target = Math.max(0, Math.round(params.targetQuantity));
  const available = Math.round(params.availableStock);
  const inTransit = Math.max(0, Math.round(params.inTransitQuantity));
  const raw = target - available - inTransit;
  return raw > 0 ? raw : 0;
}

export interface BoutiqueReplenishmentRow {
  product: Product;
  boutiqueId: 'boutique_1' | 'boutique_2';
  targetQuantity: number;
  hasTargetConfigured: boolean;
  currentStock: number;
  depotAvailableStock: number;
  inTransitQuantity: number;
  soldSinceCheckpoint: number;
  soldInDailyReportsSinceCheckpoint: number;
  theoreticalBeforeSales: number;
  theoreticalRemaining: number;
  theoreticalFromLastInventory: number | null;
  lastPhysicalCountedQty: number | null;
  lastPhysicalVariance: number | null;
  checkpointLabel: string;
  proposedTransferQty: number;
  fulfillableFromDepotQty: number;
  shortageAtDepot: boolean;
}

function tsToMs(value: unknown): number {
  const d = toDate(value as never);
  return d ? d.getTime() : 0;
}

export function buildBoutiqueReplenishmentAnalysis(params: {
  boutiqueId: 'boutique_1' | 'boutique_2';
  products: Product[];
  stocks: StockLevel[];
  transfers: Transfer[];
  sales: Sale[];
  dailyReports: DailyReport[];
  inventories: InventoryRecord[];
  targets: BoutiqueTarget[];
}): BoutiqueReplenishmentRow[] {
  const {
    boutiqueId,
    products,
    stocks,
    transfers,
    sales,
    dailyReports,
    inventories,
    targets,
  } = params;

  const boutiqueStockMap = new Map<string, number>();
  const depotStockMap = new Map<string, number>();
  for (const s of stocks) {
    if (s.locationId === boutiqueId) boutiqueStockMap.set(s.productId, s.quantity);
    if (s.locationId === 'depot_principal') depotStockMap.set(s.productId, s.quantity);
  }

  const targetMap = new Map<string, number>();
  for (const t of targets) {
    if (t.locationId === boutiqueId) {
      targetMap.set(t.productId, t.targetQuantity);
    }
  }

  // En transit : transferts EN ATTENTE destinés à cette boutique
  const inTransitMap = new Map<string, number>();
  let latestReplenishmentMs = 0;
  let latestReplenishmentLabel = '';

  for (const trf of transfers) {
    if (trf.destinationLocationId !== boutiqueId) continue;
    if (trf.status === 'en_attente') {
      for (const item of trf.items) {
        inTransitMap.set(item.productId, (inTransitMap.get(item.productId) ?? 0) + item.quantity);
      }
    } else if (trf.status === 'valide') {
      const valMs = tsToMs(trf.validatedAt) || tsToMs(trf.updatedAt);
      if (valMs > latestReplenishmentMs) {
        latestReplenishmentMs = valMs;
        latestReplenishmentLabel = `Réappro. ${trf.transferNumber}`;
      }
    }
  }

  // Dernier inventaire clôturé sur cette boutique
  let latestInv: InventoryRecord | null = null;
  let latestInvMs = 0;
  for (const inv of inventories) {
    if (inv.locationId !== boutiqueId || inv.status !== 'cloture') continue;
    const ms = tsToMs(inv.createdAt);
    if (ms >= latestInvMs) {
      latestInvMs = ms;
      latestInv = inv;
    }
  }

  const lastInvByProduct = new Map<string, InventoryItemCount>();
  if (latestInv) {
    for (const item of latestInv.items) {
      lastInvByProduct.set(item.productId, item);
    }
  }

  const checkpointMs = Math.max(latestInvMs, latestReplenishmentMs);
  const checkpointLabel =
    checkpointMs === 0
      ? 'Depuis création'
      : latestInvMs >= latestReplenishmentMs && latestInv
        ? `Inventaire ${latestInv.inventoryNumber}`
        : latestReplenishmentLabel;

  // Ventes validées depuis le point de référence (inventaire ou réapprovisionnement)
  const soldSinceCheckpointMap = new Map<string, number>();
  const soldSinceInvMap = new Map<string, number>();

  for (const sale of sales) {
    if (sale.locationId !== boutiqueId || sale.status === 'annulee') continue;
    const saleMs = tsToMs(sale.createdAt);
    if (saleMs > checkpointMs) {
      for (const it of sale.items) {
        soldSinceCheckpointMap.set(
          it.productId,
          (soldSinceCheckpointMap.get(it.productId) ?? 0) + it.quantity
        );
      }
    }
    if (latestInvMs > 0 && saleMs > latestInvMs) {
      for (const it of sale.items) {
        soldSinceInvMap.set(it.productId, (soldSinceInvMap.get(it.productId) ?? 0) + it.quantity);
      }
    }
  }

  // Réceptions validées depuis le dernier inventaire (pour recalcul théorique depuis inventaire)
  const receivedSinceInvMap = new Map<string, number>();
  if (latestInvMs > 0) {
    for (const trf of transfers) {
      if (trf.destinationLocationId !== boutiqueId || trf.status !== 'valide') continue;
      const valMs = tsToMs(trf.validatedAt) || tsToMs(trf.updatedAt);
      if (valMs > latestInvMs) {
        for (const it of trf.items) {
          const rec = it.receivedQuantity ?? it.quantity;
          receivedSinceInvMap.set(it.productId, (receivedSinceInvMap.get(it.productId) ?? 0) + rec);
        }
      }
    }
  }

  // Ventes issues des rapports journaliers validés depuis le point de référence
  const dailyReportSoldMap = new Map<string, number>();
  const checkpointDateKey =
    checkpointMs > 0
      ? new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Africa/Abidjan',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).format(new Date(checkpointMs))
      : '';

  for (const rpt of dailyReports) {
    if (rpt.locationId !== boutiqueId || rpt.status === 'supprime') continue;
    if (checkpointDateKey && rpt.reportDateKey < checkpointDateKey) continue;
    for (const it of rpt.items) {
      dailyReportSoldMap.set(
        it.productId,
        (dailyReportSoldMap.get(it.productId) ?? 0) + it.quantitySold
      );
    }
  }

  return products
    .filter((p) => p.isActive)
    .map((product) => {
      const hasTargetConfigured = targetMap.has(product.id);
      const targetQuantity = targetMap.get(product.id) ?? 0;
      const currentStock = boutiqueStockMap.get(product.id) ?? 0;
      const depotAvailableStock = depotStockMap.get(product.id) ?? 0;
      const inTransitQuantity = inTransitMap.get(product.id) ?? 0;
      const soldSinceCheckpoint = soldSinceCheckpointMap.get(product.id) ?? 0;
      const soldInDailyReportsSinceCheckpoint = dailyReportSoldMap.get(product.id) ?? 0;

      const lastInvLine = lastInvByProduct.get(product.id);
      const theoreticalFromLastInventory = lastInvLine
        ? lastInvLine.countedQty +
          (receivedSinceInvMap.get(product.id) ?? 0) -
          (soldSinceInvMap.get(product.id) ?? 0)
        : null;

      const proposedTransferQty = computeReplenishmentQuantity({
        targetQuantity,
        availableStock: currentStock,
        inTransitQuantity,
      });

      return {
        product,
        boutiqueId,
        targetQuantity,
        hasTargetConfigured,
        currentStock,
        depotAvailableStock,
        inTransitQuantity,
        soldSinceCheckpoint,
        soldInDailyReportsSinceCheckpoint,
        theoreticalBeforeSales: currentStock + soldSinceCheckpoint,
        theoreticalRemaining: currentStock,
        theoreticalFromLastInventory,
        lastPhysicalCountedQty: lastInvLine ? lastInvLine.countedQty : null,
        lastPhysicalVariance: lastInvLine ? lastInvLine.variance : null,
        checkpointLabel,
        proposedTransferQty,
        fulfillableFromDepotQty: Math.min(proposedTransferQty, Math.max(0, depotAvailableStock)),
        shortageAtDepot: proposedTransferQty > Math.max(0, depotAvailableStock),
      };
    })
    .sort((a, b) => {
      if (b.proposedTransferQty !== a.proposedTransferQty) {
        return b.proposedTransferQty - a.proposedTransferQty;
      }
      return a.product.reference.localeCompare(b.product.reference);
    });
}

export function validateAndNormalizeInventoryItems(
  items: InventoryItemCount[]
): { normalizedItems: InventoryItemCount[]; discrepanciesCount: number } {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('Sélectionnez au moins un article à inventorier.');
  }

  let discrepanciesCount = 0;
  const normalizedItems = items.map((raw) => {
    const theoreticalQty = Math.round(Number(raw.theoreticalQty));
    const countedQty = Math.round(Number(raw.countedQty));
    if (!Number.isFinite(countedQty) || countedQty < 0) {
      throw new Error(`La quantité comptée pour ${raw.name} doit être supérieure ou égale à 0.`);
    }
    const variance = countedQty - theoreticalQty;
    const justification = (raw.justification ?? '').trim().slice(0, 250);

    if (variance !== 0) {
      discrepanciesCount += 1;
      if (justification.length < 3) {
        throw new Error(
          `Justification obligatoire (min. 3 caractères) pour l’écart sur ${raw.name} (${raw.reference}) : écart ${variance > 0 ? `+${variance}` : variance}.`
        );
      }
    }

    return {
      productId: raw.productId,
      reference: raw.reference,
      name: raw.name,
      characteristics: (raw.characteristics ?? '').trim().slice(0, 300),
      theoreticalQty,
      countedQty,
      variance,
      justification,
    };
  });

  return { normalizedItems, discrepanciesCount };
}

export interface InventoryAdjustmentLine {
  productId: string;
  reference: string;
  name: string;
  delta: number;
  previousQty: number;
  nextQty: number;
  justification: string;
}

export function buildInventoryAdjustmentPlan(params: {
  actor: Pick<UserProfile, 'role' | 'isActive'>;
  inventory: Pick<
    InventoryRecord,
    'status' | 'discrepanciesCount' | 'adjustmentsApplied' | 'items' | 'locationId'
  >;
  currentStocksByProductId: Map<string, number>;
  allowNegativeOverride?: boolean;
  explicitAuthorizationReason?: string;
}): InventoryAdjustmentLine[] {
  const {
    actor,
    inventory,
    currentStocksByProductId,
    allowNegativeOverride = false,
    explicitAuthorizationReason,
  } = params;

  if (!actor.isActive || (actor.role !== 'manager' && actor.role !== 'super_admin')) {
    throw new Error(
      'Seul le Manager ou le Super Administrateur peut valider la régularisation des écarts d’inventaire.'
    );
  }
  if (inventory.status !== 'cloture') {
    throw new Error('Seul un inventaire clôturé peut faire l’objet d’une régularisation de stock.');
  }
  if (inventory.adjustmentsApplied) {
    throw new Error('Les écarts de cet inventaire ont déjà été régularisés en stock.');
  }

  const lines: InventoryAdjustmentLine[] = [];
  for (const item of inventory.items) {
    if (item.variance === 0) continue;
    const justification = (item.justification ?? '').trim();
    if (justification.length < 3) {
      throw new Error(
        `Impossible de régulariser ${item.name} (${item.reference}) sans justification d’écart tracée.`
      );
    }
    const previousQty = currentStocksByProductId.get(item.productId) ?? 0;
    const nextQty = computeValidatedStockBalance({
      currentQuantity: previousQty,
      delta: item.variance,
      actorRole: actor.role,
      operation: 'ajustement',
      allowNegativeOverride,
      explicitAuthorizationReason,
    });
    lines.push({
      productId: item.productId,
      reference: item.reference,
      name: item.name,
      delta: item.variance,
      previousQty,
      nextQty,
      justification,
    });
  }

  if (lines.length === 0) {
    throw new Error('Aucun écart à régulariser sur cette fiche d’inventaire.');
  }

  return lines;
}

export function canActorManageInventories(
  actor: Pick<UserProfile, 'role' | 'isActive'>
): boolean {
  return actor.isActive && (actor.role === 'manager' || actor.role === 'super_admin');
}

export function canActorViewSiteInventory(
  actor: Pick<UserProfile, 'role' | 'locationId' | 'isActive'>,
  locationId: LocationId
): boolean {
  if (!actor.isActive) return false;
  if (actor.role === 'super_admin' || actor.role === 'manager') return true;
  if (actor.role === 'vendeur_principal') return actor.locationId === locationId;
  return false;
}
