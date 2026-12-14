import React, { useState } from 'react';
import { Building2, Edit2, Globe, ShieldCheck, User, X } from 'lucide-react';
import { ConfirmModal } from '../components/ConfirmModal';
import { PageHeader } from '../components/PageHeader';
import { updateLocationDetails } from '../services/firestoreService';
import {
  LOCATION_LABELS,
  LocationId,
  LocationInfo,
  ROLE_LABELS,
  UserProfile,
} from '../types';
import { formatDateTimeFR } from '../utils/format';

interface ParametresPageProps {
  profile: UserProfile;
  locations: LocationInfo[];
}

export const ParametresPage: React.FC<ParametresPageProps> = ({ profile, locations }) => {
  const isSuperAdmin = profile.role === 'super_admin';
  const [editingLoc, setEditingLoc] = useState<LocationInfo | null>(null);
  const [locForm, setLocForm] = useState({
    name: '',
    address: '',
    phone: '',
    isActive: true,
  });
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  const openEdit = (loc: LocationInfo) => {
    setEditingLoc(loc);
    setLocForm({
      name: loc.name,
      address: loc.address,
      phone: loc.phone,
      isActive: loc.isActive,
    });
  };

  const handleConfirmSave = async () => {
    if (!editingLoc) return;
    setSaving(true);
    setFeedback(null);
    try {
      await updateLocationDetails(profile, editingLoc.id as LocationId, locForm);
      setConfirmOpen(false);
      setEditingLoc(null);
      setFeedback({ type: 'success', text: 'Paramètres de l’emplacement mis à jour.' });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erreur lors de la mise à jour.',
      });
      setConfirmOpen(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Paramètres"
        description="Profil de session, configuration régionale et administration des emplacements commerciaux."
      />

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

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Profile Card */}
        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center gap-3 border-b border-slate-100 pb-4">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-blue-50 text-blue-700">
              <User className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900">Mon profil professionnel</h3>
              <p className="text-xs text-slate-500">
                Les droits d’accès et mots de passe sont gérés par le Super Administrateur.
              </p>
            </div>
          </div>

          <dl className="mt-4 grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-xs text-slate-500">Nom complet</dt>
              <dd className="font-semibold text-slate-900">
                {profile.firstName} {profile.lastName}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Matricule</dt>
              <dd className="font-mono font-bold text-blue-800">{profile.matricule}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Rôle attribué</dt>
              <dd className="font-semibold text-slate-900">{ROLE_LABELS[profile.role]}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Affectation</dt>
              <dd className="font-semibold text-slate-900">
                {LOCATION_LABELS[profile.locationId]}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Adresse e-mail</dt>
              <dd className="text-slate-700 break-all">{profile.email}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Téléphone</dt>
              <dd className="text-slate-700">{profile.phone || 'Non renseigné'}</dd>
            </div>
          </dl>
        </section>

        {/* Regional & Security Rules Card */}
        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center gap-3 border-b border-slate-100 pb-4">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-slate-100 text-slate-700">
              <Globe className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900">Configuration système</h3>
              <p className="text-xs text-slate-500">Normes commerciales et règles de conformité</p>
            </div>
          </div>

          <dl className="mt-4 space-y-3 text-sm">
            <div className="flex items-center justify-between">
              <dt className="text-slate-500">Devise officielle</dt>
              <dd className="font-mono font-bold text-slate-900">FCFA (XOF)</dd>
            </div>
            <div className="flex items-center justify-between">
              <dt className="text-slate-500">Fuseau horaire</dt>
              <dd className="font-mono font-semibold text-slate-900">Africa/Abidjan (GMT)</dd>
            </div>
            <div className="flex items-center justify-between">
              <dt className="text-slate-500">Format de date</dt>
              <dd className="font-mono font-semibold text-slate-900">JJ/MM/AAAA</dd>
            </div>
            <div className="flex items-center justify-between">
              <dt className="text-slate-500">Verrouillage rapport de vente</dt>
              <dd className="inline-flex items-center gap-1.5 font-semibold text-blue-800">
                <ShieldCheck className="h-4 w-4" />
                Automatique après 30 minutes
              </dd>
            </div>
          </dl>
        </section>
      </div>

      {/* Locations Management */}
      <section className="rounded-xl border border-slate-200 bg-white">
        <div className="flex items-center gap-2.5 border-b border-slate-200 px-5 py-4">
          <Building2 className="h-4 w-4 text-blue-700" />
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              Sites commerciaux (Dépôt principal &amp; Boutiques)
            </h3>
            <p className="text-xs text-slate-500">
              {isSuperAdmin
                ? 'En tant que Super administrateur, vous pouvez mettre à jour les coordonnées des sites.'
                : 'Coordonnées officielles des emplacements de l’entreprise.'}
            </p>
          </div>
        </div>

        <div className="divide-y divide-slate-100">
          {locations.length === 0 ? (
            <p className="px-5 py-8 text-center text-sm text-slate-500">
              Les emplacements s’initialisent dès la connexion du Super administrateur.
            </p>
          ) : (
            locations.map((loc) => (
              <div
                key={loc.id}
                className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div>
                  <div className="flex items-center gap-2.5">
                    <p className="text-sm font-bold text-slate-900">{loc.name}</p>
                    <span
                      className={`text-xs font-semibold ${
                        loc.isActive ? 'text-blue-700' : 'text-red-600'
                      }`}
                    >
                      · {loc.isActive ? 'Actif' : 'Inactif'}
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-slate-600">
                    {loc.address || 'Adresse non définie'} · {loc.phone || 'Téléphone non défini'}
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-400">
                    Dernière mise à jour : {formatDateTimeFR(loc.updatedAt)}
                  </p>
                </div>

                {isSuperAdmin && (
                  <button
                    type="button"
                    onClick={() => openEdit(loc)}
                    className="inline-flex items-center gap-1.5 self-start rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 sm:self-center"
                  >
                    <Edit2 className="h-3.5 w-3.5" />
                    Modifier
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      </section>

      {editingLoc && !confirmOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-base font-bold text-slate-900">
                Modifier : {LOCATION_LABELS[editingLoc.id]}
              </h3>
              <button
                type="button"
                onClick={() => setEditingLoc(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setConfirmOpen(true);
              }}
              className="mt-4 space-y-3.5"
            >
              <div>
                <label className="block text-xs font-semibold text-slate-700">Nom affiché *</label>
                <input
                  type="text"
                  required
                  value={locForm.name}
                  onChange={(e) => setLocForm((f) => ({ ...f, name: e.target.value }))}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">Adresse</label>
                <input
                  type="text"
                  value={locForm.address}
                  onChange={(e) => setLocForm((f) => ({ ...f, address: e.target.value }))}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">Téléphone</label>
                <input
                  type="text"
                  value={locForm.phone}
                  onChange={(e) => setLocForm((f) => ({ ...f, phone: e.target.value }))}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <label className="flex items-center gap-2 text-sm text-slate-700">
                <input
                  type="checkbox"
                  checked={locForm.isActive}
                  onChange={(e) => setLocForm((f) => ({ ...f, isActive: e.target.checked }))}
                  className="h-4 w-4 rounded border-slate-300 text-blue-700"
                />
                Emplacement actif
              </label>

              <div className="flex justify-end gap-3 border-t border-slate-200 pt-4">
                <button
                  type="button"
                  onClick={() => setEditingLoc(null)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800"
                >
                  Continuer
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmModal
        open={confirmOpen}
        title="Confirmer la modification du site"
        description={
          editingLoc
            ? `Mettre à jour les informations de « ${locForm.name} » ?`
            : ''
        }
        confirmLabel="Enregistrer"
        loading={saving}
        onConfirm={() => void handleConfirmSave()}
        onCancel={() => setConfirmOpen(false)}
      />
    </div>
  );
};
