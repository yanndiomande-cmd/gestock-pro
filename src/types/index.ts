import { Timestamp } from 'firebase/firestore';

export type LocationId = 'depot_principal' | 'boutique_1' | 'boutique_2';
export type UserLocationScope = LocationId | 'all';
export type UserRole = 'super_admin' | 'manager' | 'vendeur_principal' | 'vendeur_depot';

export type TransferStatus = 'en_attente' | 'valide' | 'rejete';
export type PaymentMethod = 'especes' | 'mobile_money' | 'virement' | 'carte';
export type FinanceEntryType = 'recette_vente' | 'depense' | 'versement_banque' | 'apport_caisse';
export type StockMovementType =
  | 'approvisionnement'
  | 'transfert_sortie'
  | 'transfert_entree'
  | 'transfert_rejet_retour'
  | 'vente'
  | 'vente_modification'
  | 'vente_annulation'
  | 'ajustement';

export interface LocationInfo {
  id: LocationId;
  name: string;
  type: 'depot' | 'boutique';
  address: string;
  phone: string;
  isActive: boolean;
  updatedAt: Timestamp;
}

export interface UserProfile {
  uid: string;
  matricule: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  role: UserRole;
  locationId: UserLocationScope;
  isActive: boolean;
  createdBy: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface StaffInvite {
  id: string;
  email: string;
  matricule: string;
  firstName: string;
  lastName: string;
  phone: string;
  role: UserRole;
  locationId: UserLocationScope;
  isClaimed: boolean;
  createdBy: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface StaffDirectoryEntry {
  uid: string;
  matricule: string;
  displayName: string;
  role: UserRole;
  locationId: UserLocationScope;
  isActive: boolean;
  updatedAt: Timestamp;
}

export interface Category {
  id: string;
  name: string;
  description: string;
  isActive: boolean;
  createdBy: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export type MinStockFormulaMode = 'max_minus_offset' | 'custom';

export interface Product {
  id: string;
  reference: string;
  name: string;
  characteristics?: string;
  category: string;
  unit: string;
  purchasePrice: number;
  sellingPrice: number;
  minStockThreshold: number;
  maxStockThreshold?: number | null;
  minStockFormula?: MinStockFormulaMode;
  minStockOffset?: number;
  barcode?: string | null;
  imageUrl: string | null;
  isActive: boolean;
  createdBy: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface StockLevel {
  id: string;
  locationId: LocationId;
  productId: string;
  productReference: string;
  productName: string;
  quantity: number;
  reservedQuantity: number;
  lastTransferId?: string | null;
  updatedAt: Timestamp;
}

export interface StockMovement {
  id: string;
  locationId: LocationId;
  productId: string;
  productReference: string;
  productName: string;
  type: StockMovementType;
  quantityDelta: number;
  balanceBefore: number;
  balanceAfter: number;
  referenceId: string;
  note: string;
  performedBy: string;
  performedByName: string;
  createdAt: Timestamp;
}

export type TransferReconciliationStatus =
  | 'non_requis'
  | 'en_attente_rapprochement'
  | 'rapproche';

export interface TransferItem {
  productId: string;
  reference: string;
  name: string;
  characteristics?: string;
  quantity: number;
  receivedQuantity?: number | null;
  returnedQuantity?: number | null;
  reconciledReturnedToDepotQty?: number | null;
  reconciledLostQty?: number | null;
  unitPrice: number;
}

export interface Transfer {
  id: string;
  transferNumber: string;
  sourceLocationId: 'depot_principal';
  destinationLocationId: 'boutique_1' | 'boutique_2';
  status: TransferStatus;
  items: TransferItem[];
  totalItemsCount: number;
  receivedItemsCount?: number | null;
  totalValue: number;
  receivedValue?: number | null;
  hasDiscrepancy?: boolean;
  notes: string;
  anomalyComment?: string | null;
  rejectionReason: string | null;
  reconciliationStatus?: TransferReconciliationStatus;
  reconciledBy?: string | null;
  reconciledByName?: string | null;
  reconciledAt?: Timestamp | null;
  reconciliationNote?: string | null;
  createdBy: string;
  createdByName: string;
  createdAt: Timestamp;
  validatedBy: string | null;
  validatedByName: string | null;
  validatedAt: Timestamp | null;
  updatedAt: Timestamp;
}

export type SaleStatus = 'validee' | 'annulee';

export interface PaymentSplit {
  method: PaymentMethod;
  amount: number;
}

export interface SaleItem {
  productId: string;
  reference: string;
  name: string;
  characteristics?: string;
  quantity: number;
  unitPrice: number;
  unitPurchasePrice?: number;
  subtotal: number;
}

export interface Sale {
  id: string;
  saleNumber: string;
  locationId: LocationId;
  sellerId: string;
  sellerName: string;
  sellerMatricule: string;
  items: SaleItem[];
  totalAmount: number;
  paymentMethod: PaymentMethod;
  paymentBreakdown?: PaymentSplit[];
  customerName: string;
  notes: string;
  status?: SaleStatus;
  cancelledAt?: Timestamp | null;
  cancelledBy?: string | null;
  cancelledByName?: string | null;
  cancellationReason?: string | null;
  editableUntil: Timestamp;
  createdAt: Timestamp;
  updatedAt: Timestamp;
  lastEditedBy: string | null;
}

export type DailyReportStatus = 'valide' | 'supprime';

export interface DailyReportSaleSummary {
  saleId: string;
  saleNumber: string;
  createdAtLabel: string;
  sellerName: string;
  customerName: string;
  paymentMethod: PaymentMethod;
  totalAmount: number;
  itemsCount: number;
}

export interface DailyReportItemLine {
  productId: string;
  reference: string;
  name: string;
  characteristics: string;
  quantitySold: number;
  unitPrice: number;
  subtotal: number;
}

export interface DailyReport {
  id: string;
  reportNumber: string;
  reportDateKey: string;
  reportDateLabel: string;
  locationId: LocationId;
  locationName: string;
  sellerId: string;
  sellerName: string;
  sellerMatricule: string;
  salesIds: string[];
  salesDetails: DailyReportSaleSummary[];
  items: DailyReportItemLine[];
  salesCount: number;
  totalQuantity: number;
  totalAmount: number;
  notes: string;
  status: DailyReportStatus;
  deletedAt: Timestamp | null;
  deletedBy: string | null;
  deletedByName: string | null;
  deletionReason: string | null;
  editableUntil: Timestamp;
  createdAt: Timestamp;
  updatedAt: Timestamp;
  lastEditedBy: string | null;
}

export interface FinanceEntry {
  id: string;
  referenceNumber?: string;
  locationId: LocationId;
  type: FinanceEntryType;
  category: string;
  amount: number;
  paymentMethod?: PaymentMethod;
  description: string;
  relatedSaleId: string | null;
  receiptUrl: string | null;
  createdBy: string;
  createdByName: string;
  createdAt: Timestamp;
}

export interface AuditLog {
  id: string;
  action: string;
  entityType:
    | 'user'
    | 'product'
    | 'category'
    | 'stock'
    | 'transfer'
    | 'sale'
    | 'daily_report'
    | 'finance'
    | 'location'
    | 'inventory';
  entityId: string;
  locationId: UserLocationScope;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
  summary: string;
  createdAt: Timestamp;
}

export interface BoutiqueTarget {
  id: string;
  locationId: 'boutique_1' | 'boutique_2';
  productId: string;
  productReference: string;
  productName: string;
  targetQuantity: number;
  updatedBy: string;
  updatedByName: string;
  updatedAt: Timestamp;
}

export interface InventoryItemCount {
  productId: string;
  reference: string;
  name: string;
  characteristics?: string;
  theoreticalQty: number;
  countedQty: number;
  variance: number;
  justification?: string;
}

export interface InventoryRecord {
  id: string;
  inventoryNumber: string;
  locationId: LocationId;
  status: 'brouillon' | 'cloture';
  items: InventoryItemCount[];
  totalItemsChecked: number;
  discrepanciesCount: number;
  notes: string;
  adjustmentsApplied?: boolean;
  validatedBy?: string | null;
  validatedByName?: string | null;
  validatedAt?: Timestamp | null;
  performedBy: string;
  performedByName: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export type AppSection =
  | 'dashboard'
  | 'articles'
  | 'depot'
  | 'boutique_1'
  | 'boutique_2'
  | 'ventes'
  | 'rapports'
  | 'transferts'
  | 'depenses'
  | 'finances'
  | 'personnel'
  | 'inventaires'
  | 'alertes'
  | 'historique'
  | 'parametres';

export const ROLE_LABELS: Record<UserRole, string> = {
  super_admin: 'Super administrateur',
  manager: 'Responsable',
  vendeur_principal: 'Vendeur principal',
  vendeur_depot: 'Vendeur du dépôt',
};

export const LOCATION_LABELS: Record<UserLocationScope, string> = {
  depot_principal: 'Dépôt principal',
  boutique_1: 'Boutique 1',
  boutique_2: 'Boutique 2',
  all: 'Tous les sites',
};

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  especes: 'Espèces',
  mobile_money: 'Mobile Money',
  virement: 'Virement bancaire',
  carte: 'Carte bancaire',
};

export const TRANSFER_STATUS_LABELS: Record<TransferStatus, string> = {
  en_attente: 'En attente',
  valide: 'Effectué',
  rejete: 'Rejeté',
};

export const FINANCE_TYPE_LABELS: Record<FinanceEntryType, string> = {
  recette_vente: 'Recette vente',
  depense: 'Dépense',
  versement_banque: 'Versement banque',
  apport_caisse: 'Apport caisse',
};
