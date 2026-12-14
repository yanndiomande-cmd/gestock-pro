/**
 * Firebase Cloud Functions v2 — GESTOCK PRO
 * Module serveur Firebase Admin SDK :
 * - Création exclusive de comptes par le Super Administrateur (aucune auto-inscription)
 * - Génération automatique du matricule unique VND-00001 et du mot de passe provisoire sécurisé
 * - Attribution et synchronisation des Custom Claims Firebase (role, locationId, isActive)
 * - Réinitialisation / modification de mot de passe réservée au Super Administrateur
 * - Désactivation/réactivation de compte & journalisation d'audit immuable (sans mot de passe en clair)
 */
import * as crypto from 'node:crypto';
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';

initializeApp();

const DATABASE_ID =
  process.env.FIRESTORE_DATABASE_ID || 'ai-studio-4696b1bb-34a1-4292-82b5-3b7f5c15b51b';
const db = getFirestore(DATABASE_ID);
const auth = getAuth();

type UserRole = 'super_admin' | 'manager' | 'vendeur_principal' | 'vendeur_depot';
type UserLocationScope = 'depot_principal' | 'boutique_1' | 'boutique_2' | 'all';

function generateSecurePassword(length = 14): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '!@#$%&*?';
  const all = upper + lower + digits + symbols;

  const chars: string[] = [
    upper[crypto.randomInt(upper.length)],
    lower[crypto.randomInt(lower.length)],
    digits[crypto.randomInt(digits.length)],
    symbols[crypto.randomInt(symbols.length)],
  ];
  for (let i = chars.length; i < length; i++) {
    chars.push(all[crypto.randomInt(all.length)]);
  }
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    const tmp = chars[i];
    chars[i] = chars[j];
    chars[j] = tmp;
  }
  return chars.join('');
}

const ALLOWED_ROLES: readonly UserRole[] = [
  'super_admin',
  'manager',
  'vendeur_principal',
  'vendeur_depot',
];

function isValidUserRole(val: unknown): val is UserRole {
  return typeof val === 'string' && (ALLOWED_ROLES as readonly string[]).includes(val);
}

function resolveLocationForRole(role: UserRole, requestedLocation: UserLocationScope): UserLocationScope {
  if (role === 'super_admin' || role === 'manager') return 'all';
  if (role === 'vendeur_depot') return 'depot_principal';
  return requestedLocation === 'boutique_1' || requestedLocation === 'boutique_2'
    ? requestedLocation
    : 'boutique_1';
}

async function assertSuperAdmin(uid: string, token: Record<string, unknown>) {
  const email = typeof token.email === 'string' ? token.email.toLowerCase() : '';
  const emailVerified = token.email_verified === true;
  if (email === 'yannd385@gmail.com' && emailVerified) return;

  const userSnap = await db.collection('users').doc(uid).get();
  if (!userSnap.exists || userSnap.data()?.role !== 'super_admin' || userSnap.data()?.isActive !== true) {
    throw new HttpsError('permission-denied', 'Accès strictement réservé au Super Administrateur actif.');
  }
}

export const createStaffAccount = onCall({ region: 'europe-west1' }, async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Authentification requise.');
  }
  await assertSuperAdmin(request.auth.uid, request.auth.token as Record<string, unknown>);

  const data = request.data as {
    firstName?: string;
    lastName?: string;
    email?: string;
    phone?: string;
    role?: UserRole;
    locationId?: UserLocationScope;
    isActive?: boolean;
  };

  const firstName = (data.firstName || '').trim().slice(0, 80);
  const lastName = (data.lastName || '').trim().slice(0, 80);
  const email = (data.email || '').trim().toLowerCase();
  const phone = (data.phone || '').trim().slice(0, 40);
  const role: UserRole = isValidUserRole(data.role) ? data.role : 'vendeur_principal';
  const isActive = data.isActive !== false;

  if (!firstName || !lastName || !email.includes('@')) {
    throw new HttpsError('invalid-argument', 'Nom, prénom et adresse e-mail valides requis.');
  }

  const resolvedLocation = resolveLocationForRole(role, data.locationId || 'boutique_1');
  const generatedPassword = generateSecurePassword(14);
  const displayName = `${firstName} ${lastName}`.trim();

  const userRecord = await auth.createUser({
    email,
    password: generatedPassword,
    displayName,
    emailVerified: true,
    disabled: !isActive,
  });

  await auth.setCustomUserClaims(userRecord.uid, {
    role,
    locationId: resolvedLocation,
    isActive,
  });

  const matricule = await db.runTransaction(async (tx) => {
    const counterRef = db.collection('counters').doc('users_seq');
    const counterSnap = await tx.get(counterRef);
    const currentVal = counterSnap.exists ? Number(counterSnap.data()?.currentValue ?? 0) : 0;
    const nextVal = currentVal + 1;
    const formatted = `VND-${String(nextVal).padStart(5, '0')}`;

    if (counterSnap.exists) {
      tx.update(counterRef, { currentValue: nextVal, updatedAt: FieldValue.serverTimestamp() });
    } else {
      tx.set(counterRef, {
        currentValue: nextVal,
        prefix: 'VND',
        updatedAt: FieldValue.serverTimestamp(),
      });
    }

    tx.set(db.collection('users').doc(userRecord.uid), {
      uid: userRecord.uid,
      matricule: formatted,
      firstName,
      lastName,
      email,
      phone,
      role,
      locationId: resolvedLocation,
      isActive,
      createdBy: request.auth!.uid,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });

    tx.set(db.collection('staff_directory').doc(userRecord.uid), {
      uid: userRecord.uid,
      matricule: formatted,
      displayName,
      role,
      locationId: resolvedLocation,
      isActive,
      updatedAt: FieldValue.serverTimestamp(),
    });

    tx.set(db.collection('audit_logs').doc(), {
      action: 'USER_CREATED',
      entityType: 'user',
      entityId: userRecord.uid,
      locationId: resolvedLocation,
      actorUid: request.auth!.uid,
      actorName: (request.auth!.token.email as string) || 'Super Administrateur',
      actorRole: 'super_admin',
      summary: `Création du compte ${formatted} (${displayName} - ${role}, statut ${isActive ? 'actif' : 'suspendu'})`,
      createdAt: FieldValue.serverTimestamp(),
    });

    return formatted;
  });

  return { mode: 'auth_created', uid: userRecord.uid, matricule, generatedPassword };
});

export const updateStaffAccount = onCall({ region: 'europe-west1' }, async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Authentification requise.');
  }
  await assertSuperAdmin(request.auth.uid, request.auth.token as Record<string, unknown>);

  const data = request.data as {
    targetUid?: string;
    firstName?: string;
    lastName?: string;
    role?: UserRole;
    locationId?: UserLocationScope;
    phone?: string;
    isActive?: boolean;
  };

  if (!data.targetUid) {
    throw new HttpsError('invalid-argument', 'Identifiant utilisateur requis.');
  }
  if (data.targetUid === request.auth.uid && data.isActive === false) {
    throw new HttpsError('failed-precondition', 'Vous ne pouvez pas suspendre votre propre compte.');
  }

  const userRef = db.collection('users').doc(data.targetUid);
  const userSnap = await userRef.get();
  if (!userSnap.exists) {
    throw new HttpsError('not-found', 'Compte employé introuvable.');
  }
  const existing = userSnap.data()!;
  const nextFirstName =
    typeof data.firstName === 'string' && data.firstName.trim()
      ? data.firstName.trim().slice(0, 80)
      : (existing.firstName as string);
  const nextLastName =
    typeof data.lastName === 'string' && data.lastName.trim()
      ? data.lastName.trim().slice(0, 80)
      : (existing.lastName as string);
  const nextRole: UserRole = isValidUserRole(data.role) ? data.role : existing.role;
  const nextLocation = resolveLocationForRole(nextRole, data.locationId || existing.locationId);
  const nextActive = typeof data.isActive === 'boolean' ? data.isActive : Boolean(existing.isActive);
  const nextPhone = typeof data.phone === 'string' ? data.phone.trim().slice(0, 40) : existing.phone || '';
  const nextDisplayName = `${nextFirstName} ${nextLastName}`.trim();

  await auth.updateUser(data.targetUid, { disabled: !nextActive, displayName: nextDisplayName });
  await auth.setCustomUserClaims(data.targetUid, {
    role: nextRole,
    locationId: nextLocation,
    isActive: nextActive,
  });

  const batch = db.batch();
  batch.update(userRef, {
    firstName: nextFirstName,
    lastName: nextLastName,
    role: nextRole,
    locationId: nextLocation,
    phone: nextPhone,
    isActive: nextActive,
    updatedAt: FieldValue.serverTimestamp(),
  });
  batch.update(db.collection('staff_directory').doc(data.targetUid), {
    displayName: nextDisplayName,
    role: nextRole,
    locationId: nextLocation,
    isActive: nextActive,
    updatedAt: FieldValue.serverTimestamp(),
  });
  batch.set(db.collection('audit_logs').doc(), {
    action: nextActive !== existing.isActive ? (nextActive ? 'USER_ACTIVATED' : 'USER_SUSPENDED') : 'USER_UPDATED',
    entityType: 'user',
    entityId: data.targetUid,
    locationId: nextLocation,
    actorUid: request.auth.uid,
    actorName: (request.auth.token.email as string) || 'Super Administrateur',
    actorRole: 'super_admin',
    summary: `Mise à jour compte ${existing.matricule} → rôle ${nextRole}, site ${nextLocation}, statut ${nextActive ? 'actif' : 'suspendu'}`,
    createdAt: FieldValue.serverTimestamp(),
  });
  await batch.commit();

  return { ok: true, role: nextRole, locationId: nextLocation, isActive: nextActive };
});

export const resetStaffPassword = onCall({ region: 'europe-west1' }, async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Authentification requise.');
  }
  await assertSuperAdmin(request.auth.uid, request.auth.token as Record<string, unknown>);

  const { targetUid, newPassword } = request.data as {
    targetUid?: string;
    newPassword?: string;
  };
  if (!targetUid) {
    throw new HttpsError('invalid-argument', 'Identifiant utilisateur requis.');
  }

  let passwordToApply: string;
  if (typeof newPassword === 'string' && newPassword.trim().length > 0) {
    if (newPassword.trim().length < 8) {
      throw new HttpsError('invalid-argument', 'Le mot de passe doit contenir au moins 8 caractères.');
    }
    passwordToApply = newPassword.trim();
  } else {
    passwordToApply = generateSecurePassword(14);
  }

  await auth.updateUser(targetUid, { password: passwordToApply });

  await db.collection('audit_logs').add({
    action: 'PASSWORD_RESET',
    entityType: 'user',
    entityId: targetUid,
    locationId: 'all',
    actorUid: request.auth.uid,
    actorName: (request.auth.token.email as string) || 'Super Administrateur',
    actorRole: 'super_admin',
    summary: `Modification/réinitialisation du mot de passe pour le compte ${targetUid}`,
    createdAt: FieldValue.serverTimestamp(),
  });

  return { generatedPassword: passwordToApply };
});
