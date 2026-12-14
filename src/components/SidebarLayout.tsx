import React, { useEffect, useState } from 'react';
import {
  ArrowLeftRight,
  Building2,
  ClipboardList,
  LayoutDashboard,
  LogOut,
  Menu,
  Package,
  ShoppingCart,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { AppSection, LOCATION_LABELS, ROLE_LABELS } from '../types';
import { formatAbidjanClock } from '../utils/format';

interface SidebarLayoutProps {
  activeSection: AppSection;
  onSelectSection: (section: AppSection) => void;
  pendingTransfersCount: number;
  children: React.ReactNode;
}

interface NavItem {
  id: AppSection;
  label: string;
  icon: React.FC<{ className?: string }>;
  roles: Array<'super_admin' | 'manager' | 'vendeur_principal' | 'vendeur_depot'>;
  badge?: number;
}

export const SidebarLayout: React.FC<SidebarLayoutProps> = ({
  activeSection,
  onSelectSection,
  pendingTransfersCount,
  children,
}) => {
  const { profile, logout } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [clock, setClock] = useState(() => formatAbidjanClock(new Date()));

  useEffect(() => {
    const id = window.setInterval(() => {
      setClock(formatAbidjanClock(new Date()));
    }, 30000);
    return () => window.clearInterval(id);
  }, []);

  if (!profile) return null;

  const navItems: NavItem[] = [
    {
      id: 'dashboard',
      label: 'Tableau de bord',
      icon: LayoutDashboard,
      roles: ['super_admin', 'manager', 'vendeur_principal', 'vendeur_depot'],
    },
    {
      id: 'articles',
      label: 'Articles',
      icon: Package,
      roles: ['super_admin', 'manager', 'vendeur_principal', 'vendeur_depot'],
    },
    {
      id: 'transferts',
      label: 'Transferts',
      icon: ArrowLeftRight,
      roles: ['super_admin', 'manager', 'vendeur_principal'],
      badge: pendingTransfersCount > 0 ? pendingTransfersCount : undefined,
    },
    {
      id: 'ventes',
      label: 'Ventes & Rapports',
      icon: ShoppingCart,
      roles: ['super_admin', 'manager', 'vendeur_principal', 'vendeur_depot'],
    },
    {
      id: 'finances',
      label: 'Finances & Caisse',
      icon: Wallet,
      roles: ['super_admin', 'manager', 'vendeur_principal', 'vendeur_depot'],
    },
    {
      id: 'personnel',
      label: 'Personnel & Comptes',
      icon: Users,
      roles: ['super_admin'],
    },
    {
      id: 'historique',
      label: 'Journal d’Audit',
      icon: ClipboardList,
      roles: ['super_admin', 'manager', 'vendeur_principal'],
    },
  ];

  const allowedItems = navItems.filter((item) => item.roles.includes(profile.role));
  const currentTitle = allowedItems.find((i) => i.id === activeSection)?.label || 'GESTOCK PRO';

  const handleSelect = (id: AppSection) => {
    onSelectSection(id);
    setMobileOpen(false);
  };

  const renderSidebarContent = () => (
    <div className="flex h-full flex-col bg-[#0F2747] text-white">
      <div className="flex h-16 items-center justify-between border-b border-white/10 px-5">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-red-600 text-white">
            <Building2 className="h-5 w-5" />
          </div>
          <span className="text-base font-bold tracking-tight text-white whitespace-nowrap">
            GESTOCK PRO
          </span>
        </div>
        <button
          type="button"
          onClick={() => setMobileOpen(false)}
          className="rounded-lg p-1.5 text-blue-200 hover:bg-white/10 lg:hidden"
          aria-label="Fermer le menu"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-4" aria-label="Navigation principale">
        {allowedItems.map((item) => {
          const Icon = item.icon;
          const isActive = activeSection === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handleSelect(item.id)}
              className={`flex w-full items-center justify-between rounded-lg px-3.5 py-2.5 text-sm font-medium transition-colors ${
                isActive
                  ? 'bg-blue-700 text-white'
                  : 'text-blue-100/85 hover:bg-white/10 hover:text-white'
              }`}
            >
              <span className="flex items-center gap-3 whitespace-nowrap">
                <Icon className="h-4 w-4 shrink-0" />
                {item.label}
              </span>
              {item.badge !== undefined && (
                <span className="rounded-md bg-red-600 px-1.5 py-0.5 font-mono text-xs font-semibold text-white tabular-nums">
                  {item.badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="border-t border-white/10 p-4">
        <div className="rounded-lg bg-white/5 px-3.5 py-3">
          <p className="truncate text-sm font-semibold text-white">
            {profile.firstName} {profile.lastName}
          </p>
          <p className="mt-0.5 text-xs text-blue-200">
            {ROLE_LABELS[profile.role]} · {LOCATION_LABELS[profile.locationId]}
          </p>
          <p className="mt-1 font-mono text-xs text-blue-300 tabular-nums">{profile.matricule}</p>
        </div>

        <button
          type="button"
          onClick={() => void logout()}
          className="mt-3 flex w-full items-center justify-center gap-2 rounded-lg border border-white/15 px-3 py-2 text-xs font-medium text-blue-100 transition-colors hover:bg-red-600 hover:border-red-600 hover:text-white"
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
      <aside className="no-print fixed inset-y-0 left-0 z-30 hidden w-[260px] lg:block">
        {renderSidebarContent()}
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="no-print fixed inset-0 z-40 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-900/50"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="relative z-50 w-[260px] max-w-[85vw]">{renderSidebarContent()}</aside>
        </div>
      )}

      <div className="flex min-h-screen flex-col lg:pl-[260px]">
        <header className="no-print sticky top-0 z-20 flex h-16 items-center justify-between gap-4 border-b border-slate-200 bg-white px-4 sm:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="rounded-lg border border-slate-200 p-2 text-slate-700 hover:bg-slate-50 lg:hidden"
              aria-label="Ouvrir le menu"
            >
              <Menu className="h-5 w-5" />
            </button>
            <h1 className="truncate text-lg font-bold text-slate-900">{currentTitle}</h1>
          </div>

          <div className="flex items-center gap-4 text-xs text-slate-600 shrink-0">
            <span className="hidden sm:inline font-medium text-slate-700">
              {LOCATION_LABELS[profile.locationId]}
            </span>
            <span className="hidden sm:inline text-slate-300" aria-hidden="true">
              ·
            </span>
            <span className="font-mono tabular-nums text-slate-600">
              {clock} (Abidjan)
            </span>
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1280px] flex-1 p-4 sm:p-6">{children}</main>
      </div>
    </div>
  );
};
