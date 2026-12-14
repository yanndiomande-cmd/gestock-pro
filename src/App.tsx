import React, { useMemo, useState } from 'react';
import { AlertCircle } from 'lucide-react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LoginView } from './components/LoginView';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { useGestockData } from './hooks/useGestockData';
import { MainLayout, NotificationItem } from './layouts/MainLayout';
import { AlertesStockPage } from './pages/AlertesStockPage';
import { ArticlesPage } from './pages/ArticlesPage';
import { DashboardPage } from './pages/DashboardPage';
import { DepensesPage } from './pages/DepensesPage';
import { FinancesPage } from './pages/FinancesPage';
import { HistoriquePage } from './pages/HistoriquePage';
import { InventairesPage } from './pages/InventairesPage';
import { LocationStockPage } from './pages/LocationStockPage';
import { ParametresPage } from './pages/ParametresPage';
import { PersonnelPage } from './pages/PersonnelPage';
import { RapportsJournaliersPage } from './pages/RapportsJournaliersPage';
import { TransfertsPage } from './pages/TransfertsPage';
import { VentesPage } from './pages/VentesPage';
import { AppSection, LOCATION_LABELS } from './types';
import {
  buildProductLookupMaps,
  buildStockLookupMap,
  evaluateStockAlertStatus,
  resolveProductForStock,
} from './utils/stockGuards';

const GestockWorkspace: React.FC = () => {
  const { profile, loading: authLoading } = useAuth();
  const [activeSection, setActiveSection] = useState<AppSection>('dashboard');
  const data = useGestockData(profile);

  const pendingTransfers = useMemo(() => {
    if (!profile || profile.role === 'vendeur_depot') return [];
    return data.transfers.filter((t) => {
      if (t.status !== 'en_attente') return false;
      if (profile.role === 'vendeur_principal') {
        return t.destinationLocationId === profile.locationId;
      }
      return true;
    });
  }, [data.transfers, profile]);

  const stockAlerts = useMemo(() => {
    if (!profile) return [];
    const { byId, byReference } = buildProductLookupMaps(data.products);
    return Array.from(buildStockLookupMap(data.stocks).values())
      .map((s) => {
        const prod = resolveProductForStock(s, byId, byReference);
        return {
          stock: {
            ...s,
            productName: prod?.name || s.productName,
            productReference: prod?.reference || s.productReference,
          },
          prod,
        };
      })
      .filter(({ prod }) => !prod || prod.isActive)
      .map(({ stock, prod }) => {
        const min = prod?.minStockThreshold ?? 5;
        const max = prod?.maxStockThreshold ?? null;
        const kind = evaluateStockAlertStatus(stock.quantity, min, max);
        return { stock, kind };
      })
      .filter((item) => item.kind !== 'normal');
  }, [data.products, data.stocks, profile]);

  const pendingReconciliationTransfers = useMemo(() => {
    if (!profile || (profile.role !== 'manager' && profile.role !== 'super_admin')) return [];
    return data.transfers.filter((t) => t.reconciliationStatus === 'en_attente_rapprochement');
  }, [data.transfers, profile]);

  const notifications = useMemo<NotificationItem[]>(() => {
    const items: NotificationItem[] = [];
    for (const t of pendingTransfers.slice(0, 5)) {
      items.push({
        id: `trf_${t.id}`,
        title: `Transfert en attente : ${t.transferNumber}`,
        detail: `Destination ${LOCATION_LABELS[t.destinationLocationId]} · ${t.totalItemsCount} unité(s)`,
        targetSection: 'transferts',
        severity: 'info',
      });
    }
    for (const t of pendingReconciliationTransfers.slice(0, 5)) {
      items.push({
        id: `rec_${t.id}`,
        title: `Rapprochement physique requis : ${t.transferNumber}`,
        detail: `${LOCATION_LABELS[t.destinationLocationId]} · Écart ou rejet à clôturer`,
        targetSection: 'transferts',
        severity: 'warning',
      });
    }
    for (const { stock: s, kind } of stockAlerts.slice(0, 5)) {
      items.push({
        id: `stk_${s.id}`,
        title:
          kind === 'rupture'
            ? `Rupture de stock : ${s.productName}`
            : kind === 'surstock_max'
              ? `Stock supérieur au maximum : ${s.productName}`
              : kind === 'stock_faible'
                ? `Stock faible : ${s.productName}`
                : `Stock sous le minimum : ${s.productName}`,
        detail: `${LOCATION_LABELS[s.locationId]} · Quantité : ${s.quantity}`,
        targetSection: 'alertes',
        severity: kind === 'surstock_max' ? 'info' : 'warning',
      });
    }
    return items;
  }, [pendingTransfers, pendingReconciliationTransfers, stockAlerts]);

  if (authLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50">
        <div className="text-center">
          <div className="mx-auto h-9 w-9 animate-spin rounded-full border-3 border-slate-200 border-t-blue-700" />
          <p className="mt-3 text-sm font-medium text-slate-600">
            Chargement de GESTOCK PRO...
          </p>
        </div>
      </div>
    );
  }

  if (!profile) {
    return <LoginView />;
  }

  // Strict RBAC route guards aligned with MainLayout sidebar visibility
  const safeSection: AppSection = (() => {
    const isGlobal = profile.role === 'super_admin' || profile.role === 'manager';
    if (activeSection === 'personnel' && profile.role !== 'super_admin') return 'dashboard';
    if (
      (activeSection === 'transferts' ||
        activeSection === 'inventaires' ||
        activeSection === 'historique') &&
      profile.role === 'vendeur_depot'
    ) {
      return 'dashboard';
    }
    if (activeSection === 'depot' && !isGlobal && profile.role !== 'vendeur_depot') {
      return 'dashboard';
    }
    if (
      activeSection === 'boutique_1' &&
      !isGlobal &&
      !(profile.role === 'vendeur_principal' && profile.locationId === 'boutique_1')
    ) {
      return 'dashboard';
    }
    if (
      activeSection === 'boutique_2' &&
      !isGlobal &&
      !(profile.role === 'vendeur_principal' && profile.locationId === 'boutique_2')
    ) {
      return 'dashboard';
    }
    return activeSection;
  })();

  return (
    <MainLayout
      activeSection={safeSection}
      onSelectSection={setActiveSection}
      notifications={notifications}
      pendingTransfersCount={pendingTransfers.length}
      lowStockCount={stockAlerts.length}
    >
      {data.error && (
        <div className="mb-5 flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 p-3.5 text-sm text-red-700">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
          <span>{data.error}</span>
        </div>
      )}

      {safeSection === 'dashboard' && (
        <DashboardPage
          profile={profile}
          products={data.products}
          stocks={data.stocks}
          transfers={data.transfers}
          sales={data.sales}
          finances={data.finances}
          loading={data.loading}
          onNavigate={setActiveSection}
        />
      )}

      {safeSection === 'articles' && (
        <ArticlesPage
          profile={profile}
          categories={data.categories}
          products={data.products}
          stocks={data.stocks}
          movements={data.movements}
          loading={data.loading}
        />
      )}

      {safeSection === 'depot' && (
        <LocationStockPage
          locationId="depot_principal"
          profile={profile}
          products={data.products}
          stocks={data.stocks}
          movements={data.movements}
          sales={data.sales}
          loading={data.loading}
        />
      )}

      {safeSection === 'boutique_1' && (
        <LocationStockPage
          locationId="boutique_1"
          profile={profile}
          products={data.products}
          stocks={data.stocks}
          movements={data.movements}
          sales={data.sales}
          loading={data.loading}
        />
      )}

      {safeSection === 'boutique_2' && (
        <LocationStockPage
          locationId="boutique_2"
          profile={profile}
          products={data.products}
          stocks={data.stocks}
          movements={data.movements}
          sales={data.sales}
          loading={data.loading}
        />
      )}

      {safeSection === 'ventes' && (
        <VentesPage
          profile={profile}
          products={data.products}
          stocks={data.stocks}
          sales={data.sales}
          loading={data.loading}
        />
      )}

      {safeSection === 'rapports' && (
        <RapportsJournaliersPage
          profile={profile}
          sales={data.sales}
          dailyReports={data.dailyReports}
          finances={data.finances}
          products={data.products}
          locations={data.locations}
          loading={data.loading}
        />
      )}

      {safeSection === 'transferts' && (
        <TransfertsPage
          profile={profile}
          products={data.products}
          stocks={data.stocks}
          transfers={data.transfers}
          locations={data.locations}
          loading={data.loading}
        />
      )}

      {safeSection === 'depenses' && (
        <DepensesPage
          profile={profile}
          finances={data.finances}
          loading={data.loading}
        />
      )}

      {safeSection === 'finances' && (
        <FinancesPage
          profile={profile}
          finances={data.finances}
          sales={data.sales}
          products={data.products}
          categories={data.categories}
          locations={data.locations}
          loading={data.loading}
        />
      )}

      {safeSection === 'personnel' && profile.role === 'super_admin' && (
        <PersonnelPage
          profile={profile}
          users={data.users}
          invites={data.invites}
          loading={data.loading}
        />
      )}

      {safeSection === 'inventaires' && (
        <InventairesPage
          profile={profile}
          inventories={data.inventories}
          stocks={data.stocks}
          products={data.products}
          sales={data.sales}
          dailyReports={data.dailyReports}
          transfers={data.transfers}
          locations={data.locations}
          boutiqueTargets={data.boutiqueTargets}
          loading={data.loading}
        />
      )}

      {safeSection === 'alertes' && (
        <AlertesStockPage
          profile={profile}
          products={data.products}
          stocks={data.stocks}
          loading={data.loading}
        />
      )}

      {safeSection === 'historique' && (
        <HistoriquePage
          profile={profile}
          auditLogs={data.auditLogs}
          movements={data.movements}
          loading={data.loading}
        />
      )}

      {safeSection === 'parametres' && (
        <ParametresPage
          profile={profile}
          locations={data.locations}
        />
      )}
    </MainLayout>
  );
};

export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <GestockWorkspace />
      </AuthProvider>
    </ErrorBoundary>
  );
}
