import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  User as FirebaseUser,
} from 'firebase/auth';
import { doc, onSnapshot } from 'firebase/firestore';
import { auth, db, googleProvider } from '../lib/firebase';
import { resolveUserProfileOnLogin } from '../services/firestoreService';
import { UserProfile } from '../types';

interface AuthContextValue {
  firebaseUser: FirebaseUser | null;
  profile: UserProfile | null;
  loading: boolean;
  authError: string | null;
  clearAuthError: () => void;
  loginWithGoogle: () => Promise<void>;
  loginWithEmailPassword: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [authError, setAuthError] = useState<string | null>(null);

  const loadProfile = useCallback(async (fbUser: FirebaseUser | null) => {
    if (!fbUser) {
      setFirebaseUser(null);
      setProfile(null);
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const resolved = await resolveUserProfileOnLogin(fbUser);
      setFirebaseUser(fbUser);
      setProfile(resolved);
      setAuthError(null);
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : 'Impossible de vérifier votre compte employé.';
      await signOut(auth).catch(() => {});
      setFirebaseUser(null);
      setProfile(null);
      setAuthError(message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      void loadProfile(user);
    });
    return () => unsubscribe();
  }, [loadProfile]);

  // Real-time enforcement: immediately react if Super Admin suspends account or edits role/affectation
  useEffect(() => {
    if (!firebaseUser) return;
    const unsub = onSnapshot(
      doc(db, 'users', firebaseUser.uid),
      (snap) => {
        if (!snap.exists()) return;
        const liveProfile = snap.data() as UserProfile;
        if (!liveProfile.isActive) {
          void signOut(auth).catch(() => {});
          setFirebaseUser(null);
          setProfile(null);
          setAuthError('ACCOUNT_SUSPENDED: Votre compte a été désactivé par le Super Administrateur.');
          return;
        }
        setProfile((prev) => {
          if (
            prev &&
            prev.uid === liveProfile.uid &&
            prev.role === liveProfile.role &&
            prev.locationId === liveProfile.locationId &&
            prev.isActive === liveProfile.isActive &&
            prev.firstName === liveProfile.firstName &&
            prev.lastName === liveProfile.lastName &&
            prev.phone === liveProfile.phone &&
            prev.matricule === liveProfile.matricule
          ) {
            return prev;
          }
          return liveProfile;
        });
      },
      () => {
        // Initial loadProfile handles permission/bootstrapping errors
      }
    );
    return () => unsub();
  }, [firebaseUser]);

  const loginWithGoogle = async () => {
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Échec de connexion Google.';
      if (!msg.includes('popup-closed-by-user')) {
        setAuthError(msg);
      }
      throw err;
    }
  };

  const loginWithEmailPassword = async (email: string, password: string) => {
    setAuthError(null);
    try {
      await signInWithEmailAndPassword(auth, email.trim().toLowerCase(), password);
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      const rawMsg = err instanceof Error ? err.message : '';
      if (
        code === 'auth/invalid-credential' ||
        code === 'auth/wrong-password' ||
        code === 'auth/user-not-found'
      ) {
        setAuthError('Identifiant ou mot de passe incorrect.');
      } else if (
        code === 'auth/operation-not-allowed' ||
        rawMsg.includes('PASSWORD_LOGIN_DISABLED')
      ) {
        setAuthError(
          'La connexion par e-mail/mot de passe est actuellement désactivée sur Firebase. Connectez-vous avec « Continuer avec Google » (yannd385@gmail.com) ou activez E-mail/Mot de passe dans Firebase Console > Authentication.'
        );
      } else if (code === 'auth/too-many-requests') {
        setAuthError('Trop de tentatives infructueuses. Patientez quelques minutes.');
      } else {
        setAuthError(rawMsg || 'Erreur de connexion.');
      }
      throw err;
    }
  };

  const logout = async () => {
    await signOut(auth);
    setProfile(null);
    setFirebaseUser(null);
  };

  const clearAuthError = () => setAuthError(null);

  return (
    <AuthContext.Provider
      value={{
        firebaseUser,
        profile,
        loading,
        authError,
        clearAuthError,
        loginWithGoogle,
        loginWithEmailPassword,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
