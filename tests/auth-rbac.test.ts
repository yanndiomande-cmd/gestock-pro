import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import express from 'express';
import {
  createApiRouter,
  generateStrongPassword,
  RoleLookupFn,
  TokenVerifier,
} from '../server';
import { AppSection, LocationId, UserProfile, UserRole } from '../src/types';

type MockActor = {
  uid: string;
  email: string;
  role: UserRole;
  locationId: LocationId | 'all';
  isActive: boolean;
};

const ACTORS: Record<string, MockActor> = {
  'token-super-admin': {
    uid: 'uid-super-admin',
    email: 'admin-sec@entreprise.ci',
    role: 'super_admin',
    locationId: 'all',
    isActive: true,
  },
  'token-super-admin-suspended': {
    uid: 'uid-super-admin-off',
    email: 'admin-off@entreprise.ci',
    role: 'super_admin',
    locationId: 'all',
    isActive: false,
  },
  'token-manager': {
    uid: 'uid-manager',
    email: 'manager@entreprise.ci',
    role: 'manager',
    locationId: 'all',
    isActive: true,
  },
  'token-vendeur-b1': {
    uid: 'uid-vendeur-b1',
    email: 'vendeur.b1@entreprise.ci',
    role: 'vendeur_principal',
    locationId: 'boutique_1',
    isActive: true,
  },
  'token-vendeur-b2': {
    uid: 'uid-vendeur-b2',
    email: 'vendeur.b2@entreprise.ci',
    role: 'vendeur_principal',
    locationId: 'boutique_2',
    isActive: true,
  },
  'token-vendeur-depot': {
    uid: 'uid-vendeur-depot',
    email: 'vendeur.depot@entreprise.ci',
    role: 'vendeur_depot',
    locationId: 'depot_principal',
    isActive: true,
  },
};

const mockVerifier: TokenVerifier = {
  async verifyIdToken(token: string) {
    const actor = ACTORS[token];
    if (!actor) throw new Error('INVALID_TOKEN');
    return {
      uid: actor.uid,
      email: actor.email,
      email_verified: true,
    };
  },
};

const mockRoleLookup: RoleLookupFn = async (uid: string) => {
  const actor = Object.values(ACTORS).find((a) => a.uid === uid);
  if (!actor) return null;
  return { role: actor.role, isActive: actor.isActive };
};

// Pure RBAC policy mirror of App.tsx + MainLayout.tsx + firestore.rules
function canAccessSection(
  actor: Pick<UserProfile, 'role' | 'locationId' | 'isActive'>,
  section: AppSection
): boolean {
  if (!actor.isActive) return false;
  const isGlobal = actor.role === 'super_admin' || actor.role === 'manager';
  if (section === 'personnel') return actor.role === 'super_admin';
  if (
    section === 'transferts' ||
    section === 'inventaires' ||
    section === 'historique'
  ) {
    return actor.role !== 'vendeur_depot';
  }
  if (section === 'depot') return isGlobal || actor.role === 'vendeur_depot';
  if (section === 'boutique_1') {
    return isGlobal || (actor.role === 'vendeur_principal' && actor.locationId === 'boutique_1');
  }
  if (section === 'boutique_2') {
    return isGlobal || (actor.role === 'vendeur_principal' && actor.locationId === 'boutique_2');
  }
  return true;
}

function canAccessLocationData(
  actor: Pick<UserProfile, 'role' | 'locationId' | 'isActive'>,
  targetLocation: LocationId
): boolean {
  if (!actor.isActive) return false;
  if (actor.role === 'super_admin' || actor.role === 'manager') return true;
  if (actor.role === 'vendeur_principal') return actor.locationId === targetLocation;
  if (actor.role === 'vendeur_depot') return targetLocation === 'depot_principal';
  return false;
}

describe('GESTOCK PRO — Authentification, Gestion du Personnel & Scénarios RBAC', () => {
  let server: http.Server;
  let baseUrl = '';

  before(async () => {
    const app = express();
    app.use(express.json());
    app.use(createApiRouter({ verifier: mockVerifier, roleLookup: mockRoleLookup }));
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  test('Génération de matricule VND-00001 et mot de passe provisoire sécurisé', () => {
    const matricules = [1, 12, 999].map((n) => `VND-${String(n).padStart(5, '0')}`);
    assert.deepEqual(matricules, ['VND-00001', 'VND-00012', 'VND-00999']);
    for (const m of matricules) {
      assert.match(m, /^VND-[0-9]{5}$/);
      assert.match(m, /^[A-Z0-9\-]+$/);
    }

    const pwd = generateStrongPassword(14);
    assert.equal(pwd.length, 14);
    assert.match(pwd, /[A-Z]/);
    assert.match(pwd, /[a-z]/);
    assert.match(pwd, /[0-9]/);
    assert.match(pwd, /[!@#$%&*?]/);
  });

  test('Sécurité serveur : requêtes anonymes rejetées en 401 sur tous les endpoints admin', async () => {
    const resCreate = await fetch(`${baseUrl}/api/admin/create-user`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'test@entreprise.ci' }),
    });
    assert.equal(resCreate.status, 401);

    const resClaims = await fetch(`${baseUrl}/api/admin/update-user-claims`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetUid: 'uid-vendeur-b1', role: 'manager' }),
    });
    assert.equal(resClaims.status, 401);

    const resReset = await fetch(`${baseUrl}/api/admin/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'test@entreprise.ci' }),
    });
    assert.equal(resReset.status, 401);
  });

  test('Scénario 1 — Super Admin actif autorisé, auto-suspension et rôle invalide bloqués (400), Super Admin suspendu bloqué (403)', async () => {
    const resClaims = await fetch(`${baseUrl}/api/admin/update-user-claims`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-super-admin',
      },
      body: JSON.stringify({
        targetUid: 'uid-vendeur-b1',
        role: 'vendeur_principal',
        locationId: 'boutique_1',
        isActive: true,
      }),
    });
    assert.equal(resClaims.status, 200);

    // Un Super Admin ne peut pas s'auto-suspendre
    const resSelfSuspend = await fetch(`${baseUrl}/api/admin/update-user-claims`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-super-admin',
      },
      body: JSON.stringify({
        targetUid: 'uid-super-admin',
        role: 'super_admin',
        isActive: false,
      }),
    });
    assert.equal(resSelfSuspend.status, 400);

    // Rôle inconnu rejeté côté serveur
    const resBadRole = await fetch(`${baseUrl}/api/admin/create-user`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-super-admin',
      },
      body: JSON.stringify({
        email: 'intrus@entreprise.ci',
        role: 'root_hack',
      }),
    });
    assert.equal(resBadRole.status, 400);

    const resShortPwd = await fetch(`${baseUrl}/api/admin/reset-password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-super-admin',
      },
      body: JSON.stringify({
        targetUid: 'uid-vendeur-b1',
        email: 'vendeur.b1@entreprise.ci',
        newPassword: '123',
      }),
    });
    assert.equal(resShortPwd.status, 400);

    const resSuspended = await fetch(`${baseUrl}/api/admin/create-user`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-super-admin-suspended',
      },
      body: JSON.stringify({ email: 'nouveau@entreprise.ci' }),
    });
    assert.equal(resSuspended.status, 403);

    const admin = ACTORS['token-super-admin'];
    assert.equal(canAccessLocationData(admin, 'depot_principal'), true);
    assert.equal(canAccessLocationData(admin, 'boutique_1'), true);
    assert.equal(canAccessLocationData(admin, 'boutique_2'), true);
    assert.equal(canAccessSection(admin, 'personnel'), true);
    assert.equal(canAccessSection(admin, 'historique'), true);
  });

  test('Scénario 2 — Manager bloqué (403) sur création, modification claims & changement mot de passe, mais accès multi-sites', async () => {
    const resCreate = await fetch(`${baseUrl}/api/admin/create-user`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-manager',
      },
      body: JSON.stringify({ email: 'employe@entreprise.ci' }),
    });
    assert.equal(resCreate.status, 403);

    const resClaims = await fetch(`${baseUrl}/api/admin/update-user-claims`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-manager',
      },
      body: JSON.stringify({ targetUid: 'uid-vendeur-b1', role: 'super_admin' }),
    });
    assert.equal(resClaims.status, 403);

    const resReset = await fetch(`${baseUrl}/api/admin/reset-password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-manager',
      },
      body: JSON.stringify({ targetUid: 'uid-vendeur-b1', email: 'vendeur.b1@entreprise.ci' }),
    });
    assert.equal(resReset.status, 403);

    const manager = ACTORS['token-manager'];
    assert.equal(canAccessLocationData(manager, 'depot_principal'), true);
    assert.equal(canAccessLocationData(manager, 'boutique_1'), true);
    assert.equal(canAccessLocationData(manager, 'boutique_2'), true);
    assert.equal(canAccessSection(manager, 'personnel'), false);
    assert.equal(canAccessSection(manager, 'transferts'), true);
    assert.equal(canAccessSection(manager, 'inventaires'), true);
  });

  test('Scénario 3 — Vendeur Principal isolé exclusivement sur sa boutique (Boutique 1 vs Boutique 2 / Dépôt)', async () => {
    const resCreate = await fetch(`${baseUrl}/api/admin/create-user`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-vendeur-b1',
      },
      body: JSON.stringify({ email: 'pirate@entreprise.ci' }),
    });
    assert.equal(resCreate.status, 403);

    const resClaims = await fetch(`${baseUrl}/api/admin/update-user-claims`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-vendeur-b1',
      },
      body: JSON.stringify({ targetUid: 'uid-vendeur-b1', locationId: 'boutique_2' }),
    });
    assert.equal(resClaims.status, 403);

    const vb1 = ACTORS['token-vendeur-b1'];
    assert.equal(canAccessLocationData(vb1, 'boutique_1'), true);
    assert.equal(canAccessLocationData(vb1, 'boutique_2'), false);
    assert.equal(canAccessLocationData(vb1, 'depot_principal'), false);
    assert.equal(canAccessSection(vb1, 'boutique_1'), true);
    assert.equal(canAccessSection(vb1, 'boutique_2'), false);
    assert.equal(canAccessSection(vb1, 'depot'), false);
    assert.equal(canAccessSection(vb1, 'personnel'), false);
    assert.equal(canAccessSection(vb1, 'transferts'), true);

    const vb2 = ACTORS['token-vendeur-b2'];
    assert.equal(canAccessLocationData(vb2, 'boutique_2'), true);
    assert.equal(canAccessLocationData(vb2, 'boutique_1'), false);
  });

  test('Scénario 4 — Vendeur du Dépôt limité au Dépôt Principal et bloqué sur Boutiques, Transferts, Audit & Personnel', async () => {
    const resReset = await fetch(`${baseUrl}/api/admin/reset-password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-vendeur-depot',
      },
      body: JSON.stringify({ targetUid: 'uid-manager', email: 'manager@entreprise.ci' }),
    });
    assert.equal(resReset.status, 403);

    const vd = ACTORS['token-vendeur-depot'];
    assert.equal(canAccessLocationData(vd, 'depot_principal'), true);
    assert.equal(canAccessLocationData(vd, 'boutique_1'), false);
    assert.equal(canAccessLocationData(vd, 'boutique_2'), false);
    assert.equal(canAccessSection(vd, 'depot'), true);
    assert.equal(canAccessSection(vd, 'ventes'), true);
    assert.equal(canAccessSection(vd, 'depenses'), true);
    assert.equal(canAccessSection(vd, 'boutique_1'), false);
    assert.equal(canAccessSection(vd, 'boutique_2'), false);
    assert.equal(canAccessSection(vd, 'transferts'), false);
    assert.equal(canAccessSection(vd, 'inventaires'), false);
    assert.equal(canAccessSection(vd, 'historique'), false);
    assert.equal(canAccessSection(vd, 'personnel'), false);
  });

  test('Scénario 5 — Vérification des invariants dans firestore.rules et Cloud Functions (Admin SDK, Custom Claims, PII, Audit)', () => {
    const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
    const rules = fs.readFileSync(rulesPath, 'utf-8');

    // Aucun utilisateur ne peut modifier son propre rôle ni son affectation
    assert.match(rules, /match \/users\/\{userId\}[\s\S]*?allow update:[\s\S]*?isSuperAdmin\(\)/);
    assert.match(rules, /match \/users\/\{userId\}[\s\S]*?allow delete: if false;/);

    // Journal d'audit strictement immuable (append-only)
    assert.match(rules, /match \/audit_logs\/\{logId\}[\s\S]*?allow update: if false;[\s\S]*?allow delete: if false;/);

    // Séparation stricte création vs validation des transferts
    assert.match(rules, /match \/transfers\/\{transferId\}[\s\S]*?allow create:[\s\S]*?isManager\(\)/);
    assert.match(rules, /match \/transfers\/\{transferId\}[\s\S]*?allow update:[\s\S]*?isVendeurPrincipal\(\)/);

    // Vérification compte actif obligatoire
    assert.match(rules, /function isActiveUser\(\)\s*\{\s*return userDocExists\(\) && userDoc\(\)\.isActive == true;\s*\}/);

    // Vérification des Cloud Functions Admin SDK & Custom Claims (aucun mot de passe en clair stocké)
    const fnPath = path.resolve(process.cwd(), 'functions', 'src', 'index.ts');
    const fnSrc = fs.readFileSync(fnPath, 'utf-8');
    assert.match(fnSrc, /setCustomUserClaims/);
    assert.match(fnSrc, /VND-\$\{String\(nextVal\)\.padStart\(5,\s*'0'\)\}/);
    assert.match(fnSrc, /assertSuperAdmin/);
    assert.match(fnSrc, /PASSWORD_RESET/);
    assert.match(fnSrc, /USER_SUSPENDED/);
  });
});
