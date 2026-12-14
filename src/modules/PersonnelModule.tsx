import React, { useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Edit2,
  Eye,
  EyeOff,
  KeyRound,
  ShieldAlert,
  ShieldCheck,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { ConfirmModal } from '../components/ConfirmModal';
import { DataColumn, DataTable } from '../components/DataTable';
import {
  createStaffAccount,
  resetStaffPassword,
  toggleUserActiveStatus,
  updateUserRoleAndLocation,
} from '../services/firestoreService';
import {
  LOCATION_LABELS,
  ROLE_LABELS,
  StaffInvite,
  UserLocationScope,
  UserProfile,
  UserRole,
} from '../types';
import { formatDateFR } from '../utils/format';

interface PersonnelModuleProps {
  profile: UserProfile;
  users: UserProfile[];
  invites: StaffInvite[];
  loading: boolean;
}

export const PersonnelModule: React.FC<PersonnelModuleProps> = ({
  profile,
  users,
  invites,
  loading,
}) => {
  const [tab, setTab] = useState<'users' | 'invites'>('users');
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<'all' | UserRole>('all');
  const [siteFilter, setSiteFilter] = useState<'all' | UserLocationScope>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'suspended'>('all');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  // Create Staff Modal (all 7 required fields)
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [form, setForm] = useState({
    lastName: '',
    firstName: '',
    email: '',
    phone: '',
    role: 'vendeur_principal' as UserRole,
    locationId: 'boutique_1' as UserLocationScope,
    isActive: true,
  });
  const [confirmCreateOpen, setConfirmCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);

  // One-time Generated Credentials Modal
  const [issuedCredentials, setIssuedCredentials] = useState<{
    title: string;
    matricule?: string;
    email: string;
    password: string | null;
    warning?: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);

  // Edit User Modal
  const [editingUser, setEditingUser] = useState<UserProfile | null>(null);
  const [editFirstName, setEditFirstName] = useState('');
  const [editLastName, setEditLastName] = useState('');
  const [editRole, setEditRole] = useState<UserRole>('vendeur_principal');
  const [editLocation, setEditLocation] = useState<UserLocationScope>('boutique_1');
  const [editPhone, setEditPhone] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  // Toggle Active Confirm
  const [toggleTarget, setToggleTarget] = useState<UserProfile | null>(null);

  // Reset / Change Password Modal (Super Admin ONLY)
  const [resetTarget, setResetTarget] = useState<UserProfile | null>(null);
  const [passwordMode, setPasswordMode] = useState<'auto' | 'custom'>('auto');
  const [customPassword, setCustomPassword] = useState('');
  const [showCustomPassword, setShowCustomPassword] = useState(false);

  const [processingAction, setProcessingAction] = useState(false);

  const summary = useMemo(() => {
    const total = users.length;
    const active = users.filter((u) => u.isActive).length;
    const suspended = total - active;
    const pendingInvites = invites.filter((i) => !i.isClaimed).length;
    return { total, active, suspended, pendingInvites };
  }, [users, invites]);

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return users.filter((u) => {
      if (roleFilter !== 'all' && u.role !== roleFilter) return false;
      if (siteFilter !== 'all' && u.locationId !== siteFilter) return false;
      if (statusFilter === 'active' && !u.isActive) return false;
      if (statusFilter === 'suspended' && u.isActive) return false;
      if (
        q &&
        !u.matricule.toLowerCase().includes(q) &&
        !`${u.firstName} ${u.lastName}`.toLowerCase().includes(q) &&
        !u.email.toLowerCase().includes(q) &&
        !u.phone.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [users, roleFilter, siteFilter, statusFilter, search]);

  const handleConfirmCreate = async () => {
    setCreating(true);
    setFeedback(null);
    try {
      const result = await createStaffAccount(profile, form);
      setConfirmCreateOpen(false);
      setShowCreateModal(false);
      setIssuedCredentials({
        title: 'Compte employé créé avec succès',
        matricule: result.matricule,
        email: form.email.trim().toLowerCase(),
        password: result.generatedPassword,
        warning: result.warning,
      });
      setForm({
        lastName: '',
        firstName: '',
        email: '',
        phone: '',
        role: 'vendeur_principal',
        locationId: 'boutique_1',
        isActive: true,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erreur lors de la création du compte.',
      });
      setConfirmCreateOpen(false);
    } finally {
      setCreating(false);
    }
  };

  const handleConfirmToggle = async () => {
    if (!toggleTarget) return;
    setProcessingAction(true);
    setFeedback(null);
    try {
      await toggleUserActiveStatus(profile, toggleTarget, !toggleTarget.isActive);
      setFeedback({
        type: 'success',
        text: `Compte ${toggleTarget.matricule} ${
          !toggleTarget.isActive ? 'réactivé' : 'suspendu'
        }.`,
      });
      setToggleTarget(null);
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Action impossible.',
      });
    } finally {
      setProcessingAction(false);
    }
  };

  const handleConfirmResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTarget) return;
    if (passwordMode === 'custom' && customPassword.trim().length < 8) {
      setFeedback({
        type: 'error',
        text: 'Le nouveau mot de passe doit contenir au moins 8 caractères.',
      });
      return;
    }

    setProcessingAction(true);
    setFeedback(null);
    try {
      const res = await resetStaffPassword(
        profile,
        resetTarget,
        passwordMode === 'custom' ? customPassword : undefined
      );
      if (res.generatedPassword) {
        setIssuedCredentials({
          title: `Mot de passe mis à jour (${resetTarget.matricule})`,
          matricule: resetTarget.matricule,
          email: resetTarget.email,
          password: res.generatedPassword,
        });
      } else {
        setFeedback({
          type: 'success',
          text:
            res.message ||
            `Un lien de réinitialisation sécurisé a été envoyé à ${resetTarget.email}.`,
        });
      }
      setResetTarget(null);
      setCustomPassword('');
      setPasswordMode('auto');
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Échec de réinitialisation.',
      });
      setResetTarget(null);
    } finally {
      setProcessingAction(false);
    }
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingUser) return;
    setSavingEdit(true);
    setFeedback(null);
    try {
      await updateUserRoleAndLocation(
        profile,
        editingUser,
        editRole,
        editLocation,
        editPhone,
        editFirstName,
        editLastName
      );
      setEditingUser(null);
      setFeedback({ type: 'success', text: 'Profil et affectation employé mis à jour.' });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erreur de mise à jour.',
      });
    } finally {
      setSavingEdit(false);
    }
  };

  const handleCopyCredentials = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Ignore clipboard unavailability
    }
  };

  const userColumns: DataColumn<UserProfile>[] = [
    {
      key: 'matricule',
      header: 'Matricule',
      render: (u) => <span className="font-mono text-xs font-bold text-blue-800">{u.matricule}</span>,
    },
    {
      key: 'identity',
      header: 'Employé',
      render: (u) => (
        <div>
          <p className="font-semibold text-slate-900">
            {u.lastName.toUpperCase()} {u.firstName}
          </p>
          <p className="text-xs text-slate-500">
            {u.email} {u.phone ? `· ${u.phone}` : ''}
          </p>
        </div>
      ),
    },
    {
      key: 'role',
      header: 'Rôle & Affectation',
      render: (u) => (
        <div>
          <p className="text-xs font-semibold text-slate-800">{ROLE_LABELS[u.role]}</p>
          <p className="text-xs text-slate-500">{LOCATION_LABELS[u.locationId]}</p>
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Statut',
      render: (u) => (
        <div>
          <span className={`text-xs font-semibold ${u.isActive ? 'text-blue-700' : 'text-red-600'}`}>
            {u.isActive ? 'Actif' : 'Suspendu'}
          </span>
          <p className="font-mono text-[11px] text-slate-400">
            Créé le {formatDateFR(u.createdAt)}
          </p>
        </div>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (u) => (
        <div className="flex items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={() => {
              setEditingUser(u);
              setEditFirstName(u.firstName);
              setEditLastName(u.lastName);
              setEditRole(u.role);
              setEditLocation(u.locationId);
              setEditPhone(u.phone);
            }}
            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
          >
            <Edit2 className="h-3.5 w-3.5" />
            Modifier
          </button>
          <button
            type="button"
            onClick={() => {
              setResetTarget(u);
              setPasswordMode('auto');
              setCustomPassword('');
              setShowCustomPassword(false);
            }}
            className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-800 hover:bg-blue-100 whitespace-nowrap"
          >
            <KeyRound className="h-3.5 w-3.5" />
            MDP
          </button>
          {u.uid !== profile.uid && (
            <button
              type="button"
              onClick={() => setToggleTarget(u)}
              className={`rounded-md border px-2.5 py-1 text-xs font-semibold whitespace-nowrap ${
                u.isActive
                  ? 'border-red-200 bg-red-50 text-red-700 hover:bg-red-100'
                  : 'border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100'
              }`}
            >
              {u.isActive ? 'Suspendre' : 'Réactiver'}
            </button>
          )}
        </div>
      ),
    },
  ];

  const inviteColumns: DataColumn<StaffInvite>[] = [
    {
      key: 'matricule',
      header: 'Matricule',
      render: (i) => <span className="font-mono text-xs font-bold text-blue-800">{i.matricule}</span>,
    },
    {
      key: 'identity',
      header: 'Employé invité',
      render: (i) => (
        <div>
          <p className="font-semibold text-slate-900">
            {i.lastName.toUpperCase()} {i.firstName}
          </p>
          <p className="text-xs text-slate-500">
            {i.email} {i.phone ? `· ${i.phone}` : ''}
          </p>
        </div>
      ),
    },
    {
      key: 'role',
      header: 'Rôle & Affectation',
      render: (i) => (
        <span className="text-xs">
          {ROLE_LABELS[i.role]} · {LOCATION_LABELS[i.locationId]}
        </span>
      ),
    },
    {
      key: 'claimed',
      header: 'État',
      render: (i) => (
        <span className={`text-xs font-semibold ${i.isClaimed ? 'text-blue-700' : 'text-amber-700'}`}>
          {i.isClaimed ? 'Activé' : 'En attente de connexion'}
        </span>
      ),
    },
  ];

  if (profile.role !== 'super_admin') {
    return (
      <div className="rounded-xl border border-red-200 bg-red-50 p-6 text-sm text-red-700">
        Accès refusé : la gestion du personnel et des comptes est strictement réservée au Super Administrateur.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-xl font-bold text-slate-900">Personnel &amp; Comptes</h2>
          <p className="mt-0.5 text-sm text-slate-600">
            Création sécurisée des comptes (matricule VND-00001, mot de passe provisoire, Custom Claims) réservée au Super Administrateur.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowCreateModal(true)}
          className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-800 whitespace-nowrap shrink-0"
        >
          <UserPlus className="h-4 w-4" />
          Créer un employé
        </button>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold text-slate-500">Total comptes</p>
            <Users className="h-4 w-4 text-blue-700" />
          </div>
          <p className="mt-1.5 font-mono text-xl font-bold text-slate-900 tabular-nums">
            {summary.total}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold text-slate-500">Comptes actifs</p>
            <ShieldCheck className="h-4 w-4 text-blue-700" />
          </div>
          <p className="mt-1.5 font-mono text-xl font-bold text-blue-800 tabular-nums">
            {summary.active}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-semibold text-slate-500">Comptes suspendus</p>
          <p className="mt-1.5 font-mono text-xl font-bold text-red-600 tabular-nums">
            {summary.suspended}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-semibold text-slate-500">Invitations en attente</p>
          <p className="mt-1.5 font-mono text-xl font-bold text-slate-900 tabular-nums">
            {summary.pendingInvites}
          </p>
        </div>
      </div>

      {/* Matrice des permissions RBAC */}
      <div className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-lg border border-blue-100 bg-blue-50/50 p-3">
          <p className="text-xs font-bold text-blue-900">Super Administrateur</p>
          <p className="mt-1 text-[11px] leading-relaxed text-slate-600">
            Accès total : comptes, mots de passe, Custom Claims, 3 sites, finances et audit.
          </p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
          <p className="text-xs font-bold text-slate-900">Manager du Dépôt</p>
          <p className="mt-1 text-[11px] leading-relaxed text-slate-600">
            Tous les sites (Dépôt + Boutiques), création transferts, inventaires. Sans gestion comptes.
          </p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
          <p className="text-xs font-bold text-slate-900">Vendeur Principal</p>
          <p className="mt-1 text-[11px] leading-relaxed text-slate-600">
            Accès exclusif à sa boutique assignée, ventes, dépenses et validation des réceptions.
          </p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
          <p className="text-xs font-bold text-slate-900">Vendeur du Dépôt</p>
          <p className="mt-1 text-[11px] leading-relaxed text-slate-600">
            Accès exclusif aux ventes, stocks et dépenses du Dépôt Principal uniquement.
          </p>
        </div>
      </div>

      <div className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white p-1 self-start w-fit">
        <button
          type="button"
          onClick={() => setTab('users')}
          className={`rounded-md px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
            tab === 'users' ? 'bg-blue-700 text-white' : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          Comptes employés ({users.length})
        </button>
        <button
          type="button"
          onClick={() => setTab('invites')}
          className={`rounded-md px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
            tab === 'invites' ? 'bg-blue-700 text-white' : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          Invitations ({invites.length})
        </button>
      </div>

      {feedback && (
        <div
          className={`flex items-center justify-between rounded-lg border px-4 py-3 text-sm ${
            feedback.type === 'success'
              ? 'border-blue-200 bg-blue-50 text-blue-800'
              : 'border-red-200 bg-red-50 text-red-700'
          }`}
        >
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)} aria-label="Fermer">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {tab === 'users' ? (
        <DataTable
          data={filteredUsers}
          columns={userColumns}
          keyExtractor={(u) => u.uid}
          loading={loading}
          searchValue={search}
          onSearchChange={setSearch}
          searchPlaceholder="Rechercher par matricule, nom, téléphone ou e-mail..."
          emptyTitle="Aucun employé trouvé"
          emptyDescription="Créez un compte pour un Manager, un Vendeur Principal ou un Vendeur du Dépôt."
          filterToolbar={
            <>
              <select
                aria-label="Filtrer par rôle"
                value={roleFilter}
                onChange={(e) => setRoleFilter(e.target.value as 'all' | UserRole)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700"
              >
                <option value="all">Tous les profils</option>
                <option value="super_admin">Super Administrateur</option>
                <option value="manager">Responsable / Manager</option>
                <option value="vendeur_principal">Vendeur Principal</option>
                <option value="vendeur_depot">Vendeur du Dépôt</option>
              </select>
              <select
                aria-label="Filtrer par emplacement"
                value={siteFilter}
                onChange={(e) => setSiteFilter(e.target.value as 'all' | UserLocationScope)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700"
              >
                <option value="all">Tous emplacements</option>
                <option value="depot_principal">Dépôt principal</option>
                <option value="boutique_1">Boutique 1</option>
                <option value="boutique_2">Boutique 2</option>
              </select>
              <select
                aria-label="Filtrer par statut"
                value={statusFilter}
                onChange={(e) =>
                  setStatusFilter(e.target.value as 'all' | 'active' | 'suspended')
                }
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700"
              >
                <option value="all">Tous statuts</option>
                <option value="active">Actifs</option>
                <option value="suspended">Suspendus</option>
              </select>
            </>
          }
        />
      ) : (
        <DataTable
          data={invites}
          columns={inviteColumns}
          keyExtractor={(i) => i.id}
          loading={loading}
          emptyTitle="Aucune invitation en attente"
          emptyDescription="Les invitations pré-provisionnées apparaîtront ici."
        />
      )}

      {/* Modal Création Employé */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">Créer un compte employé</h3>
                <p className="text-xs text-slate-500">
                  Matricule automatique (<span className="font-mono">VND-XXXXX</span>) et mot de passe provisoire générés côté serveur.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                setConfirmCreateOpen(true);
              }}
              className="mt-4 space-y-3.5"
            >
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700">Nom *</label>
                  <input
                    type="text"
                    required
                    value={form.lastName}
                    onChange={(e) => setForm({ ...form, lastName: e.target.value })}
                    placeholder="KOUASSI"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">Prénom *</label>
                  <input
                    type="text"
                    required
                    value={form.firstName}
                    onChange={(e) => setForm({ ...form, firstName: e.target.value })}
                    placeholder="Jean"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Adresse e-mail *
                </label>
                <input
                  type="email"
                  required
                  value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                  placeholder="employe@entreprise.ci"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700">Téléphone *</label>
                <input
                  type="tel"
                  required
                  value={form.phone}
                  onChange={(e) => setForm({ ...form, phone: e.target.value })}
                  placeholder="+225 07 00 00 00 00"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700">Rôle *</label>
                <select
                  value={form.role}
                  onChange={(e) => {
                    const nextRole = e.target.value as UserRole;
                    setForm({
                      ...form,
                      role: nextRole,
                      locationId:
                        nextRole === 'vendeur_principal'
                          ? 'boutique_1'
                          : nextRole === 'vendeur_depot'
                            ? 'depot_principal'
                            : 'all',
                    });
                  }}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  <option value="manager">Manager (Tous sites, sans gestion comptes)</option>
                  <option value="vendeur_principal">Vendeur Principal (Boutique dédiée)</option>
                  <option value="vendeur_depot">Vendeur du Dépôt (Dépôt Principal)</option>
                  <option value="super_admin">Super Administrateur (Accès total)</option>
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    Emplacement d’affectation *
                  </label>
                  {form.role === 'vendeur_principal' ? (
                    <select
                      value={form.locationId}
                      onChange={(e) =>
                        setForm({ ...form, locationId: e.target.value as UserLocationScope })
                      }
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                    >
                      <option value="boutique_1">Boutique 1</option>
                      <option value="boutique_2">Boutique 2</option>
                    </select>
                  ) : (
                    <input
                      type="text"
                      readOnly
                      value={LOCATION_LABELS[form.locationId]}
                      className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-600"
                    />
                  )}
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    Statut du compte *
                  </label>
                  <select
                    value={form.isActive ? 'active' : 'suspended'}
                    onChange={(e) =>
                      setForm({ ...form, isActive: e.target.value === 'active' })
                    }
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    <option value="active">Actif</option>
                    <option value="suspended">Suspendu</option>
                  </select>
                </div>
              </div>

              <div className="flex justify-end gap-3 border-t border-slate-200 pt-4">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800"
                >
                  Générer le compte
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Modification Rôle / Affectation */}
      {editingUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-base font-bold text-slate-900">
                Modifier {editingUser.matricule}
              </h3>
              <button
                type="button"
                onClick={() => setEditingUser(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleSaveEdit} className="mt-4 space-y-3.5">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700">Nom *</label>
                  <input
                    type="text"
                    required
                    value={editLastName}
                    onChange={(e) => setEditLastName(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">Prénom *</label>
                  <input
                    type="text"
                    required
                    value={editFirstName}
                    onChange={(e) => setEditFirstName(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">Téléphone</label>
                <input
                  type="tel"
                  value={editPhone}
                  onChange={(e) => setEditPhone(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">Rôle</label>
                <select
                  value={editRole}
                  onChange={(e) => {
                    const r = e.target.value as UserRole;
                    setEditRole(r);
                    if (r === 'vendeur_principal') setEditLocation('boutique_1');
                    else if (r === 'vendeur_depot') setEditLocation('depot_principal');
                    else setEditLocation('all');
                  }}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  <option value="manager">Manager</option>
                  <option value="vendeur_principal">Vendeur Principal</option>
                  <option value="vendeur_depot">Vendeur du Dépôt</option>
                  <option value="super_admin">Super Administrateur</option>
                </select>
              </div>
              {editRole === 'vendeur_principal' && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    Emplacement d’affectation
                  </label>
                  <select
                    value={editLocation}
                    onChange={(e) => setEditLocation(e.target.value as UserLocationScope)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    <option value="boutique_1">Boutique 1</option>
                    <option value="boutique_2">Boutique 2</option>
                  </select>
                </div>
              )}
              <div className="flex justify-end gap-3 border-t border-slate-200 pt-4">
                <button
                  type="button"
                  onClick={() => setEditingUser(null)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800"
                >
                  {savingEdit ? 'Sauvegarde...' : 'Enregistrer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Réinitialisation / Modification de mot de passe (Super Admin exclusif) */}
      {resetTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Mot de passe — {resetTarget.matricule}
                </h3>
                <p className="text-xs text-slate-500">
                  {resetTarget.lastName.toUpperCase()} {resetTarget.firstName} ({resetTarget.email})
                </p>
              </div>
              <button
                type="button"
                disabled={processingAction}
                onClick={() => setResetTarget(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleConfirmResetPassword} className="mt-4 space-y-4">
              <div className="space-y-2">
                <label className="flex items-start gap-2.5 rounded-lg border border-slate-200 p-3 text-xs cursor-pointer">
                  <input
                    type="radio"
                    name="pwdMode"
                    checked={passwordMode === 'auto'}
                    onChange={() => setPasswordMode('auto')}
                    className="mt-0.5 text-blue-700"
                  />
                  <div>
                    <p className="font-semibold text-slate-900">
                      Générer automatiquement un mot de passe provisoire sécurisé
                    </p>
                    <p className="text-slate-500">
                      14 caractères aléatoires (ou envoi d’un lien de réinitialisation sécurisé).
                    </p>
                  </div>
                </label>

                <label className="flex items-start gap-2.5 rounded-lg border border-slate-200 p-3 text-xs cursor-pointer">
                  <input
                    type="radio"
                    name="pwdMode"
                    checked={passwordMode === 'custom'}
                    onChange={() => setPasswordMode('custom')}
                    className="mt-0.5 text-blue-700"
                  />
                  <div>
                    <p className="font-semibold text-slate-900">
                      Définir manuellement un nouveau mot de passe
                    </p>
                    <p className="text-slate-500">
                      Nécessite Firebase Admin SDK ou Cloud Functions activés.
                    </p>
                  </div>
                </label>
              </div>

              {passwordMode === 'custom' && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    Nouveau mot de passe (min. 8 caractères) *
                  </label>
                  <div className="relative mt-1">
                    <input
                      type={showCustomPassword ? 'text' : 'password'}
                      required
                      minLength={8}
                      value={customPassword}
                      onChange={(e) => setCustomPassword(e.target.value)}
                      placeholder="Saisissez le nouveau mot de passe"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 pr-10 font-mono text-sm"
                    />
                    <button
                      type="button"
                      onClick={() => setShowCustomPassword((v) => !v)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                      aria-label={showCustomPassword ? 'Masquer' : 'Afficher'}
                    >
                      {showCustomPassword ? (
                        <EyeOff className="h-4 w-4" />
                      ) : (
                        <Eye className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                </div>
              )}

              <div className="flex justify-end gap-3 border-t border-slate-200 pt-4">
                <button
                  type="button"
                  disabled={processingAction}
                  onClick={() => setResetTarget(null)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={processingAction}
                  className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
                >
                  {processingAction ? 'Application...' : 'Valider le changement'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Identifiants générés UNE SEULE FOIS */}
      {issuedCredentials && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-blue-50 text-blue-700">
                <ShieldAlert className="h-5 w-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900">{issuedCredentials.title}</h3>
                <p className="mt-1 text-xs text-slate-600">
                  Communiquez ces identifiants à l’employé. Le mot de passe n’est jamais stocké en
                  clair dans Firestore et ne sera plus affiché après fermeture.
                </p>
              </div>
            </div>

            <div className="mt-4 space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-4 font-mono text-xs">
              {issuedCredentials.matricule && (
                <p>
                  <span className="text-slate-500">Matricule :</span>{' '}
                  <strong className="text-slate-900">{issuedCredentials.matricule}</strong>
                </p>
              )}
              <p>
                <span className="text-slate-500">E-mail :</span>{' '}
                <strong className="text-slate-900">{issuedCredentials.email}</strong>
              </p>
              {issuedCredentials.password && (
                <p>
                  <span className="text-slate-500">Mot de passe :</span>{' '}
                  <strong className="text-blue-800">{issuedCredentials.password}</strong>
                </p>
              )}
            </div>

            {issuedCredentials.warning && (
              <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
                {issuedCredentials.warning}
              </p>
            )}

            <div className="mt-5 flex justify-end gap-3">
              {issuedCredentials.password && (
                <button
                  type="button"
                  onClick={() =>
                    void handleCopyCredentials(
                      `Matricule: ${issuedCredentials.matricule || '-'}\nEmail: ${issuedCredentials.email}\nMot de passe: ${issuedCredentials.password}`
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  {copied ? <Check className="h-3.5 w-3.5 text-blue-700" /> : <Copy className="h-3.5 w-3.5" />}
                  {copied ? 'Copié' : 'Copier'}
                </button>
              )}
              <button
                type="button"
                onClick={() => setIssuedCredentials(null)}
                className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800"
              >
                J’ai noté ces accès
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmModal
        open={confirmCreateOpen}
        title="Confirmer la création du compte"
        description={`Créer le compte ${ROLE_LABELS[form.role]} pour ${form.lastName.toUpperCase()} ${form.firstName} (${form.email}) sur ${LOCATION_LABELS[form.locationId]} ? Un matricule VND-XXXXX et un mot de passe provisoire seront générés automatiquement.`}
        confirmLabel="Créer le compte"
        loading={creating}
        onConfirm={() => void handleConfirmCreate()}
        onCancel={() => setConfirmCreateOpen(false)}
      />

      <ConfirmModal
        open={Boolean(toggleTarget)}
        variant={toggleTarget?.isActive ? 'danger' : 'primary'}
        title={toggleTarget?.isActive ? 'Suspendre ce compte' : 'Réactiver ce compte'}
        description={
          toggleTarget
            ? `${toggleTarget.isActive ? 'Bloquer immédiatement' : 'Rétablir'} l’accès de ${toggleTarget.lastName.toUpperCase()} ${toggleTarget.firstName} (${toggleTarget.matricule}) ?`
            : ''
        }
        confirmLabel={toggleTarget?.isActive ? 'Suspendre' : 'Réactiver'}
        loading={processingAction}
        onConfirm={() => void handleConfirmToggle()}
        onCancel={() => setToggleTarget(null)}
      />
    </div>
  );
};
