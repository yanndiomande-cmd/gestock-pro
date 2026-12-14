import React, { useMemo, useState } from 'react';
import { DataColumn, DataTable } from '../components/DataTable';
import { PageHeader } from '../components/PageHeader';
import {
  AuditLog,
  LOCATION_LABELS,
  ROLE_LABELS,
  StockMovement,
  StockMovementType,
  UserLocationScope,
  UserProfile,
} from '../types';
import { formatDateTimeFR } from '../utils/format';

interface HistoriquePageProps {
  profile: UserProfile;
  auditLogs: AuditLog[];
  movements: StockMovement[];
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

const MOVEMENT_TYPE_LABELS: Record<StockMovementType, string> = {
  approvisionnement: 'Approvisionnement',
  transfert_sortie: 'Sortie transfert',
  transfert_entree: 'Entrée transfert',
  transfert_rejet_retour: 'Retour rejet transfert',
  vente: 'Vente',
  vente_modification: 'Modif. vente (< 30 min)',
  vente_annulation: 'Annulation vente',
  ajustement: 'Ajustement',
};

export const HistoriquePage: React.FC<HistoriquePageProps> = ({
  profile,
  auditLogs,
  movements,
  loading,
}) => {
  const isGlobal = profile.role === 'super_admin' || profile.role === 'manager';
  const [tab, setTab] = useState<'audit' | 'movements'>('audit');
  const [search, setSearch] = useState('');
  const [siteFilter, setSiteFilter] = useState<UserLocationScope>(
    isGlobal ? 'all' : profile.locationId
  );
  const [entityFilter, setEntityFilter] = useState<'all' | AuditLog['entityType']>('all');
  const [movementFilter, setMovementFilter] = useState<'all' | StockMovementType>('all');

  const filteredAudit = useMemo(() => {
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

  const filteredMovements = useMemo(() => {
    const q = search.trim().toLowerCase();
    return movements.filter((m) => {
      if (movementFilter !== 'all' && m.type !== movementFilter) return false;
      if (isGlobal && siteFilter !== 'all' && m.locationId !== siteFilter) return false;
      if (
        q &&
        !m.productReference.toLowerCase().includes(q) &&
        !m.productName.toLowerCase().includes(q) &&
        !m.performedByName.toLowerCase().includes(q) &&
        !m.note.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [movements, movementFilter, isGlobal, siteFilter, search]);

  const auditColumns: DataColumn<AuditLog>[] = [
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
      header: 'Module & Site',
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

  const movementColumns: DataColumn<StockMovement>[] = [
    {
      key: 'date',
      header: 'Horodatage',
      render: (m) => <span className="font-mono text-xs">{formatDateTimeFR(m.createdAt)}</span>,
    },
    {
      key: 'product',
      header: 'Article',
      render: (m) => (
        <div>
          <p className="font-mono text-xs font-bold text-blue-800">{m.productReference}</p>
          <p className="text-xs font-medium text-slate-900">{m.productName}</p>
        </div>
      ),
    },
    {
      key: 'site',
      header: 'Site & Type',
      render: (m) => (
        <div>
          <p className="text-xs font-semibold text-slate-800">{MOVEMENT_TYPE_LABELS[m.type]}</p>
          <p className="text-xs text-slate-500">{LOCATION_LABELS[m.locationId]}</p>
        </div>
      ),
    },
    {
      key: 'delta',
      header: 'Variation',
      align: 'right',
      render: (m) => (
        <span
          className={`font-mono text-xs font-bold ${
            m.quantityDelta >= 0 ? 'text-blue-700' : 'text-red-600'
          }`}
        >
          {m.quantityDelta > 0 ? `+${m.quantityDelta}` : m.quantityDelta}
        </span>
      ),
    },
    {
      key: 'balance',
      header: 'Solde après',
      align: 'right',
      render: (m) => (
        <span className="font-mono text-xs text-slate-700">
          {m.balanceBefore} → <strong className="text-slate-900">{m.balanceAfter}</strong>
        </span>
      ),
    },
    {
      key: 'actor',
      header: 'Opérateur & Motif',
      render: (m) => (
        <div className="text-xs">
          <p className="font-medium text-slate-800">{m.performedByName}</p>
          <p className="text-slate-500">{m.note}</p>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Historique"
        description="Traçabilité complète des opérations sensibles (journal d’audit) et des mouvements de stock."
        actions={
          <div className="inline-flex rounded-lg border border-slate-200 bg-white p-1">
            <button
              type="button"
              onClick={() => setTab('audit')}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                tab === 'audit'
                  ? 'bg-blue-700 text-white'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Journal d’audit ({auditLogs.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('movements')}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                tab === 'movements'
                  ? 'bg-blue-700 text-white'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Mouvements de stock ({movements.length})
            </button>
          </div>
        }
      />

      {tab === 'audit' ? (
        <DataTable
          data={filteredAudit}
          columns={auditColumns}
          keyExtractor={(l) => l.id}
          loading={loading}
          searchValue={search}
          onSearchChange={setSearch}
          searchPlaceholder="Rechercher par acteur, action ou détail..."
          emptyTitle="Aucune trace d’audit"
          emptyDescription="Les opérations sensibles apparaîtront ici automatiquement."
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
                <option value="category">Catégories</option>
                <option value="stock">Stock</option>
                <option value="transfer">Transferts</option>
                <option value="sale">Ventes</option>
                <option value="finance">Finances</option>
                <option value="inventory">Inventaires</option>
                <option value="location">Système</option>
              </select>
              {isGlobal && (
                <select
                  aria-label="Filtrer par site"
                  value={siteFilter}
                  onChange={(e) => setSiteFilter(e.target.value as UserLocationScope)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700"
                >
                  <option value="all">Tous les sites</option>
                  <option value="depot_principal">Dépôt principal</option>
                  <option value="boutique_1">Boutique 1</option>
                  <option value="boutique_2">Boutique 2</option>
                </select>
              )}
            </>
          }
        />
      ) : (
        <DataTable
          data={filteredMovements}
          columns={movementColumns}
          keyExtractor={(m) => m.id}
          loading={loading}
          searchValue={search}
          onSearchChange={setSearch}
          searchPlaceholder="Rechercher par article, référence ou opérateur..."
          emptyTitle="Aucun mouvement de stock"
          emptyDescription="Les entrées, sorties, transferts et ventes s’afficheront ici."
          defaultPageSize={25}
          filterToolbar={
            <>
              <select
                aria-label="Filtrer par type de mouvement"
                value={movementFilter}
                onChange={(e) =>
                  setMovementFilter(e.target.value as 'all' | StockMovementType)
                }
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700"
              >
                <option value="all">Tous les types</option>
                {Object.entries(MOVEMENT_TYPE_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
              {isGlobal && (
                <select
                  aria-label="Filtrer par site"
                  value={siteFilter}
                  onChange={(e) => setSiteFilter(e.target.value as UserLocationScope)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700"
                >
                  <option value="all">Tous les sites</option>
                  <option value="depot_principal">Dépôt principal</option>
                  <option value="boutique_1">Boutique 1</option>
                  <option value="boutique_2">Boutique 2</option>
                </select>
              )}
            </>
          }
        />
      )}
    </div>
  );
};
