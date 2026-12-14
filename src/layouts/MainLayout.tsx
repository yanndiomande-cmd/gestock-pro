import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Bell,
  Boxes,
  ClipboardCheck,
  FileSpreadsheet,
  History,
  LayoutDashboard,
  LogOut,
  Menu,
  Package,
  Receipt,
  Settings,
  ShoppingCart,
  Store,
  Users,
  Wallet,
  Warehouse,
  X,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { AppSection, LOCATION_LABELS, ROLE_LABELS, UserRole } from '../types';
import { formatAbidjanClock } from '../utils/format';
import { Logo } from '../components/Logo';

export interface NotificationItem {
  id: string;
  title: string;
  detail: string;
  targetSection: AppSection;
  severity: 'warning' | 'info';
}

interface MainLayoutProps {
  activeSection: AppSection;
  onSelectSection: (section: AppSection) => void;
  notifications: NotificationItem[];
  pendingTransfersCount: number;
  lowStockCount: number;
  children: React.ReactNode;
}

interface NavConfig {
  id: AppSection;
  label: string;
  icon: React.FC<{ className?: string }>;
  canAccess: (role: UserRole, locationId: string) => boolean;
  badgeCount?: number;
  badgeTone?: 'red' | 'blue';
}

export const MainLayout: React.FC<MainLayoutProps> = ({
  activeSection,
  onSelectSection,
  notifications,
  pendingTransfersCount,
  lowStockCount,
  children,
}) => {
  const { profile, logout } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [clock, setClock] = useState(() => formatAbidjanClock(new Date()));
  const notifRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const id = window.setInterval(() => setClock(formatAbidjanClock(new Date())), 30000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) {
        setNotifOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  if (!profile) return null;

  const isGlobal = (role: UserRole) => role === 'super_admin' || role === 'manager';

  const navItems: NavConfig[] = [
    {
      id: 'dashboard',
      label: 'Tableau de bord',
      icon: LayoutDashboard,
      canAccess: () => true,
    },
    {
      id: 'articles',
      label: 'Articles',
      icon: Package,
      canAccess: () => true,
    },
    {
      id: 'depot',
      label: 'Dépôt principal',
      icon: Warehouse,
      canAccess: (role) => isGlobal(role) || role === 'vendeur_depot',
    },
    {
      id: 'boutique_1',
      label: 'Boutique 1',
      icon: Store,
      canAccess: (role, loc) => isGlobal(role) || (role === 'vendeur_principal' && loc === 'boutique_1'),
    },
    {
      id: 'boutique_2',
      label: 'Boutique 2',
      icon: Store,
      canAccess: (role, loc) => isGlobal(role) || (role === 'vendeur_principal' && loc === 'boutique_2'),
    },
    {
      id: 'ventes',
      label: 'Ventes',
      icon: ShoppingCart,
      canAccess: () => true,
    },
    {
      id: 'rapports',
      label: 'Rapports journaliers',
      icon: FileSpreadsheet,
      canAccess: () => true,
    },
    {
      id: 'transferts',
      label: 'Transferts',
      icon: ArrowLeftRight,
      canAccess: (role) => role !== 'vendeur_depot',
      badgeCount: pendingTransfersCount,
      badgeTone: 'blue',
    },
    {
      id: 'depenses',
      label: 'Dépenses',
      icon: Receipt,
      canAccess: () => true,
    },
    {
      id: 'finances',
      label: 'Finances',
      icon: Wallet,
      canAccess: () => true,
    },
    {
      id: 'personnel',
      label: 'Personnel',
      icon: Users,
      canAccess: (role) => role === 'super_admin',
    },
    {
      id: 'inventaires',
      label: 'Inventaires',
      icon: ClipboardCheck,
      canAccess: (role) => role !== 'vendeur_depot',
    },
    {
      id: 'alertes',
      label: 'Alertes de stock',
      icon: AlertTriangle,
      canAccess: () => true,
      badgeCount: lowStockCount,
      badgeTone: 'red',
    },
    {
      id: 'historique',
      label: 'Historique',
      icon: History,
      canAccess: (role) => role !== 'vendeur_depot',
    },
    {
      id: 'parametres',
      label: 'Paramètres',
      icon: Settings,
      canAccess: () => true,
    },
  ];

  const allowedItems = navItems.filter((item) => item.canAccess(profile.role, profile.locationId));
  const currentTitle = allowedItems.find((i) => i.id === activeSection)?.label || 'GESTOCK PRO';

  const handleSelect = (id: AppSection) => {
    onSelectSection(id);
    setMobileOpen(false);
    setNotifOpen(false);
  };

  const renderSidebar = () => (
    <div className="flex h-full flex-col bg-[#0F2747] text-white">
      <div className="flex h-16 items-center justify-between border-b border-white/10 px-4">
        <Logo variant="light" compact />
        <button
          type="button"
          onClick={() => setMobileOpen(false)}
          className="rounded-lg p-1.5 text-blue-200 hover:bg-white/10 lg:hidden"
          aria-label="Fermer le menu"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <nav className="flex-1 space-y-0.5 overflow-y-auto px-3 py-3" aria-label="Menu principal">
        {allowedItems.map((item) => {
          const Icon = item.icon;
          const isActive = activeSection === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handleSelect(item.id)}
              className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                isActive
                  ? 'bg-blue-700 text-white'
                  : 'text-blue-100/85 hover:bg-white/10 hover:text-white'
              }`}
            >
              <span className="flex items-center gap-2.5 truncate">
                <Icon className="h-4 w-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </span>
              {item.badgeCount !== undefined && item.badgeCount > 0 && (
                <span
                  className={`rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold text-white tabular-nums ${
                    item.badgeTone === 'red' ? 'bg-red-600' : 'bg-blue-500'
                  }`}
                >
                  {item.badgeCount}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="border-t border-white/10 p-3.5">
        <div className="rounded-lg bg-white/5 px-3 py-2.5">
          <p className="truncate text-xs font-semibold text-white">
            {profile.firstName} {profile.lastName}
          </p>
          <p className="mt-0.5 truncate text-[11px] text-blue-200">
            {ROLE_LABELS[profile.role]} · {LOCATION_LABELS[profile.locationId]}
          </p>
          <p className="mt-0.5 font-mono text-[11px] text-blue-300 tabular-nums">
            {profile.matricule}
          </p>
        </div>

        <button
          type="button"
          onClick={() => void logout()}
          className="mt-2.5 flex w-full items-center justify-center gap-2 rounded-lg border border-white/15 px-3 py-2 text-xs font-medium text-blue-100 transition-colors hover:border-red-600 hover:bg-red-600 hover:text-white"
        >
          <LogOut className="h-3.5 w-3.5" />
          Déconnexion
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      {/* Desktop Sidebar */}
      <aside className="no-print fixed inset-y-0 left-0 z-30 hidden w-[264px] lg:block">
        {renderSidebar()}
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="no-print fixed inset-0 z-40 flex lg:hidden">
          <div className="fixed inset-0 bg-slate-900/50" onClick={() => setMobileOpen(false)} />
          <aside className="relative z-50 w-[264px] max-w-[85vw]">{renderSidebar()}</aside>
        </div>
      )}

      <div className="print-layout-root flex min-h-screen flex-col lg:pl-[264px]">
        {/* Top Bar */}
        <header className="no-print sticky top-0 z-20 flex h-16 items-center justify-between gap-4 border-b border-slate-200 bg-white px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="rounded-lg border border-slate-200 p-2 text-slate-700 hover:bg-slate-50 lg:hidden"
              aria-label="Ouvrir le menu"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="min-w-0">
              <h1 className="truncate text-base font-bold text-slate-900 sm:text-lg">
                {currentTitle}
              </h1>
              <p className="hidden text-xs text-slate-500 sm:block">
                {LOCATION_LABELS[profile.locationId]} · {clock} (Africa/Abidjan)
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {/* Notifications Popover */}
            <div ref={notifRef} className="relative">
              <button
                type="button"
                onClick={() => setNotifOpen((prev) => !prev)}
                className="relative flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 transition-colors hover:bg-slate-50"
                aria-label="Notifications"
              >
                <Bell className="h-4 w-4" />
                {notifications.length > 0 && (
                  <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-600 px-1 font-mono text-[10px] font-bold text-white tabular-nums">
                    {notifications.length > 9 ? '9+' : notifications.length}
                  </span>
                )}
              </button>

              {notifOpen && (
                <div className="absolute right-0 mt-2 w-80 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-lg">
                  <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
                    <span className="text-xs font-bold text-slate-900">
                      Notifications ({notifications.length})
                    </span>
                    <button
                      type="button"
                      onClick={() => setNotifOpen(false)}
                      className="text-slate-400 hover:text-slate-600"
                      aria-label="Fermer les notifications"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <div className="max-h-72 divide-y divide-slate-100 overflow-y-auto">
                    {notifications.length === 0 ? (
                      <div className="px-4 py-6 text-center text-xs text-slate-500">
                        <Boxes className="mx-auto mb-2 h-6 w-6 text-slate-300" />
                        Aucune alerte en cours.
                      </div>
                    ) : (
                      notifications.map((n) => (
                        <button
                          key={n.id}
                          type="button"
                          onClick={() => handleSelect(n.targetSection)}
                          className="block w-full px-4 py-3 text-left transition-colors hover:bg-slate-50"
                        >
                          <p
                            className={`text-xs font-semibold ${
                              n.severity === 'warning' ? 'text-red-600' : 'text-blue-700'
                            }`}
                          >
                            {n.title}
                          </p>
                          <p className="mt-0.5 text-xs text-slate-600">{n.detail}</p>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* User Profile Summary */}
            <button
              type="button"
              onClick={() => handleSelect('parametres')}
              className="flex items-center gap-2.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-left transition-colors hover:bg-slate-100"
            >
              <div className="flex h-7 w-7 items-center justify-center rounded-md bg-blue-700 font-display text-xs font-bold text-white">
                {profile.firstName.charAt(0).toUpperCase()}
                {profile.lastName.charAt(0).toUpperCase()}
              </div>
              <div className="hidden sm:block">
                <p className="text-xs font-semibold text-slate-900 leading-tight">
                  {profile.firstName} {profile.lastName}
                </p>
                <p className="text-[11px] text-slate-500 leading-tight">
                  {ROLE_LABELS[profile.role]}
                </p>
              </div>
            </button>
          </div>
        </header>

        <main className="print-layout-main mx-auto w-full max-w-[1320px] flex-1 p-4 sm:p-6">{children}</main>
      </div>
    </div>
  );
};
