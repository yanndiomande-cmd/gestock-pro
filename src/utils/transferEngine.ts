import {
  StockLevel,
  Transfer,
  TransferItem,
  TransferReconciliationStatus,
  UserProfile,
} from '../types';
import { computeValidatedStockBalance } from './stockGuards';

export function formatTransferNumber(sequenceValue: number, year: number): string {
  const safeSeq = Math.max(1, Math.round(sequenceValue));
  return `TRF-${year}-${String(safeSeq).padStart(5, '0')}`;
}

export function canActorCreateTransfer(
  actor: Pick<UserProfile, 'role' | 'isActive'>
): boolean {
  return actor.isActive && actor.role === 'manager';
}

export function canActorDecideTransferReception(
  actor: Pick<UserProfile, 'role' | 'locationId' | 'isActive'>,
  transfer: Pick<Transfer, 'status' | 'destinationLocationId'>
): boolean {
  if (!actor.isActive) return false;
  if (actor.role !== 'vendeur_principal') return false;
  if (transfer.status !== 'en_attente') return false;
  return actor.locationId === transfer.destinationLocationId;
}

export function canActorReconcileTransfer(
  actor: Pick<UserProfile, 'role' | 'isActive'>,
  transfer: Pick<Transfer, 'status' | 'reconciliationStatus'>
): boolean {
  if (!actor.isActive) return false;
  if (actor.role !== 'manager' && actor.role !== 'super_admin') return false;
  if (transfer.status === 'en_attente') return false;
  return transfer.reconciliationStatus === 'en_attente_rapprochement';
}

export interface TransferCreationStockPlan {
  normalizedItems: TransferItem[];
  totalItemsCount: number;
  totalValue: number;
  depotUpdates: Array<{
    productId: string;
    previousAvailableQty: number;
    nextAvailableQty: number;
    previousReservedQty: number;
    nextReservedQty: number;
  }>;
}

export function buildTransferCreationStockPlan(params: {
  actor: Pick<UserProfile, 'role' | 'isActive'>;
  items: TransferItem[];
  depotStockByProductId: Map<string, Pick<StockLevel, 'quantity' | 'reservedQuantity'>>;
}): TransferCreationStockPlan {
  const { actor, items, depotStockByProductId } = params;
  if (!canActorCreateTransfer(actor)) {
    throw new Error('Seul le Manager du dépôt est autorisé à créer un transfert.');
  }
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('Ajoutez au moins un article au bon de transfert.');
  }

  // Merge duplicate product lines defensively so a product is never processed twice
  const merged = new Map<string, TransferItem>();
  for (const raw of items) {
    const qty = Math.round(Number(raw.quantity));
    const unitPrice = Math.max(0, Math.round(Number(raw.unitPrice)));
    if (!Number.isFinite(qty) || qty <= 0) {
      throw new Error(`La quantité transférée pour ${raw.name} doit être supérieure ou égale à 1.`);
    }
    const existing = merged.get(raw.productId);
    if (existing) {
      existing.quantity += qty;
    } else {
      merged.set(raw.productId, {
        productId: raw.productId,
        reference: raw.reference,
        name: raw.name,
        characteristics: (raw.characteristics ?? '').trim().slice(0, 600),
        quantity: qty,
        receivedQuantity: null,
        returnedQuantity: null,
        reconciledReturnedToDepotQty: null,
        reconciledLostQty: null,
        unitPrice,
      });
    }
  }

  const normalizedItems = Array.from(merged.values());
  let totalItemsCount = 0;
  let totalValue = 0;
  const depotUpdates: TransferCreationStockPlan['depotUpdates'] = [];

  for (const item of normalizedItems) {
    const stock = depotStockByProductId.get(item.productId);
    const currentAvail = stock?.quantity ?? 0;
    const currentReserved = stock?.reservedQuantity ?? 0;

    if (currentAvail < item.quantity) {
      throw new Error(
        `Stock insuffisant au Dépôt Principal pour ${item.name} (${item.reference}) : disponible ${currentAvail}, demandé ${item.quantity}.`
      );
    }

    const nextAvailableQty = computeValidatedStockBalance({
      currentQuantity: currentAvail,
      delta: -item.quantity,
      actorRole: actor.role,
      operation: 'transfert_sortie',
    });

    totalItemsCount += item.quantity;
    totalValue += item.quantity * item.unitPrice;
    depotUpdates.push({
      productId: item.productId,
      previousAvailableQty: currentAvail,
      nextAvailableQty,
      previousReservedQty: currentReserved,
      nextReservedQty: currentReserved + item.quantity,
    });
  }

  return {
    normalizedItems,
    totalItemsCount,
    totalValue,
    depotUpdates,
  };
}

export interface ReceptionLineInput {
  productId: string;
  receivedQuantity: number;
  returnedQuantity?: number;
}

export interface TransferReceptionLineTransition {
  productId: string;
  reference: string;
  name: string;
  characteristics: string;
  unitPrice: number;
  sentQuantity: number;
  receivedQuantity: number;
  returnedQuantity: number;
  missingQuantity: number;
  boutiqueEntryQty: number;
  depotReturnedToAvailableQty: number;
  depotReservedReleaseQty: number;
}

export interface TransferReceptionOutcome {
  decision: 'valide' | 'rejete';
  updatedItems: TransferItem[];
  receivedItemsCount: number;
  receivedValue: number;
  hasDiscrepancy: boolean;
  reconciliationStatus: TransferReconciliationStatus;
  anomalyComment: string | null;
  rejectionReason: string | null;
  lineTransitions: TransferReceptionLineTransition[];
}

export function buildTransferReceptionOutcome(params: {
  actor: Pick<UserProfile, 'role' | 'locationId' | 'isActive'>;
  transfer: Pick<Transfer, 'status' | 'destinationLocationId' | 'items' | 'transferNumber'>;
  decision: 'valide' | 'rejete';
  receivedQuantitiesByProductId?: Record<string, number>;
  returnedQuantitiesByProductId?: Record<string, number>;
  anomalyComment?: string;
  rejectionReason?: string;
}): TransferReceptionOutcome {
  const {
    actor,
    transfer,
    decision,
    receivedQuantitiesByProductId = {},
    returnedQuantitiesByProductId = {},
    anomalyComment = '',
    rejectionReason = '',
  } = params;

  if (actor.role === 'manager') {
    throw new Error('Règle de sécurité : le Manager ne peut jamais approuver ou rejeter une réception.');
  }
  if (transfer.status !== 'en_attente') {
    throw new Error('Ce transfert a déjà été traité et ne peut pas être validé deux fois.');
  }
  if (!canActorDecideTransferReception(actor, transfer)) {
    throw new Error(
      'Seul le Vendeur Principal de la boutique destinataire peut valider ou rejeter ce transfert.'
    );
  }

  const cleanAnomaly = anomalyComment.trim().slice(0, 400);
  const cleanRejection = rejectionReason.trim().slice(0, 400);

  if (decision === 'rejete' && cleanRejection.length < 3) {
    throw new Error('Un motif de rejet (minimum 3 caractères) est obligatoire.');
  }

  const lineTransitions: TransferReceptionLineTransition[] = [];
  const updatedItems: TransferItem[] = [];
  let receivedItemsCount = 0;
  let receivedValue = 0;
  let totalMissing = 0;

  for (const item of transfer.items) {
    const sent = Math.round(item.quantity);
    const rawReceived =
      receivedQuantitiesByProductId[item.productId] !== undefined
        ? Math.round(Number(receivedQuantitiesByProductId[item.productId]))
        : decision === 'valide'
          ? sent
          : 0;

    if (!Number.isFinite(rawReceived) || rawReceived < 0 || rawReceived > sent) {
      throw new Error(
        `Quantité reçue invalide pour ${item.name} (${item.reference}) : doit être comprise entre 0 et ${sent}.`
      );
    }

    if (decision === 'valide') {
      const missing = sent - rawReceived;
      totalMissing += missing;
      receivedItemsCount += rawReceived;
      receivedValue += rawReceived * item.unitPrice;

      updatedItems.push({
        ...item,
        characteristics: item.characteristics ?? '',
        receivedQuantity: rawReceived,
        returnedQuantity: 0,
        reconciledReturnedToDepotQty: item.reconciledReturnedToDepotQty ?? null,
        reconciledLostQty: item.reconciledLostQty ?? null,
      });

      lineTransitions.push({
        productId: item.productId,
        reference: item.reference,
        name: item.name,
        characteristics: item.characteristics ?? '',
        unitPrice: item.unitPrice,
        sentQuantity: sent,
        receivedQuantity: rawReceived,
        returnedQuantity: 0,
        missingQuantity: missing,
        boutiqueEntryQty: rawReceived,
        depotReturnedToAvailableQty: 0,
        // IMPORTANT: On release uniquement les quantités réellement entrées en boutique.
        // Les unités manquantes restent bloquées en réservation jusqu'au rapprochement physique !
        depotReservedReleaseQty: rawReceived,
      });
    } else {
      const rawReturned =
        returnedQuantitiesByProductId[item.productId] !== undefined
          ? Math.round(Number(returnedQuantitiesByProductId[item.productId]))
          : sent;

      if (!Number.isFinite(rawReturned) || rawReturned < 0 || rawReturned > sent) {
        throw new Error(
          `Quantité retournée invalide pour ${item.name} (${item.reference}) : doit être comprise entre 0 et ${sent}.`
        );
      }

      const missing = sent - rawReturned;
      totalMissing += missing;
      receivedItemsCount += rawReceived;

      updatedItems.push({
        ...item,
        characteristics: item.characteristics ?? '',
        receivedQuantity: rawReceived,
        returnedQuantity: rawReturned,
        reconciledReturnedToDepotQty: item.reconciledReturnedToDepotQty ?? null,
        reconciledLostQty: item.reconciledLostQty ?? null,
      });

      lineTransitions.push({
        productId: item.productId,
        reference: item.reference,
        name: item.name,
        characteristics: item.characteristics ?? '',
        unitPrice: item.unitPrice,
        sentQuantity: sent,
        receivedQuantity: rawReceived,
        returnedQuantity: rawReturned,
        missingQuantity: missing,
        boutiqueEntryQty: 0,
        // Seules les quantités retournées réintègrent le disponible du Dépôt ;
        // toute quantité manquante reste tracée en attente de rapprochement physique.
        depotReturnedToAvailableQty: rawReturned,
        depotReservedReleaseQty: rawReturned,
      });
    }
  }

  if (decision === 'valide' && receivedItemsCount <= 0) {
    throw new Error(
      'Aucune quantité reçue saisie (total = 0). Utilisez « Rejeter » si la livraison n’a pas été acceptée.'
    );
  }

  if (decision === 'valide' && totalMissing > 0 && cleanAnomaly.length < 5) {
    throw new Error(
      `Écart détecté (${totalMissing} unité(s) manquante(s)). Un commentaire explicatif d’anomalie (min. 5 caractères) est obligatoire.`
    );
  }

  const hasDiscrepancy = totalMissing > 0;
  // En cas de rejet, prévoir systématiquement le rapprochement physique (expédiées / reçues / retournées)
  const reconciliationStatus: TransferReconciliationStatus =
    decision === 'rejete' || hasDiscrepancy ? 'en_attente_rapprochement' : 'non_requis';

  return {
    decision,
    updatedItems,
    receivedItemsCount,
    receivedValue,
    hasDiscrepancy,
    reconciliationStatus,
    anomalyComment: cleanAnomaly.length > 0 ? cleanAnomaly : null,
    rejectionReason: decision === 'rejete' ? cleanRejection : null,
    lineTransitions,
  };
}

export interface ReconciliationLineInput {
  returnedToDepotQty: number;
  lostOrDamagedQty: number;
}

export interface ReconciliationPlan {
  updatedItems: TransferItem[];
  reconciliationNote: string;
  totalReturnedToDepot: number;
  totalLostConfirmed: number;
  lines: Array<{
    productId: string;
    reference: string;
    name: string;
    remainingDiscrepancy: number;
    returnedToDepotQty: number;
    lostOrDamagedQty: number;
  }>;
}

export function buildTransferReconciliationPlan(params: {
  actor: Pick<UserProfile, 'role' | 'isActive'>;
  transfer: Pick<Transfer, 'status' | 'reconciliationStatus' | 'items'>;
  byProductId: Record<string, ReconciliationLineInput>;
  reconciliationNote: string;
}): ReconciliationPlan {
  const { actor, transfer, byProductId, reconciliationNote } = params;
  if (!canActorReconcileTransfer(actor, transfer)) {
    throw new Error(
      'Seul le Manager ou le Super Administrateur peut finaliser le rapprochement physique après réception.'
    );
  }

  const cleanNote = reconciliationNote.trim().slice(0, 400);
  if (cleanNote.length < 5) {
    throw new Error('Une observation de rapprochement physique (min. 5 caractères) est obligatoire.');
  }

  let totalReturnedToDepot = 0;
  let totalLostConfirmed = 0;
  const lines: ReconciliationPlan['lines'] = [];

  const updatedItems: TransferItem[] = transfer.items.map((item) => {
    const accountedQty =
      transfer.status === 'valide'
        ? (item.receivedQuantity ?? item.quantity)
        : (item.returnedQuantity ?? item.quantity);
    const remainingDiscrepancy = Math.max(0, item.quantity - accountedQty);

    if (remainingDiscrepancy === 0) {
      lines.push({
        productId: item.productId,
        reference: item.reference,
        name: item.name,
        remainingDiscrepancy: 0,
        returnedToDepotQty: 0,
        lostOrDamagedQty: 0,
      });
      return {
        ...item,
        reconciledReturnedToDepotQty: 0,
        reconciledLostQty: 0,
      };
    }

    const input = byProductId[item.productId];
    if (!input) {
      throw new Error(`Rapprochement requis pour ${item.name} (${item.reference}).`);
    }

    const returned = Math.round(Number(input.returnedToDepotQty));
    const lost = Math.round(Number(input.lostOrDamagedQty));

    if (!Number.isFinite(returned) || !Number.isFinite(lost) || returned < 0 || lost < 0) {
      throw new Error(`Quantités de rapprochement invalides pour ${item.name}.`);
    }

    if (returned + lost !== remainingDiscrepancy) {
      throw new Error(
        `Rapprochement incohérent pour ${item.name} : Retournée (${returned}) + Perte confirmée (${lost}) doit être exactement égal à l’écart (${remainingDiscrepancy}). Aucune quantité ne peut disparaître.`
      );
    }

    totalReturnedToDepot += returned;
    totalLostConfirmed += lost;
    lines.push({
      productId: item.productId,
      reference: item.reference,
      name: item.name,
      remainingDiscrepancy,
      returnedToDepotQty: returned,
      lostOrDamagedQty: lost,
    });

    return {
      ...item,
      reconciledReturnedToDepotQty: returned,
      reconciledLostQty: lost,
    };
  });

  return {
    updatedItems,
    reconciliationNote: cleanNote,
    totalReturnedToDepot,
    totalLostConfirmed,
    lines,
  };
}
