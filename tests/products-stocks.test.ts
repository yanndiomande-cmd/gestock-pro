import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { Timestamp } from 'firebase/firestore';
import * as XLSX from 'xlsx';
import { Product, StockLevel } from '../src/types';
import { parseArticlesImportWorkbook } from '../src/utils/articlesExport';
import { extractReadableErrorMessage } from '../src/utils/format';
import {
  buildIndependentSiteStocksSummary,
  buildProductLookupMaps,
  buildStockLookupMap,
  canUserManageCatalogAndCategories,
  canUserViewLocationStock,
  computeAuthorizedTotalStock,
  computeMinThresholdFromFormula,
  computeValidatedStockBalance,
  evaluateStockAlertStatus,
  formatArticleReference,
  getAuthorizedLocationsForStockView,
  resolveProductForStock,
  sanitizeStockSnapshotFields,
  STOCK_ALERT_LABELS,
  validateConfigurableThresholds,
} from '../src/utils/stockGuards';

function makeMockProduct(overrides: Partial<Product> = {}): Product {
  return {
    id: 'prod_001',
    reference: 'ART-00001',
    name: 'Carton papier A4 80g',
    characteristics: 'Ramette 500 feuilles x 5, blanc extra',
    category: 'Fournitures bureau',
    unit: 'carton',
    purchasePrice: 12000,
    sellingPrice: 15500,
    minStockThreshold: 10,
    maxStockThreshold: 60,
    barcode: '6291041500213',
    imageUrl: null,
    isActive: true,
    createdBy: 'uid-manager',
    createdAt: Timestamp.now(),
    updatedAt: Timestamp.now(),
    ...overrides,
  };
}

describe('GESTOCK PRO — Gestion des Articles, Catégories, Seuils & Anti-Stock Négatif', () => {
  test('Références automatiques ART-000001 (6 chiffres) et champs complets article', () => {
    const refs = [1, 14, 1234].map((n) => formatArticleReference(n));
    assert.deepEqual(refs, ['ART-000001', 'ART-000014', 'ART-001234']);
    for (const r of refs) {
      assert.match(r, /^ART-[0-9]{6}$/);
      assert.match(r, /^ART-[0-9]{5,}$/);
    }

    const p = makeMockProduct({ reference: formatArticleReference(1) });
    assert.equal(p.reference, 'ART-000001');
    assert.equal(p.characteristics, 'Ramette 500 feuilles x 5, blanc extra');
    assert.equal(p.barcode, '6291041500213');
    assert.equal(p.purchasePrice, 12000);
    assert.equal(p.sellingPrice, 15500);
    assert.equal(p.isActive, true);
  });

  test('Formule qteMin configurable (défaut qteMax - 3 anti-négatif + mode personnalisé)', () => {
    assert.equal(computeMinThresholdFromFormula(10), 7);
    assert.equal(computeMinThresholdFromFormula(2), 0); // garde-fou anti-valeur négative
    assert.equal(computeMinThresholdFromFormula(null), 0);
    assert.equal(computeMinThresholdFromFormula(20, 5), 15);

    assert.deepEqual(
      validateConfigurableThresholds(0, 10, { formulaMode: 'max_minus_offset', formulaOffset: 3 }),
      { min: 7, max: 10, formulaMode: 'max_minus_offset', formulaOffset: 3 }
    );
    assert.deepEqual(
      validateConfigurableThresholds(0, 2, { formulaMode: 'max_minus_offset', formulaOffset: 3 }),
      { min: 0, max: 2, formulaMode: 'max_minus_offset', formulaOffset: 3 }
    );
    assert.deepEqual(validateConfigurableThresholds(0, null), {
      min: 0,
      max: null,
      formulaMode: 'custom',
      formulaOffset: 3,
    });
    assert.deepEqual(validateConfigurableThresholds(8, 50), {
      min: 8,
      max: 50,
      formulaMode: 'custom',
      formulaOffset: 3,
    });
    assert.deepEqual(validateConfigurableThresholds(5, 0), {
      min: 5,
      max: null,
      formulaMode: 'custom',
      formulaOffset: 3,
    });

    assert.throws(() => validateConfigurableThresholds(-1, 20), /seuil minimum/i);
    assert.throws(() => validateConfigurableThresholds(5, -3), /seuil maximum/i);
    assert.throws(() => validateConfigurableThresholds(20, 10), /inférieur au seuil minimum/i);
  });

  test('Détection des 5 états d’alerte : rupture, sous min, stock faible, normal, supérieur au max', () => {
    assert.equal(evaluateStockAlertStatus(0, 10, 60), 'rupture');
    assert.equal(evaluateStockAlertStatus(-2, 10, 60), 'rupture');
    assert.equal(evaluateStockAlertStatus(9, 10, 60), 'sous_seuil_min');
    assert.equal(evaluateStockAlertStatus(4, 10, 60), 'sous_seuil_min');
    assert.equal(evaluateStockAlertStatus(10, 10, 60), 'stock_faible');
    assert.equal(evaluateStockAlertStatus(12, 10, 60), 'stock_faible');
    assert.equal(evaluateStockAlertStatus(15, 10, 60), 'normal');
    assert.equal(evaluateStockAlertStatus(60, 10, 60), 'normal');
    assert.equal(evaluateStockAlertStatus(61, 10, 60), 'surstock_max');
    assert.equal(evaluateStockAlertStatus(250, 10, null), 'normal');

    assert.equal(STOCK_ALERT_LABELS.normal, 'Stock normal');
    assert.equal(STOCK_ALERT_LABELS.stock_faible, 'Stock faible');
    assert.equal(STOCK_ALERT_LABELS.sous_seuil_min, 'Stock sous le minimum');
    assert.equal(STOCK_ALERT_LABELS.rupture, 'Rupture');
    assert.equal(STOCK_ALERT_LABELS.surstock_max, 'Stock supérieur au maximum');
  });

  test('Stocks indépendants par emplacement : existence au dépôt sans boutiques + RBAC par rôle/site', () => {
    const product = makeMockProduct();
    const stocks: StockLevel[] = [
      {
        id: 'depot_principal_prod_001',
        locationId: 'depot_principal',
        productId: 'prod_001',
        productReference: 'ART-00001',
        productName: product.name,
        quantity: 42,
        reservedQuantity: 3,
        lastTransferId: null,
        updatedAt: Timestamp.now(),
      },
      {
        id: 'boutique_2_prod_001',
        locationId: 'boutique_2',
        productId: 'prod_001',
        productReference: 'ART-00001',
        productName: product.name,
        quantity: 75,
        reservedQuantity: 0,
        lastTransferId: null,
        updatedAt: Timestamp.now(),
      },
    ];

    // Manager & Super Admin voient les 3 emplacements indépendamment (boutique_1 à 0)
    const managerSummary = buildIndependentSiteStocksSummary(product, stocks, {
      role: 'manager',
      locationId: 'all',
    });
    assert.equal(managerSummary[0].locationId, 'depot_principal');
    assert.equal(managerSummary[0].quantity, 42);
    assert.equal(managerSummary[0].alertKind, 'normal');
    assert.equal(managerSummary[0].authorized, true);

    assert.equal(managerSummary[1].locationId, 'boutique_1');
    assert.equal(managerSummary[1].quantity, 0);
    assert.equal(managerSummary[1].alertKind, 'rupture');
    assert.equal(managerSummary[1].authorized, true);

    assert.equal(managerSummary[2].locationId, 'boutique_2');
    assert.equal(managerSummary[2].quantity, 75);
    assert.equal(managerSummary[2].alertKind, 'surstock_max');
    assert.equal(managerSummary[2].authorized, true);

    // Vendeur Principal Boutique 1 ne voit ni le dépôt ni Boutique 2
    const vb1Summary = buildIndependentSiteStocksSummary(product, stocks, {
      role: 'vendeur_principal',
      locationId: 'boutique_1',
    });
    assert.equal(vb1Summary[0].authorized, false);
    assert.equal(vb1Summary[0].quantity, 0);
    assert.equal(vb1Summary[1].authorized, true);
    assert.equal(vb1Summary[2].authorized, false);
    assert.equal(vb1Summary[2].quantity, 0);

    // Vendeur Dépôt ne voit que le Dépôt Principal
    assert.deepEqual(
      getAuthorizedLocationsForStockView({ role: 'vendeur_depot', locationId: 'depot_principal' }),
      ['depot_principal']
    );
    assert.equal(canUserViewLocationStock({ role: 'vendeur_depot', locationId: 'depot_principal' }, 'boutique_1'), false);

    // Permissions gestion catalogue & catégories
    assert.equal(canUserManageCatalogAndCategories({ role: 'super_admin' }), true);
    assert.equal(canUserManageCatalogAndCategories({ role: 'manager' }), true);
    assert.equal(canUserManageCatalogAndCategories({ role: 'vendeur_principal' }), false);
    assert.equal(canUserManageCatalogAndCategories({ role: 'vendeur_depot' }), false);

    // Stock total multi-sites vs périmètre vendeur
    assert.equal(
      computeAuthorizedTotalStock(product.id, stocks, { role: 'manager', locationId: 'all' }),
      117
    );
    assert.equal(
      computeAuthorizedTotalStock(product.id, stocks, {
        role: 'vendeur_depot',
        locationId: 'depot_principal',
      }),
      42
    );
    assert.equal(
      computeAuthorizedTotalStock(product.id, stocks, {
        role: 'vendeur_principal',
        locationId: 'boutique_2',
      }),
      75
    );
  });

  test('Import Excel d’articles : validation des lignes et calcul qteMin = max(0, qteMax - 3)', () => {
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet([
      {
        nomART: 'Clavier Sans Fil Pro',
        caractART: 'AZERTY, Bluetooth + USB',
        catART: 'Informatique',
        unite: 'unité',
        prixACHT: 9500,
        prixVENT: 14500,
        qteMax: 15,
        qteMin: '',
        formuleMin: 'AUTO',
        ecartFormule: 3,
        stockInitialDepot: 10,
        statut: 'Actif',
      },
      {
        nomART: 'Souris Compacte',
        caractART: 'Optique',
        catART: 'Informatique',
        prixACHT: 3000,
        prixVENT: 5000,
        qteMax: 2,
        qteMin: '',
        formuleMin: 'AUTO',
        stockInitialDepot: 2,
      },
      {
        nomART: 'Article Invalide Prix',
        catART: 'Divers',
        prixACHT: -500,
        prixVENT: 1000,
      },
    ]);
    XLSX.utils.book_append_sheet(wb, ws, 'Articles');
    const buffer = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;

    const result = parseArticlesImportWorkbook(buffer, 'Général');
    assert.equal(result.validRows.length, 2);
    assert.equal(result.errors.length, 1);

    assert.equal(result.validRows[0].name, 'Clavier Sans Fil Pro');
    assert.equal(result.validRows[0].minStockThreshold, 12); // 15 - 3
    assert.equal(result.validRows[0].maxStockThreshold, 15);
    assert.equal(result.validRows[0].minStockFormula, 'max_minus_offset');
    assert.equal(result.validRows[0].initialDepotQuantity, 10);

    // Protection anti-négatif : qteMax=2 => qteMin = max(0, 2 - 3) = 0
    assert.equal(result.validRows[1].minStockThreshold, 0);
  });

  test('Blocage strict du stock négatif sans autorisation explicite Super Admin', () => {
    // Opérations normales (>= 0) toujours autorisées
    assert.equal(
      computeValidatedStockBalance({
        currentQuantity: 10,
        delta: -10,
        actorRole: 'vendeur_principal',
        operation: 'vente',
      }),
      0
    );

    // Vente ne peut JAMAIS rendre le stock négatif, même pour Super Admin avec override
    assert.throws(
      () =>
        computeValidatedStockBalance({
          currentQuantity: 3,
          delta: -5,
          actorRole: 'super_admin',
          operation: 'vente',
          allowNegativeOverride: true,
          explicitAuthorizationReason: 'Tentative sur vente',
        }),
      /négatif/i
    );

    // Transfert ne peut JAMAIS rendre le stock négatif
    assert.throws(
      () =>
        computeValidatedStockBalance({
          currentQuantity: 4,
          delta: -6,
          actorRole: 'manager',
          operation: 'transfert_sortie',
        }),
      /négatif/i
    );

    // Manager / Vendeur ne peuvent JAMAIS autoriser un stock négatif sur ajustement
    assert.throws(
      () =>
        computeValidatedStockBalance({
          currentQuantity: 2,
          delta: -5,
          actorRole: 'manager',
          operation: 'ajustement',
          allowNegativeOverride: true,
          explicitAuthorizationReason: 'Correction manager',
        }),
      /autorisation explicite du Super Administrateur/i
    );

    // Super Admin bloqué sans case d'autorisation ou sans motif valide (>= 5 caractères)
    assert.throws(
      () =>
        computeValidatedStockBalance({
          currentQuantity: 2,
          delta: -5,
          actorRole: 'super_admin',
          operation: 'ajustement',
          allowNegativeOverride: false,
          explicitAuthorizationReason: 'Raison valide',
        }),
      /autorisation explicite/i
    );
    assert.throws(
      () =>
        computeValidatedStockBalance({
          currentQuantity: 2,
          delta: -5,
          actorRole: 'super_admin',
          operation: 'ajustement',
          allowNegativeOverride: true,
          explicitAuthorizationReason: 'ok',
        }),
      /autorisation explicite/i
    );

    // Super Admin autorisé uniquement avec override explicite + motif >= 5 caractères
    const authorizedBalance = computeValidatedStockBalance({
      currentQuantity: 2,
      delta: -5,
      actorRole: 'super_admin',
      operation: 'ajustement',
      allowNegativeOverride: true,
      explicitAuthorizationReason: 'Régularisation livraison en cours',
    });
    assert.equal(authorizedBalance, -3);
  });

  test('Cohérence firestore.rules et firebase-blueprint.json pour catégories, articles et anti-stock négatif', () => {
    const rules = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf-8');
    const blueprint = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'firebase-blueprint.json'), 'utf-8')
    ) as { entities: Record<string, { properties: Record<string, unknown> }>; firestore: Record<string, unknown> };

    // Règles catégories
    assert.match(rules, /match \/categories\/\{categoryId\}[\s\S]*?isSuperAdmin\(\) \|\| isManager\(\)/);
    assert.match(rules, /match \/categories\/\{categoryId\}[\s\S]*?allow delete: if false;/);

    // Champs articles étendus
    assert.match(rules, /function isValidProduct\(data\)[\s\S]*?characteristics/);
    assert.match(rules, /function isValidProduct\(data\)[\s\S]*?maxStockThreshold/);
    assert.match(rules, /function isValidProduct\(data\)[\s\S]*?minStockFormula/);
    assert.match(rules, /function isValidProduct\(data\)[\s\S]*?minStockOffset/);
    assert.match(rules, /function isValidProduct\(data\)[\s\S]*?barcode/);

    // Garde-fou Firestore anti-stock négatif sans Super Admin
    assert.match(rules, /match \/stocks\/\{stockId\}[\s\S]*?\(incoming\(\)\.quantity >= 0 \|\| isSuperAdmin\(\)\)/);
    assert.match(rules, /match \/stocks\/\{stockId\}[\s\S]*?existsAfter/);
    assert.match(rules, /match \/stock_movements\/\{movementId\}[\s\S]*?\(\(incoming\(\)\.balanceBefore >= 0 && incoming\(\)\.balanceAfter >= 0\) \|\| isSuperAdmin\(\)\)/);

    // Blueprint synchronisé (collections articles + legacy products)
    assert.ok(blueprint.entities.Category);
    assert.ok(blueprint.firestore['/categories/{categoryId}']);
    assert.ok(blueprint.firestore['/articles/{productId}']);
    assert.match(rules, /match \/articles\/\{productId\}[\s\S]*?allow list: if isSuperAdmin\(\) \|\| isActiveUser\(\);/);
    assert.match(rules, /match \/stocks\/\{stockId\}[\s\S]*?existsAfter\(\/databases\/\$\(database\)\/documents\/articles\//);
    assert.match(rules, /match \/boutique_targets\/\{targetId\}[\s\S]*?exists\(\/databases\/\$\(database\)\/documents\/articles\//);
    assert.ok(blueprint.entities.Product.properties.characteristics);
    assert.ok(blueprint.entities.Product.properties.maxStockThreshold);
    assert.ok(blueprint.entities.Product.properties.minStockFormula);
    assert.ok(blueprint.entities.Product.properties.minStockOffset);
    assert.ok(blueprint.entities.Product.properties.barcode);
  });

  test('Persistance Firestore pure : collection "articles", addDoc, onSnapshot temps réel et zéro localStorage', () => {
    const serviceSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/services/firestoreService.ts'),
      'utf-8'
    );
    const hookSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/hooks/useGestockData.ts'),
      'utf-8'
    );
    const firebaseInitSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/lib/firebase.ts'),
      'utf-8'
    );

    // 1. Aucun stockage volatile localStorage / sessionStorage dans src/
    const walkTsFiles = (dir: string): string[] => {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      const files: string[] = [];
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) files.push(...walkTsFiles(full));
        else if (/\.(ts|tsx)$/.test(entry.name)) files.push(full);
      }
      return files;
    };
    const srcFiles = walkTsFiles(path.resolve(process.cwd(), 'src'));
    for (const filePath of srcFiles) {
      const content = fs.readFileSync(filePath, 'utf-8');
      assert.doesNotMatch(content, /\blocalStorage\b|\bsessionStorage\b/, `Stockage navigateur interdit détecté dans ${filePath}`);
    }

    // 2. Création d'articles et écritures via addDoc dans la collection "articles"
    assert.match(serviceSource, /addDoc\(\s*collection\(\s*db\s*,\s*['"]articles['"]\s*\)/);
    assert.match(serviceSource, /addDoc\(\s*collection\(\s*db\s*,\s*['"]categories['"]\s*\)/);
    assert.match(serviceSource, /addDoc\(\s*collection\(\s*db\s*,\s*['"]stock_movements['"]\s*\)/);
    assert.match(serviceSource, /addDoc\(\s*collection\(\s*db\s*,\s*['"]finances['"]\s*\)/);
    assert.match(serviceSource, /addDoc\(\s*collection\(\s*db\s*,\s*['"]audit_logs['"]\s*\)/);

    // 3. Synchronisation temps réel au chargement via onSnapshot sur "articles" et cycle de vie stable
    assert.match(hookSource, /onSnapshot\(\s*collection\(\s*db\s*,\s*['"]articles['"]\s*\)/);
    assert.match(hookSource, /\[\s*profileUid\s*,\s*profileRole\s*,\s*profileLocation\s*,\s*profileActive\s*\]/);

    // 4. Persistance IndexedDB Firestore et persistance Auth locale configurées
    assert.match(firebaseInitSource, /persistentLocalCache/);
    assert.match(firebaseInitSource, /browserLocalPersistence/);

    // 5. Stock initial Dépôt créé systématiquement + mise à jour synchronisée + Entrée de stock multi-sites
    assert.match(serviceSource, /const stockId = `depot_principal_\$\{productId\}`;\s*await setDoc\(doc\(db, 'stocks', stockId\)/);
    assert.match(serviceSource, /export async function addStockEntry/);
    assert.match(serviceSource, /batch\.update\(stockRefs\[idx\],\s*\{\s*productName:\s*name/);
    const articlesPageSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/pages/ArticlesPage.tsx'),
      'utf-8'
    );
    assert.match(articlesPageSource, /Entrée de stock/);
    assert.match(articlesPageSource, /addStockEntry\(/);
  });

  test('Fiabilisation stocks : normalisation champs manquants/NaN, priorité ID canonique et extraction erreur lisible', () => {
    // 1. sanitizeStockSnapshotFields résiste aux documents partiels / undefined / NaN
    assert.deepEqual(sanitizeStockSnapshotFields(undefined), {
      quantity: 0,
      reservedQuantity: 0,
      lastTransferId: null,
    });
    assert.deepEqual(
      sanitizeStockSnapshotFields({
        quantity: Number.NaN,
        reservedQuantity: -4,
        lastTransferId: 'invalid id with spaces',
      }),
      {
        quantity: 0,
        reservedQuantity: 0,
        lastTransferId: null,
      }
    );
    assert.deepEqual(
      sanitizeStockSnapshotFields({
        quantity: 2.6,
        reservedQuantity: 1.2,
        lastTransferId: 'trf_2026_00001',
      }),
      {
        quantity: 3,
        reservedQuantity: 1,
        lastTransferId: 'trf_2026_00001',
      }
    );

    // 2. buildStockLookupMap privilégie toujours l'ID canonique ${locationId}_${productId}
    const canonical: StockLevel = {
      id: 'depot_principal_riz_id',
      locationId: 'depot_principal',
      productId: 'riz_id',
      productReference: 'ART-000002',
      productName: 'Riz',
      quantity: 1,
      reservedQuantity: 0,
      lastTransferId: null,
      updatedAt: Timestamp.now(),
    };
    const orphanLaterZero: StockLevel = {
      ...canonical,
      id: 'legacy_random_doc_id',
      quantity: 0,
    };
    const lookup = buildStockLookupMap([canonical, orphanLaterZero]);
    assert.equal(lookup.get('depot_principal_riz_id')?.quantity, 1);
    assert.equal(lookup.get('depot_principal_riz_id')?.id, 'depot_principal_riz_id');

    // Si seul un doc non canonique existe avant, il est remplacé dès que le canonique arrive
    const lookupReverse = buildStockLookupMap([orphanLaterZero, canonical]);
    assert.equal(lookupReverse.get('depot_principal_riz_id')?.quantity, 1);

    // 3. extractReadableErrorMessage décode proprement les JSON handleFirestoreError
    const permErr = new Error(
      JSON.stringify({
        error: 'Missing or insufficient permissions.',
        operationType: 'write',
        path: 'stocks/depot_principal_riz',
      })
    );
    const msg = extractReadableErrorMessage(permErr, 'Erreur générique');
    assert.match(msg, /Permissions Firestore insuffisantes/i);
    assert.match(msg, /stocks\/depot_principal_riz/);

    assert.equal(
      extractReadableErrorMessage(new Error('Stock insuffisant'), 'Erreur générique'),
      'Stock insuffisant'
    );
    assert.equal(extractReadableErrorMessage('not-an-error', 'Erreur générique'), 'Erreur générique');
  });

  test('Alertes de stock : résolution dynamique du nom actuel depuis Articles (sans dépendre du nom figé dans stocks)', () => {
    const sucreArticle = makeMockProduct({
      id: 'art_sucre_id',
      reference: 'ART-000001',
      name: 'Sucre',
    });
    const { byId, byReference } = buildProductLookupMaps([sucreArticle]);

    // Cas 1 : correspondance directe par productId avec ancien nom figé "sucre test"
    const staleStockById: StockLevel = {
      id: 'depot_principal_art_sucre_id',
      locationId: 'depot_principal',
      productId: 'art_sucre_id',
      productReference: 'ART-000001',
      productName: 'sucre test',
      quantity: 1,
      reservedQuantity: 0,
      lastTransferId: null,
      updatedAt: Timestamp.now(),
    };
    const resolvedById = resolveProductForStock(staleStockById, byId, byReference);
    assert.equal(resolvedById?.name, 'Sucre');

    // Cas 2 : correspondance de secours par référence ART-000001 si l'ID stock diffère
    const staleStockByRef: StockLevel = {
      ...staleStockById,
      id: 'depot_principal_legacy_id',
      productId: 'legacy_sucre_id',
      productReference: 'art-000001',
    };
    const resolvedByRef = resolveProductForStock(staleStockByRef, byId, byReference);
    assert.equal(resolvedByRef?.name, 'Sucre');

    // Vérification statique que AlertesStockPage affiche r.displayName et propose la synchronisation
    const alertesSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/pages/AlertesStockPage.tsx'),
      'utf-8'
    );
    assert.match(alertesSource, /displayName:\s*product\?\.name\s*\|\|\s*stock\.productName/);
    assert.match(alertesSource, /\{r\.displayName\}/);
    assert.match(alertesSource, /syncStaleStockProductNames/);
  });

  test('Suppression d’article : règles Firestore (Manager/Super Admin), blocage stock réservé et bouton Supprimer', () => {
    const rules = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf-8');
    assert.match(
      rules,
      /match \/articles\/\{productId\}[\s\S]*?allow delete: if isValidId\(productId\) && \(isSuperAdmin\(\) \|\| isManager\(\)\);/
    );
    assert.match(
      rules,
      /match \/products\/\{productId\}[\s\S]*?allow delete: if isValidId\(productId\) && \(isSuperAdmin\(\) \|\| isManager\(\)\);/
    );
    assert.match(
      rules,
      /match \/stocks\/\{stockId\}[\s\S]*?allow delete: if isValidId\(stockId\)[\s\S]*?\(isSuperAdmin\(\) \|\| isManager\(\)\)[\s\S]*?reservedQuantity == 0/
    );
    assert.match(
      rules,
      /match \/boutique_targets\/\{targetId\}[\s\S]*?allow delete: if isValidId\(targetId\) && \(isSuperAdmin\(\) \|\| isManager\(\)\);/
    );

    const serviceSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/services/firestoreService.ts'),
      'utf-8'
    );
    assert.match(serviceSource, /export async function deleteProductWithCleanup/);
    assert.match(serviceSource, /totalReserved > 0/);
    assert.match(serviceSource, /PRODUCT_DELETED/);

    const articlesPageSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/pages/ArticlesPage.tsx'),
      'utf-8'
    );
    assert.match(articlesPageSource, /deleteProductWithCleanup/);
    assert.match(articlesPageSource, /Supprimer/);
    assert.match(articlesPageSource, /Supprimer cet article \?/);
  });
});

