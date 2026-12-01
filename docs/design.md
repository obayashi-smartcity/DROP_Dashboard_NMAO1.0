# DROP_Dashboard_NMAO1.0 設計書

国立国際美術館スタンプラリー（nmao-2026）の参加ファネルと、特典抽選（DROP_Lottery）の当選・受け取り状況をモニターするダッシュボードの設計。

> このリポジトリは GitHub Pages で公開される。本書を含め、コミットするファイルにはスプレッドシート ID・フォルダー ID・パスワード・個人データを書かない（これらは GAS のスクリプトプロパティと `.memo/` にだけ置く）。

## 1. 目的

- スタンプラリー参加者のファネル（アクセス → アカウント作成 → スタンプ獲得 → アンケート → 抽選 → 受け取り）を把握する。
- 特典は **月24名（当たりの受け取り数）** が目安。抽選システムの在庫は実質上限なしのため、初動の抽選・当選・受け取りの実績から、**当選確率（Tiers シート）を調整**する判断材料にする。
- 当たっても受け取らない人の数もモニターする。

## 2. 全体構成

```
[GitHub Pages]                         [Google Apps Script（Webアプリ）]
 login.html → index.html /    -- POST {password} -->
 monitor.html /  パスワード確認（失敗回数でロック）
 simulator.html / survey.html <-- 集計済みJSON ----     ├ 抽選DB（Users / Winners / Tiers）… 毎回直接読む（短時間キャッシュ）
                                                       ├ アンケート（Responses）……………… 毎回直接読む（短時間キャッシュ）
                                                       └ Drive の CSV フォルダー ……………… ファイル更新日時をキーにキャッシュ
```

- 認証・通信は ADPF_Gantt（payment）の実装に倣う。
  - 画面から `fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ password }) })`（プリフライトを起こさない）。
  - GAS 側は `doPost` → `getData(password)` → `checkPassword_()`。失敗回数を CacheService で数え、上限超過で一定時間ロック。
  - 応答は常に `{ ok, ... }`。`error` は `AUTH` / `LOCKED` / `SERVER`。
  - 画面はパスワードを `localStorage` に保持し、`AUTH` / `LOCKED` が返ったら消してログイン画面に戻す。ログアウトボタンで消去。
- **GAS は集計値だけを返す**。userId・deviceId・アカウント名などの個人単位の行は返さない。
- GAS は読み取り専用の権限（`spreadsheets.readonly` / `drive.readonly`）で動かす。シートは Sheets API で読む。
- GAS のソースは `gas/dashboard/` に置く（`.gitignore` の `!gas/*/*.gs` で追跡対象）。ID・パスワードはコードに書かず、スクリプトプロパティから読む。

### 2.1 スクリプトプロパティ

| キー | 内容 |
|---|---|
| `PASSWORD` | 閲覧パスワード（必須） |
| `LOTTERY_SHEET_ID` | 抽選DB（DROP_Lottery_DB）のスプレッドシート ID |
| `SURVEY_SHEET_ID` | アンケート（DROP_Lottery_Survey）のスプレッドシート ID |
| `CSV_FOLDER_ID` | CSV を置く Drive フォルダーの ID（草案 → 正式フォルダーへの切替はここだけ変える） |

### 2.2 GAS の実行ユーザーと権限

- 「次のユーザーとして実行：自分」「アクセスできるユーザー：全員」でデプロイ（パスワード確認は GAS 内で行う）。
- デプロイしたアカウントが、抽選DB・アンケート・CSV フォルダーを閲覧できること。

## 3. データソース

| 区分 | ソース | 読み方 | 鮮度 |
|---|---|---|---|
| アクセス | `src_ga_nmao_first_visit_daily.csv`（日別。4章） | Drive の CSV | 手動更新（平日） |
| アカウント | `mart_user.csv` | Drive の CSV | 手動更新（平日） |
| スタンプ | `mart_stamp.csv` | Drive の CSV | 手動更新（平日） |
| アンケート | DROP_Lottery_Survey › Responses | スプレッドシート直接 | ほぼリアルタイム |
| 抽選 | DROP_Lottery_DB › Users / Winners / Tiers | スプレッドシート直接 | ほぼリアルタイム |

- CSV は Drive の `CSV_FOLDER_ID` 直下からファイル名で探す。同名が複数ある場合は更新日時が最新のものを使う（Drive にアップロードし直すと同名ファイルが増えることがあるため）。
- CSV 集計結果は「ファイル ID＋更新日時」をキーに CacheService に保存（最大6時間）。上書きすれば次回の表示から反映。
- 抽選・アンケートは 60 秒程度の短時間キャッシュ（抽選 GAS と同じシートを読むため、表示の連打で負荷をかけない）。
- 応答に各ソースの更新時刻（CSV の `retrieved_at_jp`／ファイル更新日時、シートの読込時刻）を含め、画面上部に表示する。

## 4. GA アクセス CSV の仕様（日別）

ファイル名：`src_ga_nmao_first_visit_daily.csv`（UTF-8、ヘッダーあり、1日1行）

| 列 | 型 | 内容 |
|---|---|---|
| `event_date` | `YYYY-MM-DD` | 日付（日本時間） |
| `event_count` | 整数 | その日の `first_visit` の件数 |
| `retrieved_at_jp` | `YYYY-MM-DD HH:MM:SS` | 取得日時（日本時間。全行同じ値でよい） |

- BigQuery のビュー `src_ga_nmao_first_visit_daily`（`event_date_jp` で GROUP BY）を CSV に書き出したもの。
- 件数 0 の日は行がない（GROUP BY のため）。GAS 側で欠けた日を 0 として扱う。ヘッダーだけ（0行）の CSV でもエラーにしない。
- 先頭の BOM を取り除いてから読む。
- 行数は数千〜数万行でも負荷上の問題はない（`mart_stamp.csv` 約2MB と同程度以下）。
- 旧ファイル `src_ga_nmao_first_visit_summary.csv`（累計1行）は使わない。

## 5. 集計ルール

### 5.1 共通

- 期間：2026-11-30（OPEN_AT）〜 2027-02-28（CLOSE_AT）。日時はすべて日本時間。
- **週は月曜始まり**。2026-11-30（月）〜12-06（日）を第1週とする。
- **運営メンバーは除外**：`mart_user.is_operation_member = True`（スタンプは `action_account_is_operation_member = True` も）のアカウント。抽選・アンケートは userId を `mart_user.account_id` と突合して除外する。
- `del_flg = True` のアカウントは除外しない。
- テストの抽選・回答は区別できないため除外しない。

### 5.2 ユーザー区分

各ユーザーを次の3区分に分け、画面で色分けする。

| 区分 | 判定 |
|---|---|
| 新規 | `mart_user.inflow_event_id = 'nmao-2026'` |
| 既存 | `mart_user` にあり、`inflow_event_id` が `nmao-2026` 以外 |
| 未同期 | `mart_user` に見つからない（新規登録の同期前に抽選・回答した人。Users が先行するため） |

- スタンプ獲得の人数がアカウント作成の人数を上回ることは許容（既存ユーザーが参加するため）。

### 5.3 ファネル（単位：人。アクセスのみ件数）

**合計（累計）のみ**を表示する。週別のファネルは作らない（要望が出たら検討）。

| 段 | 定義 |
|---|---|
| アクセス | GA `first_visit` の件数の合計 |
| アカウント作成 | `mart_user` で `inflow_event_id = 'nmao-2026'` の件数 |
| スタンプ獲得 | `mart_stamp` で `collab_event_name = 'nmao-2026'` の `action_account_id` のユニーク数 |
| アンケート | Responses の回答行数 |
| 抽選 | Users の行数（1人1行） |
| 当選（当たり） | Users の `結果 = 当たり` |
| 当たり受け取り | Winners の `状態 = 引換済み` かつ当たり |

- 表示：段ごとの人数と前段からの移行率。スタンプ獲得以降はユーザー区分（新規／既存／未同期）の内訳を色分けで表示。
- アクセス・アカウント作成・スタンプ獲得は CSV の更新時点まで、アンケート以降はほぼリアルタイム（画面に注記）。

### 5.4 抽選モニター表

- 列：倍率（Tiers の行。B1＝1倍、B2＝2倍、B3＝3倍、B4＝4倍。ボタン名と設定確率を見出しに表示）。
- 行：
  - 抽選数＝当たり＋はずれ（Users の行数）
  - 当たり：`結果 = 当たり` の件数（うち受け取り済み）
  - はずれ：`結果 = はずれ` の件数（うち受け取り済み）
  - 実績の当選率＝当たり ÷ 抽選数（設定確率と並べる）
- **（うち受け取り済み）**：Users と Winners を `ticketId` で突合し、Winners の `状態 = 引換済み` の件数。**その期間に抽選した人のうち、現時点までに受け取った人数**（コホート方式）。当たり・はずれの両方を数える。
- 期間の切り替え：累計／週別（第1週〜）／日別（2026-12-01〜12-06）。

### 5.5 月の当たり受け取り（上限24名の目安）

- 月ごとに、**当たりの受け取り数（`引換日時` の月で数える）** と 24名を比較（進捗バー）。
- あわせて表示：
  - 当月の当たり数（`抽選日時` の月）
  - **当たったが未受け取りの人数**（累計と当月抽選分）
  - 当たりの受け取り率＝当たり受け取り ÷ 当たり
- 引換期限（REDEEM_DEADLINE）は 2027-02-28。

### 5.6 シミュレーション（別ページ）

月の当たり受け取り見込みを試算し、Tiers の確率を決める材料にする。2種類を表示する。

| 種類 | 内容 | 表示の例 |
|---|---|---|
| 想定シミュレーション | 今の当選確率のままだと、月内の当たり受け取りが何名になるか | 「このままだと 12月の当たり受け取りは約 N 名」 |
| 逆算シミュレーション | 今の当選確率を何倍にすれば、月内の当たり受け取りがおよそ24名になるか | 「当選確率を 0.4 倍にすると約 24 名（B1 10% / B2 20% / B3 30% / B4 40%）」 |

計算式：

```
月の当たり受け取り見込み ＝ 当月の受け取り実績
                         ＋ Σ_倍率（1日あたり抽選数 × 当月の残り日数 × 当選確率）× 当たりの受け取り率
```

- 逆算は、全倍率の当選確率に同じ係数 k を掛けたとき（各倍率は上限100%）に見込みが24名になる k を求める（上限100%で頭打ちになるため、二分探索で求める）。k と、k を掛けた後の倍率ごとの確率を表示する。
- 入力（初期値は実績から自動設定し、画面で変更可）
  - 倍率ごとの 1日あたり抽選数（直近7日の平均。7日未満は期間全体の平均）
  - 倍率ごとの当選確率（初期値は Tiers の設定値）
  - 当たりの受け取り率（初期値は実績。当たりが少ないうちは 100% を初期値にする）
  - 対象月（当月の残り日数で計算／翌月を1か月分で計算）
  - 目標人数（初期値 24）
- 出力：見込み人数と目標の比較、倍率ごとの内訳、逆算の係数 k と確率。
- 「当たったが受け取らない人」は受け取り率で織り込む。受け取り率を 100% にした場合（当たり数ベース）の見込みも併記する。
- シミュレーションはブラウザ内の計算だけで、Tiers シートは書き換えない。

### 5.7 アンケート（別ページ）

- 回答数（累計・週別）とユーザー区分の内訳。
- 設問ごとの選択肢別の回答数（複数選択は「, 」で分けて数える）。倍率（tierId）別のクロス表示は任意。
- 自由記述（`*_other` の列）は表示しない・返さない。
- 設問・選択肢は Responses の列（`q1_*` 〜）から自動で拾う。表示名は画面側の定義で付ける。

## 6. 画面構成

トンマナは DROP_Dashboard_NakaEast1.0 に揃える（サイドバー＋マストヘッド＋KPI タイル＋セクション、配色とフォントは同じ CSS 変数、`DROP.` ロゴ）。

| ファイル | ページ | 主な内容 |
|---|---|---|
| `login.html` | ログイン | パスワード入力のみ。成功したら元のページ（なければ Summary）へ移動 |
| `index.html` | Summary | KPI（アクセス／アカウント作成／スタンプ獲得／アンケート／抽選／当たり受け取り）、累計ファネル |
| `monitor.html` | 抽選モニター | 倍率×結果の表（累計・週別・日別の切替）、月の当たり受け取りと24名の比較、未受け取り |
| `simulator.html` | シミュレーション | 5.6 の試算 |
| `survey.html` | アンケート | 5.7 の集計 |

- 画面は GitHub Pages だけに置く（GAS の doGet で HTML を表示する仕組みは作らない）。
- ログインの流れ：各ページは開いたときに保存済みのパスワードを確認し、なければ `login.html?next=<ページ名>` へ移動する。ログインに成功したらパスワードを保存して `next` のページへ戻る。API が `AUTH` / `LOCKED` を返したときもパスワードを消して `login.html` へ移動する。
- 共通：データ更新時刻の表示、再読込ボタン、ログアウト（パスワードを消して `login.html` へ）。
- 1回の API 呼び出しで全ページ分の JSON を受け取る。ページを移るたびに保存済みのパスワードで再取得する。

```
assets/
  dashboard.css     NakaEast の CSS をベースに
  api.js            ログイン・API 呼び出し・パスワード保持
  summary.js / monitor.js / simulator.js / survey.js
config.js           API_URL（GAS の /exec）
gas/dashboard/
  コード.gs
  appsscript.json
```

## 7. GAS の応答（概要）

```json
{
  "ok": true,
  "generatedAt": "2026-12-01 15:00",
  "sources": { "ga": "...", "mart_user": "...", "mart_stamp": "...", "lottery": "...", "survey": "..." },
  "period": { "start": "2026-11-30", "end": "2027-02-28", "weeks": [{ "key": "W1", "start": "2026-11-30", "end": "2026-12-06" }] },
  "funnel": {
    "access": 0, "signup": 0,
    "stamp": { "new": 0, "existing": 0 },
    "survey": { "new": 0, "existing": 0, "unsynced": 0 },
    "draw": { "new": 0, "existing": 0, "unsynced": 0 },
    "win": { "new": 0, "existing": 0, "unsynced": 0 },
    "winRedeemed": { "new": 0, "existing": 0, "unsynced": 0 }
  },
  "tiers": [{ "tierId": "B1", "name": "当選確率１倍ボタン", "rate": 25, "minPoint": 5, "maxPoint": 9 }],
  "lottery": {
    "total":  { "B1": { "draw": 0, "win": 0, "winRedeemed": 0, "lose": 0, "loseRedeemed": 0 } },
    "weekly": [{ "week": "W1", "B1": {} }],
    "daily":  [{ "date": "2026-12-01", "B1": {} }],
    "monthly": [{ "month": "2026-12", "winRedeemed": 0, "win": 0, "winUnredeemed": 0 }],
    "pace": { "B1": { "drawsPerDay": 0, "basisDays": 7 } }
  },
  "survey": { "total": 0, "weekly": [], "questions": [{ "id": "q1_visit_freq", "multi": false, "counts": { "週に1回以上": 0 } }] }
}
```

- 数値は人数・件数のみ。ユーザー区分の内訳は `{ new, existing, unsynced }` で返す。

## 8. 運用

- CSV の更新：平日に `mart_user.csv`・`mart_stamp.csv`・`src_ga_nmao_first_visit_daily.csv` を Drive の CSV フォルダーに上書き。土日は更新しない（抽選・アンケートは自動で反映）。
- 草案フォルダーから正式フォルダーへ移すときは、スクリプトプロパティの `CSV_FOLDER_ID`（必要なら各 SHEET_ID）を変える。再デプロイは不要。
- 画面の変更は Pages へ push、GAS の変更は新しいバージョンでデプロイ（URL は変えない）。
