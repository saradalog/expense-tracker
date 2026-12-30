# 外部ウィジェット連携ガイド（Android / iPhone・iPad）

このドキュメントでは、GAS Webアプリ（`GET ?action=summary`）のJSONを使ってホーム画面ウィジェットを表示し、タップでPWAのクイック手入力（`?action=quick`）を開く手順をまとめています。

---

## 事前に控える3つの値

| 項目 | 例 |
|---|---|
| `GAS_URL` | `https://script.google.com/macros/s/AKfycb.../exec` |
| `API_TOKEN` | GASの `setup()` 実行ログに出力されたトークン |
| `PWA_URL` | `https://<あなたのGitHubユーザー名>.github.io/<リポジトリ名>/` |

ウィジェット用の取得URLは次の形式です（`month` 省略時はJSTの当月、`includeAll` 省略で軽量レスポンス）。

```text
<GAS_URL>?action=summary&token=<API_TOKEN>
```

返却JSONの主なトップレベルキー：
- `month`（例: `"2026-12"`）
- `totalSpent`（今月支出合計）
- `monthlyBudget`（月間予算）
- `remainingBudget`（残り予算）
- `spentPercent`（消化率 %）
- `todaySpent`（本日支出）
- `daysLeft`（今月残り日数）
- `dailySafeBudget`（1日あたり目安額）
- `topCategories[0..3]`（支出上位4カテゴリ：`name`, `spent`, `budget`, `remaining`, `color`, `sharePercent`, `count`）

---

## 1. Android（KWGT + HTTP Request Shortcuts）

GAS Webアプリは `script.google.com` → `script.googleusercontent.com` へ302リダイレクトを行うため、KWGT単体の `wg()` よりも **HTTP Request Shortcuts** でJSONを取得し、KWGT公式のブロードキャスト受信（`$br(...)`）へ渡す構成が安定します。

### ステップ1：HTTP Request Shortcuts で取得ショートカットを作成

1. Google Play から **HTTP Request Shortcuts** をインストール。
2. 新しいショートカットを作成：
   - **名前**: `家計簿ウィジェット更新`
   - **メソッド**: `GET`
   - **URL**: `<GAS_URL>?action=summary&token=<API_TOKEN>`
   - **詳細設定 → リダイレクトを追跡（Follow Redirects）**: ON
   - **レスポンス処理**: 「バックグラウンドで実行（表示しない）」または「トースト表示」
3. **「スクリプト（実行成功時 / Run on Success）」** に以下を貼り付けます。

```javascript
const data = JSON.parse(response.body);
if (!data.ok) {
  showToast('取得エラー: ' + (data.message || data.error));
} else {
  const sendToKwgt = (key, value) => {
    sendIntent({
      type: 'broadcast',
      action: 'org.kustom.action.SEND_VAR',
      extras: [
        { type: 'string', name: 'org.kustom.action.EXT_NAME', value: 'kakeibo' },
        { type: 'string', name: 'org.kustom.action.VAR_NAME', value: key },
        { type: 'string', name: 'org.kustom.action.VAR_VALUE', value: String(value) },
      ],
    });
  };

  sendToKwgt('month', data.month);
  sendToKwgt('remainingBudget', data.remainingBudget);
  sendToKwgt('totalSpent', data.totalSpent);
  sendToKwgt('monthlyBudget', data.monthlyBudget);
  sendToKwgt('spentPercent', data.spentPercent);
  sendToKwgt('todaySpent', data.todaySpent);
  sendToKwgt('daysLeft', data.daysLeft);
  sendToKwgt('dailySafeBudget', data.dailySafeBudget);
  sendToKwgt('updatedAt', (data.updatedAt || '').slice(11, 16));

  // 上位4カテゴリ（不足分は空文字でクリア）
  const tops = Array.isArray(data.topCategories) ? data.topCategories : [];
  for (let i = 0; i < 4; i++) {
    const idx = i + 1;
    const c = tops[i];
    sendToKwgt('top' + idx + '_name', c ? c.name : '');
    sendToKwgt('top' + idx + '_spent', c ? c.spent : 0);
    sendToKwgt('top' + idx + '_share', c ? c.sharePercent : 0);
  }

  showToast('家計簿ウィジェットを更新しました');
}
```

4. ショートカットを1回実行し、トーストで成功することを確認します。
   - **自動定期更新にしたい場合**: HTTP Request Shortcuts のショートカット設定 →「スケジュール / 定期実行」（または Android の MacroDroid / Tasker）で1〜3時間おきにこのショートカットを起動すると便利です。

---

### ステップ2：KWGT の表示数式テンプレート

ホーム画面に KWGT ウィジェット（推奨 `4x2` または `4x3`）を配置し、テキスト・プログレスバー要素に以下の数式を設定します。

#### 基本数値（カンマ区切り・マイナス記号対応）

| 表示項目 | KWGT 数式 |
|---|---|
| 対象月 | `$br(kakeibo, month)$` |
| 残り予算 | `$if(br(kakeibo, remainingBudget) < 0, "-¥" + mu(abs, br(kakeibo, remainingBudget)), "¥" + br(kakeibo, remainingBudget))$` |
| 残り予算（3桁カンマ付き） | `$if(br(kakeibo, remainingBudget) < 0, "-", "")$¥$tc(reg, mu(abs, br(kakeibo, remainingBudget)), "(?<=\d)(?=(\d{3})+$)", ",")$` |
| 今月支出合計 | `¥$tc(reg, br(kakeibo, totalSpent), "(?<=\d)(?=(\d{3})+$)", ",")$` |
| 月間予算 | `¥$tc(reg, br(kakeibo, monthlyBudget), "(?<=\d)(?=(\d{3})+$)", ",")$` |
| 消化率 | `$br(kakeibo, spentPercent)$%` |
| 1日あたり目安 | `¥$tc(reg, br(kakeibo, dailySafeBudget), "(?<=\d)(?=(\d{3})+$)", ",")$/日（残$br(kakeibo, daysLeft)$日）` |
| 本日支出 | `今日 ¥$tc(reg, br(kakeibo, todaySpent), "(?<=\d)(?=(\d{3})+$)", ",")$` |
| 最終更新時刻 | `更新 $br(kakeibo, updatedAt)$` |

#### 進捗バー（Progress 要素）
- **Progress**: `Custom`
- **Min**: `0` / **Max**: `100`
- **Level（数式）**: `$mu(min, 100, mu(max, 0, br(kakeibo, spentPercent)))$`
- **色（数式）**:
  ```text
  $if(br(kakeibo, spentPercent) > 100, #F87171, if(br(kakeibo, spentPercent) >= 80, #FBBF24, #34D399))$
  ```

#### 上位4カテゴリ表示

```text
1位: $if(br(kakeibo, top1_name) != "", br(kakeibo, top1_name) + "  ¥" + tc(reg, br(kakeibo, top1_spent), "(?<=\d)(?=(\d{3})+$)", ","), "-")$
2位: $if(br(kakeibo, top2_name) != "", br(kakeibo, top2_name) + "  ¥" + tc(reg, br(kakeibo, top2_spent), "(?<=\d)(?=(\d{3})+$)", ","), "")$
3位: $if(br(kakeibo, top3_name) != "", br(kakeibo, top3_name) + "  ¥" + tc(reg, br(kakeibo, top3_spent), "(?<=\d)(?=(\d{3})+$)", ","), "")$
4位: $if(br(kakeibo, top4_name) != "", br(kakeibo, top4_name) + "  ¥" + tc(reg, br(kakeibo, top4_spent), "(?<=\d)(?=(\d{3})+$)", ","), "")$
```

---

### ステップ3：タップアクション設定（PWAクイック手入力 & 手動更新）

1. **ウィジェット本体（または「＋手入力」ボタン要素）の Touch タブ**:
   - Action: `Open Link`
   - URL: `<PWA_URL>?action=quick`
   - → タップするとPWAが起動し、そのまま支出のクイック手入力モーダルが開きます。
2. **右上「更新」アイコン要素の Touch タブ**:
   - Action: `Launch Shortcut`
   - Shortcut: HTTP Request Shortcuts → `家計簿ウィジェット更新`
   - → タップで即座に最新データを再取得します。

---

## 2. iPhone / iPad（Scriptable・Medium / Large 対応）

### セットアップ手順

1. App Store から **Scriptable**（無料）をインストール。
2. Scriptable を開き、右上の `+` で新規スクリプトを作成（名前例: `KakeiboWidget`）。
3. 下のコードをすべて貼り付け、先頭の `GAS_URL` / `API_TOKEN` / `PWA_URL` をご自身の値に書き換えます。
4. ホーム画面を長押し → 左上 `+` → **Scriptable** ウィジェット（**Medium** または **Large**）を追加。
5. ウィジェットを長押し →「ウィジェットを編集」：
   - **Script**: `KakeiboWidget`
   - **When Interacting**: `Open URL`（URL欄は空のままでOK、スクリプト内の `widget.url` が使われます）

### Scriptable コード（そのままコピペ可能）

```javascript
// ============================================================
// 支出家計簿 Scriptable ウィジェット（Medium / Large 対応）
// ============================================================
const GAS_URL = 'https://script.google.com/macros/s/YOUR_DEPLOYMENT_ID/exec';
const API_TOKEN = 'YOUR_API_TOKEN';
const PWA_URL = 'https://YOUR_USERNAME.github.io/YOUR_REPO/';

const CACHE_FILE = 'kakeibo_widget_cache.json';

async function fetchSummary() {
  const fm = FileManager.local();
  const cachePath = fm.joinPath(fm.documentsDirectory(), CACHE_FILE);
  const url = `${GAS_URL}?action=summary&token=${encodeURIComponent(API_TOKEN)}`;

  try {
    const req = new Request(url);
    req.timeoutInterval = 15;
    const data = await req.loadJSON();
    if (!data || !data.ok) {
      throw new Error((data && (data.message || data.error)) || 'API Error');
    }
    fm.writeString(cachePath, JSON.stringify(data));
    return { data, fromCache: false };
  } catch (err) {
    if (fm.fileExists(cachePath)) {
      const cached = JSON.parse(fm.readString(cachePath));
      return { data: cached, fromCache: true, error: String(err) };
    }
    throw err;
  }
}

function formatYen(amount) {
  const n = Math.round(Number(amount) || 0);
  const sign = n < 0 ? '-' : '';
  return `${sign}¥${Math.abs(n).toLocaleString('ja-JP')}`;
}

function drawProgressBar(percent, width, height, fillHex, trackHex = '#1E293B') {
  const ctx = new DrawContext();
  ctx.size = new Size(width, height);
  ctx.opaque = false;
  ctx.respectScreenScale = true;

  const trackPath = new Path();
  trackPath.addRoundedRect(new Rect(0, 0, width, height), height / 2, height / 2);
  ctx.addPath(trackPath);
  ctx.setFillColor(new Color(trackHex));
  ctx.fillPath();

  const ratio = Math.max(0, Math.min(1, (Number(percent) || 0) / 100));
  const fillW = Math.max(ratio > 0 ? height : 0, Math.round(width * ratio));
  if (fillW > 0) {
    const fillPath = new Path();
    fillPath.addRoundedRect(new Rect(0, 0, fillW, height), height / 2, height / 2);
    ctx.addPath(fillPath);
    ctx.setFillColor(new Color(fillHex));
    ctx.fillPath();
  }
  return ctx.getImage();
}

function getStatusColor(percent, remaining) {
  if (remaining < 0 || percent > 100) return '#F87171';
  if (percent >= 80) return '#FBBF24';
  return '#34D399';
}

function buildWidget(result) {
  const data = result.data;
  const family = config.widgetFamily || 'medium';
  const isLarge = family === 'large';

  const widget = new ListWidget();
  const grad = new LinearGradient();
  grad.colors = [new Color('#0B1120'), new Color('#131F35')];
  grad.locations = [0, 1];
  widget.backgroundGradient = grad;
  widget.setPadding(14, 16, 14, 16);

  // タップでPWAクイック手入力画面を直接開く
  const baseUrl = PWA_URL.endsWith('/') ? PWA_URL : `${PWA_URL}/`;
  widget.url = `${baseUrl}?action=quick`;

  // 約30分後に次回更新をリクエスト
  widget.refreshAfterDate = new Date(Date.now() + 30 * 60 * 1000);

  const statusHex = getStatusColor(data.spentPercent, data.remainingBudget);

  // ヘッダー行
  const header = widget.addStack();
  header.centerAlignContent();
  const titleTxt = header.addText(`${data.month} 残り予算`);
  titleTxt.font = Font.semiboldSystemFont(12);
  titleTxt.textColor = new Color('#94A3B8');

  header.addSpacer();

  const pctBadge = header.addText(`${Number(data.spentPercent || 0).toFixed(1)}%${result.fromCache ? ' (cache)' : ''}`);
  pctBadge.font = Font.boldSystemFont(12);
  pctBadge.textColor = new Color(statusHex);

  widget.addSpacer(4);

  // 残り予算（メイン数値）
  const mainRow = widget.addStack();
  mainRow.bottomAlignContent();
  const remTxt = mainRow.addText(formatYen(data.remainingBudget));
  remTxt.font = Font.boldSystemFont(isLarge ? 30 : 26);
  remTxt.textColor = data.remainingBudget < 0 ? new Color('#F87171') : new Color('#F8FAFC');
  remTxt.minimumScaleFactor = 0.7;

  mainRow.addSpacer();

  const dailyTxt = mainRow.addText(`${formatYen(data.dailySafeBudget)}/日`);
  dailyTxt.font = Font.semiboldSystemFont(12);
  dailyTxt.textColor = new Color('#34D399');

  widget.addSpacer(6);

  // メイン進捗バー
  const barWidth = isLarge ? 290 : 280;
  const mainBarImg = widget.addImage(drawProgressBar(data.spentPercent, barWidth, 8, statusHex));
  mainBarImg.imageSize = new Size(barWidth, 8);

  widget.addSpacer(5);

  // サブ指標行
  const metaRow = widget.addStack();
  const spentMeta = metaRow.addText(`支出 ${formatYen(data.totalSpent)} / ${formatYen(data.monthlyBudget)}`);
  spentMeta.font = Font.mediumSystemFont(11);
  spentMeta.textColor = new Color('#94A3B8');

  metaRow.addSpacer();

  const todayMeta = metaRow.addText(`今日 ${formatYen(data.todaySpent)}・残${data.daysLeft}日`);
  todayMeta.font = Font.mediumSystemFont(11);
  todayMeta.textColor = new Color('#64748B');

  widget.addSpacer(isLarge ? 14 : 9);

  // 上位カテゴリ一覧
  const tops = Array.isArray(data.topCategories) ? data.topCategories : [];
  const maxRows = isLarge ? 4 : 3;

  if (tops.length === 0) {
    const empty = widget.addText('今月の支出はまだありません');
    empty.font = Font.systemFont(12);
    empty.textColor = new Color('#64748B');
  } else if (!isLarge) {
    // Medium: コンパクトな上位3件（2列ではなく見やすい1行1カテゴリ）
    for (let i = 0; i < Math.min(maxRows, tops.length); i++) {
      const cat = tops[i];
      const row = widget.addStack();
      row.centerAlignContent();

      const dot = row.addText('● ');
      dot.font = Font.systemFont(9);
      dot.textColor = new Color(cat.color || '#94A3B8');

      const name = row.addText(cat.name);
      name.font = Font.mediumSystemFont(12);
      name.textColor = new Color('#E2E8F0');
      name.lineLimit = 1;

      row.addSpacer();

      const amt = row.addText(formatYen(cat.spent));
      amt.font = Font.semiboldSystemFont(12);
      amt.textColor = new Color('#F8FAFC');

      if (i < Math.min(maxRows, tops.length) - 1) {
        widget.addSpacer(3);
      }
    }
  } else {
    // Large: 上位4カテゴリを予算バー付きで表示
    const secTitle = widget.addText('支出上位カテゴリ');
    secTitle.font = Font.semiboldSystemFont(12);
    secTitle.textColor = new Color('#94A3B8');
    widget.addSpacer(8);

    for (let i = 0; i < Math.min(4, tops.length); i++) {
      const cat = tops[i];
      const row = widget.addStack();
      row.centerAlignContent();

      const dot = row.addText('● ');
      dot.font = Font.systemFont(10);
      dot.textColor = new Color(cat.color || '#94A3B8');

      const name = row.addText(`${cat.name} (${cat.count}件)`);
      name.font = Font.semiboldSystemFont(13);
      name.textColor = new Color('#E2E8F0');
      name.lineLimit = 1;

      row.addSpacer();

      const budgetText = cat.budget > 0 ? ` / ${formatYen(cat.budget)}` : '';
      const amt = row.addText(`${formatYen(cat.spent)}${budgetText}`);
      amt.font = Font.semiboldSystemFont(12);
      amt.textColor = (cat.budget > 0 && cat.spent > cat.budget)
        ? new Color('#F87171')
        : new Color('#F8FAFC');

      widget.addSpacer(4);

      const catPct = cat.budget > 0 ? (cat.spent / cat.budget) * 100 : (cat.sharePercent || 0);
      const catBarColor = (cat.budget > 0 && cat.spent > cat.budget) ? '#F87171' : (cat.color || '#34D399');
      const catBar = widget.addImage(drawProgressBar(catPct, barWidth, 6, catBarColor));
      catBar.imageSize = new Size(barWidth, 6);

      if (i < Math.min(4, tops.length) - 1) {
        widget.addSpacer(9);
      }
    }
  }

  return widget;
}

function buildErrorWidget(err) {
  const widget = new ListWidget();
  widget.backgroundColor = new Color('#0B1120');
  widget.setPadding(16, 16, 16, 16);
  const t = widget.addText('家計簿データ取得エラー');
  t.font = Font.boldSystemFont(14);
  t.textColor = new Color('#F87171');
  widget.addSpacer(6);
  const msg = widget.addText(String(err));
  msg.font = Font.systemFont(11);
  msg.textColor = new Color('#94A3B8');
  return widget;
}

async function main() {
  let widget;
  try {
    const result = await fetchSummary();
    widget = buildWidget(result);
  } catch (err) {
    widget = buildErrorWidget(err);
  }

  if (config.runsInWidget) {
    Script.setWidget(widget);
  } else {
    await widget.presentMedium();
  }
  Script.complete();
}

await main();
```
