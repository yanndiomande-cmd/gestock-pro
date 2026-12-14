import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import dotenv from 'dotenv';
import { initializeApp as initializeAdminApp, cert, getApps as getAdminApps } from 'firebase-admin/app';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';

dotenv.config();

interface FirebaseAppletConfig {
  projectId: string;
  appId: string;
  apiKey: string;
  authDomain: string;
  firestoreDatabaseId: string;
  storageBucket: string;
}

const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
const firebaseConfig: FirebaseAppletConfig = JSON.parse(fs.readFileSync(configPath, 'utf-8'));

// Initialize Firebase Admin (supports optional service account JSON; token verification uses public JWKS via projectId)
let hasAdminCredentials = false;
if (getAdminApps().length === 0) {
  const rawServiceAccount = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (rawServiceAccount && rawServiceAccount.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(rawServiceAccount);
      initializeAdminApp({
        credential: cert(parsed),
        projectId: firebaseConfig.projectId,
      });
      hasAdminCredentials = true;
    } catch (err) {
      console.error('Invalid FIREBASE_SERVICE_ACCOUNT_JSON, falling back to projectId-only Admin init:', err);
      initializeAdminApp({ projectId: firebaseConfig.projectId });
    }
  } else {
    initializeAdminApp({ projectId: firebaseConfig.projectId });
    hasAdminCredentials = Boolean(process.env.GOOGLE_APPLICATION_CREDENTIALS);
  }
}

const adminAuth = getAdminAuth();
const BOOTSTRAPPED_SUPER_ADMIN_EMAIL = 'yannd385@gmail.com';

export function generateStrongPassword(length = 14): string {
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

export interface VerifiedCaller {
  uid: string;
  email: string;
  emailVerified: boolean;
  token: string;
}

export interface TokenVerifier {
  verifyIdToken: (token: string) => Promise<{
    uid: string;
    email?: string;
    email_verified?: boolean;
    role?: string;
    isActive?: boolean;
  }>;
}

export type RoleLookupFn = (
  uid: string,
  idToken: string
) => Promise<{ role?: string; isActive?: boolean } | null>;

const defaultRoleLookup: RoleLookupFn = async (uid, idToken) => {
  const firestoreUrl = `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/${firebaseConfig.firestoreDatabaseId}/documents/users/${uid}`;
  const resp = await fetch(firestoreUrl, {
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (!resp.ok) return null;
  const docJson = (await resp.json()) as {
    fields?: {
      role?: { stringValue?: string };
      isActive?: { booleanValue?: boolean };
    };
  };
  return {
    role: docJson.fields?.role?.stringValue,
    isActive: docJson.fields?.isActive?.booleanValue,
  };
};

export async function verifySuperAdminRequest(
  req: express.Request,
  verifier: TokenVerifier = adminAuth,
  roleLookup: RoleLookupFn = defaultRoleLookup
): Promise<VerifiedCaller> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw new Error("UNAUTHORIZED: Jeton d'authentification manquant.");
  }

  const idToken = authHeader.slice('Bearer '.length).trim();
  const decoded = await verifier.verifyIdToken(idToken);
  const email = (decoded.email || '').toLowerCase();
  const emailVerified = Boolean(decoded.email_verified);

  // Bootstrapped owner check
  if (email === BOOTSTRAPPED_SUPER_ADMIN_EMAIL && emailVerified) {
    return { uid: decoded.uid, email, emailVerified, token: idToken };
  }

  // Verify against trusted Firestore users/{uid} document (never trust client-supplied claims alone)
  const userDoc = await roleLookup(decoded.uid, idToken);
  if (!userDoc || userDoc.role !== 'super_admin' || userDoc.isActive !== true) {
    throw new Error('FORBIDDEN: Opération strictement réservée au Super Administrateur actif.');
  }

  return { uid: decoded.uid, email, emailVerified, token: idToken };
}

const VALID_ROLES = ['super_admin', 'manager', 'vendeur_principal', 'vendeur_depot'] as const;
type ServerRole = (typeof VALID_ROLES)[number];

function isServerRole(val: unknown): val is ServerRole {
  return typeof val === 'string' && (VALID_ROLES as readonly string[]).includes(val);
}

function resolveServerLocation(role: ServerRole, requested?: string): string {
  if (role === 'super_admin' || role === 'manager') return 'all';
  if (role === 'vendeur_depot') return 'depot_principal';
  return requested === 'boutique_1' || requested === 'boutique_2' ? requested : 'boutique_1';
}

export function createApiRouter(deps?: {
  verifier?: TokenVerifier;
  roleLookup?: RoleLookupFn;
}) {
  const router = express.Router();
  const verifier = deps?.verifier ?? adminAuth;
  const roleLookup = deps?.roleLookup ?? defaultRoleLookup;

  router.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'GESTOCK PRO API',
      projectId: firebaseConfig.projectId,
      timezone: 'Africa/Abidjan',
      adminSdkReady: hasAdminCredentials,
    });
  });

  // Super Admin only: provision Firebase Auth user with auto-generated password + Custom Claims
  router.post('/api/admin/create-user', async (req, res) => {
    try {
      await verifySuperAdminRequest(req, verifier, roleLookup);
      const { email, displayName, role, locationId, isActive } = req.body as {
        email?: string;
        displayName?: string;
        role?: string;
        locationId?: string;
        isActive?: boolean;
      };

      if (!email || typeof email !== 'string' || !email.includes('@')) {
        res.status(400).json({ error: 'Adresse e-mail invalide.' });
        return;
      }

      if (role !== undefined && !isServerRole(role)) {
        res.status(400).json({ error: 'Rôle utilisateur invalide.' });
        return;
      }

      const resolvedRole: ServerRole = isServerRole(role) ? role : 'vendeur_principal';
      const resolvedLocation = resolveServerLocation(resolvedRole, locationId);
      const normalizedEmail = email.trim().toLowerCase();
      const generatedPassword = generateStrongPassword(14);
      const activeFlag = isActive !== false;

      if (hasAdminCredentials) {
        try {
          const userRecord = await adminAuth.createUser({
            email: normalizedEmail,
            password: generatedPassword,
            displayName: displayName?.trim() || undefined,
            emailVerified: true,
            disabled: !activeFlag,
          });
          await adminAuth.setCustomUserClaims(userRecord.uid, {
            role: resolvedRole,
            locationId: resolvedLocation,
            isActive: activeFlag,
          });
          res.json({
            mode: 'auth_created',
            uid: userRecord.uid,
            email: normalizedEmail,
            generatedPassword,
            customClaimsSet: true,
          });
          return;
        } catch (adminErr) {
          console.warn('Admin SDK createUser failed, trying Identity Toolkit:', adminErr);
        }
      }

      const signUpResp = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${firebaseConfig.apiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: normalizedEmail,
            password: generatedPassword,
            returnSecureToken: false,
          }),
        }
      );

      const signUpData = (await signUpResp.json()) as {
        localId?: string;
        email?: string;
        error?: { message?: string };
      };

      if (signUpResp.ok && signUpData.localId) {
        res.json({
          mode: 'auth_created',
          uid: signUpData.localId,
          email: normalizedEmail,
          generatedPassword,
          customClaimsSet: false,
        });
        return;
      }

      const errCode = signUpData.error?.message || 'UNKNOWN_ERROR';

      if (errCode === 'EMAIL_EXISTS') {
        res.status(409).json({
          error: 'Un compte Firebase Auth existe déjà avec cette adresse e-mail.',
          code: 'EMAIL_EXISTS',
        });
        return;
      }

      if (
        errCode === 'OPERATION_NOT_ALLOWED' ||
        errCode === 'ADMIN_ONLY_OPERATION' ||
        errCode === 'PASSWORD_LOGIN_DISABLED'
      ) {
        res.json({
          mode: 'invite_fallback',
          uid: null,
          email: normalizedEmail,
          generatedPassword: null,
          warning:
            "Le fournisseur E-mail/Mot de passe n'est pas activé dans la console Firebase. Une invitation sécurisée sera créée pour permettre la connexion via Google, ou activez « E-mail/Mot de passe » dans Firebase Console > Authentication.",
        });
        return;
      }

      res.status(400).json({ error: `Erreur Firebase Auth: ${errCode}`, code: errCode });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erreur serveur';
      const status = msg.startsWith('UNAUTHORIZED') ? 401 : msg.startsWith('FORBIDDEN') ? 403 : 500;
      res.status(status).json({ error: msg });
    }
  });

  // Super Admin only: sync Firebase Custom Claims & disabled status on role/location/status update
  router.post('/api/admin/update-user-claims', async (req, res) => {
    try {
      const caller = await verifySuperAdminRequest(req, verifier, roleLookup);
      const { targetUid, role, locationId, isActive } = req.body as {
        targetUid?: string;
        role?: string;
        locationId?: string;
        isActive?: boolean;
      };
      if (!targetUid) {
        res.status(400).json({ error: 'Identifiant utilisateur requis.' });
        return;
      }
      if (caller.uid === targetUid && isActive === false) {
        res.status(400).json({ error: 'Vous ne pouvez pas suspendre votre propre compte.' });
        return;
      }
      if (role !== undefined && !isServerRole(role)) {
        res.status(400).json({ error: 'Rôle utilisateur invalide.' });
        return;
      }

      const resolvedRole: ServerRole = isServerRole(role) ? role : 'vendeur_principal';
      const resolvedLocation = resolveServerLocation(resolvedRole, locationId);

      if (hasAdminCredentials) {
        if (typeof isActive === 'boolean') {
          await adminAuth.updateUser(targetUid, { disabled: !isActive });
        }
        await adminAuth.setCustomUserClaims(targetUid, {
          role: resolvedRole,
          locationId: resolvedLocation,
          isActive: isActive !== false,
        });
        res.json({ ok: true, synced: true });
        return;
      }

      res.json({
        ok: true,
        synced: false,
        note: 'Règles Firestore mises à jour; Custom Claims Auth synchronisés dès activation de Firebase Admin SDK / Cloud Functions.',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erreur serveur';
      const status = msg.startsWith('UNAUTHORIZED') ? 401 : msg.startsWith('FORBIDDEN') ? 403 : 500;
      res.status(status).json({ error: msg });
    }
  });

  // Super Admin only: reset or set employee password
  router.post('/api/admin/reset-password', async (req, res) => {
    try {
      await verifySuperAdminRequest(req, verifier, roleLookup);
      const { targetUid, email, newPassword } = req.body as {
        targetUid?: string;
        email?: string;
        newPassword?: string;
      };

      if (!email || typeof email !== 'string') {
        res.status(400).json({ error: 'Adresse e-mail requise.' });
        return;
      }

      let passwordToApply: string;
      if (typeof newPassword === 'string' && newPassword.trim().length > 0) {
        if (newPassword.trim().length < 8) {
          res.status(400).json({
            error: 'Le mot de passe personnalisé doit contenir au moins 8 caractères.',
          });
          return;
        }
        passwordToApply = newPassword.trim();
      } else {
        passwordToApply = generateStrongPassword(14);
      }

      if (hasAdminCredentials && targetUid) {
        await adminAuth.updateUser(targetUid, { password: passwordToApply });
        res.json({
          mode: 'password_updated',
          generatedPassword: passwordToApply,
          email: email.trim().toLowerCase(),
        });
        return;
      }

      // Fallback via Identity Toolkit standard password reset email when Admin credentials are not mounted
      const oobResp = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=${firebaseConfig.apiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            requestType: 'PASSWORD_RESET',
            email: email.trim().toLowerCase(),
          }),
        }
      );

      const oobData = (await oobResp.json()) as { email?: string; error?: { message?: string } };
      if (!oobResp.ok) {
        res.status(400).json({
          error:
            oobData.error?.message === 'OPERATION_NOT_ALLOWED' ||
            oobData.error?.message === 'PASSWORD_LOGIN_DISABLED'
              ? 'Activez le fournisseur E-mail/Mot de passe dans Firebase Console > Authentication pour modifier ou réinitialiser les mots de passe.'
              : `Impossible d'envoyer la réinitialisation (${oobData.error?.message || 'ERREUR'}).`,
        });
        return;
      }

      res.json({
        mode: 'reset_email_sent',
        generatedPassword: null,
        email: email.trim().toLowerCase(),
        message:
          'Un lien sécurisé de réinitialisation de mot de passe a été envoyé à l’adresse de l’employé (mode sans clé Admin SDK).',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erreur serveur';
      const status = msg.startsWith('UNAUTHORIZED') ? 401 : msg.startsWith('FORBIDDEN') ? 403 : 500;
      res.status(status).json({ error: msg });
    }
  });

  return router;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use(createApiRouter());

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const enableHmr = process.env.ENABLE_HMR === 'true' && process.env.DISABLE_HMR !== 'true';
    if (!enableHmr) {
      process.env.DISABLE_HMR = 'true';
    }
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      plugins: enableHmr
        ? []
        : [
            {
              name: 'gestock-disable-hmr-websocket',
              enforce: 'post',
              transform(code, id) {
                if (
                  id.includes('vite/dist/client/client.mjs') ||
                  id.includes('@vite/client')
                ) {
                  return code
                    .replace(
                      'transport.connect(createHMRHandler(handleMessage));',
                      '/* HMR disabled: WebSocket connection skipped */'
                    )
                    .replace(
                      'setupForwardConsoleHandler(transport, forwardConsole);',
                      '/* HMR disabled: console forwarding skipped */'
                    );
                }
                return null;
              },
            },
          ],
      server: {
        middlewareMode: true,
        hmr: enableHmr ? undefined : false,
        ws: enableHmr ? undefined : false,
        watch: enableHmr ? undefined : null,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const PORT = Number(process.env.PORT || 3000);
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`GESTOCK PRO server listening on http://0.0.0.0:${PORT}`);
  });
}

// Only auto-start HTTP server when run directly as entrypoint (allows importing createApiRouter in tests)
const isDirectRun =
  process.argv[1] &&
  (process.argv[1].endsWith('server.ts') || process.argv[1].endsWith('server.js'));

if (isDirectRun) {
  startServer().catch((err) => {
    console.error('Failed to start GESTOCK PRO server:', err);
    process.exit(1);
  });
}
