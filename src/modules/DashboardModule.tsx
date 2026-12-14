import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  ArrowRight,
  Package,
  ShoppingCart,
  TrendingUp,
} from 'lucide-react';
import {
  AppSection,
  FinanceEntry,
  LOCATION_LABELS,
  LocationId,
  Product,
  Sale,
  StockLevel,
  Transfer,
  UserLocationScope,
  UserProfile,
} from '../types';
import { formatDateTimeFR, formatFCFA, getAbidjanDateKey } from '../utils/format';

interface DashboardModuleProps {
  profile: UserProfile;
  products: Product[];
  stocks: StockLevel[];
  transfers: Transfer[];
  sales: Sale[];
  finances: FinanceEntry[];
  loading: boolean;
  onNavigate: (section: AppSection) => void;
}

export const DashboardModule: React.FC<DashboardModuleProps> = ({
  profile,
  products,
  stocks,
  transfers,
  sales,
  finances,
  loading,
  onNavigate,
}) => {
  const isGlobal = profile.role === 'super_admin' || profile.role === 'manager';
  const defaultScope: UserLocationScope = isGlobal
    ? 'all'
    : profile.role === 'vendeur_depot'
      ? 'depot_principal'
      : profile.locationId;

  const [siteFilter, setSiteFilter] = useState<UserLocationScope>(defaultScope);
  const activeScope: UserLocationScope = isGlobal ? siteFilter : defaultScope;

  const productMap = useMemo(() => {
    const map = new Map<string, Product>();
    for (const p of products) map.set(p.id, p);
    return map;
  }, [products]);

  const todayKey = useMemo(() => getAbidjanDateKey(new Date()), []);

  const scopedSales = useMemo(
    () =>
      sales.filter(
        (s) => s.status !== 'annulee' && (activeScope === 'all' || s.locationId === activeScope)
      ),
    [sales, activeScope]
  );

  const scopedStocks = useMemo(
    () => (activeScope === 'all' ? stocks : stocks.filter((s) => s.locationId === activeScope)),
    [stocks, activeScope]
  );

  const scopedFinances = useMemo(
    () => (activeScope === 'all' ? finances : finances.filter((f) => f.locationId === activeScope)),
    [finances, activeScope]
  );

  const todayRevenue = useMemo(
    () =>
      scopedSales
        .filter((s) => getAbidjanDateKey(s.createdAt) === todayKey)
        .reduce((acc, s) => acc + s.totalAmount, 0),
    [scopedSales, todayKey]
  );

  const totalRevenue = useMemo(
    () => scopedSales.reduce((acc, s) => acc + s.totalAmount, 0),
    [scopedSales]
  );

  const stockStats = useMemo(() => {
    let totalUnits = 0;
    let totalMarketValue = 0;
    const lowStockItems: Array<{
      id: string;
      locationId: LocationId;
      reference: string;
      name: string;
      quantity: number;
      threshold: number;
    }> = [];

    for (const st of scopedStocks) {
      const prod = productMap.get(st.productId);
      const price = prod?.sellingPrice ?? 0;
      const threshold = prod?.minStockThreshold ?? 5;
      totalUnits += st.quantity;
      totalMarketValue += st.quantity * price;
      if (st.quantity <= threshold) {
        lowStockItems.push({
          id: st.id,
          locationId: st.locationId,
          reference: st.productReference,
          name: st.productName,
          quantity: st.quantity,
          threshold,
        });
      }
    }

    return { totalUnits, totalMarketValue, lowStockItems };
  }, [scopedStocks, productMap]);

  const pendingTransfersCount = useMemo(() => {
    const relevant =
      activeScope === 'all'
        ? transfers
        : transfers.filter((t) => t.destinationLocationId === activeScope || t.sourceLocationId === activeScope);
    return relevant.filter((t) => t.status === 'en_attente').length;
  }, [transfers, activeScope]);

  const siteComparison = useMemo(() => {
    const sites: LocationId[] = ['depot_principal', 'boutique_1', 'boutique_2'];
    const rows = sites.map((loc) => {
      const rev = sales
        .filter((s) => s.locationId === loc)
        .reduce((sum, s) => sum + s.totalAmount, 0);
      const exp = finances
        .filter((f) => f.locationId === loc && f.type === 'depense')
        .reduce((sum, f) => sum + f.amount, 0);
      const val = stocks
        .filter((st) => st.locationId === loc)
        .reduce((sum, st) => sum + st.quantity * (productMap.get(st.productId)?.sellingPrice ?? 0), 0);
      return {
        loc,
        label: LOCATION_LABELS[loc],
        revenue: rev,
        expenses: exp,
        stockValue: val,
      };
    });
    const maxRev = Math.max(1, ...rows.map((r) => r.revenue));
    return { rows, maxRev };
  }, [sales, finances, stocks, productMap]);

  const netCash = useMemo(() => {
    let inflow = 0;
    let outflow = 0;
    for (const f of scopedFinances) {
      if (f.type === 'recette_vente' || f.type === 'apport_caisse') inflow += f.amount;
      if (f.type === 'depense' || f.type === 'versement_banque') outflow += f.amount;
    }
    return inflow - outflow;
  }, [scopedFinances]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-xl font-bold text-slate-900">
            Vue d’ensemble · {LOCATION_LABELS[activeScope]}
          </h2>
          <p className="mt-0.5 text-sm text-slate-600">
            Indicateurs commerciaux en temps réel et suivi opérationnel multi-sites.
          </p>
        </div>

        {isGlobal && (
          <div className="flex flex-wrap items-center gap-1 rounded-lg border border-slate-200 bg-white p-1">
            {(['all', 'depot_principal', 'boutique_1', 'boutique_2'] as UserLocationScope[]).map(
              (loc) => (
                <button
                  key={loc}
                  type="button"
                  onClick={() => setSiteFilter(loc)}
                  className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                    activeScope === loc
                      ? 'bg-blue-700 text-white'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  {LOCATION_LABELS[loc]}
                </button>
              )
            )}
          </div>
        )}
      </div>

      {/* KPI Grid */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">Ventes du jour</span>
            <ShoppingCart className="h-4 w-4 text-blue-700" />
          </div>
          {loading ? (
            <div className="mt-3 h-7 w-32 animate-pulse rounded bg-slate-100" />
          ) : (
            <>
              <p className="mt-2 font-mono text-2xl font-bold text-slate-900 tabular-nums">
                {formatFCFA(todayRevenue)}
              </p>
              <p className="mt-1.5 text-xs text-slate-500 tabular-nums">
                Cumul : {formatFCFA(totalRevenue)} · {scopedSales.length} vente(s)
              </p>
            </>
          )}
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">Valeur stock disponible</span>
            <Package className="h-4 w-4 text-blue-700" />
          </div>
          {loading ? (
            <div className="mt-3 h-7 w-32 animate-pulse rounded bg-slate-100" />
          ) : (
            <>
              <p className="mt-2 font-mono text-2xl font-bold text-slate-900 tabular-nums">
                {formatFCFA(stockStats.totalMarketValue)}
              </p>
              <p className="mt-1.5 text-xs text-slate-500 tabular-nums">
                {stockStats.totalUnits.toLocaleString('fr-FR')} unités · {products.length} référence(s)
              </p>
            </>
          )}
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">Solde de caisse net</span>
            <TrendingUp className="h-4 w-4 text-blue-700" />
          </div>
          {loading ? (
            <div className="mt-3 h-7 w-32 animate-pulse rounded bg-slate-100" />
          ) : (
            <>
              <p
                className={`mt-2 font-mono text-2xl font-bold tabular-nums ${
                  netCash < 0 ? 'text-red-600' : 'text-slate-900'
                }`}
              >
                {formatFCFA(netCash)}
              </p>
              <p className="mt-1.5 text-xs text-slate-500 tabular-nums">
                {scopedFinances.length} écriture(s) enregistrée(s)
              </p>
            </>
          )}
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">Alertes &amp; Transferts</span>
            <AlertTriangle
              className={`h-4 w-4 ${
                stockStats.lowStockItems.length > 0 || pendingTransfersCount > 0
                  ? 'text-red-600'
                  : 'text-slate-400'
              }`}
            />
          </div>
          {loading ? (
            <div className="mt-3 h-7 w-24 animate-pulse rounded bg-slate-100" />
          ) : (
            <>
              <p
                className={`mt-2 font-mono text-2xl font-bold tabular-nums ${
                  stockStats.lowStockItems.length > 0 ? 'text-red-600' : 'text-slate-900'
                }`}
              >
                {stockStats.lowStockItems.length} alerte(s)
              </p>
              <p className="mt-1.5 text-xs text-slate-500 tabular-nums">
                {profile.role === 'vendeur_depot'
                  ? 'Seuils critiques Dépôt'
                  : `${pendingTransfersCount} transfert(s) en attente`}
              </p>
            </>
          )}
        </div>
      </div>

      {/* Performance par site + Actions rapides */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {isGlobal && (
          <div className="rounded-xl border border-slate-200 bg-white p-5 lg:col-span-2">
            <div className="mb-4 flex items-center justify-between">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Performance comparée des 3 sites
                </h3>
                <p className="text-xs text-slate-500">
                  Chiffre d’affaires cumulé, dépenses et valorisation des stocks
                </p>
              </div>
            </div>

            <div className="space-y-4">
              {siteComparison.rows.map((row) => {
                const widthPct = Math.round((row.revenue / siteComparison.maxRev) * 100);
                return (
                  <div key={row.loc} className="space-y-1.5 border-b border-slate-100 pb-3.5 last:border-b-0 last:pb-0">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                      <span className="font-semibold text-slate-800">{row.label}</span>
                      <div className="flex items-center gap-4 font-mono text-xs tabular-nums">
                        <span className="text-blue-700 font-semibold">
                          CA : {formatFCFA(row.revenue)}
                        </span>
                        <span className="text-red-600">
                          Dép. : {formatFCFA(row.expenses)}
                        </span>
                        <span className="text-slate-600">
                          Stock : {formatFCFA(row.stockValue)}
                        </span>
                      </div>
                    </div>
                    <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
                      <div
                        className="h-full rounded-full bg-blue-700 transition-all duration-300"
                        style={{ width: `${Math.max(row.revenue > 0 ? 4 : 0, widthPct)}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <div className={`rounded-xl border border-slate-200 bg-white p-5 ${isGlobal ? '' : 'lg:col-span-3'}`}>
          <h3 className="text-base font-semibold text-slate-900">Raccourcis opérationnels</h3>
          <p className="mt-0.5 text-xs text-slate-500">
            Accès direct aux opérations autorisées pour votre profil
          </p>

          <div className="mt-4 space-y-2.5">
            <button
              type="button"
              onClick={() => onNavigate('ventes')}
              className="flex w-full items-center justify-between rounded-lg border border-blue-200 bg-blue-50/70 px-4 py-3 text-left text-sm font-semibold text-blue-800 transition-colors hover:bg-blue-100"
            >
              <span className="flex items-center gap-2.5">
                <ShoppingCart className="h-4 w-4 text-blue-700" />
                Enregistrer une vente
              </span>
              <ArrowRight className="h-4 w-4" />
            </button>

            <button
              type="button"
              onClick={() => onNavigate('articles')}
              className="flex w-full items-center justify-between rounded-lg border border-slate-200 bg-white px-4 py-3 text-left text-sm font-medium text-slate-800 transition-colors hover:bg-slate-50"
            >
              <span className="flex items-center gap-2.5">
                <Package className="h-4 w-4 text-slate-600" />
                Consulter le stock &amp; catalogue
              </span>
              <ArrowRight className="h-4 w-4 text-slate-400" />
            </button>

            {profile.role !== 'vendeur_depot' && (
              <button
                type="button"
                onClick={() => onNavigate('transferts')}
                className="flex w-full items-center justify-between rounded-lg border border-slate-200 bg-white px-4 py-3 text-left text-sm font-medium text-slate-800 transition-colors hover:bg-slate-50"
              >
                <span className="flex items-center gap-2.5">
                  <ArrowLeftRight className="h-4 w-4 text-slate-600" />
                  Gérer les transferts ({pendingTransfersCount} en attente)
                </span>
                <ArrowRight className="h-4 w-4 text-slate-400" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Dernières ventes & Alertes Stock */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
            <h3 className="text-base font-semibold text-slate-900">Dernières ventes</h3>
            <button
              type="button"
              onClick={() => onNavigate('ventes')}
              className="text-xs font-semibold text-blue-700 hover:underline"
            >
              Voir tout
            </button>
          </div>
          <div className="divide-y divide-slate-100">
            {scopedSales.slice(0, 6).length === 0 ? (
              <p className="px-5 py-8 text-center text-sm text-slate-500">
                Aucune vente enregistrée sur ce périmètre.
              </p>
            ) : (
              scopedSales.slice(0, 6).map((sale) => (
                <div key={sale.id} className="flex items-center justify-between gap-3 px-5 py-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-slate-900">
                      <span className="font-mono">{sale.saleNumber}</span> ·{' '}
                      {LOCATION_LABELS[sale.locationId]}
                    </p>
                    <p className="truncate text-xs text-slate-500">
                      {formatDateTimeFR(sale.createdAt)} · {sale.sellerName}
                    </p>
                  </div>
                  <span className="font-mono text-sm font-bold text-slate-900 tabular-nums whitespace-nowrap">
                    {formatFCFA(sale.totalAmount)}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
            <h3 className="text-base font-semibold text-slate-900">Articles sous seuil d’alerte</h3>
            <button
              type="button"
              onClick={() => onNavigate('alertes')}
              className="text-xs font-semibold text-blue-700 hover:underline"
            >
              Gérer le stock
            </button>
          </div>
          <div className="divide-y divide-slate-100">
            {stockStats.lowStockItems.slice(0, 6).length === 0 ? (
              <p className="px-5 py-8 text-center text-sm text-slate-500">
                Tous les niveaux de stock sont au-dessus du seuil d’alerte.
              </p>
            ) : (
              stockStats.lowStockItems.slice(0, 6).map((item) => (
                <div key={item.id} className="flex items-center justify-between gap-3 px-5 py-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-slate-900">
                      {item.name}
                    </p>
                    <p className="truncate text-xs text-slate-500">
                      <span className="font-mono">{item.reference}</span> ·{' '}
                      {LOCATION_LABELS[item.locationId]} · Seuil {item.threshold}
                    </p>
                  </div>
                  <span className="font-mono text-sm font-bold text-red-600 tabular-nums whitespace-nowrap">
                    {item.quantity} restant(s)
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
