/**
 * 支出管理特化 家計簿アプリ - Google Apps Script バックエンド
 *
 * 【初回セットアップ】
 * 1. Googleスプレッドシートを開き、「拡張機能」→「Apps Script」にこのコードを貼り付け
 * 2. 関数選択で `setup` を選んで実行（3シートと ScriptProperties の API_TOKEN を自動作成）
 * 3. 実行ログに表示された API_TOKEN を控える
 * 4. 「デプロイ」→「新しいデプロイ」→ 種類:「ウェブアプリ」
 *    - 次のユーザーとして実行: 自分
 *    - アクセスできるユーザー: 全員
 */

const TIMEZONE = 'Asia/Tokyo';
const PROP_API_TOKEN = 'API_TOKEN';

const SHEET_NAMES = {
  CONFIG: 'config',
  CATEGORIES: 'categories',
  EXPENSES: 'expenses',
};

const DEFAULT_CONFIG = [
  ['monthly_budget', 150000],
  ['currency', 'JPY'],
];

const DEFAULT_CATEGORIES = [
  ['食費', 40000, '#34D399', 1, true],
  ['日用品', 15000, '#60A5FA', 2, true],
  ['外食・交際費', 25000, '#F472B6', 3, true],
  ['交通費', 10000, '#38BDF8', 4, true],
  ['趣味・娯楽', 15000, '#A78BFA', 5, true],
  ['自己投資・書籍', 10000, '#FBBF24', 6, true],
  ['固定費・サブスク', 25000, '#FB923C', 7, true],
  ['その他', 10000, '#94A3B8', 8, true],
];

const EXPENSES_HEADERS = [
  'date',
  'amount',
  'category',
  'merchant',
  'payment',
  'source',
  'memo',
  'id',
  'created_at',
];

const VALID_SOURCES = {
  receipt: true,
  card: true,
  manual: true,
};

/**
 * 初期セットアップ（既存データを壊さず不足シート・初期値・API_TOKENを作成）
 */
function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  // 1. config シート
  let configSheet = ss.getSheetByName(SHEET_NAMES.CONFIG);
  if (!configSheet) {
    configSheet = ss.insertSheet(SHEET_NAMES.CONFIG);
  }
  if (configSheet.getLastRow() === 0) {
    configSheet.getRange(1, 1, 1, 2).setValues([['key', 'value']]);
    configSheet.getRange(2, 1, DEFAULT_CONFIG.length, 2).setValues(DEFAULT_CONFIG);
    configSheet.setFrozenRows(1);
  } else {
    const existingKeys = {};
    const values = configSheet.getDataRange().getValues();
    for (let i = 1; i < values.length; i++) {
      const k = String(values[i][0] || '').trim();
      if (k) existingKeys[k] = true;
    }
    const missing = DEFAULT_CONFIG.filter(function (row) {
      return !existingKeys[row[0]];
    });
    if (missing.length > 0) {
      configSheet
        .getRange(configSheet.getLastRow() + 1, 1, missing.length, 2)
        .setValues(missing);
    }
  }

  // 2. categories シート
  let catSheet = ss.getSheetByName(SHEET_NAMES.CATEGORIES);
  if (!catSheet) {
    catSheet = ss.insertSheet(SHEET_NAMES.CATEGORIES);
  }
  if (catSheet.getLastRow() === 0) {
    catSheet.getRange(1, 1, 1, 5).setValues([['name', 'budget', 'color', 'sort_order', 'active']]);
    catSheet.getRange(2, 1, DEFAULT_CATEGORIES.length, 5).setValues(DEFAULT_CATEGORIES);
    catSheet.getRange('B:B').setNumberFormat('#,##0');
    catSheet.setFrozenRows(1);
  }

  // 3. expenses シート
  let expSheet = ss.getSheetByName(SHEET_NAMES.EXPENSES);
  if (!expSheet) {
    expSheet = ss.insertSheet(SHEET_NAMES.EXPENSES);
  }
  if (expSheet.getLastRow() === 0) {
    expSheet.getRange(1, 1, 1, EXPENSES_HEADERS.length).setValues([EXPENSES_HEADERS]);
    expSheet.setFrozenRows(1);
  }
  // date列は書式なしテキスト(@)を強制維持、amount列は数値書式
  expSheet.getRange('A:A').setNumberFormat('@');
  expSheet.getRange('B:B').setNumberFormat('#,##0');
  expSheet.getRange('H:I').setNumberFormat('@');

  // 4. ScriptProperties に API_TOKEN を作成（未設定時のみ）
  const props = PropertiesService.getScriptProperties();
  let token = props.getProperty(PROP_API_TOKEN);
  if (!token) {
    token = generateToken_();
    props.setProperty(PROP_API_TOKEN, token);
    Logger.log('API_TOKEN を新規作成しました: ' + token);
  } else {
    Logger.log('既存の API_TOKEN を保持しました: ' + token);
  }

  Logger.log('セットアップ完了: config / categories / expenses シートの準備ができました。');
  return { ok: true, token: token };
}

/**
 * 現在の API_TOKEN をログに表示する補助関数
 */
function showApiToken() {
  const token = PropertiesService.getScriptProperties().getProperty(PROP_API_TOKEN);
  Logger.log('API_TOKEN: ' + (token || '(未設定: setup() を実行してください)'));
  return token;
}

/**
 * API_TOKEN を再生成する補助関数（漏洩時用）
 */
function regenerateApiToken() {
  const token = generateToken_();
  PropertiesService.getScriptProperties().setProperty(PROP_API_TOKEN, token);
  Logger.log('API_TOKEN を再生成しました: ' + token);
  return token;
}

/**
 * GET エンドポイント
 * 例: ?action=summary&month=2026-12&token=...(&includeAll=1)
 */
function doGet(e) {
  try {
    const params = (e && e.parameter) ? e.parameter : {};
    if (!verifyToken_(params.token)) {
      return jsonResponse_({ ok: false, error: 'UNAUTHORIZED', message: 'APIトークンが一致しません。' });
    }

    const action = String(params.action || 'summary').trim();
    const ss = SpreadsheetApp.getActiveSpreadsheet();

    if (action === 'summary') {
      const month = normalizeMonthParam_(params.month);
      const includeAll = parseBoolParam_(params.includeAll);
      const summary = buildSummary_(ss, month, includeAll);
      return jsonResponse_(summary);
    }

    return jsonResponse_({ ok: false, error: 'UNKNOWN_ACTION', message: '未対応のactionです: ' + action });
  } catch (err) {
    return jsonResponse_({
      ok: false,
      error: 'INTERNAL_ERROR',
      message: err && err.message ? err.message : String(err),
    });
  }
}

/**
 * POST エンドポイント（CORS回避のため text/plain;charset=utf-8 のJSONを受付）
 * action: bulk_add / add / update / delete
 */
function doPost(e) {
  let lock = null;
  try {
    const params = (e && e.parameter) ? e.parameter : {};
    const rawBody = e && e.postData && e.postData.contents ? e.postData.contents : '{}';
    let payload;
    try {
      payload = JSON.parse(rawBody);
    } catch (parseErr) {
      return jsonResponse_({ ok: false, error: 'INVALID_JSON', message: 'リクエストJSONの解析に失敗しました。' });
    }
    if (!payload || typeof payload !== 'object') {
      return jsonResponse_({ ok: false, error: 'INVALID_PAYLOAD', message: 'リクエストボディが不正です。' });
    }

    const token = payload.token || params.token;
    if (!verifyToken_(token)) {
      return jsonResponse_({ ok: false, error: 'UNAUTHORIZED', message: 'APIトークンが一致しません。' });
    }

    const action = String(payload.action || params.action || '').trim();
    const ss = SpreadsheetApp.getActiveSpreadsheet();

    // dryRun=true の bulk_add は読み取り専用のためロック不要
    if (action === 'bulk_add' && Boolean(payload.dryRun)) {
      const dryResult = handleBulkAdd_(ss, payload, true);
      return jsonResponse_(dryResult);
    }

    // 書き込み系は LockService で排他制御
    lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) {
      return jsonResponse_({
        ok: false,
        error: 'LOCK_TIMEOUT',
        message: '他の更新処理が実行中です。数秒後に再度お試しください。',
      });
    }

    if (action === 'bulk_add') {
      return jsonResponse_(handleBulkAdd_(ss, payload, false));
    }
    if (action === 'add') {
      return jsonResponse_(handleAdd_(ss, payload));
    }
    if (action === 'update') {
      return jsonResponse_(handleUpdate_(ss, payload));
    }
    if (action === 'delete') {
      return jsonResponse_(handleDelete_(ss, payload));
    }

    return jsonResponse_({ ok: false, error: 'UNKNOWN_ACTION', message: '未対応のactionです: ' + action });
  } catch (err) {
    return jsonResponse_({
      ok: false,
      error: 'INTERNAL_ERROR',
      message: err && err.message ? err.message : String(err),
    });
  } finally {
    if (lock) {
      try {
        lock.releaseLock();
      } catch (_) {
        // ignore
      }
    }
  }
}

/* ============================================================================
 * Action Handlers
 * ========================================================================== */

function handleBulkAdd_(ss, payload, dryRun) {
  const force = Boolean(payload.force);
  const month = normalizeMonthParam_(payload.month);
  const includeAll = payload.includeAll !== undefined ? Boolean(payload.includeAll) : true;

  let rawRows = [];
  if (Array.isArray(payload.items) && payload.items.length > 0) {
    rawRows = payload.items.map(function (item, idx) {
      return {
        line: idx + 1,
        raw: item,
        date: item && item.date,
        amount: item && item.amount,
        category: item && item.category,
        merchant: item && item.merchant,
        payment: item && item.payment,
        source: item && item.source,
        memo: item && item.memo,
      };
    });
  } else if (typeof payload.tsv === 'string' && payload.tsv.trim() !== '') {
    rawRows = parseTsvRows_(payload.tsv);
  } else {
    return {
      ok: false,
      error: 'EMPTY_INPUT',
      message: '登録するデータ（tsv または items）が空です。',
    };
  }

  // 月またぎクレカ明細に対応するため、expenses シート全体で既存重複キーを構築
  const allExpenses = loadAllExpenses_(ss);
  const existingKeys = {};
  for (let i = 0; i < allExpenses.length; i++) {
    existingKeys[allExpenses[i].fingerprint] = true;
  }

  const batchKeys = {};
  const toAdd = [];
  const skippedItems = [];
  const invalidItems = [];
  const previewItems = [];

  for (let i = 0; i < rawRows.length; i++) {
    const r = rawRows[i];
    const normalized = validateAndNormalizeItem_(r);

    if (!normalized.valid) {
      const inv = {
        line: r.line,
        date: String(r.date || ''),
        amount: String(r.amount === undefined || r.amount === null ? '' : r.amount),
        category: String(r.category || ''),
        merchant: String(r.merchant || ''),
        payment: String(r.payment || ''),
        source: String(r.source || ''),
        memo: String(r.memo || ''),
        reason: normalized.reason,
        status: 'invalid',
      };
      invalidItems.push(inv);
      previewItems.push(inv);
      continue;
    }

    const item = normalized.item;
    const key = buildDuplicateKey_(item.date, item.amount, item.merchant);
    const isExistingDup = Boolean(existingKeys[key]);
    const isBatchDup = Boolean(batchKeys[key]);

    if ((isExistingDup || isBatchDup) && !force) {
      const dupReason = isExistingDup ? 'DUPLICATE_EXISTING' : 'DUPLICATE_BATCH';
      const skipped = {
        line: r.line,
        date: item.date,
        amount: item.amount,
        category: item.category,
        merchant: item.merchant,
        payment: item.payment,
        source: item.source,
        memo: item.memo,
        reason: dupReason,
        status: isExistingDup ? 'duplicate_existing' : 'duplicate_batch',
      };
      skippedItems.push(skipped);
      previewItems.push(skipped);
      continue;
    }

    batchKeys[key] = true;
    toAdd.push(item);
    previewItems.push({
      line: r.line,
      date: item.date,
      amount: item.amount,
      category: item.category,
      merchant: item.merchant,
      payment: item.payment,
      source: item.source,
      memo: item.memo,
      reason: isExistingDup ? 'FORCED_EXISTING' : (isBatchDup ? 'FORCED_BATCH' : ''),
      status: (isExistingDup || isBatchDup) ? 'forced' : 'new',
    });
  }

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      totalCount: rawRows.length,
      validCount: toAdd.length,
      skippedCount: skippedItems.length,
      invalidCount: invalidItems.length,
      previewItems: previewItems,
      skippedItems: skippedItems,
      invalidItems: invalidItems,
    };
  }

  if (toAdd.length > 0) {
    const expSheet = getRequiredSheet_(ss, SHEET_NAMES.EXPENSES);
    const nowIso = formatNowIso_();
    const valuesToAppend = toAdd.map(function (item) {
      return [
        item.date,
        item.amount,
        item.category,
        item.merchant,
        item.payment,
        item.source,
        item.memo,
        generateExpenseId_(),
        nowIso,
      ];
    });
    const startRow = Math.max(2, expSheet.getLastRow() + 1);
    writeExpenseRows_(expSheet, startRow, valuesToAppend);
  }

  return {
    ok: true,
    dryRun: false,
    addedCount: toAdd.length,
    skippedCount: skippedItems.length,
    invalidCount: invalidItems.length,
    skippedItems: skippedItems,
    invalidItems: invalidItems,
    summary: buildSummary_(ss, month, includeAll),
  };
}

function handleAdd_(ss, payload) {
  const month = normalizeMonthParam_(payload.month);
  const includeAll = payload.includeAll !== undefined ? Boolean(payload.includeAll) : true;
  const input = payload.item || payload;

  const normalized = validateAndNormalizeItem_(input);
  if (!normalized.valid) {
    return {
      ok: false,
      error: 'VALIDATION_ERROR',
      message: normalized.reason,
    };
  }

  const expSheet = getRequiredSheet_(ss, SHEET_NAMES.EXPENSES);
  const item = normalized.item;
  const id = generateExpenseId_();
  const createdAt = formatNowIso_();
  const startRow = Math.max(2, expSheet.getLastRow() + 1);

  writeExpenseRows_(expSheet, startRow, [[
    item.date,
    item.amount,
    item.category,
    item.merchant,
    item.payment,
    item.source,
    item.memo,
    id,
    createdAt,
  ]]);

  return {
    ok: true,
    added: {
      id: id,
      rowIndex: startRow,
      date: item.date,
      amount: item.amount,
      category: item.category,
      merchant: item.merchant,
      payment: item.payment,
      source: item.source,
      memo: item.memo,
      createdAt: createdAt,
    },
    summary: buildSummary_(ss, month, includeAll),
  };
}

function handleUpdate_(ss, payload) {
  const month = normalizeMonthParam_(payload.month);
  const includeAll = payload.includeAll !== undefined ? Boolean(payload.includeAll) : true;
  const input = payload.item || payload;

  const normalized = validateAndNormalizeItem_(input);
  if (!normalized.valid) {
    return {
      ok: false,
      error: 'VALIDATION_ERROR',
      message: normalized.reason,
    };
  }

  const expSheet = getRequiredSheet_(ss, SHEET_NAMES.EXPENSES);
  const target = findTargetExpenseRow_(expSheet, payload.id, payload.rowIndex, payload.expectedFingerprint);
  if (!target.found) {
    return {
      ok: false,
      error: target.error,
      message: target.message,
    };
  }

  const item = normalized.item;
  // 直接ペースト行などで id / created_at が空欄だった場合はここで補完
  const id = target.existingId || generateExpenseId_();
  const createdAt = target.existingCreatedAt || formatNowIso_();

  writeExpenseRows_(expSheet, target.rowIndex, [[
    item.date,
    item.amount,
    item.category,
    item.merchant,
    item.payment,
    item.source,
    item.memo,
    id,
    createdAt,
  ]]);

  return {
    ok: true,
    updated: {
      id: id,
      rowIndex: target.rowIndex,
      date: item.date,
      amount: item.amount,
      category: item.category,
      merchant: item.merchant,
      payment: item.payment,
      source: item.source,
      memo: item.memo,
      createdAt: createdAt,
    },
    summary: buildSummary_(ss, month, includeAll),
  };
}

function handleDelete_(ss, payload) {
  const month = normalizeMonthParam_(payload.month);
  const includeAll = payload.includeAll !== undefined ? Boolean(payload.includeAll) : true;

  const expSheet = getRequiredSheet_(ss, SHEET_NAMES.EXPENSES);
  const target = findTargetExpenseRow_(expSheet, payload.id, payload.rowIndex, payload.expectedFingerprint);
  if (!target.found) {
    return {
      ok: false,
      error: target.error,
      message: target.message,
    };
  }

  expSheet.deleteRow(target.rowIndex);

  return {
    ok: true,
    deleted: {
      id: target.existingId,
      rowIndex: target.rowIndex,
    },
    summary: buildSummary_(ss, month, includeAll),
  };
}

/* ============================================================================
 * Summary & Data Loading
 * ========================================================================== */

function buildSummary_(ss, month, includeAll) {
  const config = loadConfig_(ss);
  const catData = loadCategories_(ss);
  const allExpenses = loadAllExpenses_(ss);

  const monthExpenses = allExpenses.filter(function (exp) {
    return exp.month === month;
  });

  // 日付降順 → 同一日付は行番号降順（新しい追加が上）
  monthExpenses.sort(function (a, b) {
    if (a.date !== b.date) {
      return a.date < b.date ? 1 : -1;
    }
    return b.rowIndex - a.rowIndex;
  });

  const todayStr = Utilities.formatDate(new Date(), TIMEZONE, 'yyyy-MM-dd');
  const currentMonthStr = todayStr.slice(0, 7);

  let totalSpent = 0;
  let todaySpent = 0;

  // カテゴリ集計マップをアクティブカテゴリで初期化
  const statsMap = {};
  for (let i = 0; i < catData.activeCategories.length; i++) {
    const c = catData.activeCategories[i];
    statsMap[c.name] = {
      name: c.name,
      budget: c.budget,
      color: c.color,
      sortOrder: c.sortOrder,
      active: true,
      spent: 0,
      count: 0,
    };
  }

  for (let i = 0; i < monthExpenses.length; i++) {
    const exp = monthExpenses[i];
    totalSpent += exp.amount;
    if (month === currentMonthStr && exp.date === todayStr) {
      todaySpent += exp.amount;
    }

    const catName = exp.category || 'その他';
    if (!statsMap[catName]) {
      const def = catData.byName[catName];
      if (def) {
        // active=FALSE に変更された過去カテゴリも、その月に明細があれば集計から漏らさない
        statsMap[catName] = {
          name: def.name,
          budget: def.budget,
          color: def.color,
          sortOrder: def.sortOrder,
          active: def.active,
          spent: 0,
          count: 0,
        };
      } else {
        // シートに直接貼付された未登録カテゴリも漏れなく集計
        statsMap[catName] = {
          name: catName,
          budget: 0,
          color: '#64748B',
          sortOrder: 9999,
          active: false,
          spent: 0,
          count: 0,
        };
      }
    }

    statsMap[catName].spent += exp.amount;
    statsMap[catName].count += 1;
  }

  const monthlyBudget = config.monthlyBudget;
  const remainingBudget = monthlyBudget - totalSpent;
  const spentPercent = monthlyBudget > 0
    ? round1_((totalSpent / monthlyBudget) * 100)
    : 0;

  const daysLeft = calcDaysLeft_(month, todayStr);
  const dailySafeBudget = daysLeft > 0
    ? Math.floor(Math.max(0, remainingBudget) / daysLeft)
    : 0;

  // カテゴリ配列の整形
  const categories = Object.keys(statsMap).map(function (name) {
    const s = statsMap[name];
    const remaining = s.budget - s.spent;
    const budgetPercent = s.budget > 0 ? round1_((s.spent / s.budget) * 100) : 0;
    const sharePercent = totalSpent > 0 && s.spent > 0
      ? round1_((s.spent / totalSpent) * 100)
      : 0;
    return {
      name: s.name,
      budget: s.budget,
      color: s.color,
      sortOrder: s.sortOrder,
      active: s.active,
      spent: s.spent,
      remaining: remaining,
      budgetPercent: budgetPercent,
      sharePercent: sharePercent,
      count: s.count,
    };
  });

  // 表示順: active=true 優先 → sortOrder 昇順 → 名前順
  categories.sort(function (a, b) {
    if (a.active !== b.active) return a.active ? -1 : 1;
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return a.name.localeCompare(b.name, 'ja');
  });

  // 支出上位4カテゴリ（spent > 0 のカテゴリを降順で最大4件）
  const topCategories = categories
    .filter(function (c) { return c.spent > 0; })
    .sort(function (a, b) {
      if (b.spent !== a.spent) return b.spent - a.spent;
      return a.sortOrder - b.sortOrder;
    })
    .slice(0, 4);

  const recentExpenses = monthExpenses.slice(0, 15).map(serializeExpense_);

  const result = {
    ok: true,
    month: month,
    currency: config.currency,
    totalSpent: totalSpent,
    monthlyBudget: monthlyBudget,
    remainingBudget: remainingBudget,
    spentPercent: spentPercent,
    todaySpent: todaySpent,
    daysLeft: daysLeft,
    dailySafeBudget: dailySafeBudget,
    expenseCount: monthExpenses.length,
    updatedAt: formatNowIso_(),
    categories: categories,
    topCategories: topCategories,
    activeCategories: catData.activeCategories.map(function (c) {
      return {
        name: c.name,
        budget: c.budget,
        color: c.color,
        sortOrder: c.sortOrder,
      };
    }),
    recentExpenses: recentExpenses,
  };

  if (includeAll) {
    result.expenses = monthExpenses.map(serializeExpense_);
  }

  return result;
}

function loadConfig_(ss) {
  const result = {
    monthlyBudget: 150000,
    currency: 'JPY',
  };
  const sheet = ss.getSheetByName(SHEET_NAMES.CONFIG);
  if (!sheet || sheet.getLastRow() < 2) {
    return result;
  }
  const values = sheet.getRange(2, 1, sheet.getLastRow() - 1, 2).getValues();
  for (let i = 0; i < values.length; i++) {
    const key = String(values[i][0] || '').trim();
    const val = values[i][1];
    if (key === 'monthly_budget') {
      const parsed = normalizeAmount_(val, true);
      if (parsed !== null && parsed >= 0) {
        result.monthlyBudget = parsed;
      }
    } else if (key === 'currency' && String(val || '').trim() !== '') {
      result.currency = String(val).trim();
    }
  }
  return result;
}

function loadCategories_(ss) {
  const sheet = ss.getSheetByName(SHEET_NAMES.CATEGORIES);
  const allCategories = [];
  const activeCategories = [];
  const byName = {};

  if (!sheet || sheet.getLastRow() < 2) {
    for (let i = 0; i < DEFAULT_CATEGORIES.length; i++) {
      const d = DEFAULT_CATEGORIES[i];
      const obj = {
        name: d[0],
        budget: d[1],
        color: d[2],
        sortOrder: d[3],
        active: d[4],
      };
      allCategories.push(obj);
      activeCategories.push(obj);
      byName[obj.name] = obj;
    }
    return { allCategories: allCategories, activeCategories: activeCategories, byName: byName };
  }

  const values = sheet.getRange(2, 1, sheet.getLastRow() - 1, 5).getValues();
  for (let i = 0; i < values.length; i++) {
    const name = String(values[i][0] || '').trim();
    if (!name) continue;
    const budgetVal = normalizeAmount_(values[i][1], true);
    const budget = (budgetVal !== null && budgetVal >= 0) ? budgetVal : 0;
    const color = String(values[i][2] || '').trim() || '#94A3B8';
    const sortNum = Number(values[i][3]);
    const sortOrder = isFinite(sortNum) && values[i][3] !== '' ? sortNum : (i + 1);
    const active = parseSheetBoolean_(values[i][4], true);

    const obj = {
      name: name,
      budget: budget,
      color: color,
      sortOrder: sortOrder,
      active: active,
    };
    allCategories.push(obj);
    byName[name] = obj;
    if (active) {
      activeCategories.push(obj);
    }
  }

  activeCategories.sort(function (a, b) {
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return a.name.localeCompare(b.name, 'ja');
  });

  return { allCategories: allCategories, activeCategories: activeCategories, byName: byName };
}

function loadAllExpenses_(ss) {
  const sheet = ss.getSheetByName(SHEET_NAMES.EXPENSES);
  if (!sheet || sheet.getLastRow() < 2) {
    return [];
  }

  const lastRow = sheet.getLastRow();
  const numCols = Math.min(Math.max(sheet.getLastColumn(), 7), 9);
  const values = sheet.getRange(2, 1, lastRow - 1, numCols).getValues();
  const expenses = [];

  for (let i = 0; i < values.length; i++) {
    const row = values[i];
    // A〜G列がすべて空ならスキップ
    const isEmpty = !row[0] && row[1] === '' && !row[2] && !row[3] && !row[4] && !row[5] && !row[6];
    if (isEmpty) continue;

    const date = normalizeDate_(row[0]);
    const amount = normalizeAmount_(row[1], false);
    if (!date || amount === null) continue;

    const category = String(row[2] || '').trim() || 'その他';
    const merchant = String(row[3] || '').trim();
    const payment = String(row[4] || '').trim();
    const source = normalizeSource_(row[5]);
    const memo = String(row[6] || '').trim();
    const id = row.length > 7 ? String(row[7] || '').trim() : '';
    const createdAt = row.length > 8 ? normalizeCreatedAt_(row[8]) : '';

    expenses.push({
      id: id,
      rowIndex: i + 2,
      date: date,
      month: date.slice(0, 7),
      amount: amount,
      category: category,
      merchant: merchant,
      payment: payment,
      source: source,
      memo: memo,
      createdAt: createdAt,
      fingerprint: buildDuplicateKey_(date, amount, merchant),
    });
  }

  return expenses;
}

function serializeExpense_(exp) {
  return {
    id: exp.id,
    rowIndex: exp.rowIndex,
    date: exp.date,
    amount: exp.amount,
    category: exp.category,
    merchant: exp.merchant,
    payment: exp.payment,
    source: exp.source,
    memo: exp.memo,
    createdAt: exp.createdAt,
    fingerprint: exp.fingerprint,
  };
}

/* ============================================================================
 * Sheet Write & Lookup Helpers
 * ========================================================================== */

/**
 * expenses シートに安全に書き込む（書き込み前にA列をテキスト書式 @ に設定し Date自動変換を防止）
 */
function writeExpenseRows_(expSheet, startRow, rows) {
  const numRows = rows.length;
  expSheet.getRange(startRow, 1, numRows, 1).setNumberFormat('@');
  expSheet.getRange(startRow, 2, numRows, 1).setNumberFormat('#,##0');
  expSheet.getRange(startRow, 8, numRows, 2).setNumberFormat('@');
  expSheet.getRange(startRow, 1, numRows, EXPENSES_HEADERS.length).setValues(rows);
}

/**
 * id 優先、空欄行は rowIndex + expectedFingerprint 照合で対象行を安全に特定
 */
function findTargetExpenseRow_(expSheet, id, rowIndex, expectedFingerprint) {
  const lastRow = expSheet.getLastRow();
  if (lastRow < 2) {
    return { found: false, error: 'NOT_FOUND', message: '対象の明細が見つかりません。' };
  }

  const targetId = String(id || '').trim();
  const numCols = Math.min(Math.max(expSheet.getLastColumn(), 7), 9);
  const values = expSheet.getRange(2, 1, lastRow - 1, numCols).getValues();

  // 1. id で検索
  if (targetId) {
    for (let i = 0; i < values.length; i++) {
      const rowId = values[i].length > 7 ? String(values[i][7] || '').trim() : '';
      if (rowId === targetId) {
        return {
          found: true,
          rowIndex: i + 2,
          existingId: rowId,
          existingCreatedAt: values[i].length > 8 ? normalizeCreatedAt_(values[i][8]) : '',
        };
      }
    }
    return { found: false, error: 'NOT_FOUND', message: '指定されたIDの明細が見つかりません。' };
  }

  // 2. id が無い行（シート直接ペースト行）は rowIndex + fingerprint で特定
  const idx = parseInt(rowIndex, 10);
  if (!isFinite(idx) || idx < 2 || idx > lastRow) {
    return { found: false, error: 'INVALID_ROW_INDEX', message: '対象の行番号が不正です。' };
  }

  const row = values[idx - 2];
  const date = normalizeDate_(row[0]);
  const amount = normalizeAmount_(row[1], false);
  const merchant = String(row[3] || '').trim();
  const currentFp = (date && amount !== null) ? buildDuplicateKey_(date, amount, merchant) : '';

  if (expectedFingerprint && currentFp !== String(expectedFingerprint)) {
    return {
      found: false,
      error: 'ROW_MISMATCH',
      message: 'スプレッドシートの行位置が変更されています。画面を再読み込みしてからやり直してください。',
    };
  }

  return {
    found: true,
    rowIndex: idx,
    existingId: row.length > 7 ? String(row[7] || '').trim() : '',
    existingCreatedAt: row.length > 8 ? normalizeCreatedAt_(row[8]) : '',
  };
}

/* ============================================================================
 * Parsing & Normalization Helpers
 * ========================================================================== */

function parseTsvRows_(tsvText) {
  const lines = String(tsvText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const rows = [];
  let headerChecked = false;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    if (!rawLine || rawLine.trim() === '') continue;

    const cols = rawLine.split('\t').map(function (c) {
      return c.trim();
    });

    // 先頭の非空行がヘッダ行であれば自動スキップ
    if (!headerChecked) {
      headerChecked = true;
      if (isHeaderRow_(cols)) {
        continue;
      }
    }

    rows.push({
      line: i + 1,
      raw: rawLine,
      date: cols[0] || '',
      amount: cols[1] || '',
      category: cols[2] || '',
      merchant: cols[3] || '',
      payment: cols[4] || '',
      source: cols[5] || '',
      memo: cols.slice(6).join(' ').trim(),
    });
  }

  return rows;
}

function isHeaderRow_(cols) {
  if (!cols || cols.length < 2) return false;
  const c0 = String(cols[0] || '').toLowerCase();
  const c1 = String(cols[1] || '').toLowerCase();
  const dateHeader = (c0 === 'date' || c0 === '日付' || c0 === '利用日');
  const amountHeader = (c1 === 'amount' || c1 === '金額' || c1 === '利用金額');
  return dateHeader && amountHeader;
}

function validateAndNormalizeItem_(input) {
  const date = normalizeDate_(input.date);
  if (!date) {
    return { valid: false, reason: '日付が不正です（YYYY-MM-DD形式で指定してください）' };
  }

  const amount = normalizeAmount_(input.amount, false);
  if (amount === null) {
    return { valid: false, reason: '金額が不正です（0以外の整数を指定してください）' };
  }

  const category = String(input.category || '').trim() || 'その他';
  const merchant = String(input.merchant || '').trim();
  const payment = String(input.payment || '').trim();
  const source = normalizeSource_(input.source);
  const memo = String(input.memo || '').trim();

  return {
    valid: true,
    item: {
      date: date,
      amount: amount,
      category: category,
      merchant: merchant,
      payment: payment,
      source: source,
      memo: memo,
    },
  };
}

function normalizeDate_(value) {
  if (value === null || value === undefined || value === '') return null;

  if (Object.prototype.toString.call(value) === '[object Date]') {
    if (isNaN(value.getTime())) return null;
    return Utilities.formatDate(value, TIMEZONE, 'yyyy-MM-dd');
  }

  let str = toHalfWidth_(String(value)).trim();
  if (!str) return null;

  // ISO形式 2026-12-29T... の日付部抽出
  const isoMatch = str.match(/^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})(?:[T\s].*)?$/);
  if (isoMatch) {
    return formatValidatedDate_(parseInt(isoMatch[1], 10), parseInt(isoMatch[2], 10), parseInt(isoMatch[3], 10));
  }

  // 日本語形式 2026年12月29日
  const jpMatch = str.match(/^(\d{4})年(\d{1,2})月(\d{1,2})日?$/);
  if (jpMatch) {
    return formatValidatedDate_(parseInt(jpMatch[1], 10), parseInt(jpMatch[2], 10), parseInt(jpMatch[3], 10));
  }

  // 8桁数字 20261229
  const compactMatch = str.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (compactMatch) {
    return formatValidatedDate_(parseInt(compactMatch[1], 10), parseInt(compactMatch[2], 10), parseInt(compactMatch[3], 10));
  }

  return null;
}

function formatValidatedDate_(year, month, day) {
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== (month - 1) || d.getUTCDate() !== day) {
    return null;
  }
  return year + '-' + pad2_(month) + '-' + pad2_(day);
}

/**
 * 金額を整数へ正規化。
 * allowZero=false の場合は 0 以外の整数（マイナス可）のみ許可。
 */
function normalizeAmount_(value, allowZero) {
  if (value === null || value === undefined || value === '') return null;

  if (typeof value === 'number') {
    if (!isFinite(value)) return null;
    const rounded = Math.round(value);
    if (!allowZero && rounded === 0) return null;
    return rounded;
  }

  let str = toHalfWidth_(String(value)).trim();
  if (!str) return null;

  // マイナス表現の統一（▲1000 / △1000 / −1000 / ー1000 など）
  str = str.replace(/^[▲△]/, '-');
  str = str.replace(/[−－ー‐–—]/g, '-');
  // 通貨記号・カンマ・空白除去
  str = str.replace(/[¥￥円$,\s]/g, '');

  if (!/^[+-]?\d+$/.test(str)) {
    return null;
  }

  const num = parseInt(str, 10);
  if (!isFinite(num)) return null;
  if (!allowZero && num === 0) return null;
  return num;
}

function normalizeMerchant_(value) {
  return String(value || '')
    .trim()
    .replace(/[\u3000\s]+/g, ' ')
    .toLowerCase();
}

function buildDuplicateKey_(date, amount, merchant) {
  return date + '|' + amount + '|' + normalizeMerchant_(merchant);
}

function normalizeSource_(value) {
  const s = String(value || '').trim().toLowerCase();
  return VALID_SOURCES[s] ? s : 'manual';
}

function normalizeCreatedAt_(value) {
  if (!value) return '';
  if (Object.prototype.toString.call(value) === '[object Date]' && !isNaN(value.getTime())) {
    return Utilities.formatDate(value, TIMEZONE, "yyyy-MM-dd'T'HH:mm:ssXXX");
  }
  return String(value).trim();
}

function normalizeMonthParam_(month) {
  const m = String(month || '').trim();
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) {
    return m;
  }
  return Utilities.formatDate(new Date(), TIMEZONE, 'yyyy-MM');
}

function calcDaysLeft_(monthStr, todayStr) {
  const parts = monthStr.split('-');
  const year = parseInt(parts[0], 10);
  const month = parseInt(parts[1], 10);
  const daysInMonth = new Date(year, month, 0).getDate();
  const currentMonth = todayStr.slice(0, 7);

  if (monthStr < currentMonth) {
    return 0;
  }
  if (monthStr > currentMonth) {
    return daysInMonth;
  }
  const todayDay = parseInt(todayStr.slice(8, 10), 10);
  return Math.max(0, daysInMonth - todayDay + 1);
}

function parseBoolParam_(value) {
  if (value === true) return true;
  const s = String(value || '').trim().toLowerCase();
  return s === '1' || s === 'true' || s === 'yes';
}

function parseSheetBoolean_(value, defaultValue) {
  if (value === true) return true;
  if (value === false) return false;
  const s = String(value === undefined || value === null ? '' : value).trim().toLowerCase();
  if (s === '') return defaultValue;
  if (s === 'false' || s === '0' || s === 'no' || s === 'off') return false;
  return true;
}

function toHalfWidth_(str) {
  return String(str).replace(/[！-～]/g, function (ch) {
    return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
  });
}

function pad2_(n) {
  return n < 10 ? '0' + n : String(n);
}

function round1_(n) {
  return Math.round(n * 10) / 10;
}

function formatNowIso_() {
  return Utilities.formatDate(new Date(), TIMEZONE, "yyyy-MM-dd'T'HH:mm:ssXXX");
}

function generateToken_() {
  return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '').slice(0, 40);
}

function generateExpenseId_() {
  return 'exp_' + Utilities.getUuid().replace(/-/g, '').slice(0, 16);
}

function verifyToken_(provided) {
  const expected = PropertiesService.getScriptProperties().getProperty(PROP_API_TOKEN);
  if (!expected) return false;
  return String(provided || '').trim() === expected;
}

function getRequiredSheet_(ss, name) {
  const sheet = ss.getSheetByName(name);
  if (!sheet) {
    throw new Error('シート「' + name + '」が見つかりません。GASエディタで setup() を実行してください。');
  }
  return sheet;
}

function jsonResponse_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
