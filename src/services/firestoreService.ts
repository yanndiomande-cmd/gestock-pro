import { User as FirebaseUser } from 'firebase/auth';
import {
  addDoc,
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  where,
  writeBatch,
} from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { getDownloadURL, ref, uploadBytes } from 'firebase/storage';
import { auth, db, functions, handleFirestoreError, OperationType, storage } from '../lib/firebase';
import {
  BoutiqueTarget,
  Category,
  DailyReport,
  DailyReportItemLine,
  DailyReportSaleSummary,
  FinanceEntryType,
  InventoryItemCount,
  InventoryRecord,
  LocationId,
  MinStockFormulaMode,
  PaymentMethod,
  PaymentSplit,
  Product,
  Sale,
  SaleItem,
  StockLevel,
  Transfer,
  TransferItem,
  UserLocationScope,
  UserProfile,
  UserRole,
} from '../types';
import { ParsedImportProductRow } from '../utils/articlesExport';
import { generateDocId } from '../utils/format';
import {
  canActorCancelSale,
  canActorDeleteDailyReport,
  canActorDeleteSale,
  canActorEditDailyReport,
  canActorEditSale,
  canActorEstablishDailyReport,
  canActorRecordSaleAtLocation,
  computeSaleTotals,
  isDailyReportEditableWithin30Minutes,
  isSaleEditableWithin30Minutes,
} from '../utils/salesEngine';
import {
  computeValidatedStockBalance,
  DEFAULT_MIN_STOCK_OFFSET,
  formatArticleReference,
  sanitizeStockSnapshotFields,
  validateConfigurableThresholds,
} from '../utils/stockGuards';
import {
  buildInventoryAdjustmentPlan,
  formatInventoryNumber,
  validateAndNormalizeInventoryItems,
} from '../utils/inventoryEngine';
import {
  buildTransferCreationStockPlan,
  buildTransferReceptionOutcome,
  buildTransferReconciliationPlan,
  formatTransferNumber,
  ReconciliationLineInput,
} from '../utils/transferEngine';
import {
  canActorRecordFinanceAtLocation,
  formatExpenseNumber,
  formatFinanceNumber,
  normalizePaymentBreakdown,
} from '../utils/financeEngine';

const BOOTSTRAPPED_SUPER_ADMIN_EMAIL = 'yannd385@gmail.com';

function actorDisplayName(actor: UserProfile): string {
  const full = `${actor.firstName ?? ''} ${actor.lastName ?? ''}`.trim();
  if (full.length >= 2) return full.slice(0, 160);
  return (actor.email || actor.matricule || 'Utilisateur').slice(0, 160);
}

function getAbidjanYear(): number {
  const formatted = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Abidjan',
    year: 'numeric',
  }).format(new Date());
  return Number(formatted) || new Date().getFullYear();
}

export async function uploadOptionalFile(
  folder: 'products' | 'receipts',
  file: File
): Promise<string | null> {
  try {
    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 60);
    const storageRef = ref(storage, `${folder}/${Date.now()}_${safeName}`);
    await uploadBytes(storageRef, file);
    const url = await getDownloadURL(storageRef);
    return url;
  } catch (err) {
    console.warn('Upload Firebase Storage ignoré ou non activé:', err);
    return null;
  }
}

export async function initializeSystemReferenceData(adminUid: string): Promise<void> {
  const defaultLocations: Array<{
    id: LocationId;
    name: string;
    type: 'depot' | 'boutique';
    address: string;
    phone: string;
  }> = [
    {
      id: 'depot_principal',
      name: 'Dépôt Principal',
      type: 'depot',
      address: 'Zone Industrielle, Abidjan',
      phone: '+225 27 20 00 00 01',
    },
    {
      id: 'boutique_1',
      name: 'Boutique 1',
      type: 'boutique',
      address: 'Plateau, Avenue Chardy, Abidjan',
      phone: '+225 27 20 00 00 02',
    },
    {
      id: 'boutique_2',
      name: 'Boutique 2',
      type: 'boutique',
      address: 'Cocody Angré, Abidjan',
      phone: '+225 27 20 00 00 03',
    },
  ];

  try {
    const batch = writeBatch(db);
    let hasWrites = false;

    const locSnaps = await Promise.all(
      defaultLocations.map((loc) => getDoc(doc(db, 'locations', loc.id)))
    );
    defaultLocations.forEach((loc, idx) => {
      if (!locSnaps[idx].exists()) {
        batch.set(doc(db, 'locations', loc.id), {
          ...loc,
          isActive: true,
          updatedAt: serverTimestamp(),
        });
        hasWrites = true;
      }
    });

    const counters = [
      { id: 'users_seq', prefix: 'VND', initial: 1 },
      { id: 'products_seq', prefix: 'ART', initial: 0 },
      { id: 'sales_seq', prefix: 'VNT', initial: 0 },
      { id: 'transfers_seq', prefix: 'TRF', initial: 0 },
    ];

    const counterSnaps = await Promise.all(
      counters.map((c) => getDoc(doc(db, 'counters', c.id)))
    );
    counters.forEach((c, idx) => {
      if (!counterSnaps[idx].exists()) {
        batch.set(doc(db, 'counters', c.id), {
          currentValue: c.initial,
          prefix: c.prefix,
          updatedAt: serverTimestamp(),
        });
        hasWrites = true;
      }
    });

    if (hasWrites) {
      batch.set(doc(db, 'audit_logs', generateDocId('log')), {
        action: 'SYSTEM_INITIALIZED',
        entityType: 'location',
        entityId: 'all',
        locationId: 'all',
        actorUid: adminUid,
        actorName: 'Super Administrateur',
        actorRole: 'super_admin',
        summary: 'Initialisation des 3 emplacements et des séquences automatiques GESTOCK PRO',
        createdAt: serverTimestamp(),
      });
      await batch.commit();
    }
  } catch (err) {
    console.warn('Initialisation référentiel différée:', err);
  }
}

export async function resolveUserProfileOnLogin(
  fbUser: FirebaseUser
): Promise<UserProfile> {
  const userRef = doc(db, 'users', fbUser.uid);
  let userSnap;
  try {
    userSnap = await getDoc(userRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `users/${fbUser.uid}`);
  }

  if (userSnap.exists()) {
    const profile = userSnap.data() as UserProfile;
    if (!profile.isActive) {
      throw new Error('ACCOUNT_SUSPENDED: Votre compte a été désactivé par le Super Administrateur.');
    }
    if (profile.role === 'super_admin') {
      await initializeSystemReferenceData(fbUser.uid);
    }
    return profile;
  }

  const email = (fbUser.email || '').toLowerCase();

  // Bootstrapped owner auto-init (only yannd385@gmail.com with verified email)
  if (email === BOOTSTRAPPED_SUPER_ADMIN_EMAIL && fbUser.emailVerified) {
    const displayNameParts = (fbUser.displayName || 'Super Administrateur').trim().split(/\s+/);
    const firstName = (displayNameParts[0] || 'Super').slice(0, 80);
    const lastName = (displayNameParts.slice(1).join(' ') || 'Administrateur').slice(0, 80);
    const matricule = 'VND-00001';

    try {
      const batch = writeBatch(db);
      batch.set(userRef, {
        uid: fbUser.uid,
        matricule,
        firstName,
        lastName,
        email,
        phone: '',
        role: 'super_admin',
        locationId: 'all',
        isActive: true,
        createdBy: fbUser.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(db, 'staff_directory', fbUser.uid), {
        uid: fbUser.uid,
        matricule,
        displayName: `${firstName} ${lastName}`.trim(),
        role: 'super_admin',
        locationId: 'all',
        isActive: true,
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
      await initializeSystemReferenceData(fbUser.uid);

      const createdSnap = await getDoc(userRef);
      return createdSnap.data() as UserProfile;
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `users/${fbUser.uid}`);
    }
  }

  // Check if Super Admin created a pre-provisioned invite for this verified Google email
  if (email && fbUser.emailVerified) {
    const inviteRef = doc(db, 'staff_invites', email);
    try {
      const inviteSnap = await getDoc(inviteRef);
      if (inviteSnap.exists()) {
        const invite = inviteSnap.data();
        if (invite.isClaimed === false) {
          const batch = writeBatch(db);
          batch.set(userRef, {
            uid: fbUser.uid,
            matricule: invite.matricule,
            firstName: invite.firstName,
            lastName: invite.lastName,
            email,
            phone: invite.phone || '',
            role: invite.role,
            locationId: invite.locationId,
            isActive: true,
            createdBy: invite.createdBy,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          batch.set(doc(db, 'staff_directory', fbUser.uid), {
            uid: fbUser.uid,
            matricule: invite.matricule,
            displayName: `${invite.firstName} ${invite.lastName}`.trim(),
            role: invite.role,
            locationId: invite.locationId,
            isActive: true,
            updatedAt: serverTimestamp(),
          });
          batch.update(inviteRef, {
            isClaimed: true,
            updatedAt: serverTimestamp(),
          });
          await batch.commit();

          const createdSnap = await getDoc(userRef);
          return createdSnap.data() as UserProfile;
        }
      }
    } catch {
      // Fall through to access denied
    }
  }

  throw new Error(
    'NO_ACCOUNT: Aucun compte employé actif associé à cet identifiant. L’auto-inscription est désactivée : veuillez contacter le Super Administrateur.'
  );
}

// ============================================================================
// PERSONNEL (SUPER ADMIN EXCLUSIF)
// ============================================================================

export interface CreateStaffInput {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  role: UserRole;
  locationId: UserLocationScope;
  isActive: boolean;
}

export interface CreateStaffResult {
  matricule: string;
  generatedPassword: string | null;
  mode: 'auth_created' | 'invite_fallback';
  warning?: string;
}

export async function createStaffAccount(
  actor: UserProfile,
  input: CreateStaffInput
): Promise<CreateStaffResult> {
  if (actor.role !== 'super_admin') {
    throw new Error('Seul le Super Administrateur peut créer des comptes.');
  }
  const currentUser = auth.currentUser;
  if (!currentUser) throw new Error('Session expirée.');
  const idToken = await currentUser.getIdToken();

  const normalizedEmail = input.email.trim().toLowerCase();
  const displayName = `${input.firstName.trim()} ${input.lastName.trim()}`.trim();

  const resolvedLocation: UserLocationScope =
    input.role === 'super_admin' || input.role === 'manager'
      ? 'all'
      : input.role === 'vendeur_depot'
        ? 'depot_principal'
        : input.locationId === 'boutique_1' || input.locationId === 'boutique_2'
          ? input.locationId
          : 'boutique_1';

  // Prefer deployed Firebase Cloud Function (full Admin SDK + Custom Claims + atomic VND-00001),
  // falling back cleanly to the Express server /api/admin/create-user route if Functions aren't deployed yet.
  try {
    const createFn = httpsCallable<
      CreateStaffInput & { locationId: UserLocationScope },
      { mode?: 'auth_created'; uid: string; matricule: string; generatedPassword: string }
    >(functions, 'createStaffAccount');
    const fnRes = await createFn({
      ...input,
      email: normalizedEmail,
      locationId: resolvedLocation,
    });
    if (fnRes.data?.matricule && fnRes.data?.generatedPassword) {
      return {
        matricule: fnRes.data.matricule,
        generatedPassword: fnRes.data.generatedPassword,
        mode: 'auth_created',
      };
    }
  } catch (fnErr) {
    const code = (fnErr as { code?: string })?.code || '';
    if (code === 'functions/permission-denied' || code === 'functions/unauthenticated' || code === 'functions/invalid-argument') {
      throw new Error(fnErr instanceof Error ? fnErr.message : 'Création refusée par Cloud Functions.');
    }
    // Cloud Function not deployed/reachable locally -> fall back to Express API
  }

  const resp = await fetch('/api/admin/create-user', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({
      email: normalizedEmail,
      displayName,
      role: input.role,
      locationId: resolvedLocation,
      isActive: input.isActive,
    }),
  });

  const serverResult = (await resp.json()) as {
    mode?: 'auth_created' | 'invite_fallback';
    uid?: string | null;
    generatedPassword?: string | null;
    warning?: string;
    error?: string;
  };

  if (!resp.ok) {
    throw new Error(serverResult.error || 'Échec de création du compte Auth.');
  }

  try {
    const matricule = await runTransaction(db, async (tx) => {
      const counterRef = doc(db, 'counters', 'users_seq');
      const counterSnap = await tx.get(counterRef);
      const currentVal = counterSnap.exists() ? (counterSnap.data().currentValue as number) : 1;
      const nextVal = currentVal + 1;
      const formattedMatricule = `VND-${String(nextVal).padStart(5, '0')}`;

      if (counterSnap.exists()) {
        tx.update(counterRef, { currentValue: nextVal, updatedAt: serverTimestamp() });
      } else {
        tx.set(counterRef, { currentValue: nextVal, prefix: 'VND', updatedAt: serverTimestamp() });
      }

      if (serverResult.mode === 'auth_created' && serverResult.uid) {
        const uid = serverResult.uid;
        tx.set(doc(db, 'users', uid), {
          uid,
          matricule: formattedMatricule,
          firstName: input.firstName.trim(),
          lastName: input.lastName.trim(),
          email: normalizedEmail,
          phone: input.phone.trim(),
          role: input.role,
          locationId: resolvedLocation,
          isActive: input.isActive,
          createdBy: actor.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        tx.set(doc(db, 'staff_directory', uid), {
          uid,
          matricule: formattedMatricule,
          displayName,
          role: input.role,
          locationId: resolvedLocation,
          isActive: input.isActive,
          updatedAt: serverTimestamp(),
        });
        tx.set(doc(db, 'audit_logs', generateDocId('log')), {
          action: 'USER_CREATED',
          entityType: 'user',
          entityId: uid,
          locationId: resolvedLocation,
          actorUid: actor.uid,
          actorName: actorDisplayName(actor),
          actorRole: actor.role,
          summary: `Création du compte ${formattedMatricule} (${displayName} · ${input.role} · ${input.isActive ? 'actif' : 'suspendu'})`,
          createdAt: serverTimestamp(),
        });
      } else {
        tx.set(doc(db, 'staff_invites', normalizedEmail), {
          email: normalizedEmail,
          matricule: formattedMatricule,
          firstName: input.firstName.trim(),
          lastName: input.lastName.trim(),
          phone: input.phone.trim(),
          role: input.role,
          locationId: resolvedLocation,
          isClaimed: false,
          createdBy: actor.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        tx.set(doc(db, 'audit_logs', generateDocId('log')), {
          action: 'USER_INVITED',
          entityType: 'user',
          entityId: normalizedEmail,
          locationId: resolvedLocation,
          actorUid: actor.uid,
          actorName: actorDisplayName(actor),
          actorRole: actor.role,
          summary: `Invitation sécurisée ${formattedMatricule} créée pour ${displayName} (${normalizedEmail})`,
          createdAt: serverTimestamp(),
        });
      }

      return formattedMatricule;
    });

    return {
      matricule,
      generatedPassword: serverResult.generatedPassword ?? null,
      mode: serverResult.mode || 'auth_created',
      warning: serverResult.warning,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'users');
  }
}

export async function toggleUserActiveStatus(
  actor: UserProfile,
  targetUser: UserProfile,
  nextActive: boolean
): Promise<void> {
  if (actor.role !== 'super_admin') {
    throw new Error('Action réservée au Super Administrateur.');
  }
  if (targetUser.uid === actor.uid && !nextActive) {
    throw new Error('Vous ne pouvez pas désactiver votre propre compte Super Administrateur.');
  }

  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'users', targetUser.uid), {
      isActive: nextActive,
      updatedAt: serverTimestamp(),
    });
    batch.update(doc(db, 'staff_directory', targetUser.uid), {
      isActive: nextActive,
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, 'audit_logs', generateDocId('log')), {
      action: nextActive ? 'USER_ACTIVATED' : 'USER_SUSPENDED',
      entityType: 'user',
      entityId: targetUser.uid,
      locationId: targetUser.locationId,
      actorUid: actor.uid,
      actorName: actorDisplayName(actor),
      actorRole: actor.role,
      summary: `${nextActive ? 'Activation' : 'Désactivation'} du compte ${targetUser.matricule} (${targetUser.firstName} ${targetUser.lastName})`,
      createdAt: serverTimestamp(),
    });
    await batch.commit();

    const currentUser = auth.currentUser;
    if (currentUser) {
      const idToken = await currentUser.getIdToken();
      await fetch('/api/admin/update-user-claims', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
        body: JSON.stringify({
          targetUid: targetUser.uid,
          role: targetUser.role,
          locationId: targetUser.locationId,
          isActive: nextActive,
        }),
      }).catch(() => {});
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${targetUser.uid}`);
  }
}

export async function updateUserRoleAndLocation(
  actor: UserProfile,
  targetUser: UserProfile,
  role: UserRole,
  locationId: UserLocationScope,
  phone: string,
  firstName?: string,
  lastName?: string
): Promise<void> {
  if (actor.role !== 'super_admin') {
    throw new Error('Action réservée au Super Administrateur.');
  }

  const resolvedLocation: UserLocationScope =
    role === 'super_admin' || role === 'manager'
      ? 'all'
      : role === 'vendeur_depot'
        ? 'depot_principal'
        : locationId === 'boutique_1' || locationId === 'boutique_2'
          ? locationId
          : 'boutique_1';

  const nextFirstName = (firstName?.trim() || targetUser.firstName).slice(0, 80);
  const nextLastName = (lastName?.trim() || targetUser.lastName).slice(0, 80);
  const nextPhone = phone.trim().slice(0, 40);

  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'users', targetUser.uid), {
      firstName: nextFirstName,
      lastName: nextLastName,
      role,
      locationId: resolvedLocation,
      phone: nextPhone,
      updatedAt: serverTimestamp(),
    });
    batch.update(doc(db, 'staff_directory', targetUser.uid), {
      displayName: `${nextFirstName} ${nextLastName}`.trim(),
      role,
      locationId: resolvedLocation,
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, 'audit_logs', generateDocId('log')), {
      action: 'USER_UPDATED',
      entityType: 'user',
      entityId: targetUser.uid,
      locationId: resolvedLocation,
      actorUid: actor.uid,
      actorName: actorDisplayName(actor),
      actorRole: actor.role,
      summary: `Modification profil ${targetUser.matricule} (${nextFirstName} ${nextLastName}) → rôle ${role}, site ${resolvedLocation}`,
      createdAt: serverTimestamp(),
    });
    await batch.commit();

    const currentUser = auth.currentUser;
    if (currentUser) {
      const idToken = await currentUser.getIdToken();
      await fetch('/api/admin/update-user-claims', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
        body: JSON.stringify({
          targetUid: targetUser.uid,
          role,
          locationId: resolvedLocation,
          isActive: targetUser.isActive,
        }),
      }).catch(() => {});
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${targetUser.uid}`);
  }
}

export async function resetStaffPassword(
  actor: UserProfile,
  targetUser: UserProfile,
  customPassword?: string
): Promise<{ mode: string; generatedPassword: string | null; message?: string }> {
  if (actor.role !== 'super_admin') {
    throw new Error('Le changement de mot de passe est réservé au Super Administrateur.');
  }
  const currentUser = auth.currentUser;
  if (!currentUser) throw new Error('Session expirée.');
  const idToken = await currentUser.getIdToken();

  // Try deployed Cloud Function first (Admin SDK), fall back to Express /api/admin/reset-password
  try {
    const resetFn = httpsCallable<
      { targetUid: string; newPassword?: string },
      { generatedPassword: string }
    >(functions, 'resetStaffPassword');
    const fnRes = await resetFn({
      targetUid: targetUser.uid,
      newPassword: customPassword?.trim() || undefined,
    });
    if (fnRes.data?.generatedPassword) {
      return {
        mode: 'password_updated',
        generatedPassword: fnRes.data.generatedPassword,
      };
    }
  } catch (fnErr) {
    const code = (fnErr as { code?: string })?.code || '';
    if (code === 'functions/permission-denied' || code === 'functions/unauthenticated' || code === 'functions/invalid-argument') {
      throw new Error(fnErr instanceof Error ? fnErr.message : 'Action refusée.');
    }
  }

  const resp = await fetch('/api/admin/reset-password', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({
      targetUid: targetUser.uid,
      email: targetUser.email,
      newPassword: customPassword?.trim() || undefined,
    }),
  });

  const data = (await resp.json()) as {
    mode: string;
    generatedPassword: string | null;
    message?: string;
    error?: string;
  };
  if (!resp.ok) {
    throw new Error(data.error || 'Échec de réinitialisation du mot de passe.');
  }

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'audit_logs', generateDocId('log')), {
      action: 'PASSWORD_RESET',
      entityType: 'user',
      entityId: targetUser.uid,
      locationId: targetUser.locationId,
      actorUid: actor.uid,
      actorName: actorDisplayName(actor),
      actorRole: actor.role,
      summary: `Modification/réinitialisation du mot de passe pour ${targetUser.matricule} (${targetUser.firstName} ${targetUser.lastName})`,
      createdAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, 'audit_logs');
  }

  return data;
}

// ============================================================================
// CATÉGORIES D'ARTICLES (MANAGER / SUPER ADMIN)
// ============================================================================

export async function createCategory(
  actor: UserProfile,
  input: { name: string; description: string }
): Promise<string> {
  if (actor.role !== 'super_admin' && actor.role !== 'manager') {
    throw new Error('Seul le Responsable ou le Super Administrateur peut créer une catégorie.');
  }
  const name = input.name.trim();
  const description = input.description.trim().slice(0, 300);
  if (name.length < 2 || name.length > 80) {
    throw new Error('Le nom de la catégorie doit contenir entre 2 et 80 caractères.');
  }

  try {
    const categoryRef = await addDoc(collection(db, 'categories'), {
      name,
      description,
      isActive: true,
      createdBy: actor.uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await addDoc(collection(db, 'audit_logs'), {
      action: 'CATEGORY_CREATED',
      entityType: 'category',
      entityId: categoryRef.id,
      locationId: 'all',
      actorUid: actor.uid,
      actorName: actorDisplayName(actor),
      actorRole: actor.role,
      summary: `Création catégorie « ${name} »`.slice(0, 300),
      createdAt: serverTimestamp(),
    });
    return categoryRef.id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, 'categories');
  }
}

export async function updateCategory(
  actor: UserProfile,
  category: Category,
  updates: { name: string; description: string; isActive: boolean }
): Promise<void> {
  if (actor.role !== 'super_admin' && actor.role !== 'manager') {
    throw new Error('Seul le Responsable ou le Super Administrateur peut modifier une catégorie.');
  }
  const name = updates.name.trim();
  const description = updates.description.trim().slice(0, 300);
  if (name.length < 2 || name.length > 80) {
    throw new Error('Le nom de la catégorie doit contenir entre 2 et 80 caractères.');
  }

  const statusChanged = category.isActive !== updates.isActive;
  const action = statusChanged
    ? updates.isActive
      ? 'CATEGORY_ACTIVATED'
      : 'CATEGORY_DEACTIVATED'
    : 'CATEGORY_UPDATED';

  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'categories', category.id), {
      name,
      description,
      isActive: updates.isActive,
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, 'audit_logs', generateDocId('log')), {
      action,
      entityType: 'category',
      entityId: category.id,
      locationId: 'all',
      actorUid: actor.uid,
      actorName: actorDisplayName(actor),
      actorRole: actor.role,
      summary: `${
        statusChanged
          ? updates.isActive
            ? 'Activation'
            : 'Désactivation'
          : 'Mise à jour'
      } de la catégorie « ${name} »`.slice(0, 300),
      createdAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `categories/${category.id}`);
  }
}

// ============================================================================
// CATALOGUE ARTICLES & GESTION DES STOCKS PAR EMPLACEMENT (TRANSACTIONS ATOMIQUES)
// ============================================================================

export interface CreateProductInput {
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
  initialDepotQuantity: number;
  imageFile?: File | null;
}

export async function createProductWithAutoRef(
  actor: UserProfile,
  input: CreateProductInput
): Promise<string> {
  if (actor.role !== 'super_admin' && actor.role !== 'manager') {
    throw new Error('Seul le Manager ou le Super Administrateur peut créer un article.');
  }

  const name = input.name.trim();
  const category = input.category.trim();
  const unit = input.unit.trim();
  const characteristics = (input.characteristics ?? '').trim().slice(0, 600);
  const rawBarcode = (input.barcode ?? '').trim().slice(0, 64);
  const barcode = rawBarcode.length > 0 ? rawBarcode : null;

  if (name.length < 2 || name.length > 140) {
    throw new Error('Le nom de l’article doit contenir entre 2 et 140 caractères.');
  }
  if (category.length < 2 || category.length > 80) {
    throw new Error('La catégorie est obligatoire (2 à 80 caractères).');
  }

  const {
    min: minThreshold,
    max: maxThreshold,
    formulaMode,
    formulaOffset,
  } = validateConfigurableThresholds(
    input.minStockThreshold,
    input.maxStockThreshold ?? null,
    {
      formulaMode: input.minStockFormula ?? 'max_minus_offset',
      formulaOffset: input.minStockOffset ?? DEFAULT_MIN_STOCK_OFFSET,
    }
  );

  let imageUrl: string | null = null;
  if (input.imageFile) {
    imageUrl = await uploadOptionalFile('products', input.imageFile);
  }

  const rawInitQty = Number(input.initialDepotQuantity ?? 0);
  if (!Number.isFinite(rawInitQty) || rawInitQty < 0) {
    throw new Error('Le stock initial du Dépôt doit être un nombre supérieur ou égal à 0.');
  }

  const initQty = computeValidatedStockBalance({
    currentQuantity: 0,
    delta: Math.round(rawInitQty),
    actorRole: actor.role,
    operation: 'approvisionnement',
  });
  const purchasePrice = Math.max(0, Math.round(input.purchasePrice));
  const sellingPrice = Math.max(0, Math.round(input.sellingPrice));

  try {
    const refCode = await runTransaction(db, async (tx) => {
      const counterRef = doc(db, 'counters', 'products_seq');
      const counterSnap = await tx.get(counterRef);
      const currentVal = counterSnap.exists() ? (counterSnap.data().currentValue as number) : 0;
      const nextVal = currentVal + 1;
      const formatted = formatArticleReference(nextVal);

      if (counterSnap.exists()) {
        tx.update(counterRef, { currentValue: nextVal, updatedAt: serverTimestamp() });
      } else {
        tx.set(counterRef, { currentValue: nextVal, prefix: 'ART', updatedAt: serverTimestamp() });
      }
      return formatted;
    });

    const articleRef = await addDoc(collection(db, 'articles'), {
      reference: refCode,
      name,
      characteristics,
      category,
      unit,
      purchasePrice,
      sellingPrice,
      minStockThreshold: minThreshold,
      maxStockThreshold: maxThreshold,
      minStockFormula: formulaMode,
      minStockOffset: formulaOffset,
      barcode,
      imageUrl,
      isActive: true,
      createdBy: actor.uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    const productId = articleRef.id;

    // Toujours créer le document de stock du Dépôt principal avec la quantité initiale réelle
    const stockId = `depot_principal_${productId}`;
    await setDoc(doc(db, 'stocks', stockId), {
      locationId: 'depot_principal',
      productId,
      productReference: refCode,
      productName: name,
      quantity: initQty,
      reservedQuantity: 0,
      lastTransferId: null,
      updatedAt: serverTimestamp(),
    });

    if (initQty > 0) {
      await addDoc(collection(db, 'stock_movements'), {
        locationId: 'depot_principal',
        productId,
        productReference: refCode,
        productName: name,
        type: 'approvisionnement',
        quantityDelta: initQty,
        balanceBefore: 0,
        balanceAfter: initQty,
        referenceId: productId,
        note: 'Stock initial au Dépôt principal à la création de l’article',
        performedBy: actor.uid,
        performedByName: actorDisplayName(actor),
        createdAt: serverTimestamp(),
      });
    }

    await addDoc(collection(db, 'audit_logs'), {
      action: 'PRODUCT_CREATED',
      entityType: 'product',
      entityId: productId,
      locationId: 'depot_principal',
      actorUid: actor.uid,
      actorName: actorDisplayName(actor),
      actorRole: actor.role,
      summary: `Création article ${refCode} (${name}) · Cat. ${category} · Stock initial Dépôt: ${initQty}`.slice(
        0,
        300
      ),
      createdAt: serverTimestamp(),
    });

    return refCode;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, 'articles');
  }
}

export async function updateProductDetails(
  actor: UserProfile,
  product: Product,
  updates: {
    name: string;
    characteristics: string;
    category: string;
    unit: string;
    purchasePrice: number;
    sellingPrice: number;
    minStockThreshold: number;
    maxStockThreshold: number | null;
    minStockFormula?: MinStockFormulaMode;
    minStockOffset?: number;
    barcode: string | null;
    isActive: boolean;
    imageFile?: File | null;
  }
): Promise<void> {
  if (actor.role !== 'super_admin' && actor.role !== 'manager') {
    throw new Error('Action réservée au Manager ou au Super Administrateur.');
  }

  const name = updates.name.trim();
  const category = updates.category.trim();
  const unit = updates.unit.trim();
  const characteristics = updates.characteristics.trim().slice(0, 600);
  const rawBarcode = (updates.barcode ?? '').trim().slice(0, 64);
  const barcode = rawBarcode.length > 0 ? rawBarcode : null;

  if (name.length < 2 || name.length > 140) {
    throw new Error('Le nom de l’article doit contenir entre 2 et 140 caractères.');
  }
  if (category.length < 2 || category.length > 80) {
    throw new Error('La catégorie est obligatoire (2 à 80 caractères).');
  }

  const {
    min: minThreshold,
    max: maxThreshold,
    formulaMode,
    formulaOffset,
  } = validateConfigurableThresholds(
    updates.minStockThreshold,
    updates.maxStockThreshold,
    {
      formulaMode: updates.minStockFormula ?? product.minStockFormula ?? 'custom',
      formulaOffset: updates.minStockOffset ?? product.minStockOffset ?? DEFAULT_MIN_STOCK_OFFSET,
    }
  );

  let nextImageUrl = product.imageUrl ?? null;
  if (updates.imageFile) {
    const uploaded = await uploadOptionalFile('products', updates.imageFile);
    if (uploaded) nextImageUrl = uploaded;
  }

  try {
    const articleRef = doc(db, 'articles', product.id);
    const legacyRef = doc(db, 'products', product.id);
    const stockSites: LocationId[] = ['depot_principal', 'boutique_1', 'boutique_2'];
    const stockRefs = stockSites.map((loc) => doc(db, 'stocks', `${loc}_${product.id}`));

    const [articleSnap, legacySnap, ...stockSnaps] = await Promise.all([
      getDoc(articleRef),
      getDoc(legacyRef).catch(() => null),
      ...stockRefs.map((ref) => getDoc(ref).catch(() => null)),
    ]);

    const updatePayload = {
      name,
      characteristics,
      category,
      unit: unit || 'pièce',
      purchasePrice: Math.max(0, Math.round(updates.purchasePrice)),
      sellingPrice: Math.max(0, Math.round(updates.sellingPrice)),
      minStockThreshold: minThreshold,
      maxStockThreshold: maxThreshold,
      minStockFormula: formulaMode,
      minStockOffset: formulaOffset,
      barcode,
      imageUrl: nextImageUrl,
      isActive: updates.isActive,
      updatedAt: serverTimestamp(),
    };

    const batch = writeBatch(db);
    if (articleSnap.exists()) {
      batch.update(articleRef, updatePayload);
      if (legacySnap?.exists()) {
        batch.update(legacyRef, updatePayload);
      }
    } else if (legacySnap?.exists()) {
      batch.update(legacyRef, updatePayload);
    } else {
      throw new Error('Article introuvable dans Firestore.');
    }

    // Synchroniser le nom et les champs requis dans les fiches de stock existantes
    const updatedStockDocIds = new Set<string>();
    stockSnaps.forEach((snap, idx) => {
      if (snap && snap.exists()) {
        updatedStockDocIds.add(stockRefs[idx].id);
        const sanitized = sanitizeStockSnapshotFields(snap.data() as Record<string, unknown>);
        batch.update(stockRefs[idx], {
          productName: name,
          productReference: product.reference,
          quantity: sanitized.quantity,
          reservedQuantity: sanitized.reservedQuantity,
          lastTransferId: sanitized.lastTransferId,
          updatedAt: serverTimestamp(),
        });
      }
    });

    try {
      const legacyStockSnap = await getDocs(
        query(collection(db, 'stocks'), where('productId', '==', product.id))
      );
      for (const sDoc of legacyStockSnap.docs) {
        if (updatedStockDocIds.has(sDoc.id)) continue;
        const sanitized = sanitizeStockSnapshotFields(sDoc.data() as Record<string, unknown>);
        batch.update(sDoc.ref, {
          productName: name,
          productReference: product.reference,
          quantity: sanitized.quantity,
          reservedQuantity: sanitized.reservedQuantity,
          lastTransferId: sanitized.lastTransferId,
          updatedAt: serverTimestamp(),
        });
      }
    } catch {
      // Fallback silencieux si la requête secondaire est restreinte
    }

    batch.set(doc(db, 'audit_logs', generateDocId('log')), {
      action: 'PRODUCT_UPDATED',
      entityType: 'product',
      entityId: product.id,
      locationId: 'all',
      actorUid: actor.uid,
      actorName: actorDisplayName(actor),
      actorRole: actor.role,
      summary: `Mise à jour ${product.reference} (${name} · ${Math.round(updates.sellingPrice)} FCFA · Seuils ${minThreshold}/${maxThreshold ?? '∞'})`.slice(
        0,
        300
      ),
      createdAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `articles/${product.id}`);
  }
}

export async function syncStaleStockProductNames(
  actor: UserProfile,
  staleEntries: Array<{ stock: StockLevel; product: Product }>
): Promise<number> {
  if (actor.role !== 'super_admin' && actor.role !== 'manager') {
    throw new Error('Seul le Manager ou le Super Administrateur peut synchroniser les fiches de stock.');
  }
  const toSync = staleEntries.filter(
    ({ stock, product }) =>
      stock.productName !== product.name || stock.productReference !== product.reference
  );
  if (toSync.length === 0) return 0;

  try {
    const batch = writeBatch(db);
    for (const { stock, product } of toSync.slice(0, 400)) {
      const sanitized = sanitizeStockSnapshotFields(stock as unknown as Record<string, unknown>);
      batch.update(doc(db, 'stocks', stock.id), {
        productName: product.name.trim().slice(0, 140),
        productReference: product.reference.trim().slice(0, 40),
        quantity: sanitized.quantity,
        reservedQuantity: sanitized.reservedQuantity,
        lastTransferId: sanitized.lastTransferId,
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();
    return Math.min(toSync.length, 400);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, 'stocks');
  }
}

export async function deleteProductWithCleanup(
  actor: UserProfile,
  product: Product
): Promise<{ deletedStocksCount: number; deletedTargetsCount: number }> {
  if (actor.role !== 'super_admin' && actor.role !== 'manager') {
    throw new Error('Seul le Manager ou le Super Administrateur peut supprimer un article.');
  }

  try {
    const articleRef = doc(db, 'articles', product.id);
    const legacyRef = doc(db, 'products', product.id);
    const stockSites: LocationId[] = ['depot_principal', 'boutique_1', 'boutique_2'];
    const canonicalStockRefs = stockSites.map((loc) => doc(db, 'stocks', `${loc}_${product.id}`));
    const targetRefs = (['boutique_1', 'boutique_2'] as const).map((loc) =>
      doc(db, 'boutique_targets', `${loc}_${product.id}`)
    );

    const [articleSnap, legacySnap, canonicalStockSnaps, targetSnaps, queryStockSnap] =
      await Promise.all([
        getDoc(articleRef),
        getDoc(legacyRef).catch(() => null),
        Promise.all(canonicalStockRefs.map((ref) => getDoc(ref).catch(() => null))),
        Promise.all(targetRefs.map((ref) => getDoc(ref).catch(() => null))),
        getDocs(query(collection(db, 'stocks'), where('productId', '==', product.id))).catch(
          () => null
        ),
      ]);

    if (!articleSnap.exists() && !legacySnap?.exists()) {
      throw new Error('Cet article est déjà supprimé ou introuvable dans Firestore.');
    }

    const stockDocsToDelete = new Map<
      string,
      { ref: ReturnType<typeof doc>; quantity: number; reservedQuantity: number }
    >();

    canonicalStockSnaps.forEach((snap, idx) => {
      if (snap && snap.exists()) {
        const sanitized = sanitizeStockSnapshotFields(snap.data() as Record<string, unknown>);
        stockDocsToDelete.set(canonicalStockRefs[idx].id, {
          ref: canonicalStockRefs[idx],
          quantity: sanitized.quantity,
          reservedQuantity: sanitized.reservedQuantity,
        });
      }
    });

    if (queryStockSnap) {
      for (const sDoc of queryStockSnap.docs) {
        if (stockDocsToDelete.has(sDoc.id)) continue;
        const sanitized = sanitizeStockSnapshotFields(sDoc.data() as Record<string, unknown>);
        stockDocsToDelete.set(sDoc.id, {
          ref: sDoc.ref,
          quantity: sanitized.quantity,
          reservedQuantity: sanitized.reservedQuantity,
        });
      }
    }

    let totalReserved = 0;
    let totalRemainingQty = 0;
    for (const st of stockDocsToDelete.values()) {
      totalReserved += st.reservedQuantity;
      totalRemainingQty += st.quantity;
    }

    if (totalReserved > 0) {
      throw new Error(
        `Impossible de supprimer « ${product.name} » : ${totalReserved} unité(s) sont actuellement réservées dans un transfert en attente.`
      );
    }

    const batch = writeBatch(db);
    if (articleSnap.exists()) {
      batch.delete(articleRef);
    }
    if (legacySnap?.exists()) {
      batch.delete(legacyRef);
    }

    for (const st of stockDocsToDelete.values()) {
      batch.delete(st.ref);
    }

    let deletedTargetsCount = 0;
    targetSnaps.forEach((snap, idx) => {
      if (snap && snap.exists()) {
        deletedTargetsCount += 1;
        batch.delete(targetRefs[idx]);
      }
    });

    batch.set(doc(db, 'audit_logs', generateDocId('log')), {
      action: 'PRODUCT_DELETED',
      entityType: 'product',
      entityId: product.id,
      locationId: 'all',
      actorUid: actor.uid,
      actorName: actorDisplayName(actor),
      actorRole: actor.role,
      summary: `Suppression définitive ${product.reference} (${product.name}) · ${stockDocsToDelete.size} fiche(s) de stock retirée(s), solde supprimé : ${totalRemainingQty} ${product.unit}`.slice(
        0,
        300
      ),
      createdAt: serverTimestamp(),
    });

    await batch.commit();
    return {
      deletedStocksCount: stockDocsToDelete.size,
      deletedTargetsCount,
    };
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message.startsWith('Impossible de supprimer') ||
        error.message.startsWith('Cet article est déjà supprimé'))
    ) {
      throw error;
    }
    handleFirestoreError(error, OperationType.DELETE, `articles/${product.id}`);
  }
}

export async function importProductsBatchFromExcel(
  actor: UserProfile,
  rows: ParsedImportProductRow[],
  existingCategories: Category[]
): Promise<{ importedCount: number; firstRef: string; lastRef: string }> {
  if (actor.role !== 'super_admin' && actor.role !== 'manager') {
    throw new Error('Seul le Manager ou le Super Administrateur peut importer des articles.');
  }
  if (rows.length === 0) {
    throw new Error('Aucune ligne valide à importer.');
  }

  const knownCategories = new Set(
    existingCategories.map((c) => c.name.trim().toLowerCase())
  );

  let importedCount = 0;
  let firstRef = '';
  let lastRef = '';

  const chunkSize = 40;
  for (let start = 0; start < rows.length; start += chunkSize) {
    const chunk = rows.slice(start, start + chunkSize);
    const categoriesToCreate: string[] = [];

    for (const r of chunk) {
      const key = r.category.trim().toLowerCase();
      if (!knownCategories.has(key)) {
        knownCategories.add(key);
        categoriesToCreate.push(r.category.trim());
      }
    }

    try {
      for (const catName of categoriesToCreate) {
        await addDoc(collection(db, 'categories'), {
          name: catName.slice(0, 80),
          description: 'Catégorie créée automatiquement lors de l’import Excel',
          isActive: true,
          createdBy: actor.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      const startSeq = await runTransaction(db, async (tx) => {
        const counterRef = doc(db, 'counters', 'products_seq');
        const counterSnap = await tx.get(counterRef);
        const currentVal = counterSnap.exists() ? (counterSnap.data().currentValue as number) : 0;
        const nextEndVal = currentVal + chunk.length;
        if (counterSnap.exists()) {
          tx.update(counterRef, { currentValue: nextEndVal, updatedAt: serverTimestamp() });
        } else {
          tx.set(counterRef, { currentValue: nextEndVal, prefix: 'ART', updatedAt: serverTimestamp() });
        }
        return currentVal;
      });

      let seq = startSeq;
      let chunkFirst = '';
      let chunkLast = '';

      for (const row of chunk) {
        seq += 1;
        const refCode = formatArticleReference(seq);
        if (!chunkFirst) chunkFirst = refCode;
        chunkLast = refCode;

        const initQty = computeValidatedStockBalance({
          currentQuantity: 0,
          delta: row.initialDepotQuantity,
          actorRole: actor.role,
          operation: 'approvisionnement',
        });

        const articleRef = await addDoc(collection(db, 'articles'), {
          reference: refCode,
          name: row.name.trim(),
          characteristics: row.characteristics.trim().slice(0, 600),
          category: row.category.trim(),
          unit: row.unit.trim() || 'pièce',
          purchasePrice: Math.max(0, Math.round(row.purchasePrice)),
          sellingPrice: Math.max(0, Math.round(row.sellingPrice)),
          minStockThreshold: row.minStockThreshold,
          maxStockThreshold: row.maxStockThreshold,
          minStockFormula: row.minStockFormula,
          minStockOffset: row.minStockOffset,
          barcode: row.barcode,
          imageUrl: null,
          isActive: row.isActive,
          createdBy: actor.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        const productId = articleRef.id;

        if (initQty > 0) {
          const stockId = `depot_principal_${productId}`;
          await setDoc(doc(db, 'stocks', stockId), {
            locationId: 'depot_principal',
            productId,
            productReference: refCode,
            productName: row.name.trim(),
            quantity: initQty,
            reservedQuantity: 0,
            lastTransferId: null,
            updatedAt: serverTimestamp(),
          });

          await addDoc(collection(db, 'stock_movements'), {
            locationId: 'depot_principal',
            productId,
            productReference: refCode,
            productName: row.name.trim(),
            type: 'approvisionnement',
            quantityDelta: initQty,
            balanceBefore: 0,
            balanceAfter: initQty,
            referenceId: productId,
            note: `Import Excel · Stock initial Dépôt (${refCode})`.slice(0, 250),
            performedBy: actor.uid,
            performedByName: actorDisplayName(actor),
            createdAt: serverTimestamp(),
          });
        }
      }

      await addDoc(collection(db, 'audit_logs'), {
        action: 'PRODUCT_BULK_IMPORTED',
        entityType: 'product',
        entityId: chunkFirst || generateDocId('imp'),
        locationId: 'depot_principal',
        actorUid: actor.uid,
        actorName: actorDisplayName(actor),
        actorRole: actor.role,
        summary: `Import Excel de ${chunk.length} article(s) (${chunkFirst} → ${chunkLast})`.slice(0, 300),
        createdAt: serverTimestamp(),
      });

      importedCount += chunk.length;
      if (!firstRef) firstRef = chunkFirst;
      lastRef = chunkLast;
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'articles/bulk_import');
    }
  }

  return { importedCount, firstRef, lastRef };
}

export async function addStockEntry(
  actor: UserProfile,
  input: {
    locationId: LocationId;
    product: { id: string; reference: string; name: string };
    quantity: number;
    note?: string;
  }
): Promise<number> {
  if (actor.role !== 'super_admin' && actor.role !== 'manager') {
    throw new Error('Seul le Manager ou le Super Administrateur peut effectuer une entrée de stock.');
  }
  if (
    input.locationId !== 'depot_principal' &&
    input.locationId !== 'boutique_1' &&
    input.locationId !== 'boutique_2'
  ) {
    throw new Error('Emplacement invalide.');
  }
  const cleanProductId = (input.product.id || '').trim();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(cleanProductId)) {
    throw new Error('Identifiant d’article invalide.');
  }
  const qty = Math.round(Number(input.quantity));
  if (!Number.isFinite(qty) || qty <= 0) {
    throw new Error('La quantité ajoutée doit être strictement positive.');
  }

  const rawRef = (input.product.reference || '').trim().slice(0, 32);
  const cleanRef = rawRef.length >= 5 ? rawRef : 'ART-000000';
  const rawName = (input.product.name || '').trim().slice(0, 140);
  const cleanName = rawName.length >= 2 ? rawName : cleanRef;

  const stockId = `${input.locationId}_${cleanProductId}`;
  const locationLabel =
    input.locationId === 'depot_principal'
      ? 'Dépôt principal'
      : input.locationId === 'boutique_1'
        ? 'Boutique 1'
        : 'Boutique 2';

  try {
    const nextQty = await runTransaction(db, async (tx) => {
      // Phase 1 : ALL reads
      const stockRef = doc(db, 'stocks', stockId);
      const stockSnap = await tx.get(stockRef);

      let resolvedRef = cleanRef;
      let resolvedName = cleanName;
      if (!stockSnap.exists()) {
        const [articleSnap, legacySnap] = await Promise.all([
          tx.get(doc(db, 'articles', cleanProductId)),
          tx.get(doc(db, 'products', cleanProductId)),
        ]);
        const prodSnap = articleSnap.exists() ? articleSnap : legacySnap;
        if (!prodSnap.exists()) {
          throw new Error(`Article introuvable dans Firestore (${cleanRef}).`);
        }
        const pData = prodSnap.data() as Partial<Product>;
        if (typeof pData.reference === 'string' && pData.reference.trim().length >= 5) {
          resolvedRef = pData.reference.trim().slice(0, 32);
        }
        if (typeof pData.name === 'string' && pData.name.trim().length >= 2) {
          resolvedName = pData.name.trim().slice(0, 140);
        }
      }

      const sanitized = sanitizeStockSnapshotFields(
        stockSnap.exists() ? (stockSnap.data() as Record<string, unknown>) : null
      );
      const prev = sanitized.quantity;
      const prevReserved = sanitized.reservedQuantity;
      const prevLastTransferId = sanitized.lastTransferId;

      const next = computeValidatedStockBalance({
        currentQuantity: prev,
        delta: qty,
        actorRole: actor.role,
        operation: 'approvisionnement',
      });

      // Phase 2 : ALL writes atomiques (stock + mouvement + journal d'audit)
      if (stockSnap.exists()) {
        tx.update(stockRef, {
          productReference: resolvedRef,
          productName: resolvedName,
          quantity: next,
          reservedQuantity: prevReserved,
          lastTransferId: prevLastTransferId,
          updatedAt: serverTimestamp(),
        });
      } else {
        tx.set(stockRef, {
          locationId: input.locationId,
          productId: cleanProductId,
          productReference: resolvedRef,
          productName: resolvedName,
          quantity: next,
          reservedQuantity: 0,
          lastTransferId: null,
          updatedAt: serverTimestamp(),
        });
      }

      tx.set(doc(db, 'stock_movements', generateDocId('mvt')), {
        locationId: input.locationId,
        productId: cleanProductId,
        productReference: resolvedRef,
        productName: resolvedName,
        type: 'approvisionnement',
        quantityDelta: qty,
        balanceBefore: prev,
        balanceAfter: next,
        referenceId: stockId,
        note: (input.note?.trim() || `Entrée de stock · ${locationLabel}`).slice(0, 250),
        performedBy: actor.uid,
        performedByName: actorDisplayName(actor),
        createdAt: serverTimestamp(),
      });

      tx.set(doc(db, 'audit_logs', generateDocId('log')), {
        action: 'STOCK_IN',
        entityType: 'stock',
        entityId: stockId,
        locationId: input.locationId,
        actorUid: actor.uid,
        actorName: actorDisplayName(actor),
        actorRole: actor.role,
        summary: `Entrée de stock ${locationLabel} +${qty} ${resolvedRef} (${resolvedName}) : ${prev} → ${next}`.slice(
          0,
          300
        ),
        createdAt: serverTimestamp(),
      });

      return next;
    });

    return nextQty;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `stocks/${stockId}`);
  }
}

export async function restockDepotProduct(
  actor: UserProfile,
  product: { id: string; reference: string; name: string },
  quantityToAdd: number,
  note: string
): Promise<void> {
  await addStockEntry(actor, {
    locationId: 'depot_principal',
    product,
    quantity: quantityToAdd,
    note: note.trim() || 'Approvisionnement Dépôt Principal',
  });
}

export async function adjustSiteStock(
  actor: UserProfile,
  input: {
    locationId: LocationId;
    product: { id: string; reference: string; name: string };
    delta: number;
    note: string;
    allowNegativeOverride?: boolean;
    explicitAuthorizationReason?: string;
  }
): Promise<number> {
  if (actor.role !== 'super_admin' && actor.role !== 'manager') {
    throw new Error('Seul le Responsable ou le Super Administrateur peut effectuer un ajustement de stock.');
  }
  const cleanProductId = (input.product.id || '').trim();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(cleanProductId)) {
    throw new Error('Identifiant d’article invalide.');
  }
  const delta = Math.round(input.delta);
  if (!Number.isFinite(delta) || delta === 0) {
    throw new Error('La variation de stock doit être un entier différent de zéro.');
  }
  const cleanNote = input.note.trim();
  if (cleanNote.length < 3) {
    throw new Error('Un motif d’ajustement (minimum 3 caractères) est obligatoire.');
  }

  const rawRef = (input.product.reference || '').trim().slice(0, 32);
  const cleanRef = rawRef.length >= 5 ? rawRef : 'ART-000000';
  const rawName = (input.product.name || '').trim().slice(0, 140);
  const cleanName = rawName.length >= 2 ? rawName : cleanRef;

  const stockId = `${input.locationId}_${cleanProductId}`;

  try {
    const nextQty = await runTransaction(db, async (tx) => {
      // Phase 1 : ALL reads
      const stockRef = doc(db, 'stocks', stockId);
      const stockSnap = await tx.get(stockRef);

      let resolvedRef = cleanRef;
      let resolvedName = cleanName;
      if (!stockSnap.exists()) {
        const [articleSnap, legacySnap] = await Promise.all([
          tx.get(doc(db, 'articles', cleanProductId)),
          tx.get(doc(db, 'products', cleanProductId)),
        ]);
        const prodSnap = articleSnap.exists() ? articleSnap : legacySnap;
        if (!prodSnap.exists()) {
          throw new Error(`Article introuvable dans Firestore (${cleanRef}).`);
        }
        const pData = prodSnap.data() as Partial<Product>;
        if (typeof pData.reference === 'string' && pData.reference.trim().length >= 5) {
          resolvedRef = pData.reference.trim().slice(0, 32);
        }
        if (typeof pData.name === 'string' && pData.name.trim().length >= 2) {
          resolvedName = pData.name.trim().slice(0, 140);
        }
      }

      const sanitized = sanitizeStockSnapshotFields(
        stockSnap.exists() ? (stockSnap.data() as Record<string, unknown>) : null
      );
      const prev = sanitized.quantity;
      const prevReserved = sanitized.reservedQuantity;
      const prevLastTransferId = sanitized.lastTransferId;

      const next = computeValidatedStockBalance({
        currentQuantity: prev,
        delta,
        actorRole: actor.role,
        operation: 'ajustement',
        allowNegativeOverride: input.allowNegativeOverride,
        explicitAuthorizationReason: input.explicitAuthorizationReason,
      });

      const authTag =
        next < 0 && input.explicitAuthorizationReason
          ? ` [Autorisation Super Admin : ${input.explicitAuthorizationReason.trim()}]`
          : '';

      // Phase 2 : ALL writes atomiques
      if (stockSnap.exists()) {
        tx.update(stockRef, {
          productReference: resolvedRef,
          productName: resolvedName,
          quantity: next,
          reservedQuantity: prevReserved,
          lastTransferId: prevLastTransferId,
          updatedAt: serverTimestamp(),
        });
      } else {
        tx.set(stockRef, {
          locationId: input.locationId,
          productId: cleanProductId,
          productReference: resolvedRef,
          productName: resolvedName,
          quantity: next,
          reservedQuantity: 0,
          lastTransferId: null,
          updatedAt: serverTimestamp(),
        });
      }

      tx.set(doc(db, 'stock_movements', generateDocId('mvt')), {
        locationId: input.locationId,
        productId: cleanProductId,
        productReference: resolvedRef,
        productName: resolvedName,
        type: 'ajustement',
        quantityDelta: delta,
        balanceBefore: prev,
        balanceAfter: next,
        referenceId: stockId,
        note: `${cleanNote}${authTag}`.slice(0, 250),
        performedBy: actor.uid,
        performedByName: actorDisplayName(actor),
        createdAt: serverTimestamp(),
      });

      tx.set(doc(db, 'audit_logs', generateDocId('log')), {
        action: next < 0 ? 'STOCK_NEGATIVE_AUTHORIZED' : 'STOCK_ADJUSTED',
        entityType: 'stock',
        entityId: stockId,
        locationId: input.locationId,
        actorUid: actor.uid,
        actorName: actorDisplayName(actor),
        actorRole: actor.role,
        summary: `Ajustement ${resolvedRef} (${delta > 0 ? `+${delta}` : delta}) : ${prev} → ${next} · ${cleanNote}${authTag}`.slice(
          0,
          300
        ),
        createdAt: serverTimestamp(),
      });

      return next;
    });

    return nextQty;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `stocks/${stockId}`);
  }
}

// ============================================================================
// TRANSFERTS (CRÉATION MANAGER EXCLUSIF / VALIDATION VENDEUR PRINCIPAL EXCLUSIF)
// ============================================================================

export async function createTransferFromDepot(
  actor: UserProfile,
  destinationLocationId: 'boutique_1' | 'boutique_2',
  items: TransferItem[],
  notes: string,
  clientTransferId?: string
): Promise<string> {
  if (actor.role !== 'manager') {
    throw new Error('Seul le Manager du dépôt est autorisé à créer un transfert.');
  }
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('Ajoutez au moins un article au bon de transfert.');
  }

  const transferId =
    clientTransferId && /^[a-zA-Z0-9_-]{4,120}$/.test(clientTransferId)
      ? clientTransferId
      : generateDocId('trf');
  const year = getAbidjanYear();
  const cleanNotes = notes.trim().slice(0, 400);

  // Déduplication préalable des IDs produits pour lecture unique en Phase 1
  const uniqueProductIds = Array.from(new Set(items.map((i) => i.productId)));

  try {
    const transferNumber = await runTransaction(db, async (tx) => {
      // Phase 1: ALL reads first
      const transferRef = doc(db, 'transfers', transferId);
      const existingTransferSnap = await tx.get(transferRef);
      if (existingTransferSnap.exists()) {
        throw new Error('Ce bon de transfert a déjà été créé (soumission en double bloquée).');
      }

      const counterRef = doc(db, 'counters', 'transfers_seq');
      const counterSnap = await tx.get(counterRef);

      const depotStockMap = new Map<string, StockLevel>();
      const depotRefs = new Map<string, ReturnType<typeof doc>>();

      for (const productId of uniqueProductIds) {
        const sRef = doc(db, 'stocks', `depot_principal_${productId}`);
        const sSnap = await tx.get(sRef);
        depotRefs.set(productId, sRef);
        if (sSnap.exists()) {
          depotStockMap.set(productId, sSnap.data() as StockLevel);
        }
      }

      const plan = buildTransferCreationStockPlan({
        actor,
        items,
        depotStockByProductId: depotStockMap,
      });

      const currentVal = counterSnap.exists() ? (counterSnap.data().currentValue as number) : 0;
      const nextVal = currentVal + 1;
      const trfNum = formatTransferNumber(nextVal, year);
      const destLabel = destinationLocationId === 'boutique_1' ? 'Boutique 1' : 'Boutique 2';

      // Phase 2: ALL writes
      if (counterSnap.exists()) {
        tx.update(counterRef, { currentValue: nextVal, updatedAt: serverTimestamp() });
      } else {
        tx.set(counterRef, { currentValue: nextVal, prefix: 'TRF', updatedAt: serverTimestamp() });
      }

      for (const u of plan.depotUpdates) {
        const sRef = depotRefs.get(u.productId)!;
        const matchedItem = plan.normalizedItems.find((it) => it.productId === u.productId)!;

        tx.update(sRef, {
          quantity: u.nextAvailableQty,
          reservedQuantity: u.nextReservedQty,
          lastTransferId: transferId,
          updatedAt: serverTimestamp(),
        });

        tx.set(doc(db, 'stock_movements', `mvt_${transferId}_out_${u.productId}`), {
          locationId: 'depot_principal',
          productId: u.productId,
          productReference: matchedItem.reference,
          productName: matchedItem.name,
          type: 'transfert_sortie',
          quantityDelta: -(u.previousAvailableQty - u.nextAvailableQty),
          balanceBefore: u.previousAvailableQty,
          balanceAfter: u.nextAvailableQty,
          referenceId: transferId,
          note: `Transfert ${trfNum} réservé & expédié vers ${destLabel}`.slice(0, 250),
          performedBy: actor.uid,
          performedByName: actorDisplayName(actor),
          createdAt: serverTimestamp(),
        });
      }

      tx.set(transferRef, {
        transferNumber: trfNum,
        sourceLocationId: 'depot_principal',
        destinationLocationId,
        status: 'en_attente',
        items: plan.normalizedItems,
        totalItemsCount: plan.totalItemsCount,
        totalValue: plan.totalValue,
        receivedItemsCount: null,
        receivedValue: null,
        hasDiscrepancy: false,
        anomalyComment: null,
        reconciliationStatus: 'non_requis',
        reconciledBy: null,
        reconciledByName: null,
        reconciledAt: null,
        reconciliationNote: null,
        notes: cleanNotes,
        rejectionReason: null,
        createdBy: actor.uid,
        createdByName: actorDisplayName(actor),
        createdAt: serverTimestamp(),
        validatedBy: null,
        validatedByName: null,
        validatedAt: null,
        updatedAt: serverTimestamp(),
      });

      tx.set(doc(db, 'audit_logs', `log_${transferId}_create`), {
        action: 'TRANSFER_CREATED',
        entityType: 'transfer',
        entityId: transferId,
        locationId: destinationLocationId,
        actorUid: actor.uid,
        actorName: actorDisplayName(actor),
        actorRole: actor.role,
        summary: `Création transfert ${trfNum} vers ${destLabel} (${plan.totalItemsCount} unités réservées au Dépôt)`.slice(0, 300),
        createdAt: serverTimestamp(),
      });

      return trfNum;
    });

    return transferNumber;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `transfers/${transferId}`);
  }
}

export interface TransferDecisionInput {
  decision: 'valide' | 'rejete';
  receivedQuantitiesByProductId?: Record<string, number>;
  returnedQuantitiesByProductId?: Record<string, number>;
  anomalyComment?: string;
  rejectionReason?: string;
}

export async function decideTransferReception(
  actor: UserProfile,
  transfer: Transfer,
  input: TransferDecisionInput
): Promise<Transfer> {
  if (actor.role === 'manager') {
    throw new Error('Règle de sécurité : le Manager ne peut jamais approuver ou rejeter une réception.');
  }
  if (actor.role !== 'vendeur_principal' || actor.locationId !== transfer.destinationLocationId) {
    throw new Error(
      'Seul le Vendeur Principal de la boutique destinataire peut valider ou rejeter cette réception.'
    );
  }
  if (transfer.status !== 'en_attente') {
    throw new Error('Ce transfert a déjà été traité.');
  }

  try {
    const fallbackOutcome = await runTransaction(db, async (tx) => {
      // Phase 1: ALL reads
      const transferRef = doc(db, 'transfers', transfer.id);
      const transferSnap = await tx.get(transferRef);
      if (!transferSnap.exists()) throw new Error('Transfert introuvable.');
      const liveTransfer = { id: transferSnap.id, ...(transferSnap.data() as Omit<Transfer, 'id'>) };

      const outcome = buildTransferReceptionOutcome({
        actor,
        transfer: liveTransfer,
        decision: input.decision,
        receivedQuantitiesByProductId: input.receivedQuantitiesByProductId,
        returnedQuantitiesByProductId: input.returnedQuantitiesByProductId,
        anomalyComment: input.anomalyComment,
        rejectionReason: input.rejectionReason,
      });

      const stockSnaps: Array<{
        line: (typeof outcome.lineTransitions)[number];
        depotRef: ReturnType<typeof doc>;
        depotSnap: Awaited<ReturnType<typeof tx.get>>;
        destRef: ReturnType<typeof doc>;
        destSnap: Awaited<ReturnType<typeof tx.get>>;
      }> = [];

      for (const line of outcome.lineTransitions) {
        const depotRef = doc(db, 'stocks', `depot_principal_${line.productId}`);
        const destRef = doc(db, 'stocks', `${liveTransfer.destinationLocationId}_${line.productId}`);
        const depotSnap = await tx.get(depotRef);
        const destSnap = await tx.get(destRef);
        stockSnaps.push({ line, depotRef, depotSnap, destRef, destSnap });
      }

      // Phase 2: ALL writes
      tx.update(transferRef, {
        status: outcome.decision,
        items: outcome.updatedItems,
        receivedItemsCount: outcome.receivedItemsCount,
        receivedValue: outcome.receivedValue,
        hasDiscrepancy: outcome.hasDiscrepancy,
        anomalyComment: outcome.anomalyComment,
        reconciliationStatus: outcome.reconciliationStatus,
        rejectionReason: outcome.rejectionReason,
        validatedBy: actor.uid,
        validatedByName: actorDisplayName(actor),
        validatedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      for (const entry of stockSnaps) {
        if (!entry.depotSnap.exists()) {
          throw new Error(`Stock dépôt introuvable pour ${entry.line.reference}`);
        }
        const depotData = entry.depotSnap.data() as StockLevel;
        const currentReserved = depotData.reservedQuantity || 0;
        if (currentReserved < entry.line.depotReservedReleaseQty) {
          throw new Error(
            `Réservation dépôt incohérente pour ${entry.line.reference} (réservé : ${currentReserved}, libération demandée : ${entry.line.depotReservedReleaseQty}).`
          );
        }
        const nextReserved = Math.max(0, currentReserved - entry.line.depotReservedReleaseQty);

        if (outcome.decision === 'valide') {
          // Libérer uniquement les unités effectivement entrées en boutique (les écarts restent en quarantaine réservée)
          tx.update(entry.depotRef, {
            reservedQuantity: nextReserved,
            lastTransferId: transfer.id,
            updatedAt: serverTimestamp(),
          });

          if (entry.line.boutiqueEntryQty > 0) {
            const destSanitized = sanitizeStockSnapshotFields(
              entry.destSnap.exists() ? (entry.destSnap.data() as Record<string, unknown>) : null
            );
            const prevDestQty = destSanitized.quantity;
            const prevDestReserved = destSanitized.reservedQuantity;
            const nextDestQty = prevDestQty + entry.line.boutiqueEntryQty;

            if (entry.destSnap.exists()) {
              tx.update(entry.destRef, {
                productReference: entry.line.reference,
                productName: entry.line.name,
                quantity: nextDestQty,
                reservedQuantity: prevDestReserved,
                lastTransferId: transfer.id,
                updatedAt: serverTimestamp(),
              });
            } else {
              tx.set(entry.destRef, {
                locationId: liveTransfer.destinationLocationId,
                productId: entry.line.productId,
                productReference: entry.line.reference,
                productName: entry.line.name,
                quantity: nextDestQty,
                reservedQuantity: 0,
                lastTransferId: transfer.id,
                updatedAt: serverTimestamp(),
              });
            }

            tx.set(doc(db, 'stock_movements', `mvt_${transfer.id}_in_${entry.line.productId}`), {
              locationId: liveTransfer.destinationLocationId,
              productId: entry.line.productId,
              productReference: entry.line.reference,
              productName: entry.line.name,
              type: 'transfert_entree',
              quantityDelta: entry.line.boutiqueEntryQty,
              balanceBefore: prevDestQty,
              balanceAfter: nextDestQty,
              referenceId: transfer.id,
              note: `Réception ${liveTransfer.transferNumber} (${entry.line.receivedQuantity}/${entry.line.sentQuantity} reçu)`.slice(0, 250),
              performedBy: actor.uid,
              performedByName: actorDisplayName(actor),
              createdAt: serverTimestamp(),
            });
          }
        } else {
          // Rejet : seules les quantités physiquement retournées réintègrent le disponible Dépôt
          const nextDepotQty = depotData.quantity + entry.line.depotReturnedToAvailableQty;
          tx.update(entry.depotRef, {
            quantity: nextDepotQty,
            reservedQuantity: nextReserved,
            lastTransferId: transfer.id,
            updatedAt: serverTimestamp(),
          });

          if (entry.line.depotReturnedToAvailableQty > 0) {
            tx.set(doc(db, 'stock_movements', `mvt_${transfer.id}_ret_${entry.line.productId}`), {
              locationId: 'depot_principal',
              productId: entry.line.productId,
              productReference: entry.line.reference,
              productName: entry.line.name,
              type: 'transfert_rejet_retour',
              quantityDelta: entry.line.depotReturnedToAvailableQty,
              balanceBefore: depotData.quantity,
              balanceAfter: nextDepotQty,
              referenceId: transfer.id,
              note: `Rejet ${liveTransfer.transferNumber} : retour ${entry.line.returnedQuantity}/${entry.line.sentQuantity} · ${outcome.rejectionReason || ''}`.slice(0, 250),
              performedBy: actor.uid,
              performedByName: actorDisplayName(actor),
              createdAt: serverTimestamp(),
            });
          }
        }
      }

      const discrepancyTag = outcome.hasDiscrepancy
        ? ` · ÉCART DÉTECTÉ (${outcome.receivedItemsCount}/${liveTransfer.totalItemsCount} reçu, rapprochement physique requis)`
        : '';

      tx.set(doc(db, 'audit_logs', `log_${transfer.id}_decide`), {
        action: outcome.decision === 'valide' ? 'TRANSFER_VALIDATED' : 'TRANSFER_REJECTED',
        entityType: 'transfer',
        entityId: transfer.id,
        locationId: liveTransfer.destinationLocationId,
        actorUid: actor.uid,
        actorName: actorDisplayName(actor),
        actorRole: actor.role,
        summary:
          outcome.decision === 'valide'
            ? `Réception effectuée pour ${liveTransfer.transferNumber} (${outcome.receivedItemsCount}/${liveTransfer.totalItemsCount} unités)${discrepancyTag}`.slice(0, 300)
            : `Transfert rejeté ${liveTransfer.transferNumber} (${outcome.rejectionReason || ''}) · Rapprochement physique ouvert`.slice(0, 300),
        createdAt: serverTimestamp(),
      });

      return {
        ...liveTransfer,
        status: outcome.decision,
        items: outcome.updatedItems,
        receivedItemsCount: outcome.receivedItemsCount,
        receivedValue: outcome.receivedValue,
        hasDiscrepancy: outcome.hasDiscrepancy,
        anomalyComment: outcome.anomalyComment,
        reconciliationStatus: outcome.reconciliationStatus,
        rejectionReason: outcome.rejectionReason,
        validatedBy: actor.uid,
        validatedByName: actorDisplayName(actor),
        validatedAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      } as Transfer;
    });

    try {
      const updatedSnap = await getDoc(doc(db, 'transfers', transfer.id));
      if (updatedSnap.exists()) {
        return { id: updatedSnap.id, ...(updatedSnap.data() as Omit<Transfer, 'id'>) };
      }
    } catch {
      // Fallback to computed local copy with Timestamp.now()
    }
    return fallbackOutcome;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `transfers/${transfer.id}`);
  }
}

export async function reconcileTransferDiscrepancy(
  actor: UserProfile,
  transfer: Transfer,
  byProductId: Record<string, ReconciliationLineInput>,
  reconciliationNote: string
): Promise<void> {
  if (actor.role !== 'manager' && actor.role !== 'super_admin') {
    throw new Error('Seul le Manager ou le Super Administrateur peut clôturer le rapprochement physique.');
  }

  try {
    await runTransaction(db, async (tx) => {
      // Phase 1: ALL reads
      const transferRef = doc(db, 'transfers', transfer.id);
      const transferSnap = await tx.get(transferRef);
      if (!transferSnap.exists()) throw new Error('Transfert introuvable.');
      const liveTransfer = { id: transferSnap.id, ...(transferSnap.data() as Omit<Transfer, 'id'>) };

      const plan = buildTransferReconciliationPlan({
        actor,
        transfer: liveTransfer,
        byProductId,
        reconciliationNote,
      });

      const depotSnaps: Array<{
        line: (typeof plan.lines)[number];
        depotRef: ReturnType<typeof doc>;
        depotSnap: Awaited<ReturnType<typeof tx.get>>;
      }> = [];

      for (const line of plan.lines) {
        if (line.remainingDiscrepancy > 0) {
          const depotRef = doc(db, 'stocks', `depot_principal_${line.productId}`);
          const depotSnap = await tx.get(depotRef);
          depotSnaps.push({ line, depotRef, depotSnap });
        }
      }

      // Phase 2: ALL writes
      tx.update(transferRef, {
        items: plan.updatedItems,
        reconciliationStatus: 'rapproche',
        reconciledBy: actor.uid,
        reconciledByName: actorDisplayName(actor),
        reconciledAt: serverTimestamp(),
        reconciliationNote: plan.reconciliationNote,
        updatedAt: serverTimestamp(),
      });

      for (const entry of depotSnaps) {
        if (!entry.depotSnap.exists()) {
          throw new Error(`Stock dépôt introuvable pour ${entry.line.reference}.`);
        }
        const depotData = entry.depotSnap.data() as StockLevel;
        const currentReserved = depotData.reservedQuantity || 0;
        const nextReserved = Math.max(0, currentReserved - entry.line.remainingDiscrepancy);
        const nextQty = depotData.quantity + entry.line.returnedToDepotQty;

        tx.update(entry.depotRef, {
          quantity: nextQty,
          reservedQuantity: nextReserved,
          lastTransferId: transfer.id,
          updatedAt: serverTimestamp(),
        });

        if (entry.line.returnedToDepotQty > 0) {
          tx.set(doc(db, 'stock_movements', `mvt_${transfer.id}_rec_ret_${entry.line.productId}`), {
            locationId: 'depot_principal',
            productId: entry.line.productId,
            productReference: entry.line.reference,
            productName: entry.line.name,
            type: 'transfert_rejet_retour',
            quantityDelta: entry.line.returnedToDepotQty,
            balanceBefore: depotData.quantity,
            balanceAfter: nextQty,
            referenceId: transfer.id,
            note: `Rapprochement ${liveTransfer.transferNumber} : +${entry.line.returnedToDepotQty} réintégré au Dépôt`.slice(0, 250),
            performedBy: actor.uid,
            performedByName: actorDisplayName(actor),
            createdAt: serverTimestamp(),
          });
        }

        if (entry.line.lostOrDamagedQty > 0) {
          tx.set(doc(db, 'stock_movements', `mvt_${transfer.id}_rec_loss_${entry.line.productId}`), {
            locationId: 'depot_principal',
            productId: entry.line.productId,
            productReference: entry.line.reference,
            productName: entry.line.name,
            type: 'ajustement',
            quantityDelta: -entry.line.lostOrDamagedQty,
            balanceBefore: nextQty,
            balanceAfter: nextQty,
            referenceId: transfer.id,
            note: `Rapprochement ${liveTransfer.transferNumber} : ${entry.line.lostOrDamagedQty} perte/avarie confirmée · ${plan.reconciliationNote}`.slice(0, 250),
            performedBy: actor.uid,
            performedByName: actorDisplayName(actor),
            createdAt: serverTimestamp(),
          });
        }
      }

      tx.set(doc(db, 'audit_logs', `log_${transfer.id}_reconcile`), {
        action: 'TRANSFER_RECONCILED',
        entityType: 'transfer',
        entityId: transfer.id,
        locationId: 'depot_principal',
        actorUid: actor.uid,
        actorName: actorDisplayName(actor),
        actorRole: actor.role,
        summary: `Rapprochement physique ${liveTransfer.transferNumber} : +${plan.totalReturnedToDepot} retourné(s) Dépôt, ${plan.totalLostConfirmed} perte(s) confirmée(s) · ${plan.reconciliationNote}`.slice(0, 300),
        createdAt: serverTimestamp(),
      });
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `transfers/${transfer.id}`);
  }
}

// ============================================================================
// VENTES & RAPPORTS (RÈGLE DES 30 MINUTES + SUPPRESSION MANAGER / SUPER ADMIN)
// ============================================================================

export interface CreateSaleInput {
  locationId: LocationId;
  items: SaleItem[];
  paymentMethod: PaymentMethod;
  paymentBreakdown?: PaymentSplit[];
  customerName: string;
  notes: string;
  clientSaleId?: string;
}

export async function createSaleTransaction(
  actor: UserProfile,
  input: CreateSaleInput
): Promise<Sale> {
  if (!canActorRecordSaleAtLocation(actor, input.locationId)) {
    if (actor.role === 'vendeur_principal') {
      throw new Error('Vous ne pouvez enregistrer des ventes que pour votre boutique.');
    }
    if (actor.role === 'vendeur_depot') {
      throw new Error('Vous ne pouvez enregistrer des ventes qu’au Dépôt Principal.');
    }
    throw new Error('Action non autorisée pour ce compte ou cet emplacement.');
  }

  const computed = computeSaleTotals(input.items);
  const normalizedPayments = normalizePaymentBreakdown(
    computed.totalAmount,
    input.paymentMethod,
    input.paymentBreakdown
  );

  // Consolider les quantités par article pour la lecture/décrémentation atomique du stock
  const qtyByProduct = new Map<string, { item: SaleItem; totalQty: number }>();
  for (const item of computed.items) {
    const existing = qtyByProduct.get(item.productId);
    qtyByProduct.set(item.productId, {
      item,
      totalQty: (existing?.totalQty ?? 0) + item.quantity,
    });
  }

  const saleId =
    input.clientSaleId && /^[a-zA-Z0-9_-]{4,120}$/.test(input.clientSaleId)
      ? input.clientSaleId
      : generateDocId('vnt');
  const year = getAbidjanYear();
  const editableUntilTs = Timestamp.fromMillis(Date.now() + 30 * 60 * 1000);

  try {
    await runTransaction(db, async (tx) => {
      // Phase 1: ALL reads (idempotence vente + compteur + niveaux de stock + prix d'achat historique catalogue)
      const saleRef = doc(db, 'sales', saleId);
      const existingSaleSnap = await tx.get(saleRef);
      if (existingSaleSnap.exists()) {
        throw new Error('Cette vente a déjà été validée (soumission en double bloquée).');
      }

      const counterRef = doc(db, 'counters', 'sales_seq');
      const counterSnap = await tx.get(counterRef);

      const stockChecks: Array<{
        item: SaleItem;
        requestedQty: number;
        ref: ReturnType<typeof doc>;
        snap: Awaited<ReturnType<typeof tx.get>>;
      }> = [];
      const purchasePriceByProduct = new Map<string, number>();

      for (const { item, totalQty } of qtyByProduct.values()) {
        const sRef = doc(db, 'stocks', `${input.locationId}_${item.productId}`);
        const aRef = doc(db, 'articles', item.productId);
        const pRef = doc(db, 'products', item.productId);
        const [sSnap, aSnap, pSnap] = await Promise.all([tx.get(sRef), tx.get(aRef), tx.get(pRef)]);
        stockChecks.push({ item, requestedQty: totalQty, ref: sRef, snap: sSnap });
        const articleSnap = aSnap.exists() ? aSnap : pSnap;
        if (articleSnap.exists()) {
          const pData = articleSnap.data() as Product;
          purchasePriceByProduct.set(item.productId, Math.max(0, Math.round(pData.purchasePrice)));
        } else {
          purchasePriceByProduct.set(
            item.productId,
            Math.max(0, Math.round(item.unitPurchasePrice ?? 0))
          );
        }
      }

      for (const check of stockChecks) {
        const available = check.snap.exists() ? (check.snap.data() as StockLevel).quantity : 0;
        if (available < check.requestedQty) {
          throw new Error(
            `Stock insuffisant pour ${check.item.name} (${check.item.reference}) : disponible ${available}, demandé ${check.requestedQty}.`
          );
        }
      }

      const itemsWithHistoricalCost: SaleItem[] = computed.items.map((it) => ({
        ...it,
        unitPurchasePrice: purchasePriceByProduct.get(it.productId) ?? it.unitPurchasePrice ?? 0,
      }));

      const currentVal = counterSnap.exists() ? (counterSnap.data().currentValue as number) : 0;
      const nextVal = currentVal + 1;
      const saleNumber = `VNT-${year}-${String(nextVal).padStart(4, '0')}`;

      // Phase 2: ALL writes (identifiants déterministes liés à saleId pour éviter toute double écriture)
      if (counterSnap.exists()) {
        tx.update(counterRef, { currentValue: nextVal, updatedAt: serverTimestamp() });
      } else {
        tx.set(counterRef, { currentValue: nextVal, prefix: 'VNT', updatedAt: serverTimestamp() });
      }

      for (const check of stockChecks) {
        const data = check.snap.data() as StockLevel;
        const nextQty = computeValidatedStockBalance({
          currentQuantity: data.quantity,
          delta: -check.requestedQty,
          actorRole: actor.role,
          operation: 'vente',
        });
        tx.update(check.ref, {
          quantity: nextQty,
          updatedAt: serverTimestamp(),
        });

        tx.set(doc(db, 'stock_movements', `mvt_${saleId}_${check.item.productId}`), {
          locationId: input.locationId,
          productId: check.item.productId,
          productReference: check.item.reference,
          productName: check.item.name,
          type: 'vente',
          quantityDelta: -check.requestedQty,
          balanceBefore: data.quantity,
          balanceAfter: nextQty,
          referenceId: saleId,
          note: `Vente ${saleNumber}`,
          performedBy: actor.uid,
          performedByName: actorDisplayName(actor),
          createdAt: serverTimestamp(),
        });
      }

      tx.set(saleRef, {
        saleNumber,
        locationId: input.locationId,
        sellerId: actor.uid,
        sellerName: actorDisplayName(actor),
        sellerMatricule: actor.matricule,
        items: itemsWithHistoricalCost,
        totalAmount: computed.totalAmount,
        paymentMethod: normalizedPayments.primaryMethod,
        ...(normalizedPayments.breakdown.length > 0
          ? { paymentBreakdown: normalizedPayments.breakdown }
          : {}),
        customerName: input.customerName.trim(),
        notes: input.notes.trim(),
        status: 'validee',
        cancelledAt: null,
        cancelledBy: null,
        cancelledByName: null,
        cancellationReason: null,
        editableUntil: editableUntilTs,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        lastEditedBy: null,
      });

      if (computed.totalAmount > 0) {
        tx.set(doc(db, 'finances', `fin_${saleId}`), {
          locationId: input.locationId,
          type: 'recette_vente',
          category: 'Vente commerciale',
          amount: computed.totalAmount,
          description: `Recette vente ${saleNumber}${input.customerName.trim() ? ` · ${input.customerName.trim()}` : ''}`.slice(0, 300),
          relatedSaleId: saleId,
          receiptUrl: null,
          createdBy: actor.uid,
          createdByName: actorDisplayName(actor),
          createdAt: serverTimestamp(),
        });
      }

      tx.set(doc(db, 'audit_logs', `log_${saleId}`), {
        action: 'SALE_CREATED',
        entityType: 'sale',
        entityId: saleId,
        locationId: input.locationId,
        actorUid: actor.uid,
        actorName: actorDisplayName(actor),
        actorRole: actor.role,
        summary: `Vente ${saleNumber} enregistrée (${computed.totalAmount} FCFA · ${computed.totalUnits} unité(s))`.slice(0, 300),
        createdAt: serverTimestamp(),
      });
    });

    const createdSnap = await getDoc(doc(db, 'sales', saleId));
    return { id: createdSnap.id, ...(createdSnap.data() as Omit<Sale, 'id'>) };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `sales/${saleId}`);
  }
}

export async function updateSaleWithin30Minutes(
  actor: UserProfile,
  sale: Sale,
  updates: {
    items: SaleItem[];
    paymentMethod: PaymentMethod;
    paymentBreakdown?: PaymentSplit[];
    customerName: string;
    notes: string;
  }
): Promise<void> {
  const computed = computeSaleTotals(updates.items);
  const normalizedPayments = normalizePaymentBreakdown(
    computed.totalAmount,
    updates.paymentMethod,
    updates.paymentBreakdown
  );

  try {
    await runTransaction(db, async (tx) => {
      // Phase 1: ALL reads
      const saleRef = doc(db, 'sales', sale.id);
      const saleSnap = await tx.get(saleRef);
      if (!saleSnap.exists()) throw new Error('Rapport de vente introuvable.');
      const liveSale = { id: saleSnap.id, ...(saleSnap.data() as Omit<Sale, 'id'>) };

      if (liveSale.status === 'annulee') {
        throw new Error('Une vente annulée est verrouillée et ne peut plus être modifiée.');
      }
      if (!isSaleEditableWithin30Minutes(liveSale, Date.now()).editable) {
        throw new Error('Délai de modification de 30 minutes expiré : ce rapport est désormais verrouillé.');
      }
      if (!canActorEditSale(actor, liveSale, Date.now())) {
        throw new Error('Vous n’êtes pas autorisé à modifier cette vente.');
      }

      const historicalCostByProduct = new Map<string, number>();
      for (const oldItem of liveSale.items) {
        if (typeof oldItem.unitPurchasePrice === 'number') {
          historicalCostByProduct.set(oldItem.productId, oldItem.unitPurchasePrice);
        }
      }

      // Collect all productIds across old and new items
      const oldQtyMap = new Map<string, number>();
      for (const item of liveSale.items) {
        oldQtyMap.set(item.productId, (oldQtyMap.get(item.productId) || 0) + item.quantity);
      }
      const newQtyMap = new Map<string, { qty: number; item: SaleItem }>();
      for (const item of computed.items) {
        const existingEntry = newQtyMap.get(item.productId);
        newQtyMap.set(item.productId, {
          qty: (existingEntry?.qty || 0) + item.quantity,
          item,
        });
      }

      const allProductIds = Array.from(new Set([...oldQtyMap.keys(), ...newQtyMap.keys()]));
      const stockSnapshots = new Map<string, { ref: ReturnType<typeof doc>; snap: Awaited<ReturnType<typeof tx.get>> }>();

      for (const pid of allProductIds) {
        const sRef = doc(db, 'stocks', `${liveSale.locationId}_${pid}`);
        const sSnap = await tx.get(sRef);
        stockSnapshots.set(pid, { ref: sRef, snap: sSnap });
        if (!historicalCostByProduct.has(pid)) {
          const aSnap = await tx.get(doc(db, 'articles', pid));
          const pSnap = aSnap.exists() ? aSnap : await tx.get(doc(db, 'products', pid));
          if (pSnap.exists()) {
            historicalCostByProduct.set(
              pid,
              Math.max(0, Math.round((pSnap.data() as Product).purchasePrice))
            );
          }
        }
      }

      // Compute deltas and validate stock availability
      for (const pid of allProductIds) {
        const oldQ = oldQtyMap.get(pid) || 0;
        const newQ = newQtyMap.get(pid)?.qty || 0;
        const delta = newQ - oldQ; // > 0 means selling more (decrement stock)
        const sEntry = stockSnapshots.get(pid)!;
        const currentQty = sEntry.snap.exists() ? (sEntry.snap.data() as StockLevel).quantity : 0;
        if (currentQty - delta < 0) {
          throw new Error(
            `Stock insuffisant pour modifier la quantité (disponible: ${currentQty}, supplément demandé: ${delta}).`
          );
        }
      }

      const itemsWithHistoricalCost: SaleItem[] = computed.items.map((it) => ({
        ...it,
        unitPurchasePrice:
          historicalCostByProduct.get(it.productId) ?? it.unitPurchasePrice ?? 0,
      }));

      // Phase 2: ALL writes
      for (const pid of allProductIds) {
        const oldQ = oldQtyMap.get(pid) || 0;
        const newQ = newQtyMap.get(pid)?.qty || 0;
        const delta = newQ - oldQ;
        if (delta === 0) continue;

        const sEntry = stockSnapshots.get(pid)!;
        const data = sEntry.snap.data() as StockLevel;
        const nextQty = computeValidatedStockBalance({
          currentQuantity: data.quantity,
          delta: -delta,
          actorRole: actor.role,
          operation: 'vente',
        });

        tx.update(sEntry.ref, {
          quantity: nextQty,
          updatedAt: serverTimestamp(),
        });

        tx.set(doc(db, 'stock_movements', generateDocId('mvt')), {
          locationId: liveSale.locationId,
          productId: pid,
          productReference: data.productReference,
          productName: data.productName,
          type: 'vente_modification',
          quantityDelta: -delta,
          balanceBefore: data.quantity,
          balanceAfter: nextQty,
          referenceId: sale.id,
          note: `Modification vente ${liveSale.saleNumber} (< 30 min)`,
          performedBy: actor.uid,
          performedByName: actorDisplayName(actor),
          createdAt: serverTimestamp(),
        });
      }

      tx.update(saleRef, {
        items: itemsWithHistoricalCost,
        totalAmount: computed.totalAmount,
        paymentMethod: normalizedPayments.primaryMethod,
        ...(normalizedPayments.breakdown.length > 0
          ? { paymentBreakdown: normalizedPayments.breakdown }
          : {}),
        customerName: updates.customerName.trim(),
        notes: updates.notes.trim(),
        updatedAt: serverTimestamp(),
        lastEditedBy: actor.uid,
      });

      const amountDiff = computed.totalAmount - liveSale.totalAmount;
      if (amountDiff !== 0) {
        tx.set(doc(db, 'finances', generateDocId('fin')), {
          locationId: liveSale.locationId,
          type: amountDiff > 0 ? 'recette_vente' : 'depense',
          category: 'Régularisation vente',
          amount: Math.abs(amountDiff),
          description: `Ajustement vente ${liveSale.saleNumber} (${amountDiff > 0 ? '+' : '-'}${Math.abs(amountDiff)} FCFA)`,
          relatedSaleId: sale.id,
          receiptUrl: null,
          createdBy: actor.uid,
          createdByName: actorDisplayName(actor),
          createdAt: serverTimestamp(),
        });
      }

      tx.set(doc(db, 'audit_logs', generateDocId('log')), {
        action: 'SALE_UPDATED',
        entityType: 'sale',
        entityId: sale.id,
        locationId: liveSale.locationId,
        actorUid: actor.uid,
        actorName: actorDisplayName(actor),
        actorRole: actor.role,
        summary: `Modification vente ${liveSale.saleNumber} (${liveSale.totalAmount} → ${computed.totalAmount} FCFA)`,
        createdAt: serverTimestamp(),
      });
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `sales/${sale.id}`);
  }
}

/**
 * Annule officiellement une vente validée sans l'effacer de l'historique :
 * - Restitue les quantités vendues en stock (mouvement `vente_annulation`)
 * - Supprime les écritures de recette liées en trésorerie
 * - Marque la vente `annulee` avec auteur, date et motif obligatoire
 * - Journalise l'annulation dans `audit_logs`
 */
export async function cancelSaleWithRestock(
  actor: UserProfile,
  sale: Sale,
  reason: string
): Promise<void> {
  if (!canActorCancelSale(actor)) {
    throw new Error('L’annulation d’une vente est réservée au Manager ou au Super Administrateur.');
  }
  const cleanReason = reason.trim();
  if (cleanReason.length < 5) {
    throw new Error('Veuillez saisir un motif d’annulation détaillé (minimum 5 caractères).');
  }

  const financeQuery = query(
    collection(db, 'finances'),
    where('locationId', '==', sale.locationId),
    where('relatedSaleId', '==', sale.id)
  );
  const financeSnaps = await getDocs(financeQuery);

  try {
    await runTransaction(db, async (tx) => {
      // Phase 1: ALL reads
      const saleRef = doc(db, 'sales', sale.id);
      const saleSnap = await tx.get(saleRef);
      if (!saleSnap.exists()) throw new Error('Vente introuvable.');
      const liveSale = saleSnap.data() as Sale;

      if (liveSale.status === 'annulee') {
        throw new Error('Cette vente est déjà annulée.');
      }

      const qtyByProduct = new Map<string, { item: SaleItem; qty: number }>();
      for (const item of liveSale.items) {
        const existing = qtyByProduct.get(item.productId);
        qtyByProduct.set(item.productId, {
          item,
          qty: (existing?.qty ?? 0) + item.quantity,
        });
      }

      const stockEntries: Array<{
        item: SaleItem;
        qty: number;
        ref: ReturnType<typeof doc>;
        snap: Awaited<ReturnType<typeof tx.get>>;
      }> = [];

      for (const { item, qty } of qtyByProduct.values()) {
        const sRef = doc(db, 'stocks', `${liveSale.locationId}_${item.productId}`);
        const sSnap = await tx.get(sRef);
        stockEntries.push({ item, qty, ref: sRef, snap: sSnap });
      }

      // Phase 2: ALL writes
      for (const entry of stockEntries) {
        if (entry.snap.exists()) {
          const data = entry.snap.data() as StockLevel;
          const nextQty = data.quantity + entry.qty;
          tx.update(entry.ref, {
            quantity: nextQty,
            updatedAt: serverTimestamp(),
          });

          tx.set(doc(db, 'stock_movements', generateDocId('mvt')), {
            locationId: liveSale.locationId,
            productId: entry.item.productId,
            productReference: entry.item.reference,
            productName: entry.item.name,
            type: 'vente_annulation',
            quantityDelta: entry.qty,
            balanceBefore: data.quantity,
            balanceAfter: nextQty,
            referenceId: sale.id,
            note: `Annulation vente ${liveSale.saleNumber} : ${cleanReason}`.slice(0, 250),
            performedBy: actor.uid,
            performedByName: actorDisplayName(actor),
            createdAt: serverTimestamp(),
          });
        }
      }

      for (const fDoc of financeSnaps.docs) {
        tx.delete(fDoc.ref);
      }

      tx.update(saleRef, {
        status: 'annulee',
        cancelledAt: serverTimestamp(),
        cancelledBy: actor.uid,
        cancelledByName: actorDisplayName(actor),
        cancellationReason: cleanReason.slice(0, 300),
        updatedAt: serverTimestamp(),
      });

      tx.set(doc(db, 'audit_logs', generateDocId('log')), {
        action: 'SALE_CANCELLED',
        entityType: 'sale',
        entityId: sale.id,
        locationId: liveSale.locationId,
        actorUid: actor.uid,
        actorName: actorDisplayName(actor),
        actorRole: actor.role,
        summary: `Annulation vente ${liveSale.saleNumber} (${liveSale.totalAmount} FCFA) · Motif : ${cleanReason}`.slice(0, 300),
        createdAt: serverTimestamp(),
      });
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `sales/${sale.id}`);
  }
}

/**
 * Suppression définitive d'une vente réservée exclusivement au Super Administrateur,
 * avec motif obligatoire, restitution des stocks si la vente n'était pas déjà annulée,
 * nettoyage des écritures financières liées et journalisation obligatoire.
 */
export async function deleteSaleWithRestock(
  actor: UserProfile,
  sale: Sale,
  reason: string
): Promise<void> {
  if (!canActorDeleteSale(actor)) {
    throw new Error('La suppression définitive d’une vente est réservée exclusivement au Super Administrateur.');
  }
  const cleanReason = reason.trim();
  if (cleanReason.length < 5) {
    throw new Error('Veuillez fournir un motif de suppression (minimum 5 caractères).');
  }

  // Find related finance entries first so they can be cleaned atomically
  const financeQuery = query(
    collection(db, 'finances'),
    where('locationId', '==', sale.locationId),
    where('relatedSaleId', '==', sale.id)
  );
  const financeSnaps = await getDocs(financeQuery);

  try {
    await runTransaction(db, async (tx) => {
      const saleRef = doc(db, 'sales', sale.id);
      const saleSnap = await tx.get(saleRef);
      if (!saleSnap.exists()) throw new Error('Rapport déjà supprimé.');
      const liveSale = saleSnap.data() as Sale;
      const alreadyCancelled = liveSale.status === 'annulee';

      const qtyByProduct = new Map<string, { item: SaleItem; qty: number }>();
      for (const item of liveSale.items) {
        const existing = qtyByProduct.get(item.productId);
        qtyByProduct.set(item.productId, {
          item,
          qty: (existing?.qty ?? 0) + item.quantity,
        });
      }

      const stockEntries: Array<{
        item: SaleItem;
        qty: number;
        ref: ReturnType<typeof doc>;
        snap: Awaited<ReturnType<typeof tx.get>>;
      }> = [];

      if (!alreadyCancelled) {
        for (const { item, qty } of qtyByProduct.values()) {
          const sRef = doc(db, 'stocks', `${liveSale.locationId}_${item.productId}`);
          const sSnap = await tx.get(sRef);
          stockEntries.push({ item, qty, ref: sRef, snap: sSnap });
        }
      }

      if (!alreadyCancelled) {
        for (const entry of stockEntries) {
          if (entry.snap.exists()) {
            const data = entry.snap.data() as StockLevel;
            const nextQty = data.quantity + entry.qty;
            tx.update(entry.ref, {
              quantity: nextQty,
              updatedAt: serverTimestamp(),
            });

            tx.set(doc(db, 'stock_movements', generateDocId('mvt')), {
              locationId: liveSale.locationId,
              productId: entry.item.productId,
              productReference: entry.item.reference,
              productName: entry.item.name,
              type: 'vente_annulation',
              quantityDelta: entry.qty,
              balanceBefore: data.quantity,
              balanceAfter: nextQty,
              referenceId: sale.id,
              note: `Suppression définitive vente ${liveSale.saleNumber} : ${cleanReason}`.slice(0, 250),
              performedBy: actor.uid,
              performedByName: actorDisplayName(actor),
              createdAt: serverTimestamp(),
            });
          }
        }

        for (const fDoc of financeSnaps.docs) {
          tx.delete(fDoc.ref);
        }
      }

      tx.delete(saleRef);

      tx.set(doc(db, 'audit_logs', generateDocId('log')), {
        action: 'SALE_DELETED',
        entityType: 'sale',
        entityId: sale.id,
        locationId: liveSale.locationId,
        actorUid: actor.uid,
        actorName: actorDisplayName(actor),
        actorRole: actor.role,
        summary: `Suppression définitive vente ${liveSale.saleNumber} (${liveSale.totalAmount} FCFA) · Motif : ${cleanReason}`.slice(0, 300),
        createdAt: serverTimestamp(),
      });
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `sales/${sale.id}`);
  }
}

// ============================================================================
// RAPPORTS JOURNALIERS OFFICIELS (30 MIN SERVEUR + SUPPRESSION LOGIQUE)
// ============================================================================

export interface CreateDailyReportInput {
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
  notes: string;
}

export async function createDailyReport(
  actor: UserProfile,
  input: CreateDailyReportInput
): Promise<DailyReport> {
  if (!canActorEstablishDailyReport(actor, input.locationId)) {
    throw new Error('Vous n’êtes pas autorisé à établir un rapport journalier pour cet emplacement.');
  }
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(input.reportDateKey)) {
    throw new Error('Date du rapport invalide.');
  }

  const reportId = generateDocId('rpt');
  const year = getAbidjanYear();
  const editableUntilTs = Timestamp.fromMillis(Date.now() + 30 * 60 * 1000);

  try {
    await runTransaction(db, async (tx) => {
      const counterRef = doc(db, 'counters', 'daily_reports_seq');
      const counterSnap = await tx.get(counterRef);

      const currentVal = counterSnap.exists() ? (counterSnap.data().currentValue as number) : 0;
      const nextVal = currentVal + 1;
      const reportNumber = `RPT-${year}-${String(nextVal).padStart(4, '0')}`;

      if (counterSnap.exists()) {
        tx.update(counterRef, { currentValue: nextVal, updatedAt: serverTimestamp() });
      } else {
        tx.set(counterRef, { currentValue: nextVal, prefix: 'RPT', updatedAt: serverTimestamp() });
      }

      tx.set(doc(db, 'daily_reports', reportId), {
        reportNumber,
        reportDateKey: input.reportDateKey,
        reportDateLabel: input.reportDateLabel,
        locationId: input.locationId,
        locationName: input.locationName.trim().slice(0, 120),
        sellerId: actor.uid,
        sellerName: actorDisplayName(actor),
        sellerMatricule: actor.matricule,
        salesIds: input.salesIds.slice(0, 200),
        salesDetails: input.salesDetails.slice(0, 200),
        items: input.items.slice(0, 200),
        salesCount: Math.max(0, Math.round(input.salesCount)),
        totalQuantity: Math.max(0, Math.round(input.totalQuantity)),
        totalAmount: Math.max(0, Math.round(input.totalAmount)),
        notes: input.notes.trim().slice(0, 500),
        status: 'valide',
        deletedAt: null,
        deletedBy: null,
        deletedByName: null,
        deletionReason: null,
        editableUntil: editableUntilTs,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        lastEditedBy: null,
      });

      tx.set(doc(db, 'audit_logs', `log_${reportId}`), {
        action: 'DAILY_REPORT_CREATED',
        entityType: 'daily_report',
        entityId: reportId,
        locationId: input.locationId,
        actorUid: actor.uid,
        actorName: actorDisplayName(actor),
        actorRole: actor.role,
        summary: `Rapport journalier ${reportNumber} (${input.reportDateLabel}) établi : ${input.salesCount} vente(s), ${input.totalAmount} FCFA`,
        createdAt: serverTimestamp(),
      });
    });

    const createdSnap = await getDoc(doc(db, 'daily_reports', reportId));
    return { id: createdSnap.id, ...(createdSnap.data() as Omit<DailyReport, 'id'>) };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `daily_reports/${reportId}`);
  }
}

export async function updateDailyReportWithin30Minutes(
  actor: UserProfile,
  report: DailyReport,
  updates: {
    salesIds: string[];
    salesDetails: DailyReportSaleSummary[];
    items: DailyReportItemLine[];
    salesCount: number;
    totalQuantity: number;
    totalAmount: number;
    notes: string;
  }
): Promise<void> {
  try {
    await runTransaction(db, async (tx) => {
      const reportRef = doc(db, 'daily_reports', report.id);
      const reportSnap = await tx.get(reportRef);
      if (!reportSnap.exists()) throw new Error('Rapport journalier introuvable.');
      const liveReport = { id: reportSnap.id, ...(reportSnap.data() as Omit<DailyReport, 'id'>) };

      if (liveReport.status === 'supprime') {
        throw new Error('Ce rapport a été supprimé logiquement et ne peut plus être modifié.');
      }
      if (!isDailyReportEditableWithin30Minutes(liveReport, Date.now()).editable) {
        throw new Error('Délai de modification de 30 minutes expiré : ce rapport est verrouillé.');
      }
      if (!canActorEditDailyReport(actor, liveReport, Date.now())) {
        throw new Error('Vous n’êtes pas autorisé à modifier ce rapport journalier.');
      }

      tx.update(reportRef, {
        salesIds: updates.salesIds.slice(0, 200),
        salesDetails: updates.salesDetails.slice(0, 200),
        items: updates.items.slice(0, 200),
        salesCount: Math.max(0, Math.round(updates.salesCount)),
        totalQuantity: Math.max(0, Math.round(updates.totalQuantity)),
        totalAmount: Math.max(0, Math.round(updates.totalAmount)),
        notes: updates.notes.trim().slice(0, 500),
        updatedAt: serverTimestamp(),
        lastEditedBy: actor.uid,
      });

      tx.set(doc(db, 'audit_logs', generateDocId('log')), {
        action: 'DAILY_REPORT_UPDATED',
        entityType: 'daily_report',
        entityId: report.id,
        locationId: liveReport.locationId,
        actorUid: actor.uid,
        actorName: actorDisplayName(actor),
        actorRole: actor.role,
        summary: `Modification rapport journalier ${liveReport.reportNumber} (< 30 min) · ${Math.round(updates.totalAmount)} FCFA`,
        createdAt: serverTimestamp(),
      });
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `daily_reports/${report.id}`);
  }
}

/**
 * Suppression strictement LOGIQUE d'un rapport journalier :
 * - Réservée exclusivement au Manager et au Super Administrateur
 * - Conserve l'intégralité du document et de l'historique dans Firestore
 * - Enregistre l'auteur, l'horodatage serveur et le motif obligatoire
 */
export async function softDeleteDailyReport(
  actor: UserProfile,
  report: DailyReport,
  reason: string
): Promise<void> {
  if (!canActorDeleteDailyReport(actor)) {
    throw new Error('Seuls le Manager et le Super Administrateur peuvent supprimer un rapport journalier.');
  }
  const cleanReason = reason.trim();
  if (cleanReason.length < 5) {
    throw new Error('Veuillez saisir un motif de suppression (minimum 5 caractères).');
  }

  try {
    await runTransaction(db, async (tx) => {
      const reportRef = doc(db, 'daily_reports', report.id);
      const reportSnap = await tx.get(reportRef);
      if (!reportSnap.exists()) throw new Error('Rapport journalier introuvable.');
      const liveReport = reportSnap.data() as DailyReport;
      if (liveReport.status === 'supprime') {
        throw new Error('Ce rapport journalier est déjà archivé comme supprimé.');
      }

      tx.update(reportRef, {
        status: 'supprime',
        deletedAt: serverTimestamp(),
        deletedBy: actor.uid,
        deletedByName: actorDisplayName(actor),
        deletionReason: cleanReason.slice(0, 300),
        updatedAt: serverTimestamp(),
      });

      tx.set(doc(db, 'audit_logs', generateDocId('log')), {
        action: 'DAILY_REPORT_DELETED',
        entityType: 'daily_report',
        entityId: report.id,
        locationId: liveReport.locationId,
        actorUid: actor.uid,
        actorName: actorDisplayName(actor),
        actorRole: actor.role,
        summary: `Suppression logique rapport ${liveReport.reportNumber} (${liveReport.reportDateLabel}) · Motif : ${cleanReason}`.slice(0, 300),
        createdAt: serverTimestamp(),
      });
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `daily_reports/${report.id}`);
  }
}

// ============================================================================
// FINANCES & TRÉSORERIE
// ============================================================================

export async function createFinanceEntry(
  actor: UserProfile,
  input: {
    locationId: LocationId;
    type: FinanceEntryType;
    category: string;
    amount: number;
    paymentMethod?: PaymentMethod;
    description: string;
    receiptFile?: File | null;
  }
): Promise<string> {
  if (!canActorRecordFinanceAtLocation(actor, input.locationId)) {
    throw new Error('Vous n’êtes pas autorisé à enregistrer une dépense ou écriture sur cet emplacement.');
  }
  const amount = Math.round(input.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('Le montant en FCFA doit être supérieur à 0.');
  }
  const cleanCategory = input.category.trim().slice(0, 80);
  const cleanDescription = input.description.trim().slice(0, 300);
  if (cleanCategory.length < 2) {
    throw new Error('Sélectionnez une catégorie valide.');
  }
  if (cleanDescription.length < 2) {
    throw new Error('Saisissez une description (min. 2 caractères).');
  }

  let receiptUrl: string | null = null;
  if (input.receiptFile) {
    receiptUrl = await uploadOptionalFile('receipts', input.receiptFile);
  }

  const year = getAbidjanYear();
  const isExpense = input.type === 'depense';
  const counterId = isExpense ? 'expenses_seq' : 'finances_seq';
  const counterPrefix = isExpense ? 'DEP' : 'FIN';

  try {
    const referenceNumber = await runTransaction(db, async (tx) => {
      const counterRef = doc(db, 'counters', counterId);
      const counterSnap = await tx.get(counterRef);
      const currentVal = counterSnap.exists() ? (counterSnap.data().currentValue as number) : 0;
      const nextVal = currentVal + 1;
      const generatedRef = isExpense
        ? formatExpenseNumber(nextVal, year)
        : formatFinanceNumber(nextVal, year);

      if (counterSnap.exists()) {
        tx.update(counterRef, { currentValue: nextVal, updatedAt: serverTimestamp() });
      } else {
        tx.set(counterRef, {
          currentValue: nextVal,
          prefix: counterPrefix,
          updatedAt: serverTimestamp(),
        });
      }
      return generatedRef;
    });

    const finDocRef = await addDoc(collection(db, 'finances'), {
      referenceNumber,
      locationId: input.locationId,
      type: input.type,
      category: cleanCategory,
      amount,
      ...(input.paymentMethod ? { paymentMethod: input.paymentMethod } : {}),
      description: cleanDescription,
      relatedSaleId: null,
      receiptUrl,
      createdBy: actor.uid,
      createdByName: actorDisplayName(actor),
      createdAt: serverTimestamp(),
    });

    await addDoc(collection(db, 'audit_logs'), {
      action: isExpense ? 'EXPENSE_CREATED' : 'FINANCE_ENTRY_CREATED',
      entityType: 'finance',
      entityId: finDocRef.id,
      locationId: input.locationId,
      actorUid: actor.uid,
      actorName: actorDisplayName(actor),
      actorRole: actor.role,
      summary: `${referenceNumber} (${input.type}) · ${amount} FCFA · ${cleanDescription}`.slice(0, 300),
      createdAt: serverTimestamp(),
    });

    return referenceNumber;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, 'finances');
  }
}

export async function deleteFinanceEntry(
  actor: UserProfile,
  entryId: string,
  locationId: LocationId,
  summaryText: string
): Promise<void> {
  if (actor.role !== 'super_admin' && actor.role !== 'manager') {
    throw new Error('Suppression réservée au Manager ou au Super Administrateur.');
  }
  try {
    const batch = writeBatch(db);
    batch.delete(doc(db, 'finances', entryId));
    batch.set(doc(db, 'audit_logs', generateDocId('log')), {
      action: 'FINANCE_ENTRY_DELETED',
      entityType: 'finance',
      entityId: entryId,
      locationId,
      actorUid: actor.uid,
      actorName: actorDisplayName(actor),
      actorRole: actor.role,
      summary: `Suppression écriture financière : ${summaryText}`.slice(0, 300),
      createdAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `finances/${entryId}`);
  }
}

// ============================================================================
// INVENTAIRES PHYSIQUES, CIBLES BOUTIQUES & RÉAPPROVISIONNEMENT
// ============================================================================

export async function upsertBoutiqueTargets(
  actor: UserProfile,
  boutiqueId: 'boutique_1' | 'boutique_2',
  entries: Array<{ product: Product; targetQuantity: number }>
): Promise<number> {
  if (actor.role !== 'super_admin' && actor.role !== 'manager') {
    throw new Error(
      'Seul le Manager ou le Super Administrateur peut configurer les quantités cibles des boutiques.'
    );
  }
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error('Aucun article à mettre à jour.');
  }

  const sanitized = entries.map((e) => {
    const qty = Math.round(Number(e.targetQuantity));
    if (!Number.isFinite(qty) || qty < 0 || qty > 1000000) {
      throw new Error(
        `Quantité cible invalide pour ${e.product.name} (${e.product.reference}) : doit être entre 0 et 1 000 000.`
      );
    }
    return {
      product: e.product,
      targetQuantity: qty,
    };
  });

  const targetLabel = boutiqueId === 'boutique_1' ? 'Boutique 1' : 'Boutique 2';

  try {
    const CHUNK_SIZE = 400;
    for (let i = 0; i < sanitized.length; i += CHUNK_SIZE) {
      const chunk = sanitized.slice(i, i + CHUNK_SIZE);
      const batch = writeBatch(db);
      for (const item of chunk) {
        const targetId = `${boutiqueId}_${item.product.id}`;
        const payload: Omit<BoutiqueTarget, 'id'> = {
          locationId: boutiqueId,
          productId: item.product.id,
          productReference: item.product.reference,
          productName: item.product.name.slice(0, 140),
          targetQuantity: item.targetQuantity,
          updatedBy: actor.uid,
          updatedByName: actorDisplayName(actor),
          updatedAt: serverTimestamp() as Timestamp,
        };
        batch.set(doc(db, 'boutique_targets', targetId), payload);
      }

      if (i + CHUNK_SIZE >= sanitized.length) {
        batch.set(doc(db, 'audit_logs', generateDocId('log')), {
          action: 'BOUTIQUE_TARGET_UPDATED',
          entityType: 'inventory',
          entityId: `${boutiqueId}_targets`,
          locationId: boutiqueId,
          actorUid: actor.uid,
          actorName: actorDisplayName(actor),
          actorRole: actor.role,
          summary: `Mise à jour des stocks cibles (${sanitized.length} article(s)) pour ${targetLabel}`,
          createdAt: serverTimestamp(),
        });
      }

      await batch.commit();
    }
    return sanitized.length;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `boutique_targets/${boutiqueId}`);
  }
}

export async function createInventoryRecord(
  actor: UserProfile,
  input: {
    locationId: LocationId;
    items: InventoryItemCount[];
    notes: string;
  }
): Promise<string> {
  if (actor.role !== 'super_admin' && actor.role !== 'manager') {
    throw new Error('Seul le Manager ou le Super Administrateur peut créer un inventaire.');
  }
  if (input.items.length > 200) {
    throw new Error('Une fiche d’inventaire est limitée à 200 articles maximum.');
  }

  const { normalizedItems, discrepanciesCount } = validateAndNormalizeInventoryItems(input.items);

  const inventoryId = generateDocId('inv');
  const year = getAbidjanYear();
  const cleanNotes = input.notes.trim().slice(0, 400);

  try {
    const invNumber = await runTransaction(db, async (tx) => {
      // Phase 1: ALL reads
      const counterRef = doc(db, 'counters', 'inventories_seq');
      const counterSnap = await tx.get(counterRef);
      const currentVal = counterSnap.exists() ? (counterSnap.data().currentValue as number) : 0;
      const nextVal = currentVal + 1;
      const generatedNumber = formatInventoryNumber(nextVal, year);

      // Phase 2: ALL writes (stocks NON modifiés automatiquement — validation explicite requise)
      if (counterSnap.exists()) {
        tx.update(counterRef, { currentValue: nextVal, updatedAt: serverTimestamp() });
      } else {
        tx.set(counterRef, {
          currentValue: nextVal,
          prefix: 'INV',
          updatedAt: serverTimestamp(),
        });
      }

      tx.set(doc(db, 'inventories', inventoryId), {
        inventoryNumber: generatedNumber,
        locationId: input.locationId,
        status: 'cloture',
        items: normalizedItems,
        totalItemsChecked: normalizedItems.length,
        discrepanciesCount,
        notes: cleanNotes,
        adjustmentsApplied: false,
        validatedBy: null,
        validatedByName: null,
        validatedAt: null,
        performedBy: actor.uid,
        performedByName: actorDisplayName(actor),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      tx.set(doc(db, 'audit_logs', generateDocId('log')), {
        action: 'INVENTORY_RECORDED',
        entityType: 'inventory',
        entityId: inventoryId,
        locationId: input.locationId,
        actorUid: actor.uid,
        actorName: actorDisplayName(actor),
        actorRole: actor.role,
        summary: `Inventaire ${generatedNumber} clôturé (${normalizedItems.length} articles, ${discrepanciesCount} écart(s) — stock en attente de validation)`,
        createdAt: serverTimestamp(),
      });

      return generatedNumber;
    });

    return invNumber;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `inventories/${inventoryId}`);
  }
}

export async function applyInventoryStockAdjustments(
  actor: UserProfile,
  inventory: InventoryRecord,
  options?: {
    allowNegativeOverride?: boolean;
    explicitAuthorizationReason?: string;
  }
): Promise<number> {
  if (actor.role !== 'super_admin' && actor.role !== 'manager') {
    throw new Error(
      'Seul le Manager ou le Super Administrateur peut valider la régularisation des écarts d’inventaire.'
    );
  }

  const discrepancyProductIds = Array.from(
    new Set(inventory.items.filter((i) => i.variance !== 0).map((i) => i.productId))
  );
  if (discrepancyProductIds.length === 0) {
    throw new Error('Aucun écart à régulariser sur cette fiche d’inventaire.');
  }

  try {
    const adjustedCount = await runTransaction(db, async (tx) => {
      // Phase 1: ALL reads
      const invRef = doc(db, 'inventories', inventory.id);
      const invSnap = await tx.get(invRef);
      if (!invSnap.exists()) {
        throw new Error('Fiche d’inventaire introuvable.');
      }
      const freshInv = { ...(invSnap.data() as Omit<InventoryRecord, 'id'>), id: invSnap.id };

      const currentStocksByProductId = new Map<string, number>();
      const existingStockMeta = new Map<string, StockLevel>();
      const stockRefs = new Map<string, ReturnType<typeof doc>>();

      for (const productId of discrepancyProductIds) {
        const sRef = doc(db, 'stocks', `${freshInv.locationId}_${productId}`);
        const sSnap = await tx.get(sRef);
        stockRefs.set(productId, sRef);
        if (sSnap.exists()) {
          const sData = sSnap.data() as StockLevel;
          currentStocksByProductId.set(productId, sData.quantity);
          existingStockMeta.set(productId, sData);
        } else {
          currentStocksByProductId.set(productId, 0);
        }
      }

      const planLines = buildInventoryAdjustmentPlan({
        actor,
        inventory: freshInv,
        currentStocksByProductId,
        allowNegativeOverride: options?.allowNegativeOverride,
        explicitAuthorizationReason: options?.explicitAuthorizationReason,
      });

      // Phase 2: ALL writes
      tx.update(invRef, {
        adjustmentsApplied: true,
        validatedBy: actor.uid,
        validatedByName: actorDisplayName(actor),
        validatedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      for (const line of planLines) {
        const sRef = stockRefs.get(line.productId)!;
        const existing = existingStockMeta.get(line.productId);
        if (existing) {
          const sanitized = sanitizeStockSnapshotFields(existing as unknown as Record<string, unknown>);
          tx.update(sRef, {
            quantity: line.nextQty,
            reservedQuantity: sanitized.reservedQuantity,
            lastTransferId: sanitized.lastTransferId,
            updatedAt: serverTimestamp(),
          });
        } else {
          tx.set(sRef, {
            locationId: freshInv.locationId,
            productId: line.productId,
            productReference: line.reference,
            productName: line.name.slice(0, 140),
            quantity: line.nextQty,
            reservedQuantity: 0,
            lastTransferId: null,
            updatedAt: serverTimestamp(),
          });
        }

        const overrideNote = options?.explicitAuthorizationReason?.trim()
          ? ` [Autorisation Super Admin : ${options.explicitAuthorizationReason.trim()}]`
          : '';

        tx.set(doc(db, 'stock_movements', generateDocId('mvt')), {
          locationId: freshInv.locationId,
          productId: line.productId,
          productReference: line.reference,
          productName: line.name.slice(0, 140),
          type: 'ajustement',
          quantityDelta: line.delta,
          balanceBefore: line.previousQty,
          balanceAfter: line.nextQty,
          referenceId: freshInv.id,
          note: `Régularisation ${freshInv.inventoryNumber} : ${line.justification}${overrideNote}`.slice(
            0,
            250
          ),
          performedBy: actor.uid,
          performedByName: actorDisplayName(actor),
          createdAt: serverTimestamp(),
        });
      }

      tx.set(doc(db, 'audit_logs', generateDocId('log')), {
        action: 'INVENTORY_ADJUSTMENTS_APPLIED',
        entityType: 'inventory',
        entityId: freshInv.id,
        locationId: freshInv.locationId,
        actorUid: actor.uid,
        actorName: actorDisplayName(actor),
        actorRole: actor.role,
        summary: `Régularisation stock validée pour ${freshInv.inventoryNumber} (${planLines.length} écart(s) appliqué(s))`,
        createdAt: serverTimestamp(),
      });

      return planLines.length;
    });

    return adjustedCount;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `inventories/${inventory.id}`);
  }
}

export async function updateLocationDetails(
  actor: UserProfile,
  locationId: LocationId,
  updates: { name: string; address: string; phone: string; isActive: boolean }
): Promise<void> {
  if (actor.role !== 'super_admin') {
    throw new Error('La modification des paramètres des sites est réservée au Super Administrateur.');
  }
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'locations', locationId), {
      name: updates.name.trim(),
      address: updates.address.trim(),
      phone: updates.phone.trim(),
      isActive: updates.isActive,
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, 'audit_logs', generateDocId('log')), {
      action: 'LOCATION_UPDATED',
      entityType: 'location',
      entityId: locationId,
      locationId,
      actorUid: actor.uid,
      actorName: actorDisplayName(actor),
      actorRole: actor.role,
      summary: `Mise à jour des informations du site ${updates.name.trim()}`,
      createdAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `locations/${locationId}`);
  }
}

