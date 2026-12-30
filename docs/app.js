(() => {
  'use strict';

  const STORAGE_KEYS = {
    GAS_URL: 'kakeibo_gas_url',
    API_TOKEN: 'kakeibo_api_token',
    CACHE_PREFIX: 'kakeibo_summary_cache_',
    LAST_PAYMENT: 'kakeibo_last_payment',
  };

  const DEFAULT_CATEGORIES = [
    { name: '食費', budget: 40000, color: '#34D399', sortOrder: 1 },
    { name: '日用品', budget: 15000, color: '#60A5FA', sortOrder: 2 },
    { name: '外食・交際費', budget: 25000, color: '#F472B6', sortOrder: 3 },
    { name: '交通費', budget: 10000, color: '#38BDF8', sortOrder: 4 },
    { name: '趣味・娯楽', budget: 15000, color: '#A78BFA', sortOrder: 5 },
    { name: '自己投資・書籍', budget: 10000, color: '#FBBF24', sortOrder: 6 },
    { name: '固定費・サブスク', budget: 25000, color: '#FB923C', sortOrder: 7 },
    { name: 'その他', budget: 10000, color: '#94A3B8', sortOrder: 8 },
  ];

  const SOURCE_LABELS = {
    receipt: 'レシート',
    card: 'クレカ',
    manual: '手入力',
  };

  const state = {
    month: getTodayMonth(),
    activeTab: 'home',
    summary: null,
    selectedCategory: 'ALL',
    searchQuery: '',
    promptType: 'receipt',
    editingExpense: null,
    formSign: 1,
    loading: false,
    dryRunTimer: null,
    dryRunSeq: 0,
    lastPreview: null,
    isServerChecked: false,
    toastTimer: null,
  };

  const $ = (id) => document.getElementById(id);

  /* ==========================================================================
   * Initialization
   * ======================================================================== */

  document.addEventListener('DOMContentLoaded', () => {
    registerServiceWorker();
    bindEvents();
    loadSettingsToForm();
    updateMonthLabel();
    renderPrompt();

    const params = new URLSearchParams(window.location.search);
    const initialTab = params.get('tab');
    if (initialTab && ['home', 'import', 'expenses', 'settings'].includes(initialTab)) {
      switchTab(initialTab);
    }

    if (hasConfig()) {
      restoreCachedSummary(state.month);
      fetchSummary(state.month);
    } else {
      updateSetupBanner();
      renderAll();
    }

    // ウィジェット・ショートカットからの ?action=quick 導線
    if (params.get('action') === 'quick') {
      if (hasConfig()) {
        openExpenseModal(null);
      } else {
        switchTab('settings');
        showToast('先に GAS URL と API_TOKEN を設定してください');
      }
      // 履歴をクリーンに保つ（リロード時に再度開かないように）
      cleanActionQueryParam();
    }
  });

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;

    const hadController = Boolean(navigator.serviceWorker.controller);
    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloading) return;
      reloading = true;
      window.location.reload();
    });

    navigator.serviceWorker
      .register('./sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        reg.update().catch(() => {});
      })
      .catch(() => {
        // file:// などの非対応環境では無視
      });
  }

  function cleanActionQueryParam() {
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete('action');
      window.history.replaceState({}, '', url.toString());
    } catch (_) {
      // ignore
    }
  }

  /* ==========================================================================
   * Event Binding
   * ======================================================================== */

  function bindEvents() {
    // Bottom nav
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    // Month switcher
    $('btnPrevMonth').addEventListener('click', () => changeMonth(-1));
    $('btnNextMonth').addEventListener('click', () => changeMonth(1));
    $('btnCurrentMonth').addEventListener('click', () => {
      const todayMonth = getTodayMonth();
      if (state.month !== todayMonth) {
        state.month = todayMonth;
        onMonthChanged();
      }
    });

    // Refresh
    $('btnRefresh').addEventListener('click', () => {
      if (!hasConfig()) {
        switchTab('settings');
        return;
      }
      fetchSummary(state.month, { showToastOnDone: true });
    });

    // Banners
    $('btnGoSettings').addEventListener('click', () => switchTab('settings'));
    $('btnDismissError').addEventListener('click', () => hideError());

    // Quick add FAB
    $('btnQuickAdd').addEventListener('click', () => {
      if (!hasConfig()) {
        switchTab('settings');
        showToast('先に接続設定を保存してください');
        return;
      }
      openExpenseModal(null);
    });

    // Import tab
    $('tsvInput').addEventListener('input', () => {
      renderLocalImportPreview();
      scheduleServerDryRun();
    });
    $('chkForceImport').addEventListener('change', () => {
      renderLocalImportPreview();
      scheduleServerDryRun();
    });
    $('btnDryRun').addEventListener('click', () => runServerDryRun());
    $('btnPasteTsv').addEventListener('click', handlePasteClipboard);
    $('btnClearTsv').addEventListener('click', () => {
      $('tsvInput').value = '';
      $('importResultBox').classList.add('hidden');
      renderLocalImportPreview();
    });
    $('btnSubmitBulk').addEventListener('click', handleBulkSubmit);

    // Expenses tab
    $('expenseSearch').addEventListener('input', (e) => {
      state.searchQuery = e.target.value;
      renderExpenseList();
    });

    // Settings tab
    $('settingsForm').addEventListener('submit', handleSaveSettings);
    $('btnToggleToken').addEventListener('click', () => {
      const input = $('inputApiToken');
      const isPass = input.type === 'password';
      input.type = isPass ? 'text' : 'password';
      $('btnToggleToken').textContent = isPass ? '隠す' : '表示';
    });
    $('btnTestConn').addEventListener('click', handleTestConnection);
    $('btnResetSettings').addEventListener('click', handleResetSettings);

    // Prompt tabs & copy
    document.querySelectorAll('.prompt-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.promptType = btn.dataset.promptType;
        document.querySelectorAll('.prompt-tab').forEach((b) =>
          b.classList.toggle('active', b === btn)
        );
        renderPrompt();
      });
    });
    $('btnCopyPrompt').addEventListener('click', handleCopyPrompt);

    // Modal
    $('btnCloseModal').addEventListener('click', closeExpenseModal);
    $('btnModalCancel').addEventListener('click', closeExpenseModal);
    $('expenseModal').addEventListener('click', (e) => {
      if (e.target === $('expenseModal')) closeExpenseModal();
    });
    $('btnSignExpense').addEventListener('click', () => setFormSign(1));
    $('btnSignRefund').addEventListener('click', () => setFormSign(-1));
    $('formAmount').addEventListener('input', () => {
      const val = $('formAmount').value.trim();
      if (val.startsWith('-') || val.startsWith('－') || val.startsWith('−')) {
        setFormSign(-1, { keepInput: true });
      }
    });
    $('expenseForm').addEventListener('submit', handleSaveExpense);
    $('btnModalDelete').addEventListener('click', handleDeleteFromModal);
  }

  /* ==========================================================================
   * Navigation & Month Switching
   * ======================================================================== */

  function switchTab(tab) {
    state.activeTab = tab;
    document.querySelectorAll('.tab-view').forEach((sec) => {
      sec.classList.toggle('active', sec.id === `view-${tab}`);
    });
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tab);
    });
    $('btnQuickAdd').classList.toggle('hidden', tab === 'settings' || tab === 'import');

    if (tab === 'import' && $('tsvInput').value.trim()) {
      renderLocalImportPreview();
    }
  }

  function changeMonth(delta) {
    const [y, m] = state.month.split('-').map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    state.month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    onMonthChanged();
  }

  function onMonthChanged() {
    updateMonthLabel();
    state.selectedCategory = 'ALL';
    if (hasConfig()) {
      restoreCachedSummary(state.month);
      fetchSummary(state.month);
    } else {
      renderAll();
    }
  }

  function updateMonthLabel() {
    $('btnCurrentMonth').textContent = state.month;
  }

  /* ==========================================================================
   * Settings & Storage
   * ======================================================================== */

  function getConfig() {
    return {
      url: (localStorage.getItem(STORAGE_KEYS.GAS_URL) || '').trim(),
      token: (localStorage.getItem(STORAGE_KEYS.API_TOKEN) || '').trim(),
    };
  }

  function hasConfig() {
    const cfg = getConfig();
    return Boolean(cfg.url && cfg.token);
  }

  function loadSettingsToForm() {
    const cfg = getConfig();
    $('inputGasUrl').value = cfg.url;
    $('inputApiToken').value = cfg.token;
    updateSetupBanner();
  }

  function updateSetupBanner() {
    $('setupBanner').classList.toggle('hidden', hasConfig());
  }

  async function handleSaveSettings(e) {
    e.preventDefault();
    const url = $('inputGasUrl').value.trim();
    const token = $('inputApiToken').value.trim();
    if (!url || !token) {
      showToast('URL と API_TOKEN を入力してください');
      return;
    }
    localStorage.setItem(STORAGE_KEYS.GAS_URL, url);
    localStorage.setItem(STORAGE_KEYS.API_TOKEN, token);
    updateSetupBanner();
    showToast('設定を保存しました');
    const ok = await fetchSummary(state.month);
    if (ok) {
      switchTab('home');
    }
  }

  async function handleTestConnection() {
    const url = $('inputGasUrl').value.trim();
    const token = $('inputApiToken').value.trim();
    const box = $('connTestResult');
    if (!url || !token) {
      box.textContent = 'GAS URL と API_TOKEN を入力してください。';
      box.className = 'test-result err';
      box.classList.remove('hidden');
      return;
    }
    box.textContent = '接続を確認しています...';
    box.className = 'test-result';
    box.classList.remove('hidden');

    try {
      const data = await callGetSummary(url, token, state.month, false);
      const activeCount = (data.activeCategories || data.categories || []).length;
      box.textContent = `接続成功！ (${data.month} / 月間予算 ${formatYen(data.monthlyBudget)} / 有効カテゴリ ${activeCount}件)`;
      box.className = 'test-result ok';
    } catch (err) {
      box.textContent = `接続失敗: ${err.message}`;
      box.className = 'test-result err';
    }
  }

  function handleResetSettings() {
    if (!window.confirm('この端末に保存されている GAS URL と API_TOKEN を削除しますか？')) {
      return;
    }
    localStorage.removeItem(STORAGE_KEYS.GAS_URL);
    localStorage.removeItem(STORAGE_KEYS.API_TOKEN);
    state.summary = null;
    loadSettingsToForm();
    renderAll();
    $('connTestResult').classList.add('hidden');
    showToast('接続設定をクリアしました');
  }

  function saveSummaryCache(month, data) {
    try {
      localStorage.setItem(STORAGE_KEYS.CACHE_PREFIX + month, JSON.stringify(data));
    } catch (_) {
      // 容量超過時は無視
    }
  }

  function restoreCachedSummary(month) {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.CACHE_PREFIX + month);
      if (raw) {
        state.summary = JSON.parse(raw);
        renderAll();
      }
    } catch (_) {
      // ignore
    }
  }

  /* ==========================================================================
   * API Communication (GAS CORS-safe)
   * ======================================================================== */

  async function callGetSummary(baseUrl, token, month, includeAll) {
    const url = new URL(baseUrl);
    url.searchParams.set('action', 'summary');
    url.searchParams.set('month', month);
    url.searchParams.set('token', token);
    if (includeAll) {
      url.searchParams.set('includeAll', '1');
    }
    const res = await fetch(url.toString(), { method: 'GET', redirect: 'follow' });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const data = await res.json();
    if (!data || !data.ok) {
      throw new Error((data && (data.message || data.error)) || 'APIエラーが発生しました');
    }
    return data;
  }

  async function callPostApi(payload) {
    const cfg = getConfig();
    if (!cfg.url || !cfg.token) {
      throw new Error('GAS URL / API_TOKEN が未設定です');
    }
    const body = JSON.stringify({
      ...payload,
      token: cfg.token,
      month: payload.month || state.month,
      includeAll: true,
    });
    const res = await fetch(cfg.url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body,
      redirect: 'follow',
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const data = await res.json();
    if (!data || !data.ok) {
      throw new Error((data && (data.message || data.error)) || '更新に失敗しました');
    }
    return data;
  }

  async function fetchSummary(month, options = {}) {
    const cfg = getConfig();
    if (!cfg.url || !cfg.token) return false;

    setLoading(true);
    hideError();
    try {
      const data = await callGetSummary(cfg.url, cfg.token, month, true);
      if (state.month === month) {
        state.summary = data;
        saveSummaryCache(month, data);
        renderAll();
      }
      if (options.showToastOnDone) {
        showToast('最新データに更新しました');
      }
      return true;
    } catch (err) {
      showError(`同期エラー: ${err.message}`);
      return false;
    } finally {
      setLoading(false);
    }
  }

  function setLoading(flag) {
    state.loading = flag;
    $('btnRefresh').classList.toggle('spinning', flag);
  }

  function showError(msg) {
    $('errorBannerText').textContent = msg;
    $('errorBanner').classList.remove('hidden');
  }

  function hideError() {
    $('errorBanner').classList.add('hidden');
  }

  /* ==========================================================================
   * Rendering
   * ======================================================================== */

  function renderAll() {
    renderHome();
    renderExpenseChips();
    renderExpenseList();
    renderPrompt();
    if ($('tsvInput').value.trim()) {
      renderLocalImportPreview();
    }
  }

  function getActiveCategories() {
    if (state.summary && Array.isArray(state.summary.activeCategories) && state.summary.activeCategories.length > 0) {
      return state.summary.activeCategories;
    }
    return DEFAULT_CATEGORIES;
  }

  function getCategoryColor(name) {
    const list = (state.summary && state.summary.categories) || [];
    const found = list.find((c) => c.name === name);
    if (found && found.color) return found.color;
    const def = DEFAULT_CATEGORIES.find((c) => c.name === name);
    return def ? def.color : '#94A3B8';
  }

  function renderHome() {
    const s = state.summary;
    const remaining = s ? s.remainingBudget : 0;
    const totalSpent = s ? s.totalSpent : 0;
    const monthlyBudget = s ? s.monthlyBudget : 0;
    const spentPercent = s ? s.spentPercent : 0;
    const dailySafe = s ? s.dailySafeBudget : 0;
    const daysLeft = s ? s.daysLeft : 0;
    const todaySpent = s ? s.todaySpent : 0;
    const expenseCount = s ? (s.expenseCount ?? (s.expenses || s.recentExpenses || []).length) : 0;

    const remEl = $('homeRemaining');
    remEl.textContent = formatSignedYen(remaining, false);
    remEl.classList.toggle('is-over', remaining < 0);
    remEl.classList.toggle('is-warn', remaining >= 0 && spentPercent >= 80);

    $('homeTotalSpent').textContent = formatYen(totalSpent);
    $('homeMonthlyBudget').textContent = formatYen(monthlyBudget);

    const pctEl = $('homeSpentPercent');
    pctEl.textContent = `${spentPercent.toFixed(1)}%`;
    pctEl.className = 'pill ' + (spentPercent > 100 ? 'pill-danger' : spentPercent >= 80 ? 'pill-warn' : 'pill-ok');

    const barWidth = Math.max(0, Math.min(100, spentPercent));
    const barEl = $('homeProgressBar');
    barEl.style.width = `${barWidth}%`;
    barEl.className = 'progress-fill ' + (spentPercent > 100 ? 'is-over' : spentPercent >= 80 ? 'is-warn' : '');

    $('homeSyncTime').textContent = s && s.updatedAt ? `更新 ${formatShortTime(s.updatedAt)}` : '未同期';
    $('homeDailySafe').textContent = formatYen(dailySafe);
    $('homeDaysLeftSub').textContent = daysLeft > 0 ? `今月残り ${daysLeft}日` : '対象月終了';
    $('homeTodaySpent').textContent = formatYen(todaySpent);
    $('homeExpenseCountSub').textContent = `今月 ${expenseCount}件`;

    const container = $('homeCategoryList');
    const categories = (s && Array.isArray(s.categories)) ? s.categories : [];
    if (categories.length === 0) {
      container.innerHTML = `<div class="empty-state">${hasConfig() ? 'データを読み込み中...' : '設定タブで接続するとカテゴリ別予算が表示されます'}</div>`;
      return;
    }

    container.innerHTML = categories.map((cat) => {
      const hasBudget = cat.budget > 0;
      const pct = hasBudget ? Math.max(0, Math.min(100, cat.budgetPercent)) : (cat.spent > 0 ? 100 : 0);
      const isOver = hasBudget && cat.spent > cat.budget;
      const isWarn = hasBudget && !isOver && cat.budgetPercent >= 80;
      const fillColor = isOver ? 'var(--danger)' : isWarn ? 'var(--warn)' : (cat.color || 'var(--accent)');
      const spentClass = cat.spent < 0 ? 'text-refund' : (isOver ? 'text-danger' : '');
      const inactiveBadge = cat.active === false ? '<span class="pill pill-muted">旧カテゴリ</span>' : '';

      let footLeft = '';
      if (hasBudget) {
        footLeft = cat.remaining >= 0
          ? `残り ${formatYen(cat.remaining)}`
          : `<span class="text-danger">超過 ${formatYen(Math.abs(cat.remaining))}</span>`;
      } else {
        footLeft = '予算未設定';
      }

      return `
        <button type="button" class="cat-card" data-category="${escapeHtml(cat.name)}">
          <div class="cat-top">
            <div class="cat-name-wrap">
              <span class="cat-dot" style="background:${escapeHtml(cat.color || '#94A3B8')}"></span>
              <span class="cat-name">${escapeHtml(cat.name)}</span>
              ${inactiveBadge}
              <span class="cat-count">${cat.count}件</span>
            </div>
            <div class="cat-amounts">
              <span class="cat-spent ${spentClass}">${formatYen(cat.spent)}</span>
              ${hasBudget ? `<span class="cat-budget">/ ${formatYen(cat.budget)}</span>` : ''}
            </div>
          </div>
          <div class="progress-track">
            <div class="progress-fill" style="width:${pct}%;background:${fillColor}"></div>
          </div>
          <div class="cat-foot">
            <span>${footLeft}</span>
            <span>構成比 ${cat.sharePercent.toFixed(1)}%</span>
          </div>
        </button>
      `;
    }).join('');

    container.querySelectorAll('.cat-card').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.selectedCategory = btn.dataset.category;
        renderExpenseChips();
        renderExpenseList();
        switchTab('expenses');
      });
    });
  }

  function getMonthExpenses() {
    if (!state.summary) return [];
    if (Array.isArray(state.summary.expenses)) return state.summary.expenses;
    if (Array.isArray(state.summary.recentExpenses)) return state.summary.recentExpenses;
    return [];
  }

  function renderExpenseChips() {
    const container = $('expenseCategoryChips');
    const categories = (state.summary && state.summary.categories) || [];
    const chips = [{ name: 'ALL', label: 'すべて', color: null }];
    categories.forEach((c) => {
      chips.push({ name: c.name, label: c.name, color: c.color });
    });

    container.innerHTML = chips.map((c) => {
      const active = state.selectedCategory === c.name ? 'active' : '';
      const dot = c.color ? `<span class="cat-dot" style="background:${escapeHtml(c.color)}"></span>` : '';
      return `<button type="button" class="chip ${active}" data-cat="${escapeHtml(c.name)}">${dot}${escapeHtml(c.label)}</button>`;
    }).join('');

    container.querySelectorAll('.chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.selectedCategory = btn.dataset.cat;
        renderExpenseChips();
        renderExpenseList();
      });
    });
  }

  function renderExpenseList() {
    const all = getMonthExpenses();
    const q = state.searchQuery.trim().toLowerCase();

    const filtered = all.filter((exp) => {
      if (state.selectedCategory !== 'ALL' && exp.category !== state.selectedCategory) {
        return false;
      }
      if (q) {
        const hay = `${exp.merchant} ${exp.category} ${exp.payment} ${exp.memo} ${exp.date}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const sum = filtered.reduce((acc, e) => acc + Number(e.amount || 0), 0);
    $('expenseFilteredTotal').textContent = `${filtered.length}件 / ${formatYen(sum)}`;

    const container = $('expenseList');
    if (filtered.length === 0) {
      container.innerHTML = `<div class="empty-state">${all.length === 0 ? `${state.month} の明細はありません` : '条件に一致する明細はありません'}</div>`;
      return;
    }

    container.innerHTML = filtered.map((exp, idx) => {
      const color = getCategoryColor(exp.category);
      const isRefund = exp.amount < 0;
      const sourceLabel = SOURCE_LABELS[exp.source] || exp.source || '手入力';
      return `
        <article class="expense-item">
          <div class="expense-main">
            <div class="expense-title-row">
              <span class="cat-dot" style="background:${escapeHtml(color)}"></span>
              <span class="expense-merchant">${escapeHtml(exp.merchant || '(内容なし)')}</span>
              ${isRefund ? '<span class="pill pill-refund">返金・値引</span>' : ''}
            </div>
            <div class="expense-meta">
              <span>${escapeHtml(exp.date)}</span>
              <span>${escapeHtml(exp.category)}</span>
              ${exp.payment ? `<span>${escapeHtml(exp.payment)}</span>` : ''}
              <span>${escapeHtml(sourceLabel)}</span>
            </div>
            ${exp.memo ? `<div class="expense-memo">${escapeHtml(exp.memo)}</div>` : ''}
          </div>
          <div class="expense-right">
            <span class="expense-amount ${isRefund ? 'text-refund' : ''}">${formatYen(exp.amount)}</span>
            <div class="expense-actions">
              <button type="button" class="mini-btn" data-edit-idx="${idx}">編集</button>
              <button type="button" class="mini-btn mini-btn-danger" data-del-idx="${idx}">削除</button>
            </div>
          </div>
        </article>
      `;
    }).join('');

    container.querySelectorAll('[data-edit-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const exp = filtered[Number(btn.dataset.editIdx)];
        if (exp) openExpenseModal(exp);
      });
    });

    container.querySelectorAll('[data-del-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const exp = filtered[Number(btn.dataset.delIdx)];
        if (exp) confirmAndDeleteExpense(exp);
      });
    });
  }

  /* ==========================================================================
   * Bulk TSV Import & Server Dry-Run Preview
   * ======================================================================== */

  async function handlePasteClipboard() {
    try {
      const text = await navigator.clipboard.readText();
      if (!text) {
        showToast('クリップボードが空です');
        return;
      }
      $('tsvInput').value = text;
      $('importResultBox').classList.add('hidden');
      renderLocalImportPreview();
      scheduleServerDryRun(100);
      showToast('クリップボードから貼り付けました');
    } catch (_) {
      showToast('貼付権限がありません。入力欄を長押しして貼り付けてください');
    }
  }

  function parseLocalTsv(tsvText) {
    const lines = String(tsvText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    const force = $('chkForceImport').checked;

    // 当月キャッシュ明細をベースに即時ローカル重複判定（サーバーdryRunで全シート確定）
    const existingKeys = new Set(
      getMonthExpenses().map((e) => e.fingerprint || buildDuplicateKey(e.date, e.amount, e.merchant))
    );
    const batchKeys = new Set();

    const previewItems = [];
    let headerChecked = false;
    let validCount = 0;
    let skippedCount = 0;
    let invalidCount = 0;

    for (let i = 0; i < lines.length; i++) {
      const rawLine = lines[i];
      if (!rawLine || rawLine.trim() === '') continue;
      const cols = rawLine.split('\t').map((c) => c.trim());

      if (!headerChecked) {
        headerChecked = true;
        const c0 = (cols[0] || '').toLowerCase();
        const c1 = (cols[1] || '').toLowerCase();
        if ((c0 === 'date' || c0 === '日付' || c0 === '利用日') && (c1 === 'amount' || c1 === '金額' || c1 === '利用金額')) {
          continue;
        }
      }

      const date = normalizeDateLocal(cols[0] || '');
      const amount = normalizeAmountLocal(cols[1] || '');
      const category = cols[2] || 'その他';
      const merchant = cols[3] || '';
      const payment = cols[4] || '';
      const source = normalizeSourceLocal(cols[5] || '');
      const memo = cols.slice(6).join(' ').trim();

      if (!date || amount === null) {
        invalidCount++;
        previewItems.push({
          line: i + 1,
          date: cols[0] || '',
          amount: cols[1] || '',
          category,
          merchant,
          payment,
          source,
          memo,
          status: 'invalid',
          reason: !date ? '日付が不正' : '金額が不正（0以外の整数）',
        });
        continue;
      }

      const key = buildDuplicateKey(date, amount, merchant);
      const isExisting = existingKeys.has(key);
      const isBatch = batchKeys.has(key);

      if ((isExisting || isBatch) && !force) {
        skippedCount++;
        previewItems.push({
          line: i + 1,
          date,
          amount,
          category,
          merchant,
          payment,
          source,
          memo,
          status: isExisting ? 'duplicate_existing' : 'duplicate_batch',
          reason: isExisting ? 'DUPLICATE_EXISTING' : 'DUPLICATE_BATCH',
        });
        continue;
      }

      batchKeys.add(key);
      validCount++;
      previewItems.push({
        line: i + 1,
        date,
        amount,
        category,
        merchant,
        payment,
        source,
        memo,
        status: (isExisting || isBatch) ? 'forced' : 'new',
        reason: '',
      });
    }

    return {
      totalCount: previewItems.length,
      validCount,
      skippedCount,
      invalidCount,
      previewItems,
    };
  }

  function renderLocalImportPreview() {
    const tsv = $('tsvInput').value;
    if (!tsv.trim()) {
      $('importPreviewCard').classList.add('hidden');
      state.lastPreview = null;
      return;
    }
    state.isServerChecked = false;
    const parsed = parseLocalTsv(tsv);
    state.lastPreview = parsed;
    renderImportPreviewTable(parsed, false);
  }

  function scheduleServerDryRun(delayMs = 650) {
    if (state.dryRunTimer) clearTimeout(state.dryRunTimer);
    if (!hasConfig() || !$('tsvInput').value.trim()) return;
    state.dryRunTimer = setTimeout(() => {
      runServerDryRun({ silent: true });
    }, delayMs);
  }

  async function runServerDryRun(options = {}) {
    const tsv = $('tsvInput').value.trim();
    if (!tsv) {
      if (!options.silent) showToast('TSVを貼り付けてください');
      return;
    }
    if (!hasConfig()) {
      if (!options.silent) showToast('サーバー照合には接続設定が必要です');
      return;
    }

    const seq = ++state.dryRunSeq;
    $('importCheckMode').textContent = 'サーバー照合中...';
    $('importCheckMode').className = 'pill pill-muted';

    try {
      const data = await callPostApi({
        action: 'bulk_add',
        tsv,
        force: $('chkForceImport').checked,
        dryRun: true,
      });
      if (seq !== state.dryRunSeq) return; // 古い応答は無視
      state.isServerChecked = true;
      state.lastPreview = data;
      renderImportPreviewTable(data, true);
      if (!options.silent) {
        showToast('全シートとの重複照合が完了しました');
      }
    } catch (err) {
      if (seq !== state.dryRunSeq) return;
      $('importCheckMode').textContent = 'ローカル解析（照合エラー）';
      $('importCheckMode').className = 'pill pill-warn';
      if (!options.silent) {
        showToast(`照合エラー: ${err.message}`);
      }
    }
  }

  function renderImportPreviewTable(preview, serverChecked) {
    const card = $('importPreviewCard');
    if (!preview || preview.totalCount === 0) {
      card.classList.add('hidden');
      return;
    }
    card.classList.remove('hidden');

    const modeEl = $('importCheckMode');
    if (serverChecked) {
      modeEl.textContent = '全シート照合済';
      modeEl.className = 'pill pill-ok';
    } else {
      modeEl.textContent = 'ローカル解析';
      modeEl.className = 'pill pill-muted';
    }

    const netAmount = preview.previewItems
      .filter((r) => r.status === 'new' || r.status === 'forced')
      .reduce((acc, r) => acc + Number(r.amount || 0), 0);

    $('importStats').innerHTML = `
      <span class="pill pill-ok">登録対象 ${preview.validCount}件 (${formatYen(netAmount)})</span>
      ${preview.skippedCount > 0 ? `<span class="pill pill-warn">重複スキップ ${preview.skippedCount}件</span>` : ''}
      ${preview.invalidCount > 0 ? `<span class="pill pill-danger">エラー ${preview.invalidCount}件</span>` : ''}
    `;

    $('importPreviewBody').innerHTML = preview.previewItems.map((row) => {
      let badge = '<span class="pill pill-ok">新規</span>';
      let trClass = '';
      if (row.status === 'duplicate_existing') {
        badge = '<span class="pill pill-warn">既存重複</span>';
        trClass = 'row-dup';
      } else if (row.status === 'duplicate_batch') {
        badge = '<span class="pill pill-warn">入力内重複</span>';
        trClass = 'row-dup';
      } else if (row.status === 'forced') {
        badge = '<span class="pill pill-warn">強制追加</span>';
        trClass = 'row-dup';
      } else if (row.status === 'invalid') {
        badge = '<span class="pill pill-danger">エラー</span>';
        trClass = 'row-invalid';
      }

      const rowMonth = typeof row.date === 'string' && row.date.length >= 7 ? row.date.slice(0, 7) : '';
      const otherMonthBadge = rowMonth && rowMonth !== state.month && row.status !== 'invalid'
        ? `<div class="preview-sub">${escapeHtml(rowMonth)}分</div>`
        : '';

      const amountHtml = row.status === 'invalid'
        ? `<span class="text-danger">${escapeHtml(String(row.amount || '-'))}</span>`
        : `<span class="${Number(row.amount) < 0 ? 'text-refund' : ''}">${formatYen(Number(row.amount))}</span>`;

      const catColor = getCategoryColor(row.category);

      return `
        <tr class="${trClass}">
          <td>${badge}</td>
          <td style="white-space:nowrap">${escapeHtml(row.date || '-')}${otherMonthBadge}</td>
          <td>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
              <span class="cat-dot" style="background:${escapeHtml(catColor)}"></span>
              <strong>${escapeHtml(row.category || 'その他')}</strong>
              <span>${escapeHtml(row.merchant || '')}</span>
            </div>
            ${row.status === 'invalid'
              ? `<div class="preview-sub text-danger">${escapeHtml(row.reason || '入力不正')}</div>`
              : `<div class="preview-sub">${escapeHtml([row.payment, SOURCE_LABELS[row.source] || row.source, row.memo].filter(Boolean).join(' / '))}</div>`
            }
          </td>
          <td class="num">${amountHtml}</td>
        </tr>
      `;
    }).join('');

    const submitBtn = $('btnSubmitBulk');
    submitBtn.disabled = preview.validCount === 0 || !hasConfig();
    submitBtn.textContent = preview.validCount > 0
      ? `${preview.validCount}件をスプレッドシートへ登録`
      : '登録できる行がありません';
  }

  async function handleBulkSubmit() {
    const tsv = $('tsvInput').value.trim();
    if (!tsv) return;
    if (!hasConfig()) {
      switchTab('settings');
      showToast('先に接続設定を保存してください');
      return;
    }

    const btn = $('btnSubmitBulk');
    btn.disabled = true;
    btn.textContent = '登録中...';

    try {
      const data = await callPostApi({
        action: 'bulk_add',
        tsv,
        force: $('chkForceImport').checked,
        dryRun: false,
      });

      if (data.summary) {
        state.summary = data.summary;
        saveSummaryCache(state.month, data.summary);
        renderAll();
      }

      const resultBox = $('importResultBox');
      resultBox.innerHTML = `
        <strong>一括取込が完了しました</strong><br>
        追加: <strong>${data.addedCount}件</strong> / 重複スキップ: <strong>${data.skippedCount}件</strong> / 不正行: <strong>${data.invalidCount}件</strong>
      `;
      resultBox.classList.remove('hidden');

      if (data.addedCount > 0) {
        $('tsvInput').value = '';
        $('importPreviewCard').classList.add('hidden');
        $('chkForceImport').checked = false;
      } else {
        renderLocalImportPreview();
      }
      showToast(`${data.addedCount}件を登録しました`);
    } catch (err) {
      showError(`一括取込エラー: ${err.message}`);
      btn.disabled = false;
      renderLocalImportPreview();
    }
  }

  /* ==========================================================================
   * Quick Add / Edit / Delete Modal
   * ======================================================================== */

  function openExpenseModal(expense) {
    state.editingExpense = expense || null;
    const isEdit = Boolean(expense);

    $('modalTitle').textContent = isEdit ? '明細を編集' : '支出を追加';
    $('btnModalSubmit').textContent = isEdit ? '更新' : '登録';
    $('btnModalDelete').classList.toggle('hidden', !isEdit);

    // カテゴリ選択肢を構築（active=TRUE のみ。編集時にもし元明細が非アクティブカテゴリなら維持表示）
    const activeCats = getActiveCategories();
    const select = $('formCategory');
    select.innerHTML = '';

    const hasCurrent = isEdit && activeCats.some((c) => c.name === expense.category);
    if (isEdit && expense.category && !hasCurrent) {
      const opt = document.createElement('option');
      opt.value = expense.category;
      opt.textContent = `${expense.category}（旧カテゴリ）`;
      select.appendChild(opt);
    }
    activeCats.forEach((c) => {
      const opt = document.createElement('option');
      opt.value = c.name;
      opt.textContent = c.name;
      select.appendChild(opt);
    });

    if (isEdit) {
      $('formDate').value = expense.date || getTodayDate();
      const sign = expense.amount < 0 ? -1 : 1;
      setFormSign(sign, { keepInput: true });
      $('formAmount').value = String(Math.abs(expense.amount));
      select.value = expense.category || (activeCats[0] ? activeCats[0].name : 'その他');
      $('formMerchant').value = expense.merchant || '';
      $('formPayment').value = expense.payment || '';
      $('formSource').value = expense.source || 'manual';
      $('formMemo').value = expense.memo || '';
    } else {
      $('formDate').value = getTodayDate();
      setFormSign(1, { keepInput: true });
      $('formAmount').value = '';
      select.value = activeCats[0] ? activeCats[0].name : 'その他';
      $('formMerchant').value = '';
      $('formPayment').value = localStorage.getItem(STORAGE_KEYS.LAST_PAYMENT) || '現金';
      $('formSource').value = 'manual';
      $('formMemo').value = '';
    }

    $('expenseModal').classList.remove('hidden');
    if (!isEdit) {
      setTimeout(() => $('formAmount').focus(), 60);
    }
  }

  function closeExpenseModal() {
    $('expenseModal').classList.add('hidden');
    state.editingExpense = null;
  }

  function setFormSign(sign, opts = {}) {
    state.formSign = sign < 0 ? -1 : 1;
    $('btnSignExpense').classList.toggle('active', state.formSign === 1);
    $('btnSignRefund').classList.toggle('active', state.formSign === -1);
    if (!opts.keepInput) {
      const v = $('formAmount').value.trim().replace(/^[-−－]/, '');
      $('formAmount').value = v;
    }
  }

  async function handleSaveExpense(e) {
    e.preventDefault();
    const date = $('formDate').value.trim();
    const rawAmountStr = $('formAmount').value.trim();
    const parsedAmount = normalizeAmountLocal(rawAmountStr);
    if (parsedAmount === null) {
      showToast('金額は0以外の整数で入力してください');
      return;
    }
    // 明示的にマイナス記号が入力されていればその符号を優先、そうでなければトグル区分を反映
    const hasExplicitMinus = /^[-−－▲△]/.test(rawAmountStr);
    const signedAmount = hasExplicitMinus ? parsedAmount : Math.abs(parsedAmount) * state.formSign;

    const item = {
      date,
      amount: signedAmount,
      category: $('formCategory').value,
      merchant: $('formMerchant').value.trim(),
      payment: $('formPayment').value.trim(),
      source: $('formSource').value,
      memo: $('formMemo').value.trim(),
    };

    if (item.payment) {
      localStorage.setItem(STORAGE_KEYS.LAST_PAYMENT, item.payment);
    }

    const btn = $('btnModalSubmit');
    btn.disabled = true;
    btn.textContent = '送信中...';

    try {
      const isEdit = Boolean(state.editingExpense);
      const payload = isEdit
        ? {
            action: 'update',
            id: state.editingExpense.id || '',
            rowIndex: state.editingExpense.rowIndex,
            expectedFingerprint: state.editingExpense.fingerprint || '',
            item,
          }
        : {
            action: 'add',
            item,
          };

      const data = await callPostApi(payload);
      if (data.summary) {
        state.summary = data.summary;
        saveSummaryCache(state.month, data.summary);
        renderAll();
      }
      closeExpenseModal();
      showToast(isEdit ? '明細を更新しました' : '支出を登録しました');
    } catch (err) {
      showToast(`エラー: ${err.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = state.editingExpense ? '更新' : '登録';
    }
  }

  async function handleDeleteFromModal() {
    if (!state.editingExpense) return;
    const target = state.editingExpense;
    const deleted = await confirmAndDeleteExpense(target);
    if (deleted) {
      closeExpenseModal();
    }
  }

  async function confirmAndDeleteExpense(exp) {
    const label = `${exp.date} ${exp.merchant || exp.category} (${formatYen(exp.amount)})`;
    if (!window.confirm(`以下の明細を削除しますか？\n\n${label}`)) {
      return false;
    }
    try {
      const data = await callPostApi({
        action: 'delete',
        id: exp.id || '',
        rowIndex: exp.rowIndex,
        expectedFingerprint: exp.fingerprint || '',
      });
      if (data.summary) {
        state.summary = data.summary;
        saveSummaryCache(state.month, data.summary);
        renderAll();
      }
      showToast('明細を削除しました');
      return true;
    } catch (err) {
      showError(`削除エラー: ${err.message}`);
      return false;
    }
  }

  /* ==========================================================================
   * AI Extraction Prompt Generator
   * ======================================================================== */

  function buildAiPrompt(type) {
    const activeCats = getActiveCategories();
    const catNames = activeCats.map((c) => c.name).join(' / ');
    const isCard = type === 'card';
    const sourceValue = isCard ? 'card' : 'receipt';
    const targetDesc = isCard
      ? 'クレジットカード・キャッシュレス決済の利用履歴スクリーンショット'
      : 'レシート画像（複数枚可）';

    const rulesLines = isCard
      ? [
          '【重要な抽出・除外ルール】',
          '- 家計簿は原則「発生主義（利用日ベース）」とする。カードの請求月ではなく実際の利用日を date に採用し、対象月の指定がある場合はその月以外の利用日は除外すること',
          '- 以下の「資産移動・非支出」の行は必ず除外すること',
          '  - 証券会社の投信積立・投資信託・株式購入（例: 楽天証券投信積立 など）',
          '  - キャッシュレス決済へのチャージ・残高補充（例: クレジットからのチャージ など）',
          '  - ポイント付与・ポイント運用・ポイント残高',
          '- 「合計」「小計」「お預り」「お釣り」「請求総額」「利用合計」などの集計行・サマリー行は必ず除外すること',
          '- 重複行は必ず除外・統合すること（連続スクロールによる写り込みは1件に統合、クレカ明細とキャッシュレス履歴の二重計上は除外）',
          '- 利用明細ごとの行のみを抽出し、月をまたぐ明細もそのまま日付どおり出力すること',
          '- 返金・キャンセル・値引き行のみマイナス整数（例: -350）で出力し、金額が0円の行は出力しないこと',
          '- 説明文や前置きは書かず、TSVのコードブロックのみを返すこと',
        ]
      : [
          '【重要な抽出ルール】',
          '- 「合計」「小計」「お預り」「お釣り」「請求総額」「利用合計」「ポイント残高」などの集計行・サマリー行は必ず除外すること',
          '- 1枚のレシートに複数商品がある場合、原則として「1レシート＝1行（合計支払額）」にまとめること（ただし食費と日用品など明確にカテゴリが分かれる場合のみカテゴリ別に分割可）',
          '- 返金・キャンセル・値引き行のみマイナス整数（例: -350）で出力し、金額が0円の行は出力しないこと',
          '- 説明文や前置きは書かず、TSVのコードブロックのみを返すこと',
        ];

    return [
      `添付した${targetDesc}から支出明細を読み取り、家計簿取込用のTSV（タブ区切りテキスト）だけをコードブロックで出力してください。`,
      '',
      '【出力形式】',
      '- ヘッダ行は不要、1明細につき1行、以下の7列をタブ（\\t）区切りで出力',
      '  1. date: YYYY-MM-DD（年が省略されている場合は直近の適切な年を補完）',
      '  2. amount: 0以外の整数（カンマ・通貨記号なし。通常支出は正の整数、返金・値引き・ポイント充当など差し引き項目のみマイナス整数）',
      `  3. category: 次の有効カテゴリ名から最も適切なものを1つだけ選択 → [${catNames}]`,
      '  4. merchant: 店名・利用先・内容（簡潔に）',
      isCard
        ? '  5. payment: カード名または決済手段（画像から判別できる名称。不明なら「クレジットカード」）'
        : '  5. payment: 決済手段（現金 / クレジットカード / PayPay など。不明なら空欄）',
      `  6. source: 固定で "${sourceValue}"`,
      '  7. memo: 補足メモ（特になければ空欄）',
      '',
      ...rulesLines,
    ].join('\n');
  }

  function renderPrompt() {
    const activeCats = getActiveCategories();
    $('promptCatCount').textContent = `有効カテゴリ ${activeCats.length}件`;
    $('aiPromptPreview').textContent = buildAiPrompt(state.promptType);
  }

  async function handleCopyPrompt() {
    const text = buildAiPrompt(state.promptType);
    try {
      await navigator.clipboard.writeText(text);
      showToast('AI抽出用プロンプトをコピーしました');
    } catch (_) {
      // Clipboard API 非対応時のフォールバック
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      showToast('AI抽出用プロンプトをコピーしました');
    }
  }

  /* ==========================================================================
   * Normalization & Formatters
   * ======================================================================== */

  function toHalfWidth(str) {
    return String(str).replace(/[！-～]/g, (ch) =>
      String.fromCharCode(ch.charCodeAt(0) - 0xFEE0)
    );
  }

  function normalizeDateLocal(value) {
    const str = toHalfWidth(String(value || '')).trim();
    if (!str) return null;

    let y, m, d;
    let match = str.match(/^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})(?:[T\s].*)?$/);
    if (!match) match = str.match(/^(\d{4})年(\d{1,2})月(\d{1,2})日?$/);
    if (!match) match = str.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (!match) return null;

    y = parseInt(match[1], 10);
    m = parseInt(match[2], 10);
    d = parseInt(match[3], 10);
    if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;

    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
      return null;
    }
    return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }

  function normalizeAmountLocal(value) {
    let str = toHalfWidth(String(value || '')).trim();
    if (!str) return null;
    str = str.replace(/^[▲△]/, '-');
    str = str.replace(/[−－ー‐–—]/g, '-');
    str = str.replace(/[¥￥円$,\s]/g, '');
    if (!/^[+-]?\d+$/.test(str)) return null;
    const num = parseInt(str, 10);
    if (!Number.isFinite(num) || num === 0) return null;
    return num;
  }

  function normalizeSourceLocal(value) {
    const s = String(value || '').trim().toLowerCase();
    return ['receipt', 'card', 'manual'].includes(s) ? s : 'manual';
  }

  function buildDuplicateKey(date, amount, merchant) {
    const normMerchant = String(merchant || '')
      .trim()
      .replace(/[\u3000\s]+/g, ' ')
      .toLowerCase();
    return `${date}|${amount}|${normMerchant}`;
  }

  function getTodayDate() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function getTodayMonth() {
    return getTodayDate().slice(0, 7);
  }

  function formatYen(amount) {
    const n = Number(amount) || 0;
    const sign = n < 0 ? '-' : '';
    return `${sign}¥${Math.abs(Math.round(n)).toLocaleString('ja-JP')}`;
  }

  function formatSignedYen(amount, plusSign) {
    const n = Number(amount) || 0;
    if (n < 0) return `-¥${Math.abs(Math.round(n)).toLocaleString('ja-JP')}`;
    const prefix = plusSign && n > 0 ? '+' : '';
    return `${prefix}¥${Math.round(n).toLocaleString('ja-JP')}`;
  }

  function formatShortTime(isoStr) {
    try {
      const d = new Date(isoStr);
      if (isNaN(d.getTime())) return '';
      return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    } catch (_) {
      return '';
    }
  }

  function escapeHtml(str) {
    return String(str === null || str === undefined ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    if (state.toastTimer) clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      el.classList.add('hidden');
    }, 2600);
  }
})();
