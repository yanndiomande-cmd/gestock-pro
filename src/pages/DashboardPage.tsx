import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Plus,
  ShoppingCart,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import {
  AppSection,
  FinanceEntry,
  LOCATION_LABELS,
  Product,
  Sale,
  StockLevel,
  Transfer,
  UserLocationScope,
  UserProfile,
} from '../types';
import {
  computeDashboardSnapshot,
  TopSellingPeriod,
} from '../utils/dashboardEngine';
import { formatDateFR, formatFCFA } from '../utils/format';
import { STOCK_ALERT_LABELS } from '../utils/stockGuards';

interface DashboardPageProps {
  profile: UserProfile;
  products: Product[];
  stocks: StockLevel[];
  transfers: Transfer[];
  sales: Sale[];
  finances: FinanceEntry[];
  loading: boolean;
  onNavigate: (section: AppSection) => void;
}

export const DashboardPage: React.FC<DashboardPageProps> = ({
  profile,
  products,
  stocks,
  sales,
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
  const [topPeriod, setTopPeriod] = useState<TopSellingPeriod>('all');
  const [now, setNow] = useState<Date>(() => new Date());

  useEffect(() => {
    const timer = window.setInterval(() => {
      setNow(new Date());
    }, 60000);
    return () => window.clearInterval(timer);
  }, []);

  const activeScope: UserLocationScope = isGlobal ? siteFilter : defaultScope;

  const snapshot = useMemo(
    () =>
      computeDashboardSnapshot({
        sales,
        stocks,
        products,
        scope: activeScope,
        topProductsPeriod: topPeriod,
        referenceDate: now,
      }),
    [sales, stocks, products, activeScope, topPeriod, now]
  );

  const todayLabel = formatDateFR(now);

  const renderCardSkeleton = () => (
    <div className="mt-2 space-y-2">
      <div className="h-6 w-32 animate-pulse rounded bg-slate-100" />
      <div className="h-3.5 w-24 animate-pulse rounded bg-slate-100" />
    </div>
  );

  const renderListSkeleton = () => (
    <div className="divide-y divide-slate-100">
      {[0, 1, 2, 3, 4].map((idx) => (
        <div key={idx} className="flex items-center justify-between gap-4 px-5 py-3">
          <div className="space-y-1.5">
            <div className="h-4 w-40 animate-pulse rounded bg-slate-100" />
            <div className="h-3 w-28 animate-pulse rounded bg-slate-100" />
          </div>
          <div className="h-4 w-20 animate-pulse rounded bg-slate-100" />
        </div>
      ))}
    </div>
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title={`Tableau de bord · ${LOCATION_LABELS[activeScope]}`}
        description={`Synthèse en temps réel pour aujourd’hui (${todayLabel}) · Mise à jour automatique après chaque vente.`}
        actions={
          <div className="flex flex-wrap items-center gap-2.5">
            {isGlobal && (
              <div className="flex flex-wrap items-center gap-1 rounded-lg border border-slate-200 bg-white p-1">
                {(
                  ['all', 'depot_principal', 'boutique_1', 'boutique_2'] as UserLocationScope[]
                ).map((loc) => (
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
                ))}
              </div>
            )}
            <button
              type="button"
              onClick={() => onNavigate('ventes')}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-blue-800 whitespace-nowrap shrink-0"
            >
              <Plus className="h-3.5 w-3.5" />
              Nouvelle vente
            </button>
          </div>
        }
      />

      {/* En haut : 4 petites cartes pour AUJOURD'HUI */}
      <section aria-label="Indicateurs du jour">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-600">
                Chiffre d’affaires du jour
              </span>
              <Wallet className="h-4 w-4 shrink-0 text-blue-700" />
            </div>
            {loading ? (
              renderCardSkeleton()
            ) : (
              <>
                <p className="mt-2 font-mono text-2xl font-bold text-slate-900 tabular-nums">
                  {formatFCFA(snapshot.todayRevenue)}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  Total des ventes · {todayLabel}
                </p>
              </>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-600">
                Bénéfice du jour
              </span>
              <TrendingUp
                className={`h-4 w-4 shrink-0 ${
                  snapshot.todayProfit < 0 ? 'text-red-600' : 'text-emerald-600'
                }`}
              />
            </div>
            {loading ? (
              renderCardSkeleton()
            ) : (
              <>
                <p
                  className={`mt-2 font-mono text-2xl font-bold tabular-nums ${
                    snapshot.todayProfit < 0
                      ? 'text-red-600'
                      : snapshot.todayProfit > 0
                        ? 'text-emerald-700'
                        : 'text-slate-900'
                  }`}
                >
                  {formatFCFA(snapshot.todayProfit)}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  (Prix vente − Prix achat) × Qté
                </p>
              </>
            )}
          </div>

          <button
            type="button"
            onClick={() => onNavigate('ventes')}
            className="rounded-xl border border-slate-200 bg-white p-4 text-left transition-colors hover:border-blue-300"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-600">
                Nombre de ventes du jour
              </span>
              <ShoppingCart className="h-4 w-4 shrink-0 text-blue-700" />
            </div>
            {loading ? (
              renderCardSkeleton()
            ) : (
              <>
                <p className="mt-2 font-mono text-2xl font-bold text-slate-900 tabular-nums">
                  {snapshot.todaySalesCount}
                </p>
                <p className="mt-1 font-mono text-xs text-slate-500 tabular-nums">
                  {snapshot.todayUnitsSold} unité(s) vendue(s) aujourd’hui
                </p>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => onNavigate('alertes')}
            className="rounded-xl border border-slate-200 bg-white p-4 text-left transition-colors hover:border-red-300"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-600">
                Articles en alerte de stock
              </span>
              <AlertTriangle
                className={`h-4 w-4 shrink-0 ${
                  snapshot.lowStockAlertArticlesCount > 0
                    ? 'text-red-600'
                    : 'text-slate-400'
                }`}
              />
            </div>
            {loading ? (
              renderCardSkeleton()
            ) : (
              <>
                <p
                  className={`mt-2 font-mono text-2xl font-bold tabular-nums ${
                    snapshot.lowStockAlertArticlesCount > 0
                      ? 'text-red-600'
                      : 'text-slate-900'
                  }`}
                >
                  {snapshot.lowStockAlertArticlesCount}
                </p>
                <p className="mt-1 font-mono text-xs text-slate-500 tabular-nums">
                  {snapshot.lowStockAlertRowsCount} emplacement(s) en stock bas
                </p>
              </>
            )}
          </button>
        </div>
      </section>

      {/* En bas : Top 5 articles les plus vendus & Liste des articles en alerte (stock bas) */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Liste des 5 articles les plus vendus */}
        <section className="rounded-xl border border-slate-200 bg-white">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                5 articles les plus vendus
              </h3>
              <p className="text-xs text-slate-500">
                Classement par quantités vendues
              </p>
            </div>
            <div className="flex items-center gap-2">
              <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
                <button
                  type="button"
                  onClick={() => setTopPeriod('all')}
                  className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                    topPeriod === 'all'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Global
                </button>
                <button
                  type="button"
                  onClick={() => setTopPeriod('today')}
                  className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                    topPeriod === 'today'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Aujourd’hui
                </button>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('ventes')}
                className="text-xs font-semibold text-blue-700 hover:underline whitespace-nowrap shrink-0"
              >
                Voir ventes
              </button>
            </div>
          </div>

          {loading ? (
            renderListSkeleton()
          ) : snapshot.topSellingProducts.length === 0 ? (
            <div className="px-5 py-10 text-center">
              <p className="text-sm font-medium text-slate-700">
                {topPeriod === 'today'
                  ? 'Aucune vente enregistrée aujourd’hui.'
                  : 'Aucune vente enregistrée sur ce périmètre.'}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Les 5 articles les plus vendus s’afficheront automatiquement dès la première vente.
              </p>
              <button
                type="button"
                onClick={() => onNavigate('ventes')}
                className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-800"
              >
                <Plus className="h-3.5 w-3.5" />
                Enregistrer une vente
              </button>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {snapshot.topSellingProducts.map((item, idx) => (
                <div
                  key={item.productId}
                  className="flex items-center justify-between gap-4 px-5 py-3 transition-colors hover:bg-slate-50/70"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="w-6 shrink-0 font-mono text-xs font-bold text-slate-400 tabular-nums">
                      {String(idx + 1).padStart(2, '0')}
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-slate-900">
                        {item.name}
                      </p>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                        <span className="font-mono text-blue-800">{item.reference}</span>
                        <span aria-hidden="true">·</span>
                        <span>{item.category}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          {item.salesCount} vente(s)
                        </span>
                      </div>
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="font-mono text-sm font-bold text-slate-900 tabular-nums">
                      {item.quantitySold} {item.unit}
                    </p>
                    <p className="mt-0.5 font-mono text-xs text-slate-500 tabular-nums">
                      {formatFCFA(item.revenue)} ·{' '}
                      <span
                        className={
                          item.profit < 0 ? 'text-red-600' : 'text-emerald-700'
                        }
                      >
                        Bén. {formatFCFA(item.profit)}
                      </span>
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Liste des articles en alerte (stock bas) */}
        <section className="rounded-xl border border-slate-200 bg-white">
          <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Articles en alerte (stock bas)
              </h3>
              <p className="text-xs text-slate-500 font-mono tabular-nums">
                {snapshot.lowStockAlertArticlesCount} article(s) ·{' '}
                {snapshot.lowStockAlertRowsCount} alerte(s) active(s)
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('alertes')}
              className="text-xs font-semibold text-blue-700 hover:underline whitespace-nowrap shrink-0"
            >
              Voir tout
            </button>
          </div>

          {loading ? (
            renderListSkeleton()
          ) : snapshot.lowStockAlerts.length === 0 ? (
            <div className="px-5 py-10 text-center">
              <p className="text-sm font-medium text-slate-700">
                Aucun article en alerte de stock bas.
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Tous les niveaux de stock surveillés sont au-dessus de leurs seuils critiques.
              </p>
            </div>
          ) : (
            <div className="max-h-[420px] divide-y divide-slate-100 overflow-y-auto">
              {snapshot.lowStockAlerts.map(({ stock, minThreshold, alertKind }) => (
                <div
                  key={stock.id}
                  className="flex items-center justify-between gap-4 px-5 py-3 transition-colors hover:bg-slate-50/70"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-slate-900">
                      {stock.productName}
                    </p>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                      <span className="font-mono text-blue-800">
                        {stock.productReference}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{LOCATION_LABELS[stock.locationId]}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">
                        Seuil min {minThreshold}
                      </span>
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <p
                      className={`font-mono text-sm font-bold tabular-nums ${
                        alertKind === 'stock_faible'
                          ? 'text-amber-700'
                          : 'text-red-600'
                      }`}
                    >
                      {stock.quantity} restant(s)
                    </p>
                    <p
                      className={`mt-0.5 text-xs font-medium ${
                        alertKind === 'stock_faible'
                          ? 'text-amber-700'
                          : 'text-red-600'
                      }`}
                    >
                      {STOCK_ALERT_LABELS[alertKind]}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
