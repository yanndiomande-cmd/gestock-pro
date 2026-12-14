import React, { useMemo } from 'react';
import { BarChart3 } from 'lucide-react';
import { FinanceEntry, Sale, UserLocationScope } from '../types';
import { formatFCFA, getAbidjanDateKey } from '../utils/format';

interface SalesExpensesChartProps {
  sales: Sale[];
  finances: FinanceEntry[];
  scope: UserLocationScope;
}

function getLast7AbidjanDays(): Array<{ key: string; label: string }> {
  const days: Array<{ key: string; label: string }> = [];
  const now = new Date();
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now.getTime() - i * 24 * 60 * 60 * 1000);
    const key = getAbidjanDateKey(d);
    const label = new Intl.DateTimeFormat('fr-FR', {
      timeZone: 'Africa/Abidjan',
      day: '2-digit',
      month: '2-digit',
    }).format(d);
    days.push({ key, label });
  }
  return days;
}

export const SalesExpensesChart: React.FC<SalesExpensesChartProps> = ({
  sales,
  finances,
  scope,
}) => {
  const series = useMemo(() => {
    const days = getLast7AbidjanDays();
    const salesByDay = new Map<string, number>();
    const expensesByDay = new Map<string, number>();

    for (const s of sales) {
      if (s.status === 'annulee') continue;
      if (scope !== 'all' && s.locationId !== scope) continue;
      const k = getAbidjanDateKey(s.createdAt);
      salesByDay.set(k, (salesByDay.get(k) || 0) + s.totalAmount);
    }

    for (const f of finances) {
      if (f.type !== 'depense') continue;
      if (scope !== 'all' && f.locationId !== scope) continue;
      const k = getAbidjanDateKey(f.createdAt);
      expensesByDay.set(k, (expensesByDay.get(k) || 0) + f.amount);
    }

    const rows = days.map((d) => ({
      key: d.key,
      label: d.label,
      sales: salesByDay.get(d.key) || 0,
      expenses: expensesByDay.get(d.key) || 0,
    }));

    const maxVal = Math.max(1, ...rows.flatMap((r) => [r.sales, r.expenses]));
    const hasAnyData = rows.some((r) => r.sales > 0 || r.expenses > 0);
    return { rows, maxVal, hasAnyData };
  }, [sales, finances, scope]);

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5">
      <div className="flex flex-col gap-2 border-b border-slate-100 pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 className="text-base font-semibold text-slate-900">
            Évolution des ventes et dépenses (7 derniers jours)
          </h3>
          <p className="text-xs text-slate-500">
            Données réelles agrégées par date (fuseau Africa/Abidjan)
          </p>
        </div>

        <div className="flex items-center gap-4 text-xs font-medium text-slate-600">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-xs bg-blue-700" />
            Ventes (FCFA)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-xs bg-red-600" />
            Dépenses (FCFA)
          </span>
        </div>
      </div>

      {!series.hasAnyData ? (
        <div className="flex flex-col items-center justify-center py-12 text-center">
          <BarChart3 className="h-8 w-8 text-slate-300" />
          <p className="mt-2.5 text-sm font-semibold text-slate-700">
            Aucune vente ni dépense enregistrée sur les 7 derniers jours
          </p>
          <p className="mt-1 max-w-md text-xs text-slate-500">
            Les barres comparatives s’alimenteront automatiquement dès l’enregistrement de vos
            premières opérations réelles dans Firestore.
          </p>
        </div>
      ) : (
        <div className="mt-5">
          <div className="grid h-52 grid-cols-7 items-end gap-2 sm:gap-4">
            {series.rows.map((day) => {
              const salesPct = Math.round((day.sales / series.maxVal) * 100);
              const expPct = Math.round((day.expenses / series.maxVal) * 100);
              return (
                <div key={day.key} className="flex h-full flex-col items-center justify-end gap-2">
                  <div className="flex w-full flex-1 items-end justify-center gap-1 sm:gap-1.5">
                    <div
                      title={`Ventes ${day.label} : ${formatFCFA(day.sales)}`}
                      className="w-3 rounded-t bg-blue-700 transition-all duration-300 sm:w-5"
                      style={{ height: `${day.sales > 0 ? Math.max(6, salesPct) : 2}%` }}
                    />
                    <div
                      title={`Dépenses ${day.label} : ${formatFCFA(day.expenses)}`}
                      className="w-3 rounded-t bg-red-600 transition-all duration-300 sm:w-5"
                      style={{ height: `${day.expenses > 0 ? Math.max(6, expPct) : 2}%` }}
                    />
                  </div>
                  <span className="font-mono text-[11px] font-medium text-slate-600 tabular-nums">
                    {day.label}
                  </span>
                </div>
              );
            })}
          </div>
          <div className="mt-4 grid grid-cols-2 gap-3 border-t border-slate-100 pt-3 text-xs sm:grid-cols-4">
            <div>
              <span className="text-slate-500">Total ventes (7j)</span>
              <p className="font-mono font-bold text-blue-800 tabular-nums">
                {formatFCFA(series.rows.reduce((a, b) => a + b.sales, 0))}
              </p>
            </div>
            <div>
              <span className="text-slate-500">Total dépenses (7j)</span>
              <p className="font-mono font-bold text-red-600 tabular-nums">
                {formatFCFA(series.rows.reduce((a, b) => a + b.expenses, 0))}
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
