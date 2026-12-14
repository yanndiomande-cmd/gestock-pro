import { useEffect, useState } from 'react';
import {
  collection,
  limit,
  onSnapshot,
  orderBy,
  query,
  where,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import {
  AuditLog,
  BoutiqueTarget,
  Category,
  DailyReport,
  FinanceEntry,
  InventoryRecord,
  LocationInfo,
  Product,
  Sale,
  StaffInvite,
  StockLevel,
  StockMovement,
  Transfer,
  UserProfile,
} from '../types';
import { toDate } from '../utils/format';

function sortByCreatedAtDesc<T extends { createdAt?: unknown }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => {
    const ta = toDate(a.createdAt as never)?.getTime() ?? 0;
    const tb = toDate(b.createdAt as never)?.getTime() ?? 0;
    return tb - ta;
  });
}

export interface GestockDataState {
  locations: LocationInfo[];
  categories: Category[];
  products: Product[];
  stocks: StockLevel[];
  movements: StockMovement[];
  transfers: Transfer[];
  sales: Sale[];
  dailyReports: DailyReport[];
  finances: FinanceEntry[];
  users: UserProfile[];
  invites: StaffInvite[];
  auditLogs: AuditLog[];
  inventories: InventoryRecord[];
  boutiqueTargets: BoutiqueTarget[];
  loading: boolean;
  error: string | null;
}

export function useGestockData(profile: UserProfile | null): GestockDataState {
  const [locations, setLocations] = useState<LocationInfo[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [stocks, setStocks] = useState<StockLevel[]>([]);
  const [movements, setMovements] = useState<StockMovement[]>([]);
  const [transfers, setTransfers] = useState<Transfer[]>([]);
  const [sales, setSales] = useState<Sale[]>([]);
  const [dailyReports, setDailyReports] = useState<DailyReport[]>([]);
  const [finances, setFinances] = useState<FinanceEntry[]>([]);
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [invites, setInvites] = useState<StaffInvite[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [inventories, setInventories] = useState<InventoryRecord[]>([]);
  const [boutiqueTargets, setBoutiqueTargets] = useState<BoutiqueTarget[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const profileUid = profile?.uid ?? null;
  const profileRole = profile?.role ?? null;
  const profileLocation = profile?.locationId ?? null;
  const profileActive = profile?.isActive ?? false;

  useEffect(() => {
    if (!profileUid || !profileRole || !profileLocation || !profileActive) {
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    const unsubs: Array<() => void> = [];

    const isGlobal = profileRole === 'super_admin' || profileRole === 'manager';
    const scopedLocation =
      profileRole === 'vendeur_depot' ? 'depot_principal' : profileLocation;

    const requiredStreams = new Set([
      'locations',
      'categories',
      'articles',
      'stocks',
      'sales',
      'finances',
    ]);
    const readyStreams = new Set<string>();
    const markReady = (stream: string) => {
      readyStreams.add(stream);
      if (Array.from(requiredStreams).every((key) => readyStreams.has(key))) {
        setLoading(false);
      }
    };

    const recordError = (err: unknown, path: string) => {
      markReady(path);
      try {
        handleFirestoreError(err, OperationType.LIST, path);
      } catch (wrapped) {
        setError(wrapped instanceof Error ? wrapped.message : String(wrapped));
      }
    };

    // 1. Locations (Firestore onSnapshot)
    unsubs.push(
      onSnapshot(
        collection(db, 'locations'),
        (snap) => {
          setLocations(
            snap.docs.map((d) => ({ ...(d.data() as LocationInfo), id: d.id as LocationInfo['id'] }))
          );
          markReady('locations');
        },
        (err) => recordError(err, 'locations')
      )
    );

    // 2. Categories (Firestore onSnapshot)
    unsubs.push(
      onSnapshot(
        collection(db, 'categories'),
        (snap) => {
          const list = snap.docs.map((d) => ({ ...(d.data() as Omit<Category, 'id'>), id: d.id }));
          setCategories(list.sort((a, b) => a.name.localeCompare(b.name, 'fr')));
          markReady('categories');
        },
        (err) => recordError(err, 'categories')
      )
    );

    // 3. Articles (collection principale "articles" via onSnapshot + fusion héritée "products" si présente)
    let articlesList: Product[] = [];
    let legacyProductsList: Product[] = [];
    const syncMergedArticles = () => {
      const merged = new Map<string, Product>();
      for (const item of legacyProductsList) merged.set(item.id, item);
      for (const item of articlesList) merged.set(item.id, item);
      setProducts(sortByCreatedAtDesc(Array.from(merged.values())));
    };

    unsubs.push(
      onSnapshot(
        collection(db, 'articles'),
        (snap) => {
          articlesList = snap.docs.map((d) => ({
            ...(d.data({ serverTimestamps: 'estimate' }) as Omit<Product, 'id'>),
            id: d.id,
          }));
          syncMergedArticles();
          markReady('articles');
        },
        (err) => recordError(err, 'articles')
      )
    );

    unsubs.push(
      onSnapshot(
        collection(db, 'products'),
        (snap) => {
          legacyProductsList = snap.docs.map((d) => ({
            ...(d.data({ serverTimestamps: 'estimate' }) as Omit<Product, 'id'>),
            id: d.id,
          }));
          syncMergedArticles();
        },
        () => {
          // Legacy products collection is optional
        }
      )
    );

    // 4. Stocks (RBAC scoped via onSnapshot)
    const stocksQuery = isGlobal
      ? collection(db, 'stocks')
      : query(collection(db, 'stocks'), where('locationId', '==', scopedLocation));
    unsubs.push(
      onSnapshot(
        stocksQuery,
        (snap) => {
          setStocks(
            snap.docs.map((d) => ({
              ...(d.data({ serverTimestamps: 'estimate' }) as Omit<StockLevel, 'id'>),
              id: d.id,
            }))
          );
          markReady('stocks');
        },
        (err) => recordError(err, 'stocks')
      )
    );

    // 5. Stock Movements (RBAC scoped via onSnapshot)
    const movementsQuery = isGlobal
      ? query(collection(db, 'stock_movements'), orderBy('createdAt', 'desc'), limit(250))
      : query(collection(db, 'stock_movements'), where('locationId', '==', scopedLocation));
    unsubs.push(
      onSnapshot(
        movementsQuery,
        (snap) => {
          const list = snap.docs.map((d) => ({
            ...(d.data() as Omit<StockMovement, 'id'>),
            id: d.id,
          }));
          setMovements(sortByCreatedAtDesc(list).slice(0, 250));
        },
        (err) => recordError(err, 'stock_movements')
      )
    );

    // 6. Transfers (Super Admin, Manager, Vendeur Principal)
    if (profileRole !== 'vendeur_depot') {
      const transfersQuery = isGlobal
        ? query(collection(db, 'transfers'), orderBy('createdAt', 'desc'))
        : query(
            collection(db, 'transfers'),
            where('destinationLocationId', '==', profileLocation)
          );
      unsubs.push(
        onSnapshot(
          transfersQuery,
          (snap) => {
            const list = snap.docs.map((d) => ({
              ...(d.data() as Omit<Transfer, 'id'>),
              id: d.id,
            }));
            setTransfers(sortByCreatedAtDesc(list));
          },
          (err) => recordError(err, 'transfers')
        )
      );
    } else {
      setTransfers([]);
    }

    // 7. Sales (RBAC scoped via onSnapshot)
    const salesQuery = isGlobal
      ? query(collection(db, 'sales'), orderBy('createdAt', 'desc'))
      : query(collection(db, 'sales'), where('locationId', '==', scopedLocation));
    unsubs.push(
      onSnapshot(
        salesQuery,
        (snap) => {
          const list = snap.docs.map((d) => ({
            ...(d.data({ serverTimestamps: 'estimate' }) as Omit<Sale, 'id'>),
            id: d.id,
          }));
          setSales(sortByCreatedAtDesc(list));
          markReady('sales');
        },
        (err) => recordError(err, 'sales')
      )
    );

    // 7b. Daily Reports (RBAC scoped)
    const dailyReportsQuery = isGlobal
      ? query(collection(db, 'daily_reports'), orderBy('createdAt', 'desc'))
      : query(collection(db, 'daily_reports'), where('locationId', '==', scopedLocation));
    unsubs.push(
      onSnapshot(
        dailyReportsQuery,
        (snap) => {
          const list = snap.docs.map((d) => ({
            ...(d.data() as Omit<DailyReport, 'id'>),
            id: d.id,
          }));
          setDailyReports(sortByCreatedAtDesc(list));
        },
        (err) => recordError(err, 'daily_reports')
      )
    );

    // 8. Finances (RBAC scoped via onSnapshot)
    const financesQuery = isGlobal
      ? query(collection(db, 'finances'), orderBy('createdAt', 'desc'))
      : query(collection(db, 'finances'), where('locationId', '==', scopedLocation));
    unsubs.push(
      onSnapshot(
        financesQuery,
        (snap) => {
          const list = snap.docs.map((d) => ({
            ...(d.data({ serverTimestamps: 'estimate' }) as Omit<FinanceEntry, 'id'>),
            id: d.id,
          }));
          setFinances(sortByCreatedAtDesc(list));
          markReady('finances');
        },
        (err) => recordError(err, 'finances')
      )
    );

    // 9. Users & Staff Invites (Super Admin only — PII isolated)
    if (profileRole === 'super_admin') {
      unsubs.push(
        onSnapshot(
          collection(db, 'users'),
          (snap) => {
            const list = snap.docs.map((d) => d.data() as UserProfile);
            setUsers(sortByCreatedAtDesc(list));
          },
          (err) => recordError(err, 'users')
        )
      );
      unsubs.push(
        onSnapshot(
          collection(db, 'staff_invites'),
          (snap) => {
            const list = snap.docs.map((d) => ({
              ...(d.data() as Omit<StaffInvite, 'id'>),
              id: d.id,
            }));
            setInvites(sortByCreatedAtDesc(list));
          },
          (err) => recordError(err, 'staff_invites')
        )
      );
    } else {
      setUsers([]);
      setInvites([]);
    }

    // 10. Audit Logs (Super Admin, Manager, Vendeur Principal)
    if (profileRole !== 'vendeur_depot') {
      const auditQuery = isGlobal
        ? query(collection(db, 'audit_logs'), orderBy('createdAt', 'desc'), limit(300))
        : query(collection(db, 'audit_logs'), where('locationId', '==', profileLocation));
      unsubs.push(
        onSnapshot(
          auditQuery,
          (snap) => {
            const list = snap.docs.map((d) => ({
              ...(d.data() as Omit<AuditLog, 'id'>),
              id: d.id,
            }));
            setAuditLogs(sortByCreatedAtDesc(list).slice(0, 300));
          },
          (err) => recordError(err, 'audit_logs')
        )
      );
    } else {
      setAuditLogs([]);
    }

    // 11. Inventories (Super Admin, Manager, Vendeur Principal)
    if (profileRole !== 'vendeur_depot') {
      const invQuery = isGlobal
        ? query(collection(db, 'inventories'), orderBy('createdAt', 'desc'))
        : query(collection(db, 'inventories'), where('locationId', '==', profileLocation));
      unsubs.push(
        onSnapshot(
          invQuery,
          (snap) => {
            const list = snap.docs.map((d) => ({
              ...(d.data() as Omit<InventoryRecord, 'id'>),
              id: d.id,
            }));
            setInventories(sortByCreatedAtDesc(list));
          },
          (err) => recordError(err, 'inventories')
        )
      );
    } else {
      setInventories([]);
    }

    // 12. Boutique Targets (Super Admin, Manager, Vendeur Principal)
    if (profileRole !== 'vendeur_depot') {
      const targetsQuery = isGlobal
        ? collection(db, 'boutique_targets')
        : query(
            collection(db, 'boutique_targets'),
            where('locationId', '==', profileLocation)
          );
      unsubs.push(
        onSnapshot(
          targetsQuery,
          (snap) => {
            setBoutiqueTargets(
              snap.docs.map((d) => ({
                ...(d.data() as Omit<BoutiqueTarget, 'id'>),
                id: d.id,
              }))
            );
          },
          (err) => recordError(err, 'boutique_targets')
        )
      );
    } else {
      setBoutiqueTargets([]);
    }

    return () => {
      unsubs.forEach((unsub) => unsub());
    };
  }, [profileUid, profileRole, profileLocation, profileActive]);

  return {
    locations,
    categories,
    products,
    stocks,
    movements,
    transfers,
    sales,
    dailyReports,
    finances,
    users,
    invites,
    auditLogs,
    inventories,
    boutiqueTargets,
    loading,
    error,
  };
}
