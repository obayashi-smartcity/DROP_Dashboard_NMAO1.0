# gas/dashboard — ダッシュボード用の集計 API

DROP_Dashboard_NMAO1.0 の画面（GitHub Pages）にデータを返す Google Apps Script（Webアプリ）。
仕様は [docs/design.md](../../docs/design.md) を参照。

- `コード.gs` … 本体（認証、CSV・抽選DB・アンケートの集計）
- `appsscript.json` … マニフェスト（タイムゾーン Asia/Tokyo、V8、Webアプリの設定、読み取り専用の権限、Sheets API の有効化）

> このリポジトリは公開される。スプレッドシート ID・フォルダー ID・パスワードは、このフォルダーのファイルに書かない。すべてスクリプトプロパティに設定する。

## 権限（読み取り専用）

この GAS の権限は、次の2つの読み取り専用だけにしている。

- `https://www.googleapis.com/auth/spreadsheets.readonly`
- `https://www.googleapis.com/auth/drive.readonly`

- 理由：本番の抽選DB・アンケートを誤って書き換える事故を、仕組みで防ぐため。コードに書き込み処理を足しても、権限エラーになって書き込めない。
- `SpreadsheetApp` は読み取り専用の権限では開けないので使わない。シートは Sheets API（GAS の拡張サービス、v4）の `Values.batchGet` / `Values.get` だけで読む。
- `appsscript.json` の `oauthScopes` を編集できる権限（`…/auth/spreadsheets` など）に変えないこと。

## スクリプトプロパティ

| キー | 内容 |
|---|---|
| `PASSWORD` | 閲覧パスワード（必須） |
| `LOTTERY_SHEET_ID` | 抽選DB（DROP_Lottery_DB）のスプレッドシート ID。Users / Winners / Tiers シートを読む |
| `SURVEY_SHEET_ID` | アンケート（DROP_Lottery_Survey）のスプレッドシート ID。Responses シートを読む |
| `CSV_FOLDER_ID` | CSV を置く Drive フォルダーの ID。直下の `mart_user.csv` / `mart_stamp.csv` / `src_ga_nmao_first_visit_daily.csv` を読む |

- 未設定のキーがあると、応答は `{ ok: false, error: "SERVER", message: "スクリプトプロパティ … が未設定です" }` になる。
- フォルダーやシートを切り替えるときは、プロパティの値だけ変える（再デプロイは不要）。切替後すぐ反映したいときは `clearDashboardCache()` を実行する。

## デプロイ手順

1. デプロイに使う Google アカウントで [script.google.com](https://script.google.com/) を開き、新しいプロジェクトを作る。
   このアカウントが、抽選DB・アンケート・CSV フォルダーを閲覧できること。
2. 「プロジェクトの設定」で「appsscript.json マニフェスト ファイルをエディタで表示する」をオンにする。
3. エディタの `コード.gs` と `appsscript.json` を、このフォルダーの内容で置き換えて保存する。
4. Sheets API は `appsscript.json`（`dependencies.enabledAdvancedServices`）で有効になる。保存後、エディタ左の「サービス」に「Sheets」が表示されていることを確認する（表示されないときはページを再読み込みする）。
5. 「プロジェクトの設定」→「スクリプト プロパティ」に、上の表の4つを設定する。
6. エディタで `testRead` を実行する。初回は権限の確認が出るので許可する（スプレッドシートと Drive の読み取りのみ）。
7. 「デプロイ」→「新しいデプロイ」→ 種類「ウェブアプリ」。
   - 次のユーザーとして実行：**自分**
   - アクセスできるユーザー：**全員**
8. 表示された URL（末尾が `/exec`）を、画面側の `config.js` の `API_URL` に設定する。

コードを変更したとき：「デプロイ」→「デプロイを管理」→ 鉛筆アイコン → バージョン「新バージョン」→「デプロイ」。URL は変わらない。

権限（`appsscript.json` の `oauthScopes`）を変えたとき：エディタで `testRead` を実行して承認し直す。承認し直すまで、Webアプリは権限エラー（`SERVER`）を返す。そのあと上の手順で新バージョンをデプロイする。

## 動作確認

### スクリプトエディタで

| 関数 | 内容 |
|---|---|
| `testRead()` | パスワード確認なし・キャッシュなしで集計し、JSON を実行ログに出す（集計にかかった時間と、日時が読めなかった行の件数も出る） |
| `resetAuthLock()` | パスワード失敗によるロックを解除する |
| `clearDashboardCache()` | CSV 集計・応答・ファイル一覧のキャッシュを消す |

`testRead()` のログで次を確認する。

- 「日時が読めなかった行」：Users の抽選日時、Winners の引換日時（引換済みの行のみ）、Responses の受信日時が 0 件（空のセルも数える。0 でないときは、シートの日時の表示形式を確認する。この件数は応答には入らない）。
- `sources`：各 CSV の更新日時、抽選DB・アンケートの読込時刻が入っている。
- `funnel`：`signup` と `stamp` が CSV の件数と合う。`draw` の合計が Users の行数（運営メンバーを除く）と合う。
- `tiers`：Tiers シートの行（B1〜B4）と当選確率が入っている。
- `lottery.total`：倍率ごとに `draw = win + lose` になっている。
- 応答のどこにも userId・deviceId・アカウント名が含まれていない。

### デプロイ後（Webアプリ）

`<API_URL>` と `<パスワード>` を置き換えて実行する。

```sh
curl -L -H "Content-Type: text/plain;charset=utf-8" -d '{"password":"<パスワード>"}' "<API_URL>"
```

- 正しいパスワード → `{ "ok": true, "generatedAt": …, "funnel": …, "lottery": …, "survey": … }`
- 違うパスワード → `{ "ok": false, "error": "AUTH", … }`
- 失敗が 20 回に達する → `{ "ok": false, "error": "LOCKED", … }`（最後の失敗から 600 秒。すぐ解除するなら `resetAuthLock()`）
- 設定の不足・読み込みエラー → `{ "ok": false, "error": "SERVER", "message": … }`

## キャッシュ

| 対象 | 保持 | キー |
|---|---|---|
| CSV の集計結果 | 最大6時間 | 3ファイルの「ファイル ID＋更新日時」。CSV を上書きすると自動で再集計される |
| CSV のファイル一覧 | 60 秒 | — |
| 応答全体（抽選DB・アンケートを含む） | 60 秒 | — |

- CacheService は 1キー 100KB までのため、分割して保存する。大きすぎる場合は保存せず毎回計算する。
- CSV を上書きしてから画面に反映されるまで、最大 60 秒ほどかかる。

## 集計の補足（design.md 5章に加えて）

- 抽選数は Users の `結果` が「当たり」「はずれ」の行だけを数える（それ以外の行は数えない）。
- 週別は W1（2026-11-30〜）から今週まで。期間外の日付や、日時が読めない行は累計にだけ入る。
- Tiers にない／空の tierId は `unknown` という列にまとめる（該当があるときだけ現れる）。
- `funnel.stamp` にも `unsynced`（スタンプはあるが mart_user にないアカウント）を返す。通常は 0。
- `lottery.pace`：終わった日が7日以上あれば、昨日までの直近7日の平均（`basisDays: 7`）。7日未満なら、開始日から現在までの平均（`basisDays` は経過日数。小数1桁、最小 1）。
- `survey.weekly`：`{ week, total, new, existing, unsynced }`。
- `survey.questions[].byTier`：倍率（tierId）別の選択肢の回答数。`multi` は、複数の選択肢を選んだ回答が1件でもあれば `true`。
