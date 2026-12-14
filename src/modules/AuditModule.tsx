import React, { useMemo, useState } from 'react';
import { DataColumn, DataTable } from '../components/DataTable';
import { AuditLog, LOCATION_LABELS, ROLE_LABELS, UserLocationScope, UserProfile } from '../types';
import { formatDateTimeFR } from '../utils/format';

interface AuditModuleProps {
  profile: UserProfile;
  auditLogs: AuditLog[];
  loading: boolean;
}

const ENTITY_LABELS: Record<AuditLog['entityType'], string> = {
  user: 'Personnel',
  product: 'Catalogue',
  category: 'Catégories',
  stock: 'Stock',
  transfer: 'Transfert',
  sale: 'Vente',
  daily_report: 'Rapport journalier',
  finance: 'Finance',
  location: 'Système',
  inventory: 'Inventaire',
};

export const AuditModule: React.FC<AuditModuleProps> = ({
  profile,
  auditLogs,
  loading,
}) => {
  const isGlobal = profile.role === 'super_admin' || profile.role === 'manager';
  const [search, setSearch] = useState('');
  const [entityFilter, setEntityFilter] = useState<'all' | AuditLog['entityType']>('all');
  const [siteFilter, setSiteFilter] = useState<UserLocationScope>(
    isGlobal ? 'all' : profile.locationId
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return auditLogs.filter((log) => {
      if (entityFilter !== 'all' && log.entityType !== entityFilter) return false;
      if (isGlobal && siteFilter !== 'all' && log.locationId !== siteFilter) return false;
      if (
        q &&
        !log.summary.toLowerCase().includes(q) &&
        !log.actorName.toLowerCase().includes(q) &&
        !log.action.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [auditLogs, entityFilter, isGlobal, siteFilter, search]);

  const columns: DataColumn<AuditLog>[] = [
    {
      key: 'date',
      header: 'Horodatage',
      render: (l) => <span className="font-mono text-xs">{formatDateTimeFR(l.createdAt)}</span>,
    },
    {
      key: 'actor',
      header: 'Acteur',
      render: (l) => (
        <div>
          <p className="text-xs font-semibold text-slate-900">{l.actorName}</p>
          <p className="text-xs text-slate-500">{ROLE_LABELS[l.actorRole]}</p>
        </div>
      ),
    },
    {
      key: 'domain',
      header: 'Module &amp; Site',
      render: (l) => (
        <div>
          <p className="text-xs font-semibold text-blue-800">{ENTITY_LABELS[l.entityType]}</p>
          <p className="text-xs text-slate-500">{LOCATION_LABELS[l.locationId]}</p>
        </div>
      ),
    },
    {
      key: 'summary',
      header: 'Opération historisée',
      render: (l) => (
        <div>
          <p className="text-xs text-slate-800">{l.summary}</p>
          <p className="font-mono text-[11px] text-slate-400">{l.action}</p>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-bold text-slate-900">Journal d’Audit Immuable</h2>
        <p className="mt-0.5 text-sm text-slate-600">
          Historique infalsifiable de toutes les opérations sensibles effectuées sur GESTOCK PRO.
        </p>
      </div>

      <DataTable
        data={filtered}
        columns={columns}
        keyExtractor={(l) => l.id}
        loading={loading}
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="Rechercher par acteur, action ou détail..."
        emptyTitle="Aucune trace d’audit"
        emptyDescription="Les opérations importantes apparaîtront ici automatiquement."
        defaultPageSize={25}
        filterToolbar={
          <>
            <select
              aria-label="Filtrer par module"
              value={entityFilter}
              onChange={(e) => setEntityFilter(e.target.value as 'all' | AuditLog['entityType'])}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700"
            >
              <option value="all">Tous modules</option>
              <option value="user">Personnel</option>
              <option value="product">Catalogue</option>
              <option value="stock">Stock</option>
              <option value="transfer">Transferts</option>
              <option value="sale">Ventes</option>
              <option value="finance">Finances</option>
            </select>
            {isGlobal && (
              <select
                aria-label="Filtrer par site"
                value={siteFilter}
                onChange={(e) => setSiteFilter(e.target.value as UserLocationScope)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700"
              >
                <option value="all">Tous les sites</option>
                <option value="depot_principal">Dépôt Principal</option>
                <option value="boutique_1">Boutique 1</option>
                <option value="boutique_2">Boutique 2</option>
              </select>
            )}
          </>
        }
      />
    </div>
  );
};
