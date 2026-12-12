# 口座明細（freee）を「取込・記帳」の画面に統合する（段階 C・画面の側） 仕様・設計

版 1.3（2026-12-11。1.3 は第 2 歩の監査の直し＝§5.11・§5.8 の 3・§12.2。版 1.0 を**利用者が了解した**＝§11。1.1 は第 1 歩の実装と監査で、止まる側へ変えた所を本文に写したもの＝§4.8 の 13・§4.12・§4.13・§9 の 9〜12。経緯は §12.1。1.2 は第 2 歩（画面）を、関数・処理の順・文・テスト・変異まで具体にしたもの＝§5 の全部・§8 の 14〜18・§10）。

元の設計書は、手元専用の別プロジェクト `freee自動登録` の `docs/05-統合の設計書案.md`（版 0.7。以下「設計書」）。**設計書の §4〜§6 が 2 つのプロジェクトの間の約束**で、この文書はその約束の画面の側（設計書 §8・G1〜G11）を、関数・処理の順・テストまで具体にしたもの。食い違えば設計書の §4〜§6 が勝つ（食い違いを見つけたら実装を止めて報告する）。

対象は `クレカ明細自動仕訳/src/`（GAS）だけ。ジョブ（直下の `src/`、Python）は変えない。見張り役（このパソコンで動く別プロジェクトのプログラム）も変えない。

リスク: **高**（依頼ファイル 1 つが、freee の会計データへの本物の登録を始める。送る・送らないの判断、二重の依頼の防止、認可、古い表示での了解）。監査は Opus 5.5 xhigh。

**このリポジトリは公開。次のものを、この文書・コード・テスト・依頼書・コミットに書かない**: freee の画面を操作するコード（セレクタ・手順・URL）／受け渡しフォルダの ID／見張り役の ID／顧客名・事業所名・口座名・金額。テストの値はすべて架空。行番号でなく関数名で指す。

---

## 1. 目的と、変えないもの

### 1.1 この段がすること

1. 「取込・記帳」の画面に **「口座明細（freee）」の画面**を足す。オーナーだけが使える。
2. その画面から、見張り役に **下見（全顧客／1 顧客）** と **登録（1 顧客・多くて N 件）** を頼む。頼み方は、受け渡しフォルダ（オーナーのマイドライブ）の `requests/` に依頼ファイルを 1 つ書くことだけ。
3. 見張り役が書いた 3 種類のファイル（状態 `status/<依頼ID>.json`・顧客ごとのまとめ `state/<見張り役ID>/customers.json`・合図 `worker/<見張り役ID>/heartbeat.json`）を読んで、件数・進み具合・結果・見張り役が動いているかを出す。
4. 登録は、**確認の窓で［登録する］を押したときだけ**依頼を出す（設計書 §11 の 3＝利用者の決定）。

### 1.2 変えないもの・しないこと

- クレカ・現金の取込・要確認・登録・freee 取込用ファイルの動き。**今あるテストの期待値は §4.15 の 1 本を除いて変えない**（G9）。
- 2 つのスクリプトプロパティ（§4.2）が入っていない間は、画面もサーバーの返事も**今と全く同じ**（`webAppBootstrap` に鍵を足さない・入口のボタンを出さない）。
- GAS から freee へは 1 回も通信しない（`68_FreeeBank.gs` は `UrlFetchApp` を使わない）。
- 見張り役が書くファイル（`status/`・`state/`・`worker/`）を、画面は**書かない・消さない・名前を変えない**（§4.12 の掃除だけが、終わった依頼の `requests/`・`status/` をごみ箱へ入れる）。
- この段でしないこと（設計書 §10 の D）: 結果が分からない行を画面から閉じる（`resolve`）／残ったロックの片付け（`unlock`）／途中で止める（`cancel`）／登録後の自動の確かめ／複数の顧客を続けて登録／スタッフの利用（K-W1）。

## 2. 全体の形

```
画面（81_WebAppUi.html）                 サーバー（68_FreeeBank.gs）                受け渡しフォルダ（Drive）
［口座明細(freee)］を開く ─ webAppFreeeBankOverview ─→ 準備・合図・まとめ・動いている依頼を読む ←─ heartbeat.json / customers.json
［下見］［登録］→ 確認の窓 ─ webAppFreeeBankStart ──→ ロック → 見ていた値と比べる → 監査 →
                                                      控え（プロパティ）→ 依頼ファイルを 1 回だけ作る ─→ requests/<依頼ID>.json
15 秒ごと ─────── webAppFreeeBankStatus ─→ 状態を読む（Sheets API なし）            ←─ status/<依頼ID>.json
                                                      終わり → 監査 → 控えを空に
```

- 「動いている依頼」は多くて 1 つ。その控えはスクリプトプロパティ `FREEE_BANK_STATE_V1`（§4.3）に持つ。**マスターに新しいタブは作らない**（設計書 §12）。
- 件数・予定表 ID・ハッシュの正本は、見張り役の `customers.json`。画面はそれを写して見せ、依頼を出す直前にサーバーが読み直して比べる（G1）。

## 3. 安全の条件（すべてテストで確かめる）

設計書 §6.2 の G1〜G11 をそのまま守る。番号は設計書と同じ。この文書で具体にした点だけを書く。

| 番号 | 条件（この文書での形） |
|---|---|
| G1 | 依頼を出せるのはオーナーだけ（`authorizeOwner`）。`run` は、画面が確認の窓に出していた値（予定表 ID・ハッシュ・残り 2 つ・`customers.json` の `epoch` と `seq`）と押す件数 N を送る。サーバーはロックの中で `customers.json` を読み直し、**6 つ全部が同じ**で 1 ≤ N ≤ 残りの合計のときだけ依頼を書く。依頼の `planId`・`planSha256` はサーバーが読んだ値、**`maxRows` は N そのまま**。1 つでも違えば `STALE_VIEW` |
| G2 | 監査を先に書く。書けなければ控えも依頼ファイルも作らない（`REQUIRED_LOG_WRITE_FAILED`） |
| G3 | 見張り役が `ALIVE`（§4.6）でなければ依頼を出さない。「確かめ中」でも出さない |
| G4 | 控えに終わっていない依頼があれば新しい依頼を出さない。確かめ・控え・ファイルの作成は 1 つの `withScriptLock_` の中 |
| G5 | 依頼には画面が作る 1 回限りの印（`token`）が要る。同じ印の押し直し・再送は、新しい依頼を作らず前の依頼 ID を返す（下見にも当てる） |
| G6 | 受け渡しフォルダが「マイドライブの直下・ごみ箱でない・共有なし・持ち主がオーナー本人」でなければ準備ができていないとして止める。依頼を出すたびに、ロックの中で受け渡しフォルダと `requests/` を確かめ直す |
| G7 | 状態を聞く入口は、終わっていない間は Sheets API を 1 回も呼ばない（Drive・プロパティ・キャッシュだけ）。終わりを見つけた 1 回だけ監査を書く |
| G8 | 読めない・壊れている・知らない項目がある・型が違う・前に見たものより古いファイルは「まだ分からない」（`UNKNOWN`）。勝手に「済んだ」にも「届かなかった」にもしない |
| G9 | クレカ・現金の関数とその外への呼び出しは今と同じ。プロパティが無ければ `webAppBootstrap` の返事は今と同じ |
| G10 | 返す値・監査・ログ・例外に出すのは設計書 §4 の項目だけ。フォルダ ID・見張り役の ID・メールアドレスを出さない。事業所名と、結果が分からない行の日付・金額・口座名は**画面にだけ**出す（監査・ログに書かない） |
| G11 | 拾われなかった依頼を画面の側で閉じるのは、(a) 状態のファイルが**無い**（読めない、ではない）(b) 合図が正しく読めて見張り役の ID が合う (c) 合図の `writtenAt` ≥ 依頼の `createdAt`+12 分 (d) 合図の `busy` が null (e) 合図の `recent` にその依頼が無い、の全部のときだけ |
| F1 | **依頼ファイルを作る呼び出し（`createFile`）は 1 つの依頼につき 1 回だけ。** 例外・時間切れのどれでも作り直さない・書き直さない（届いていれば 2 つ目になる）。作った後は中身を変えない |
| F2 | 依頼ファイルの中身は設計書 §4.2 の 10 個の鍵ちょうど・その順・4,096 バイト以下。画面から来た文字列をファイルの名前やパスに使わない（名前はサーバーが作った UUID だけ） |
| F3 | 控え（プロパティ）が読めない・形が違うときは、依頼を出さない（`FREEE_BANK_STATE_INVALID`）。自動で作り直さない |
| F4 | `customers.json` の `journals` が `unreadable`・その顧客の `open` が 1 以上・`plan.state` が `done` でない・`basedOnRequestId` が §4.7 の「今のもの」でない、のどれかなら `run` を出さない |
| F5 | 終わりの監査が書けなければ控えを空にしない（次の依頼は出せないまま。次の問い合わせでやり直す） |

## 4. 第 1 歩: サーバー（GAS）

### 4.1 変えるファイル

- **新しい** `src/68_FreeeBank.gs`（この段の本体。全部ここに置く）。
- `src/80_WebApp.gs`: §4.11 の 2 つだけ（入口 3 つを足す・`webAppBootstrap` に条件つきで鍵を 1 つ足す）。
- テスト: 新しい `test/freee-bank.test.js`（`fb N`）／`test/gas-stubs.js`・`test/gas-harness.js`（**足すだけ**。§4.14 の偽物）／`test/webapp-settings-load.test.js` の `wsl 5`（§4.15）。`run-tests.js` は `*.test.js` を自分で拾うので変えない。
- **触らない**: `81_WebAppUi.html`（第 2 歩）・`06_ErrorCatalog.gs`（コードは返事の `code` と画面の文の表で扱い、カタログに足さない）・`62_AuditLog.gs`・`03_Authorization.gs`・`65`〜`67`・`appsscript.json`（スコープは今ある `drive` で足りる。`CacheService`・`PropertiesService` はスコープ不要）・ジョブ。

### 4.2 定数

```
FREEE_BANK_PROPERTIES_ = {QUEUE_FOLDER: 'FREEE_BANK_QUEUE_FOLDER_ID', WORKER_ID: 'FREEE_BANK_WORKER_ID',
                          STATE: 'FREEE_BANK_STATE_V1'}
FREEE_BANK_FOLDER_ID_PATTERN_ = /^[A-Za-z0-9_-]{10,100}$/
FREEE_BANK_UUID_PATTERN_      = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
FREEE_BANK_MANAGEMENT_ID_PATTERN_ = /^[A-Z]{2}[0-9]{4}$/
FREEE_BANK_PLAN_ID_PATTERN_   = /^[0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{4}$/
FREEE_BANK_SHA256_PATTERN_    = /^[0-9a-f]{64}$/
FREEE_BANK_ISO_PATTERN_       = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$/
FREEE_BANK_CODE_PATTERN_      = /^[A-Za-z][A-Za-z0-9_]{0,63}$/
FREEE_BANK_DIR_NAMES_   = ['requests', 'status', 'state', 'worker']
FREEE_BANK_STATES_      = ['RECEIVED','LOGIN_WAIT','RUNNING','DONE','PARTIAL','STOPPED','UNKNOWN_RESULT',
                           'FAILED','INTERRUPTED','REJECTED','EXPIRED']
FREEE_BANK_END_STATES_  = ['DONE','PARTIAL','STOPPED','UNKNOWN_RESULT','FAILED','INTERRUPTED','REJECTED','EXPIRED']
FREEE_BANK_MAX_BYTES_   = {request: 4096, status: 262144, customers: 1048576, heartbeat: 65536}
FREEE_BANK_MAX_SAME_NAME_ = 10          // 同じ名前のファイルをこれより多く見たら「読めない」
FREEE_BANK_MAX_CUSTOMERS_ = 500; FREEE_BANK_MAX_OPEN_ROWS_ = 200; FREEE_BANK_MAX_RECENT_ = 50
FREEE_BANK_HEARTBEAT_MAX_AGE_MS_ = 180000   // 合図の古さの上限（設計書 §4.5 の (b)。3 分）
FREEE_BANK_OBSERVE_WINDOW_MS_    = 180000   // 違う seq を 2 回、3 分以内（同 (a)）
FREEE_BANK_FUTURE_TOLERANCE_MS_  = 120000   // 時計のずれ（2 分）
FREEE_BANK_CLOSE_AFTER_MS_       = 720000   // G11 の 12 分（期限 10 分+ずれ 2 分）
FREEE_BANK_RECENT_KEEP_          = 20       // 控えに残す直近の依頼
FREEE_BANK_CACHE_ = {DIRS: 'FREEE_BANK_DIRS_V1_', HEARTBEAT: 'FREEE_BANK_HB_V1_', SEEN: 'FREEE_BANK_SEEN_V1_'}
FREEE_BANK_CACHE_SECONDS_ = {DIRS: 600, HEARTBEAT: 600, SEEN: 21600}
FREEE_BANK_OPERATION_ = {OVERVIEW: 'WEBAPP:口座明細の一覧', START: 'WEBAPP:口座明細の依頼',
                         STATUS: 'WEBAPP:口座明細の状態', PREPARE_OPS: 'OPS:口座明細の準備',
                         CHECK_OPS: 'OPS:口座明細の確かめ', CLOSE_OPS: 'OPS:口座明細の依頼を閉じる',
                         SWEEP_OPS: 'OPS:口座明細の掃除'}
```

時刻はすべて `apiClockNow_()`（ミリ秒）から取る（テストが時計を差し替えられる）。依頼の `createdAt` は `new Date(apiClockNow_()).toISOString()`（見張り役は、この形にちょうど戻る文字列だけ受ける。`nowIso_()` の `+09:00` の形は使わない）。

### 4.3 控え（スクリプトプロパティ `FREEE_BANK_STATE_V1`）

```json
{ "v": 1,
  "active": null,
  "lastWorkerEnded": null,
  "recent": [ { "token": "<UUID>", "requestId": "<UUID>", "kind": "run", "createdAt": "<ISO>", "closed": "WORKER" } ] }
```

- `active`（動いている依頼。無ければ null）: `{requestId, token, kind, all, managementId, planId, maxRows, createdAt}`（`managementId` は 1 顧客のときだけ。全顧客の下見は null）。
- `lastWorkerEnded`: **見張り役が終わりの状態を書いた**依頼のうち、画面が最後に閉じたものの ID（G11 と運用関数で閉じたものは入れない）。
- `recent`: 直近 20 件（古いものから捨てる）。`closed` は `null`（まだ動いている）・`'WORKER'`・`'NOT_DELIVERED'`・`'OPS'`。
- `freeeBankStateRead_()` → `{ok:true, state}`／`{ok:false}`。プロパティが無ければ初めの形（`active:null`・`lastWorkerEnded:null`・`recent:[]`）。JSON でない・`v` が 1 でない・鍵がこの 4 つちょうどでない・型や形が違う → `{ok:false}`（F3）。
- `freeeBankStateWrite_(state)`: `setProperty` → すぐ `getProperty` で読み返し、書いた文字列と同じでなければ例外。**ロックの中からだけ呼ぶ**。

### 4.4 見張り役のファイルを読む・確かめる

**`freeeBankReadJson_(folderId, name, maxBytes, validate)` → `{ok:true, doc}`／`{ok:false, reason:'MISSING'|'UNREADABLE'}`**

1. `DriveApp.getFolderById(folderId).getFilesByName(name)` を回す（`getFilesByName` はごみ箱を返さないが、念のため `isTrashed()` のものは飛ばす）。11 個目を見たら `UNREADABLE`。1 つも無ければ `MISSING`。
2. 候補ごとに: `getSize() > maxBytes` → その候補は捨てる（読まない）。`getBlob().getDataAsString('UTF-8')` → `JSON.parse` → `validate(doc)`。どこかで例外・`validate` が false → その候補は捨てる。
3. 残った候補が 0 → `UNREADABLE`。2 つ以上 → `freeeBankNewer_` で一番新しいもの（設計書 §4.1）。
4. 例外は外へ出さない（`UNREADABLE`）。

**`freeeBankNewer_(a, b)`**（a が b より新しければ true）: `epoch` が同じ → `a.seq > b.seq`。違う → `Date.parse(a.writtenAt) > Date.parse(b.writtenAt)`。

**`freeeBankFresh_(cacheKey, doc)` → true／false（G8 の「前より古い」）**: キャッシュ（`FREEE_BANK_CACHE_.SEEN + cacheKey`、6 時間）に最後に見た `{epoch, seq, writtenAt}` を持つ。前のものがあり、`freeeBankNewer_(前, doc)` が true なら false（使わない）。そうでなければ今のものを入れて true。キャッシュの読み書きが投げたら true（古さの見張りは「できる範囲」。G1 の比べと合図の見方は別に効く）。`cacheKey` は `'C'`（まとめ）・`'S_' + 依頼ID`（状態）。合図は §4.6 の中で見る。

**形の確かめ（どれも「鍵がこの一覧ちょうど」。余分・不足・型違い・範囲外は false）**

共通: `v === 1`／`epoch` は UUID／`seq` は 1 以上の整数／`writtenAt` は `FREEE_BANK_ISO_PATTERN_` に当たり `Date.parse` が有限。以下「数」は 0 以上の整数、「ISO」は同じ確かめ。

- **状態 `freeeBankValidStatus_(doc, requestId)`** — 鍵: `v, requestId, kind, state, code, overdue, receivedAt, startedAt, finishedAt, progress, result, epoch, seq, writtenAt`。
  - `requestId === 頼んだ ID`／`kind` は `'plan'`・`'run'`・null／`state` は `FREEE_BANK_STATES_` のどれか／`code` は null か `FREEE_BANK_CODE_PATTERN_`／`overdue` は真偽／`receivedAt` は ISO／`startedAt`・`finishedAt` は ISO か null。終わりの状態なら `finishedAt` は null でない。
  - `progress` は null か、鍵 `managementId, companiesDone, companiesTotal, pressed, maxRows` ちょうど（`managementId` は型に当たる文字列か null、3 つは数、`maxRows` は 1 以上の整数か null）。
  - `result` は null か、鍵 `exitCode, planId, registered, notRun, alreadyDone, notFound, companies, rows, open` ちょうど（`exitCode` は整数か null／`planId` は型に当たる文字列か null／4 つは数／`companies` は鍵 `done, stopped, failed, notInFreee` ちょうどで全部数／`rows` は鍵 `keep, karibarai, stop` ちょうどで全部数／`open` は 200 個までの配列で、各要素は鍵 `date, amount, account` ちょうど: `date` は 20 文字までの文字列か null、`amount` は 40 文字までの文字列か有限の数か null、`account` は 100 文字までの文字列か null）。
- **まとめ `freeeBankValidCustomers_(doc)`** — 鍵: `v, basedOnRequestId, journals, customers, epoch, seq, writtenAt`。
  - `basedOnRequestId` は UUID か null／`journals` は `'ok'`・`'unreadable'`／`customers` は 500 個までの配列・`managementId` の重なりなし。
  - 各顧客の鍵: `managementId, name, plan, remaining, notFound, open, lastRun` ちょうど。`managementId` は型／`name` は 200 文字までの文字列／`notFound` は数。
  - `plan` の鍵: `planId, sha256, createdAt, state, reasonCode, accounts, rows` ちょうど。`planId` は型か null／`sha256` は 64 桁か null／`createdAt` は 40 文字までで `Date.parse` が有限の文字列か null／`state` は `'done'`・`'stopped'`・`'failed'`／`reasonCode` は `FREEE_BANK_CODE_PATTERN_` か null／`accounts` は数／`rows` は `keep, karibarai, stop`。
  - `remaining` は null か鍵 `keep, karibarai` ちょうど（数）。`open` は null か数。**`journals === 'unreadable'` なら全顧客の `remaining`・`open` が null、`'ok'` なら全顧客で null でない**（合わなければ false）。
  - `lastRun` は null か鍵 `requestId, finishedAt, registered` ちょうど（UUID／40 文字までの文字列か null／数）。
- **合図 `freeeBankValidHeartbeat_(doc)`** — 鍵: `v, workerId, tool, busy, recent, epoch, seq, writtenAt`。`workerId` は UUID／`tool` は 64 文字までの文字列／`busy` は null か鍵 `requestId, kind` ちょうど（UUID／`'plan'`・`'run'`）／`recent` は 50 個までの配列で各要素は鍵 `requestId, state` ちょうど（UUID／`FREEE_BANK_STATES_` のどれか）。

### 4.5 準備とフォルダ

**`freeeBankConfigured_()` → 真偽**: 2 つのプロパティが両方あり、型（フォルダ ID・UUID）に当たる。Drive を呼ばない（`webAppBootstrap` が使う）。

**`freeeBankFolderPrivate_(folder, ownerEmail)` → 真偽**（G6）: `isTrashed()` が false／`getSharingAccess() === DriveApp.Access.PRIVATE`／`getSharingPermission() === DriveApp.Permission.NONE`／`getEditors().length === 0`／`getViewers().length === 0`／`getOwner()` のメール（小文字・前後の空白なし）が `ownerEmail` と同じ。どれかが投げたら false。

**`freeeBankChildFolder_(parent, name)` → フォルダ／null**: `parent.getFoldersByName(name)` のうちごみ箱でないものが**ちょうど 1 つ**のときだけそれを返す。

**`freeeBankDirs_(fresh)` → `{ok:true, dirs:{queue, requests, status, state, worker}}`（どれもフォルダ ID。`state`・`worker` は見張り役の ID の子フォルダ）／`{ok:false, missing:[…]}`**

1. `freeeBankConfigured_()` でなければ `missing` に足りないプロパティの名前。
2. `fresh` でなく、キャッシュ（`DIRS` + フォルダ ID + `_` + 見張り役 ID、10 分）にあればそれを返す。
3. `ownerEmail = masterOwnerEmail_()`（空なら `missing: ['OWNER']`）。受け渡しフォルダを開く（開けなければ `QUEUE_FOLDER`）。
4. 親がちょうど 1 つで、その ID が `DriveApp.getRootFolder().getId()` と同じ（違えば `QUEUE_NOT_IN_ROOT`。親から受け継ぐ共有を測っていないため。設計書 §13.1）。
5. `freeeBankFolderPrivate_` を、受け渡しフォルダ・`requests`・`status`・`state/<ID>`・`worker/<ID>` の 5 つに当てる（どれかが false → `QUEUE_NOT_PRIVATE`）。子フォルダは `freeeBankChildFolder_` で引く（4 つのどれかが無い・2 つある → `QUEUE_SUBFOLDERS`。`state/<ID>`・`worker/<ID>` が無い → `WORKER_FOLDERS`＝見張り役がまだ 1 回も動いていない）。
6. 通ればキャッシュに入れて返す。**作らない・直さない**（読むだけ）。

**`freeeBankReadiness_()` → `{ready, missing}`**: `freeeBankDirs_(false)` と `freeeBankStateRead_()`（`{ok:false}` なら `missing` に `STATE_INVALID`）。

### 4.6 見張り役が動いているか（設計書 §4.5）

**`freeeBankWorker_(dirs, nowMs)` → `{state:'ALIVE'|'CHECKING'|'STOPPED'|'CLOCK_SKEW', lastSeenAt, heartbeat}`**（`heartbeat` は確かめた合図か null。`lastSeenAt` は合図の `writtenAt` か `''`）

1. 合図を `freeeBankReadJson_(dirs.worker, 'heartbeat.json', …, freeeBankValidHeartbeat_)` で読む。読めない・無い → `STOPPED`・`heartbeat: null`。
2. `heartbeat.workerId` がプロパティと違う → `STOPPED`・`heartbeat: null`。
3. `Date.parse(writtenAt) − nowMs > 120000` → `CLOCK_SKEW`（依頼は出せない。パソコンの時計が狂っていると期限が狂う）。
4. キャッシュ（`HEARTBEAT` + 見張り役 ID、10 分）の覚え `{a, b}`（b が最後に見たもの。どちらも `{epoch, seq, writtenAt, at}`、`at` は**最初に見たサーバーの時刻**）を読む。
   - b が無い、または合図が b と `epoch`・`seq` のどちらかで違い、かつ `freeeBankNewer_(b, 合図)` が false → `a = b`、`b = {合図の epoch・seq・writtenAt, at: nowMs}` にして入れ直す。
   - 合図が b より古い（`freeeBankNewer_(b, 合図)` が true）→ 覚えを変えない（古い写し）。
   - キャッシュの読み書きが投げた → 覚えは無いものとして進む（`ALIVE` にならない＝止まる側）。
5. `nowMs − Date.parse(writtenAt) > 180000` → `STOPPED`。
6. a と b が両方あり、`nowMs − a.at ≤ 180000` かつ `nowMs − b.at ≤ 180000` → `ALIVE`。そうでなければ `CHECKING`。

**ファイルの更新日時（`getLastUpdated`）は使わない。**

### 4.7 顧客ごとのまとめ

**`freeeBankCustomers_(dirs, state)` → `{state:'OK'|'MISSING'|'UNREADABLE'|'JOURNALS_UNREADABLE', current, epoch, seq, writtenAt, list}`**

1. `freeeBankReadJson_(dirs.state, 'customers.json', …, freeeBankValidCustomers_)`。`MISSING`・`UNREADABLE` はそのまま（`list: []`・`current: false`）。`freeeBankFresh_('C', doc)` が false → `UNREADABLE`。
2. `current`（今のものか。設計書 §4.4 の終わりの段）= `state.lastWorkerEnded === null || doc.basedOnRequestId === state.lastWorkerEnded`。
3. `list` は `doc.customers` をそのまま（`managementId` の順）。`lastRun` からは `requestId` を落として `{finishedAt, registered}` だけにする。
4. `doc.journals === 'unreadable'` → `state: 'JOURNALS_UNREADABLE'`（一覧は出すが、`run` は出せない）。

### 4.8 依頼を出す

**`freeeBankEnqueue_(request)` → `{ok:true, requestId, duplicate}`／`{ok:false, code, …}`**

画面から来る `request`（**鍵はこの一覧ちょうど**。違えば `BAD_REQUEST`）:

| `kind` | 鍵 |
|---|---|
| `'plan'` | `kind, token, all, managementId`（`all === true` なら `managementId === null`。`all === false` なら型に当たる文字列） |
| `'run'` | `kind, token, managementId, count, seen`（`count` は 1 以上の整数。`seen` は鍵 `planId, sha256, keep, karibarai, epoch, seq` ちょうどで、型・64 桁・数・数・UUID・1 以上の整数） |

`token` は UUID（小文字）。

処理の順:

1. `auth = authorizeOwner(FREEE_BANK_OPERATION_.START)`。
2. `request` の形（上の表）。だめなら `{ok:false, code:'BAD_REQUEST'}`。
3. `withScriptLock_(function() { return freeeBankEnqueueLocked_(auth, request); })`。

**`freeeBankEnqueueLocked_(auth, request)`**（番号の順。途中で返したら、その後は何もしない）:

1. `freeeBankStateRead_()`。`{ok:false}` → `FREEE_BANK_STATE_INVALID`。
2. `state.recent` に同じ `token` がある → `{ok:true, requestId: その依頼ID, duplicate:true}`（G5。新しい依頼は作らない。その依頼がもう終わっていても同じ）。
3. `freeeBankDirs_(true)`（**キャッシュを使わない**。G6）。`{ok:false}` → `FREEE_BANK_NOT_READY`・`missing`。
4. `state.active` があれば `freeeBankSettleLocked_(state, dirs, nowMs)`（§4.9）。それでも `active` が残る → `REQUEST_ACTIVE`（G4）。
5. `worker = freeeBankWorker_(dirs, nowMs)`。`ALIVE` でない → `WORKER_NOT_ALIVE`・`worker: worker.state`（G3）。`worker.heartbeat.busy !== null` → `WORKER_BUSY`（画面を通らない依頼が動いている。出しても断られるだけなので出さない）。
6. `kind === 'plan'` で `all === false`、または `kind === 'run'` のとき、まとめを読む（`freeeBankCustomers_`）:
   - `MISSING`・`UNREADABLE` → `CUSTOMERS_UNREADABLE`。
   - その `managementId` が `list` に無い → `UNKNOWN_CUSTOMER`。
   - `run` だけ、次を**この順**に: `JOURNALS_UNREADABLE` → `JOURNALS_UNREADABLE`／`current` が false → `CUSTOMERS_NOT_CURRENT`／顧客の `plan.state !== 'done'`・`planId` か `sha256` が null → `NOT_PLANNED`／`open !== 0` → `OPEN_RECORD`／**見ていた値**: `seen.planId === plan.planId`・`seen.sha256 === plan.sha256`・`seen.keep === remaining.keep`・`seen.karibarai === remaining.karibarai`・`seen.epoch === まとめの epoch`・`seen.seq === まとめの seq` の 6 つが全部成り立たなければ `STALE_VIEW`（G1）／`count > remaining.keep + remaining.karibarai` → `BAD_COUNT`。
7. `requestId = String(Utilities.getUuid()).toLowerCase()`（型に当たらなければ `FREEE_BANK_WRITE_FAILED`）。`createdAt = new Date(nowMs).toISOString()`。
8. 依頼の中身を作る（**鍵はこの 10 個・この順**。F2）:
   ```
   {v:1, requestId, workerId: プロパティの値, createdAt, kind,
    all: (plan で全顧客なら true、ほかは false),
    managementIds: (全顧客の下見は []、ほかは [managementId]),
    planId: (run はまとめの plan.planId、plan は null),
    planSha256: (run はまとめの plan.sha256、plan は null),
    maxRows: (run は request.count そのまま、plan は null)}
   ```
   `text = JSON.stringify(body)`。UTF-8 のバイト数が 4,096 を超えたら `FREEE_BANK_WRITE_FAILED`（何も書かない）。
9. **監査を先に**（G2）: `appendAuditRowsUnlocked_([{type:'FREEE_BANK_REQUEST', actor: auth.userEmail, targetType:'FREEE_BANK', targetId: requestId, customerId: managementId か '', before:'', after:{requestId, kind, all, managementId, planId, planSha256, maxRows, remaining:{keep, karibarai}（run だけ）}, reason:'WEBAPP'}])` → `SpreadsheetApp.flush()`。投げたら `makeCatalogError_('REQUIRED_LOG_WRITE_FAILED')` を投げる（控え・ファイルは 0）。
10. **控えを書く**: `state.active = {requestId, token, kind, all, managementId, planId, maxRows, createdAt}`、`state.recent` の終わりに `{token, requestId, kind, createdAt, closed:null}`（20 件を超えた分は頭から捨てる）→ `freeeBankStateWrite_(state)`。投げたら、失敗の監査（`after:{requestId, failed:'FREEE_BANK_WRITE_FAILED'}`・`reason:'WEBAPP_FAILED'`。書けなくても握る）を書いて `FREEE_BANK_WRITE_FAILED`（ファイルは作らない）。
11. **依頼ファイルを 1 回だけ作る**（F1）: `DriveApp.getFolderById(dirs.requests).createFile(requestId + '.json', text, MimeType.PLAIN_TEXT)`。
12. 確かめ: `getFilesByName(requestId + '.json')` がちょうど 1 つで、中身が `text` と同じ → `{ok:true, requestId, duplicate:false}`。
13. 11 が投げた・12 が合わないとき（**作り直さない。控えも戻さない**＝版 1.1）:
    - 1 個あり中身が同じ → 12 と同じく成功（11 が投げていても）。
    - それ以外（0 個・2 個以上・中身が違う・確かめが投げた・ごみ箱かどうかが分からない）→ 控えは**そのまま**にして `{ok:false, code:'FREEE_BANK_START_UNCONFIRMED', requestId}`（画面は動いている依頼として見張る。状態のファイルが出れば普通に進み、出なければ G11 が 12 分後に閉じる）。11 が投げていたときは失敗の監査（`after:{requestId, failed:'FREEE_BANK_START_UNCONFIRMED'}`・`reason:'WEBAPP_FAILED'`）も書く。
    - **理由**: 作る呼び出しは、作れた後に投げることがあり、直後の名前の検索に出ないこともある。「0 個＝届いていない」として控えを戻すと、2 つ目の依頼が出せて、1 つ目も後から動けば、頼んだ件数を超えて登録されうる（版 1.0 は 0 個なら控えを戻す形だった）。`FREEE_BANK_WRITE_FAILED` は `createFile` より前（7・8・10）でだけ返す。
14. 1 つの依頼の中では、見張り役の ID は `freeeBankDirs_` が読んだ 1 つの値だけを使う（フォルダの確かめ・合図の比べ・まとめの「前に見た」の鍵・依頼の `workerId`。プロパティを読み直さない）。`freeeBankDirs_` は `{ok:true, dirs, workerId}` を返し、`freeeBankWorker_(dirs, nowMs, workerId)`・`freeeBankCustomers_(dirs, state, workerId)`・`freeeBankPhase_(active, dirs, nowMs, workerId)`・`freeeBankSettleLocked_(state, dirs, nowMs, workerId)` はそれを受け取る。

### 4.9 状態を読む・閉じる

**`freeeBankPhase_(active, dirs, nowMs)` → `{phase, status, worker}`**（読むだけ。書かない）

1. `r = freeeBankReadJson_(dirs.status, active.requestId + '.json', …, (doc) => freeeBankValidStatus_(doc, active.requestId))`。
2. `r.ok` で `freeeBankFresh_('S_' + requestId, doc)` が true → `phase = doc.state`（`status = doc`）。false → `phase = 'UNKNOWN'`。
3. `r.reason === 'UNREADABLE'` → `phase = 'UNKNOWN'`（G8）。
4. `r.reason === 'MISSING'` → `worker = freeeBankWorker_(dirs, nowMs)` を見て、G11 の (b)〜(e) が全部成り立てば `phase = 'NOT_DELIVERED'`、そうでなければ `phase = 'WAITING'`。(b) は `worker.heartbeat` が null でないこと（合図が読めて ID が合う。`ALIVE` でなくてよい）、(c) は `Date.parse(heartbeat.writtenAt) ≥ Date.parse(active.createdAt) + 720000`。

**`freeeBankSettleLocked_(state, dirs, nowMs)` → `{phase, status}`**（ロックの中。`state` を書き換えて返す）

1. `p = freeeBankPhase_(state.active, dirs, nowMs)`。
2. `p.phase` が終わりの状態（8 つ）→ 終わりの監査 `{type:'FREEE_BANK_END', actor, targetType:'FREEE_BANK', targetId: requestId, customerId: active.managementId か '', after:{requestId, kind, state, code, registered, notRun, alreadyDone, notFound, open: 件数}（`result` が null なら数は入れない）, reason:'WORKER'}` → 書けたら `state.lastWorkerEnded = requestId`・`recent` のその件の `closed = 'WORKER'`・`state.active = null` → `freeeBankStateWrite_`。**監査が投げたら控えを変えずに `phase: 'UNKNOWN'` を返す**（F5）。
3. `p.phase === 'NOT_DELIVERED'` → 同じ監査（`after:{requestId, kind, state:'NOT_DELIVERED'}`・`reason:'NOT_DELIVERED'`）→ `closed = 'NOT_DELIVERED'`・`active = null`（**`lastWorkerEnded` は変えない**）→ 書く。
4. それ以外 → 何も書かない。

**`freeeBankStatus_(requestId)` → 画面への返事**（15 秒ごとに呼ばれる。G7）

1. `requestId` が UUID でなければ `{phase:'NONE'}`。`freeeBankStateRead_()` が `{ok:false}` → `{phase:'UNKNOWN', code:'FREEE_BANK_STATE_INVALID'}`。`freeeBankDirs_(false)` が `{ok:false}` → `{phase:'UNKNOWN', code:'FREEE_BANK_NOT_READY'}`。
2. `state.active` がその依頼:
   - ロックの**外**で `freeeBankPhase_`。終わりの状態でも `NOT_DELIVERED` でもなければ、そのまま §4.9.1 の形で返す（**Sheets API 0・プロパティの書き込み 0**）。
   - 終わりの状態か `NOT_DELIVERED` → `withScriptLock_` の中で控えを読み直し、`active` がまだその依頼なら `freeeBankSettleLocked_`。結果を返す。
3. `state.active` がその依頼でない: `recent` に無い → `{phase:'NONE'}`。`closed === 'NOT_DELIVERED'` → `{phase:'NOT_DELIVERED'}`。そのほか → 状態のファイルを読んで（読めれば）その `phase`、読めなければ `UNKNOWN`（`closed === 'OPS'` で状態のファイルが無いときは `{phase:'CLOSED_BY_OPS'}`）。

**§4.9.1 返事の形**（鍵はこれだけ。G10）:

```
{requestId, kind, all, managementId,                  // 控えから
 phase,                                               // WAITING・UNKNOWN・NOT_DELIVERED・NONE・CLOSED_BY_OPS か、見張り役の 11 の状態
 code, overdue, startedAt, finishedAt,                // 状態のファイルから（無ければ null・false）
 progress: null | {managementId, companiesDone, companiesTotal, pressed, maxRows},
 result:   null | {registered, notRun, alreadyDone, notFound, companies, rows, open:[{date, amount, account}]},
 worker:   'ALIVE'|'CHECKING'|'STOPPED'|'CLOCK_SKEW' | null}   // 読んだときだけ
```

`result` から `exitCode`・`planId` は落とす。`worker` は、`WAITING` のときは 4 で読んだもの、動いている状態（`RECEIVED`・`LOGIN_WAIT`・`RUNNING`）のときは `freeeBankWorker_` を 1 回読んで入れる（「見張り役が止まっています」を帯に出すため）。

### 4.10 一覧

**`freeeBankOverview_()` → 画面への返事**

1. `authorizeOwner(FREEE_BANK_OPERATION_.OVERVIEW)`。
2. `freeeBankDirs_(false)` が `{ok:false}` → `{ok:false, code:'FREEE_BANK_NOT_READY', missing}`。`freeeBankStateRead_()` が `{ok:false}` → `{ok:false, code:'FREEE_BANK_STATE_INVALID'}`。
3. `worker = freeeBankWorker_`、`active`（あれば `freeeBankStatus_(state.active.requestId)` の返事。これで終わりを見つければ控えも閉じる）→ **閉じた後の控えを読み直してから** `customers = freeeBankCustomers_`。
4. 返す: `{ok:true, worker:{state, lastSeenAt, busy: 真偽}, customers:{state, current, epoch, seq, writtenAt, list}, active: §4.9.1 の形か null}`。`worker.busy` は合図の `busy !== null`（依頼 ID は出さない）。

### 4.11 `80_WebApp.gs` の変更（この 2 つだけ）

1. 入口を 3 つ足す（どれも 1 行目が `return webAppInvoke_(function() { … });`）:
   - `webAppFreeeBankOverview()` → `freeeBankOverview_()`
   - `webAppFreeeBankStart(request)` → `freeeBankEnqueue_(request)`
   - `webAppFreeeBankStatus(requestId)` → `authorizeOwner(FREEE_BANK_OPERATION_.STATUS)` の後 `freeeBankStatus_(String(requestId))`
2. `webAppBootstrap`: 返す物を作る直前に `if (scope.isOwner === true && freeeBankConfigured_()) result.freeeBank = {configured: true};`（`freeeBankConfigured_` が投げたら足さない）。**それ以外のとき鍵を足さない**（G9。今あるテストの返事は 1 文字も変わらない）。Drive は読まない（設計書 §8.2 は `{ready, alive, active}` を載せる案だったが、一覧を開く速さを変えないために載せない。画面は bootstrap の後に `webAppFreeeBankOverview` を 1 回呼ぶ＝§5.3）。

### 4.12 運用関数（`clasp run-function`。本番へ書くものは「見るだけ → 利用者の許可 → 書く」）

- **`opsFreeeBankPrepare(folderName, workerId, apply)`**: オーナーだけ。`workerId` は UUID。マイドライブの直下で名前が `folderName` のフォルダ（ごみ箱でない）がちょうど 1 つ → §4.5 の 3〜5 と同じ確かめ → 見るだけの返事 `{ok, missing, action:'SET'|'ALREADY_SET'|'CHANGE'}`（**フォルダ ID を返さない**）。`apply === true` で `ok` のとき、監査（`FREEE_BANK_PREPARE`。`after` に ID を入れない）→ 2 つのプロパティを書く → 読み返す。今の値と同じなら `ALREADY_SET` で何も書かない。値が違う（`CHANGE`）ときは、控えに `active` があれば書かない。**フォルダは作らない**（もうある。無ければ止めて報告）。
- **`opsFreeeBankCheck()`**: オーナーだけ・**読むだけ**（終わりを見つけても控え・監査を書かない。`freeeBankStatus_` でなく `freeeBankPhase_` で見る）。`{ok, ready, missing, worker: 状態, customers:{state, current, count}, active: phase か null}`（名前・ID を返さない）。
- **`opsFreeeBankCloseActive(expectedRequestId, apply)`**（版 1.1 で引数を足した）: オーナーだけ。見るだけ（`apply !== true`）は控えの `active` を見せる（依頼 ID・種類・`createdAt`・今の `phase`）。`apply === true` は、ロックの中で次の順に:
  1. 控えを読み直す。`active` が無ければ何もしない。`active.requestId !== expectedRequestId` → `ACTIVE_CHANGED`（**見せた依頼だけを閉じる**）。
  2. フォルダが読めるなら、先に普通の閉じ方（`freeeBankSettleLocked_`）を試す。それで閉じれば `{ok:true, applied:false, settled: phase}`（見張り役の終わりは `WORKER` として閉じ、`lastWorkerEnded` を残す）。終わりの監査は書けたが控えが書けなかった → `SETTLE_PENDING`。状態が読めて動いている（`RECEIVED`・`LOGIN_WAIT`・`RUNNING`）→ `STILL_RUNNING`。
  3. `createdAt` から 12 分たっていない → `TOO_EARLY`（まだ見張り役が拾えるので閉じない）。
  4. 監査（`FREEE_BANK_END`・`reason:'OPS'`）→ `closed = 'OPS'`・`active = null` → `{ok:true, applied:true, closed:{requestId, kind}}`。
  **依頼ファイルは消さない**（見張り役の側には何もしない）。状態のファイルが壊れたままなどで画面が詰まったときの出口。使うのは Claude が利用者の許可を得たときだけ。
- `opsFreeeBankPrepare` の書く側は、設定の読み直し・控えの確かめ・監査・2 つのプロパティ・読み返しを 1 つのロックの中で行う。ロックの外で見せた動作（`SET`・`CHANGE`）と中で読み直した動作が違えば `ACTION_CHANGED` で何も書かない。`opsFreeeBankSweep` の書く側は、控えの読み直し（動き出した依頼を外す）と監査をロックの中で行い、ごみ箱へ入れるのはロックを外した後（対象はどれも 90 日より古い）。
- **`opsFreeeBankSweep(apply)`**（設計書 §4.1 の 90 日）: `requests/`・`status/` の、名前が `<UUID>.json` のファイルのうち、(a) 状態のファイルが終わりの状態で `finishedAt` が 90 日より前の依頼の 2 つのファイル (b) 状態のファイルが無く `createdAt` が 90 日より前の依頼ファイル、を数える。`apply === true` で、監査（件数だけ）→ `setTrashed(true)`。控えの `active` の依頼は触らない。`state/`・`worker/` は触らない。

### 4.13 返事の `code`（`{ok:false, code}`。エラーのカタログには足さない）

`BAD_REQUEST`・`FREEE_BANK_NOT_READY`（`missing`）・`FREEE_BANK_STATE_INVALID`・`REQUEST_ACTIVE`・`WORKER_NOT_ALIVE`（`worker`）・`WORKER_BUSY`・`CUSTOMERS_UNREADABLE`・`UNKNOWN_CUSTOMER`・`JOURNALS_UNREADABLE`・`CUSTOMERS_NOT_CURRENT`・`NOT_PLANNED`・`OPEN_RECORD`・`STALE_VIEW`・`BAD_COUNT`・`FREEE_BANK_WRITE_FAILED`・`FREEE_BANK_START_UNCONFIRMED`（`requestId`）。

運用関数だけが返すもの（版 1.1）: `ACTIVE_CHANGED`・`TOO_EARLY`・`SETTLE_PENDING`・`STILL_RUNNING`（`opsFreeeBankCloseActive`）・`ACTION_CHANGED`（`opsFreeeBankPrepare`）。

版 1.1 で足した決まり（§4.4・§4.9 に当たる）: ファイル・フォルダの `isTrashed()` が投げたら「無い」でなく「読めない」（`freeeBankReadJson_` は `UNREADABLE`、依頼ファイルの確かめは未確認、子フォルダは null）／終わりの監査は依頼と理由ごとに 1 回（`freeeBankEndAuditOnce_`。書けた印をキャッシュ `FREEE_BANK_SEEN_V1_END_<依頼ID>_<理由>` に 6 時間。控えが書けなかった次の回は監査を繰り返さず控えだけ書き直す。印が読めなければもう 1 回書く）／控えは写しを書いてから手元へ反映する／まとめの「前に見た」の鍵は `'C_' + 見張り役の ID`。

例外にするのは、認可の拒否（今の `AuthorizationError`）・`REQUIRED_LOG_WRITE_FAILED`・ロックが取れない（今の `LEASE_CONFLICT`）だけ。

### 4.14 第 1 歩のテスト（`test/freee-bank.test.js`、`fb N`。値はすべて架空）

**偽物に足すもの（`gas-stubs.js`。足すだけで、今ある動きは変えない）**: フォルダの `getFilesByName`・`getFoldersByName`・`createFile(name, content, mimeType)`（作ったファイルを記録し、`driveOps` に `createFile` を残す。失敗・「投げるが実は作る」を仕込める）・`getSharingAccess`・`getSharingPermission`・`getViewers`・`getOwner`・`isTrashed`／ファイルの `setTrashed`／`DriveApp.getRootFolder`・`DriveApp.Access`・`DriveApp.Permission`／グローバルの `MimeType.PLAIN_TEXT`／テストからファイルの中身を置き換える口。時計は `apiClockNow_` の差し替え（`cash-run.test.js` と同じ流儀）。

テストの助け: 受け渡しフォルダ（4 つの子・見張り役の ID の子 2 つ）と、合図・まとめ・状態を作って置く関数。合図を「2 回、違う `seq` で」見せて `ALIVE` にする関数。

1. プロパティなし: `webAppBootstrap` の返事に `freeeBank` が無い（今と同じ物）。3 つの入口は `FREEE_BANK_NOT_READY`・Drive の呼び出し 0。
2. プロパティあり: オーナーの bootstrap にだけ `freeeBank:{configured:true}`。オーナーでない人には無い。bootstrap は受け渡しフォルダを開かない（Drive の記録で確かめる）。
3. 認可: 3 つの入口はオーナー以外で `AuthorizationError`・書き込み 0・ファイル 0。
4. 準備（G6）: 受け渡しフォルダが マイドライブの直下でない／ごみ箱／`ANYONE_WITH_LINK`／編集者 1 人／閲覧者 1 人／持ち主が別人、のそれぞれで `QUEUE_NOT_IN_ROOT` か `QUEUE_NOT_PRIVATE`。`requests` だけ共有されていても `QUEUE_NOT_PRIVATE`。子フォルダが無い・同じ名前が 2 つ → `QUEUE_SUBFOLDERS`。見張り役の ID の子が無い → `WORKER_FOLDERS`。
5. 準備のキャッシュ: 2 回目の一覧は共有の確かめを呼ばない。**依頼を出すときは必ず確かめ直す**（キャッシュが通った後に共有を足すと、依頼は `FREEE_BANK_NOT_READY`・ファイル 0）。
6. 形の確かめ（状態・まとめ・合図のそれぞれ）: 正しい物は通る。`v` が 2／鍵が 1 つ余分／1 つ不足／型違い（数が文字列など）／型に当たらない ID／終わりの状態で `finishedAt` が null／`journals:'ok'` で `remaining` が null／`journals:'unreadable'` で `open` が数／`managementId` の重なり／`open` が 201 行、はどれも読めない扱い。
7. 大きさ: 上限を超えるファイルは `getBlob` を呼ばずに読めない扱い。
8. 同じ名前が 2 つ: 同じ `epoch` なら `seq` の大きい方。違う `epoch` なら `writtenAt` の新しい方。片方が壊れていれば正しい方。11 個で読めない扱い。
9. 合図（設計書 §4.5）: 1 回見ただけ → `CHECKING`。違う `seq` を 2 回・どちらも 3 分以内 → `ALIVE`。同じ `seq` を 2 回 → `CHECKING` のまま。2 回目から 3 分を超えて次が来ない → `STOPPED`（古さ）。1 回目を見た時刻が 3 分より前 → `CHECKING`。`writtenAt` が 2 分 1 秒先 → `CLOCK_SKEW`。`workerId` が違う → `STOPPED`。前より古い `seq` の写しは覚えを変えない。`epoch` が変わり `writtenAt` が新しければ新しい観測として数える。キャッシュが投げる → `ALIVE` にならない。**ファイルの更新日時を変えても結果が変わらない。**
10. 下見の依頼（全顧客）: ファイルが `requests/` に 1 つ・名前が `<requestId>.json`・中身の鍵が 10 個ちょうどでこの順・`all:true`・`managementIds:[]`・`planId`・`planSha256`・`maxRows` が null・`workerId` がプロパティの値・`createdAt` が `toISOString` の形（`new Date(Date.parse(x)).toISOString() === x`）。
11. 下見の依頼（1 顧客）: `all:false`・`managementIds:[ID]`。まとめに無い ID → `UNKNOWN_CUSTOMER`・ファイル 0。`journals:'unreadable'` でも下見は出せる。
12. 登録の依頼: `planId`・`planSha256` は**サーバーが読んだまとめの値**、`maxRows` は `count` そのまま（残り 7・`count` 3 → `maxRows: 3`）。
13. G1: `seen` の 6 つを 1 つずつ変えると、それぞれ `STALE_VIEW`・監査 0・控えの書き込み 0・ファイル 0。画面が開いた後にまとめが書き直された（`seq` が進んだ）だけでも `STALE_VIEW`。
14. `count`: 0・負・小数・文字列 → `BAD_REQUEST`。残りの合計+1 → `BAD_COUNT`。残りの合計ちょうどは通る。
15. F4: `journals:'unreadable'` → `JOURNALS_UNREADABLE`／`open: 1` → `OPEN_RECORD`／`plan.state` が `stopped`・`failed` → `NOT_PLANNED`／`lastWorkerEnded` があり `basedOnRequestId` が違う → `CUSTOMERS_NOT_CURRENT`（同じになれば通る。`lastWorkerEnded` が null なら何でも通る）。どれもファイル 0。
16. G3: `CHECKING`・`STOPPED`・`CLOCK_SKEW` のそれぞれで `WORKER_NOT_ALIVE`・ファイル 0。合図の `busy` が入っている → `WORKER_BUSY`・ファイル 0。
17. G2: 監査が書けない → `REQUIRED_LOG_WRITE_FAILED`・控えの書き込み 0・ファイル 0。順は「監査 → 控え → `createFile`」（記録の順で見る）。監査の `after` にフォルダ ID・見張り役の ID・事業所名が無い。
18. G4: 動いている依頼がある間の 2 つ目（別の `token`）→ `REQUEST_ACTIVE`・ファイルは 1 つのまま。ロックが取れない（`tryLock` が false）→ 例外・ファイル 0。
19. G5: 同じ `token` で 2 回 → 2 回目は `duplicate:true`・同じ `requestId`・ファイルは 1 つ・監査は 1 行。その依頼が終わった後に同じ `token` → まだ `duplicate:true`（新しい依頼を作らない）。
20. F1: `createFile` が投げてファイルが無い → `FREEE_BANK_WRITE_FAILED`・控えの `active` は null・`createFile` の呼び出しは 1 回。`createFile` が投げたがファイルはある（中身が同じ）→ 成功。確かめが投げる → `FREEE_BANK_START_UNCONFIRMED`・控えは残る・`createFile` は 1 回。
21. F2: `request` に余分な鍵（`planId`・`workerId`・`requestId` など）→ `BAD_REQUEST`。`managementId` に `../x` → `BAD_REQUEST`。
22. F3: 控えのプロパティが壊れている → 依頼は `FREEE_BANK_STATE_INVALID`・ファイル 0・プロパティは書き換えない。
23. 状態（G7）: 状態のファイルなし → `WAITING`。`RECEIVED`・`LOGIN_WAIT`・`RUNNING`（`progress` つき・`overdue:true`）→ そのまま返る。**この間、Sheets API の呼び出し 0・プロパティの書き込み 0・監査 0。**
24. 終わり: `DONE`（`result` つき）→ 監査 `FREEE_BANK_END` 1 行 → 控えの `active` が null・`lastWorkerEnded` がその ID・`recent` の `closed:'WORKER'`。同じ ID をもう 1 回聞く → 同じ `phase`・監査は増えない。8 つの終わりの状態それぞれで閉じる。返事に `exitCode`・`planId` が無い。
25. F5: 終わりの監査が書けない → `phase:'UNKNOWN'`・控えは変わらない・次の依頼は `REQUEST_ACTIVE`。監査が書けるようになった次の問い合わせで閉じる。
26. G8: 状態のファイルが壊れている／知らない鍵／中の `requestId` が違う／前に見た `seq` より小さい写し → `UNKNOWN`・控えは変わらない。その後に正しいファイル → 進む。
27. G11: 状態なし・合図の `writtenAt` が `createdAt`+12 分ちょうど・`busy` null・`recent` に無い → `NOT_DELIVERED`・監査・控えが空・**`lastWorkerEnded` は変わらない**。次のどれか 1 つでも → `WAITING` のまま: +11 分 59 秒／`busy` あり／`recent` にその依頼がある／合図が読めない／合図の `workerId` が違う／状態のファイルが「壊れている」（無い、ではない）。
28. 一覧: `customers.list` の `lastRun` に `requestId` が無い。まとめが無い → `MISSING`。壊れている → `UNREADABLE`。動いている依頼が終わっていれば、一覧を読んだだけで閉じ、`current` は閉じた後の控えで決まる。
29. 運用関数: `opsFreeeBankPrepare` 見るだけは何も書かない／`apply` で監査の後に 2 つのプロパティ／同じ値なら `ALREADY_SET`・0 書き込み／名前のフォルダが 2 つ → 止まる／返事と監査にフォルダ ID が無い。`opsFreeeBankCloseActive` 見るだけ・`apply`（監査 → `closed:'OPS'`・依頼ファイルは残る）。`opsFreeeBankSweep` は 90 日より新しいもの・動いている依頼・`state/`・`worker/` を触らない。
30. 静的: `68_FreeeBank.gs` に `UrlFetchApp`・`freee.co.jp`・`getLastUpdated` が現れない。見張り役が書く 3 種類のフォルダ（`status`・`state`・`worker`）に対する `createFile`・`setContent`・`setName` が無い（`setTrashed` は `opsFreeeBankSweep` の中だけ）。
31. G10: 返事・ログ（`Logger`）・例外の文に、フォルダ ID・見張り役の ID・オーナーのメールアドレスが出ない（全部の入口で）。

**変異**（入れて回し、赤になるテストを記録して戻す。**戻した後に `false &&` などが本体に残っていないことを grep で確かめる**）: `M1` 認可を外す／`M2` `seen` の比べから `seq` を外す／`M3` `seen` の比べから `sha256` を外す／`M4` `maxRows` を残りの合計に置き換える／`M5` `planId` を `seen` から取る／`M6` 監査を `createFile` の後にする／`M7` 控えの `active` の確かめを外す／`M8` ロックを外す（`tryLock` が false でも進む）／`M9` `token` の確かめを外す／`M10` `ALIVE` の確かめを `CHECKING` でも通す／`M11` 合図の古さをファイルの更新日時で見る／`M12` 合図の 2 回の観測を 1 回にする／`M13` G11 の 12 分を外す／`M14` G11 で「読めない」を「無い」と同じに扱う／`M15` G11 の `recent` の確かめを外す／`M16` 壊れた状態のファイルを `DONE` と見なす／`M17` 形の確かめで余分な鍵を通す／`M18` 依頼を出すときの共有の確かめをキャッシュで済ます／`M19` `createFile` の失敗でもう 1 回作る／`M20` 終わりの監査が書けなくても控えを空にする／`M21` `open` の確かめを外す／`M22` `current` の確かめを外す／`M23` プロパティが無くても bootstrap に鍵を足す／`M24` 状態の問い合わせで毎回監査を書く。

### 4.15 今あるテストの期待値で変わるもの（Claude の判断）

- `test/webapp-settings-load.test.js` の `wsl 5`: 入口の数 33 → 36・直に `webAppInvoke_` を呼ぶ数 31 → 34 と、テストの名前の数字。
- **ほかの今あるテストの期待値は変えない。** 変えないと通らないものが出たら、変えずに止めて報告する（とくに `webapp 02`・`cash 1〜`・`cashrun 1〜`・`cashonly 1〜`・`cashlink 1〜`・`phase0`）。

## 5. 第 2 歩: 画面（`81_WebAppUi.html`）

版 1.2 で、関数・処理の順・文・テストを具体にした（第 1 歩で決まったサーバーの返事の形＝§4.9.1・§4.10・§4.13 に合わせた）。

### 5.1 変えるファイルと守ること

- `src/81_WebAppUi.html`（§5.2〜§5.8・§5.10）。
- 新しい `test/freee-bank-ui.test.js`（`fbui N`。§5.9）。
- `test/kw26-ui-helpers.js`（**足すだけ**）: (1) 偽の `google.script.run` の名前の一覧の終わりに `webAppFreeeBankOverview`・`webAppFreeeBankStart`・`webAppFreeeBankStatus` (2) `globalThis.__ui = {…}` に置き換える文字列の終わりに §5.3 の新しい関数 (3) サンドボックスに `crypto`（`options.crypto` が `undefined` なら `require('node:crypto').webcrypto`、ほかは渡された値。`null` を渡すと「無い」を試せる）。今ある名前・順・動きは変えない。
- **触らない**: サーバー（`68_FreeeBank.gs`・`80_WebApp.gs` ほか `src/` の `.gs` 全部）・`appsscript.json`・今あるテストファイル（`kw26-ui-helpers.js` の上の 3 つだけを除く）。

守ること:

- **`state.freeeBank.configured` が true でない間は、画面は今と同じ動き**（入口のボタンは隠れたまま・一覧の呼び出し 0・帯も欄も中身を作らない）。今ある画面のテストの期待値は変えない（`cash-ui`・`cash-only-ui`・`files-panel-layout`・`kw26-ui`・`customer-registration-ui`・`freee-card-names-ui`・`freee-export-ui`・`purchase-only-ui`・`private-rules-and-wait-ui`・`phase8-webapp`・`phase9-format-registration` ほか全部）。変えないと通らないものが出たら、変えずに止めて報告する。
- DOM に入れる文字はすべて `textContent`。**ファイルのどこにも（注釈にも）`innerHTML`・`outerHTML`・`insertAdjacentHTML` の語を書かない**（今あるテストがファイル全体を探す）。
- `cash-ui.test.js` が `<button type="button" id="nav-import" class="active">取込・記帳</button>` の 1 行をそのまま探すので、この行は変えない（新しいボタンは次の行に足す）。
- 新しいクラス名は `freee-` で始める（`cash-banner-item` などを使い回さない。今あるテストが数えている）。

### 5.2 部品（HTML と CSS）

1. 上の並び: `nav-import` の行の**次の行**に `<button type="button" id="nav-freee" hidden>口座明細(freee)</button>`。
2. 帯: `cash-banner` の次に `<section id="freee-banner" class="freee-banner" role="status" aria-live="polite" hidden></section>`。
3. 欄: `settings-panel` の次（`confirm-dialog` の前）に:

```html
<section id="freee-panel" class="panel freee-panel" aria-labelledby="freee-heading" hidden>
  <div class="panel-header"><h2 id="freee-heading">口座明細（freee）</h2></div>
  <div class="panel-body">
    <div id="freee-worker" class="freee-worker"></div>
    <div id="freee-problem" class="freee-problem" hidden></div>
    <div id="freee-notes" class="freee-notes"></div>
    <div class="action-row">
      <button id="freee-plan-all" type="button" class="button primary">全顧客を下見</button>
      <span class="muted">1 時間ほどかかります。その間もクレカ・現金の作業はできます</span>
      <button id="freee-refresh" type="button" class="button">読み直す</button>
    </div>
    <div id="freee-plan-all-reason" class="muted"></div>
    <div id="freee-empty" class="muted" hidden></div>
    <table id="freee-table" class="freee-table" hidden>
      <thead><tr><th>顧問先</th><th>下見</th><th>口座</th><th>そのまま登録</th><th>仮払金</th>
        <th>止める</th><th>残り</th><th>見つからなかった行</th><th>最後の登録</th><th>操作</th></tr></thead>
      <tbody id="freee-rows"></tbody>
    </table>
  </div>
</section>
```

4. 確認の窓: `wait-dialog` の次に:

```html
<dialog id="freee-confirm" aria-labelledby="freee-confirm-title">
  <div class="dialog-header"><h2 id="freee-confirm-title"></h2></div>
  <div class="dialog-body">
    <div id="freee-confirm-lines"></div>
    <div id="freee-count-row" hidden>
      <label for="freee-count">押す件数</label>
      <input id="freee-count" type="number" min="1" step="1">
      <div id="freee-count-note" class="muted"></div>
    </div>
    <div id="freee-confirm-message" class="freee-problem" hidden></div>
  </div>
  <div class="dialog-actions">
    <button id="freee-confirm-cancel" type="button" class="button">やめる</button>
    <button id="freee-confirm-submit" type="button" class="button danger"></button>
  </div>
</dialog>
```

5. 新しい ID（`nav-freee`・`freee-banner`・`freee-panel`・`freee-worker`・`freee-problem`・`freee-notes`・`freee-plan-all`・`freee-refresh`・`freee-plan-all-reason`・`freee-empty`・`freee-table`・`freee-rows`・`freee-confirm`・`freee-confirm-title`・`freee-confirm-lines`・`freee-count-row`・`freee-count`・`freee-count-note`・`freee-confirm-message`・`freee-confirm-cancel`・`freee-confirm-submit`）は、`el` を作る一覧の**終わり**に足す。
6. CSS は `<style>` の終わりに足す（今の色の変数を使う）: `.freee-banner`（`.cash-banner` と同じ並び。`[hidden]` は `display:none`）・`.freee-banner-item`（`.done`・`.failed`）・`.freee-banner-close`・`.freee-panel`・`.freee-table`（横に広い。狭い画面では欄の中で横に流す）・`.freee-row-selected`（色つき）・`.freee-open-warning`（赤い帯）・`.freee-tag`（札）・`.freee-problem`（赤字）・`.freee-worker`・`.freee-notes`。

### 5.3 状態と関数の一覧

```
state.freeeBank = {configured: false}   // bootstrap の返事から（§5.4 の 1）
state.freeeOpen = false
state.freee = {
  generation: 0, loading: false, problem: '', overview: null, bootLoaded: false,
  active: null,   // {requestId, kind, all, managementId, phase, code, overdue, progress, result, worker,
                  //  unconfirmed, since, inFlight, failed, stalled}
  result: null,   // 終わった依頼の最後の返事（§4.9.1 の形）。帯に出し［閉じる］で消す
  pollTimer: null, refreshTimer: null, refreshCount: 0,
  dialog: null    // §5.7 の 4
}
var FREEE_POLL_MS = 15000, FREEE_POLL_LIMIT_MS = 6 * 3600 * 1000, FREEE_REFRESH_MAX = 20;
var FREEE_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
var FREEE_ACTIVE_PHASES = ['WAITING', 'RECEIVED', 'LOGIN_WAIT', 'RUNNING', 'UNKNOWN'];
var FREEE_END_PHASES = ['DONE', 'PARTIAL', 'STOPPED', 'UNKNOWN_RESULT', 'FAILED', 'INTERRUPTED',
  'REJECTED', 'EXPIRED', 'NOT_DELIVERED', 'CLOSED_BY_OPS', 'NONE'];
```

`state` の今ある鍵は変えない（足すだけ）。`gasCall` に 3 行足す（`webAppFreeeBankOverview()`・`webAppFreeeBankStart(args[0])`・`webAppFreeeBankStatus(args[0])`）。

新しい関数（名前はこのとおり。全部 `__ui` に出す）:

| 関数 | 役目 |
|---|---|
| `freeeConfigured()` | `state.freeeBank.configured === true` |
| `renderFreeeNav()` | `nav-freee` の `hidden`（`!freeeConfigured()`）と `className`（`freeeOpen` なら `'active'`、ほかは `''`） |
| `openFreee()`・`closeFreee()` | §5.4 |
| `loadFreeeOverview()`・`freeeScheduleRefresh()`・`stopFreeeRefresh()` | §5.5 |
| `renderFreeePanel()`・`freeeCanPlan()`・`freeeCanRun(row)` | §5.6（`freeeCan…` は `{ok, reason}`） |
| `freeeNewToken()`・`openFreeeDialog(kind, managementId)`・`renderFreeeDialog()`・`freeeDialogCount()`・`submitFreeeDialog()`・`closeFreeeDialog()` | §5.7 |
| `freeeTrack(item)`・`freeePollTick()`・`applyFreeeStatus(askedId, reply)`・`freeeFinish(item, fromOverview)`・`renderFreeeBanner()`・`dismissFreeeResult()` | §5.8 |
| `freeeCodeText(code, detail)`・`freeePhaseText(item)`・`freeeCustomerLabel(managementId)`・`freeeDateTime(iso)`・`freeeClock(iso)` | 文と日時（§5.10） |

- `freeeDateTime(iso)`: `Date.parse` が有限でなければ `''`。ほかは手元の時刻で `M/D HH:MM`（月と日は 0 を付けない・時と分は 2 桁）。`freeeClock(iso)`: 同じく `HH:MM`。
- `freeeCustomerLabel(managementId)`: `overview.customers.list` の同じ ID の `name` が空でなければ `name`、ほかは ID。`managementId` が null なら `'全顧客'`。

### 5.4 入口・見せ方・開け閉め

1. `bootstrap()` の成功の道の終わり（`cashResumeFromBootstrap(cashSeqAtStart);` の後）に:

   ```
   state.freeeBank = {configured: Boolean(result.freeeBank) && result.freeeBank.configured === true &&
                                  state.isOwner === true};
   renderFreeeNav();
   if (freeeConfigured() && !state.freee.bootLoaded) { state.freee.bootLoaded = true; loadFreeeOverview(); }
   ```

   bootstrap は登録の後にも呼ばれる。一覧を読むのは最初の 1 回だけ（帯は F5 の後もこの 1 回で戻る＝§5.8 の 1）。この読み込みが失敗しても `showNotice` は出さない（`problem` に入り、欄を開いたときに見える）。
2. 画面の始め（最後の `renderSelection();` の前）に `renderFreeeNav();`（`hidden` をはっきり入れる）。
3. `applyViewMode()` を次の形にする（`freeeOpen` が false なら今と同じ値になる）:

   ```
   var freee = state.freeeOpen === true;
   .steps:      node.hidden = state.settingsOpen || cash || freee
   .workspace:  node.hidden = state.settingsOpen || freee        （className は今のまま）
   final-wrap:  hidden = cash || freee
   cash-panel:  hidden = !cash || freee
   mode-switch: hidden = state.settingsOpen || !customer || freee
   freee-panel: hidden = !freee
   ```

4. `setSettingsVisible(open)`: 頭に `if (open) { state.freeeOpen = false; stopFreeeRefresh(); }` を足し、`nav-import`・`nav-settings` の `className` を入れる所の次に `renderFreeeNav();`。ほかは今のまま。
5. ナビを止める所（`el['nav-settings'].disabled = locked;` の次の行）に `el['nav-freee'].disabled = locked;`。
6. `openFreee()`（`nav-freee` の click）:

   ```
   if (!freeeConfigured()) return;
   if (isMutationBusy() || state.freeeCardBusy > 0) return;
   if (registrationLocked() || state.cashRegRegistering === true) return;
   if (state.settingsOpen) { closeSettings(); if (state.settingsOpen) return; }
   state.freeeOpen = true;
   el['nav-import'].className = ''; el['nav-settings'].className = ''; renderFreeeNav();
   applyViewMode(); renderFreeePanel(); loadFreeeOverview();
   ```

7. `closeFreee()`（`nav-import` の click に**もう 1 つ**足すリスナー。今の `closeSettings` のリスナーは残す）:

   ```
   if (!state.freeeOpen) return;
   if (state.freee.dialog && state.freee.dialog.sending) return;
   state.freeeOpen = false; stopFreeeRefresh();
   el['nav-import'].className = 'active'; renderFreeeNav(); applyViewMode();
   ```

   世代は進めない（読み込み中の一覧の返事は帯に使う）。**見張り（帯）は閉じても続く。**
8. ほかの部品のリスナー: `freee-plan-all` → `openFreeeDialog('plan', null)`／`freee-refresh` → §5.5／行の［下見］→ `openFreeeDialog('plan', id)`・［登録］→ `openFreeeDialog('run', id)`（行を作るときに付ける）／`freee-count` の `input` → `renderFreeeDialog()`／`freee-confirm-submit` → `submitFreeeDialog()`／`freee-confirm-cancel` → `closeFreeeDialog()`／`freee-confirm` の `cancel`（Esc）→ `sending` なら `event.preventDefault()`、ほかは `closeFreeeDialog()`。

### 5.5 一覧を読む・自動の読み直し

```
async function loadFreeeOverview() {
  if (!freeeConfigured()) return;
  var generation = ++state.freee.generation;
  state.freee.loading = true; renderFreeePanel();
  var reply;
  try { reply = await gasCall('webAppFreeeBankOverview', []); }
  catch (error) {
    if (generation !== state.freee.generation) return;
    state.freee.loading = false;
    state.freee.problem = TEXT.freeeBank.overviewFailed + failureMessage(error);
    renderFreeePanel(); freeeScheduleRefresh(); return;
  }
  if (generation !== state.freee.generation) return;
  state.freee.loading = false;
  if (!reply || typeof reply !== 'object' || reply.ok !== true) {
    state.freee.problem = freeeCodeText(reply && reply.code, reply);   // NOT_READY は足りないものを添える
    state.freee.overview = null;
    renderFreeePanel(); freeeScheduleRefresh(); return;
  }
  state.freee.problem = ''; state.freee.overview = reply;
  var active = reply.active;
  if (active && typeof active === 'object' && FREEE_UUID_PATTERN.test(String(active.requestId || ''))) {
    if (FREEE_END_PHASES.indexOf(active.phase) >= 0) freeeFinish(active, true);
    else freeeTrack(active);
  } else if (active) {
    state.freee.problem = TEXT.freeeBank.activeUnreadable;   // 依頼 ID の無い返事
  }
  renderFreeePanel(); renderFreeeBanner(); freeeScheduleRefresh();
}
```

- `overview` を `null` にするのは `ok:false` のときだけ。呼び出しの失敗では前の `overview` を残す（表が消えない。押せる条件は `problem` が空でないので閉じる＝§5.6 の 5）。
- `freeeScheduleRefresh()`: 条件 = `state.freeeOpen` かつ `overview` があり、(`overview.worker.state === 'CHECKING'`、または `overview.customers.state` が `'OK'`・`'JOURNALS_UNREADABLE'` で `overview.customers.current !== true`)。条件が成り立ち、`refreshTimer` が無く、`refreshCount < FREEE_REFRESH_MAX` → `refreshTimer = setInterval(tick, FREEE_POLL_MS)`。tick: `freeeOpen` でなければ `stopFreeeRefresh()`／`loading` なら飛ばす／`refreshCount += 1` → `loadFreeeOverview()`／`refreshCount >= FREEE_REFRESH_MAX` なら `clearInterval` して `refreshTimer = null`（`refreshCount` は残す＝勝手に始め直さない）。条件が成り立たない → `stopFreeeRefresh()`。
- `stopFreeeRefresh()`: `refreshTimer` を止めて null・`refreshCount = 0`。
- ［読み直す］（`freee-refresh`）: `loading` なら何もしない。`stopFreeeRefresh()` → `loadFreeeOverview()`。

### 5.6 欄の中身（`renderFreeePanel`）

`freeeConfigured()` でなければ何も作らない（返るだけ）。欄が隠れていても作る（開いたときに古くならないように）。上から:

1. **見張り役の印**（`freee-worker`）: `overview` が無ければ空。`TEXT.freeeBank.worker[overview.worker.state]`。`lastSeenAt` が読めれば後ろに `TEXT.freeeBank.worker.lastSeen(freeeClock(lastSeenAt))`。
2. **知らせ**: `problem` が空でなければ `freee-problem` に出す（空なら隠す）。`freee-notes` は空にしてから 1 行ずつ `div`: `loading` なら「読み込んでいます…」／まとめが `MISSING`・`UNREADABLE`・`JOURNALS_UNREADABLE` の文／`current !== true`（`OK`・`JOURNALS_UNREADABLE` のとき）の文／`worker.busy` の文。
3. **［全顧客を下見］**: `c = freeeCanPlan()`。`disabled = !c.ok`・`title = c.reason`・`freee-plan-all-reason` に `c.reason`。［読み直す］は `loading` の間だけ押せない。
4. **表**: `overview` が無い・`list` が空 → 表を隠す。`list` が空でまとめが `OK`・`JOURNALS_UNREADABLE` のときだけ `freee-empty` に「表に出す顧問先がありません」。ほかは `freee-rows` を空にして作り直す。行の順は `list` の順。ただし `managementId === String(state.selectedCustomerId)` の行は一番上で `className = 'freee-row-selected'`。各行（`tr`）の列（`td`。全部 `textContent`）:

   | 列 | 中身 |
   |---|---|
   | 顧問先 | `name`（空なら出さない）・空白・`managementId`。`state.customers` に同じ `customerId` があり `customerIsCashOnly` でなければ、続けて `span.freee-tag`「クレカ」 |
   | 下見 | `freeeDateTime(plan.createdAt)`（空なら「—」）。`plan.state` が `stopped`・`failed` → 続けて `div` に理由（§5.10 の `reason`） |
   | 口座 | `plan.accounts` |
   | そのまま登録・仮払金・止める | `plan.rows.keep`・`karibarai`・`stop`。`stop ≥ 1` → 数の後に「（freee で手で処理）」 |
   | 残り | `remaining` が null → 「—」。ほかは `keep + karibarai` と「（そのまま X・仮払金 Y）」 |
   | 見つからなかった行 | `notFound`。1 以上なら数の後に「（freee で手で登録した行など）」 |
   | 最後の登録 | `lastRun` が null → 「—」。ほかは `freeeDateTime(finishedAt)`（空なら「—」）と「・N 件」 |
   | 操作 | ［下見］（`freeeCanPlan()`）と［登録］（`freeeCanRun(row)`）。それぞれ `disabled = !ok`・`title = reason`。［登録］が押せないときは理由を下に `div.muted` |

   - `open` が 1 以上の行: その行の次に `tr.freee-open-warning`（`td` 1 つ・`colSpan = 10`）で `TEXT.freeeBank.openWarning(open)`。
5. **押せる条件**:

   ```
   freeeCanPlan():
     !freeeConfigured()                    → {ok:false, reason:''}
     !overview || problem !== ''           → why.notLoaded
     state.freee.loading                   → why.loading
     state.freee.active                    → why.active
     dialog && dialog.sending              → why.sending
     overview.worker.state !== 'ALIVE'     → TEXT.freeeBank.worker[その state]（知らない値は STOPPED の文）
     overview.worker.busy === true         → why.busy
     そのほか                               → {ok:true, reason:''}
   freeeCanRun(row): freeeCanPlan() が ok でなければそれを返す。続けてこの順:
     customers.state === 'JOURNALS_UNREADABLE'                     → why.journals
     customers.state !== 'OK'                                      → why.notLoaded
     customers.current !== true                                    → why.notCurrent
     plan.state !== 'done' || plan.planId === null || plan.sha256 === null → why.notPlanned
     row.open !== 0                                                → why.open   （null も含む）
     row.remaining === null || keep + karibarai < 1                → why.nothing
     そのほか                                                       → {ok:true, reason:''}
   ```

   - 1 顧客の［下見］は `freeeCanPlan()` だけで決まる（`JOURNALS_UNREADABLE` でも・`open ≥ 1` でも押せる）。

### 5.7 確認の窓

1. **`freeeNewToken()`**: `var c = (typeof crypto !== 'undefined') ? crypto : null;` → `c && typeof c.randomUUID === 'function'` なら `String(c.randomUUID()).toLowerCase()`（`FREEE_UUID_PATTERN` に当たればそれ）→ 次に `c && typeof c.getRandomValues === 'function'` なら `new Uint8Array(16)` を埋め、`b[6] = (b[6] & 0x0f) | 0x40`・`b[8] = (b[8] & 0x3f) | 0x80` にして 8-4-4-4-12 の小文字の 16 進 → どちらも無ければ null。
2. **`openFreeeDialog(kind, managementId)`**（`kind` は `'plan'`・`'run'`。全顧客の下見は `managementId === null`）:
   1. `state.freee.dialog` があれば何もしない。`run` → 行を `overview.customers.list` から引き、無い・`freeeCanRun(row).ok` でない → 何もしない。`plan` → `freeeCanPlan().ok` でなければ何もしない（1 顧客なら行が無いときも何もしない）。
   2. `token = freeeNewToken()`。null → `showNotice(TEXT.freeeBank.noCrypto, 'error')`・窓は開かない。
   3. `run` は `seen = {planId: plan.planId, sha256: plan.sha256, keep: remaining.keep, karibarai: remaining.karibarai, epoch: overview.customers.epoch, seq: overview.customers.seq}`・`total = keep + karibarai`。**この後 `seen`・`total` は変えない**（一覧が読み直されても。古ければサーバーが `STALE_VIEW` で断る）。名前・下見の日時・止める件数も、このときの行から写す。
   4. `state.freee.dialog = {kind, all: managementId === null, managementId, token, seen, total, name, planCreatedAt, stop, request: null, sending: false, message: ''}`（`plan` は `seen`・`total` が null）→ `run` なら `el['freee-count'].value = String(total)` → `renderFreeeDialog()` → `showModal()`（無ければ `setAttribute('open', 'open')`）→ `renderFreeePanel()`。
3. **`renderFreeeDialog()`**（文は §5.10 の `dialog`）: `freee-confirm-lines` を空にして 1 行ずつ `div`。
   - `run`: 題「口座明細の登録」。行: 「<名前>（<ID>）」（名前が空なら ID だけ）／「下見の日時: M/D HH:MM」／「そのまま登録 残り X 件・仮払金で登録 残り Y 件（止める Z 件は登録しません）」／「始めると途中で止められません。終わるまで、このパソコンに開く freee の窓を触らない・閉じないでください」／「freee でルールを変えた後は、先に下見をやり直してください」。`freee-count-row` を出し、`freee-count-note` に「1〜T 件。予定表の順で、多くて N 件を登録します。画面に見つからない行は飛ばし、件数に数えません」（N は `freeeDialogCount()`、null なら T）。ボタンの文「登録する」。
   - `plan`: 題「口座明細の下見」。全顧客「全顧客を下見します。1 時間ほどかかります。このパソコンに freee の窓が開きます（ログインを求められたら、その窓でログインしてください）」／1 顧客「<名前>（<ID>）を下見します（読むだけです）。このパソコンに freee の窓が開きます」。`freee-count-row` は隠す。ボタンの文「下見する」。
   - `freee-confirm-submit.disabled = d.sending || (d.kind === 'run' && d.request === null && freeeDialogCount() === null)`。`freee-count.disabled = d.sending || d.request !== null`（1 回送った後は件数を変えられない＝5 の押し直し）。`freee-confirm-cancel.disabled = d.sending`。`message` が空でなければ `freee-confirm-message` に出す（空なら隠す）。
4. **`freeeDialogCount()`**: `text = String(el['freee-count'].value).trim()`。`/^[0-9]+$/` に当たらない → null。`n = Number(text)`。`n < 1 || n > d.total` → null。ほかは `n`。
5. **`submitFreeeDialog()`**:

   ```
   var d = state.freee.dialog; if (!d || d.sending) return;
   if (d.request === null) {
     if (d.kind === 'run') {
       var n = freeeDialogCount(); if (n === null) return;
       d.request = {kind: 'run', token: d.token, managementId: d.managementId, count: n,
                    seen: {planId: d.seen.planId, sha256: d.seen.sha256, keep: d.seen.keep,
                           karibarai: d.seen.karibarai, epoch: d.seen.epoch, seq: d.seen.seq}};
     } else d.request = {kind: 'plan', token: d.token, all: d.all, managementId: d.all ? null : d.managementId};
   }
   d.sending = true; d.message = ''; renderFreeeDialog(); renderFreeePanel();
   var reply;
   try { reply = await gasCall('webAppFreeeBankStart', [d.request]); }
   catch (error) { return freeeDialogUncertain(d, failureMessage(error)); }
   if (state.freee.dialog !== d) return;
   if (!reply || typeof reply !== 'object') return freeeDialogUncertain(d, '');
   d.sending = false;
   …下の表…
   // freeeDialogUncertain(d, detail): dialog が d でなければ返る。d.sending = false;
   //   d.message = TEXT.freeeBank.dialog.uncertain(d.kind) + (detail ? '（' + detail + '）' : '');
   //   renderFreeeDialog(); renderFreeePanel();
   ```

   - **押し直しは `d.request` をそのまま送る**（`token` も件数も変えない。G5）。`request` の鍵は §4.8 の表ちょうど（`run` は 5 つ・`seen` は 6 つ、`plan` は 4 つ）。

   | 返事 | すること |
   |---|---|
   | `ok:true` で `requestId` が UUID（`duplicate:true` も同じ） | `closeFreeeDialog()` → `freeeTrack({requestId, kind: d.kind, all: d.all, managementId: d.all ? null : d.managementId, phase: 'WAITING', unconfirmed: false})` |
   | `code === 'FREEE_BANK_START_UNCONFIRMED'` で `requestId` が UUID | 閉じる → 同じく `freeeTrack`（`unconfirmed: true`） |
   | `code` が `STALE_VIEW`・`CUSTOMERS_NOT_CURRENT`・`BAD_COUNT` | 閉じる → `showNotice(TEXT.freeeBank.stale, 'error')` → `loadFreeeOverview()` |
   | そのほかの `ok:false`（`code` が文字列） | 閉じる → `showNotice(freeeCodeText(reply.code, reply), 'error')` → `loadFreeeOverview()`（`REQUEST_ACTIVE` なら一覧の `active` から帯が出る） |
   | 上のどれにも当たらない（`ok:true` で `requestId` が UUID でない・`code` が無い など） | `freeeDialogUncertain(d, '')`（窓は開いたまま） |

6. **`closeFreeeDialog()`**: `d = state.freee.dialog`。無い・`d.sending` なら何もしない。`state.freee.dialog = null` → 窓を閉じる（`close()`、無ければ `removeAttribute('open')`）→ `renderFreeePanel()`。**送ったが返事が分からないまま閉じた**（`d.request !== null && d.message !== ''`）ときだけ `loadFreeeOverview()`（届いていれば一覧の `active` から帯が出る）。成功・`ok:false` の道から閉じるときは `d.message` が空なので読まない（その道は自分で読む）。

### 5.8 帯と見張り

1. **`freeeTrack(item)`**:
   - 今の `active` と同じ `requestId` で `pollTimer` が動いている → `phase`・`code`・`overdue`・`progress`・`worker` だけを写す（`since`・`unconfirmed`・`inFlight` はそのまま。`phase !== 'WAITING'` なら `unconfirmed = false`）→ `renderFreeeBanner()` → 返る。
   - そうでなければ: 前の `pollTimer` を止める → `state.freee.result = null` → `state.freee.active = {requestId, kind, all, managementId, phase, code: item.code || null, overdue: item.overdue === true, progress: item.progress || null, result: null, worker: item.worker || null, unconfirmed: item.unconfirmed === true, since: Date.now(), inFlight: false, failed: false, stalled: false}` → `pollTimer = setInterval(freeePollTick, FREEE_POLL_MS)` → `renderFreeeBanner()`・`renderFreeePanel()`。
2. **`freeePollTick()`**:

   ```
   var a = state.freee.active; if (!a || a.stalled) return;
   if (Date.now() - a.since > FREEE_POLL_LIMIT_MS) {
     a.stalled = true; clearInterval(state.freee.pollTimer); state.freee.pollTimer = null;
     renderFreeeBanner(); renderFreeePanel(); return;
   }
   if (a.inFlight) return;
   a.inFlight = true; var askedId = a.requestId;
   gasCall('webAppFreeeBankStatus', [askedId]).then(
     function(reply) { applyFreeeStatus(askedId, reply); },
     function() { var b = state.freee.active;
       if (b && b.requestId === askedId) { b.inFlight = false; b.failed = true; renderFreeeBanner(); } });
   ```

3. **`applyFreeeStatus(askedId, reply)`**:
   - `a = state.freee.active`。`!a || a.requestId !== askedId` → 捨てる。`a.inFlight = false`。
   - `reply` が物でない・`reply.phase` が文字列でない → `a.failed = true` → 帯 → 返る。
   - `typeof reply.requestId === 'string' && reply.requestId !== askedId` → 捨てる（`failed` も変えない）。**`requestId` の無い短い返事**（`{phase:'NONE'}`・`{phase:'UNKNOWN', code}`。§4.9 の 1・3）は、聞いた依頼のものとして扱う。
   - `a.failed = false`。`reply.phase` が `FREEE_END_PHASES` → `freeeFinish(Object.assign({}, reply, {requestId: a.requestId, kind: a.kind, all: a.all, managementId: a.managementId}), false)`（**見張っている依頼の印が返事の値に勝つ**。サーバーが控えの `recent` から作る返事は `all`・`managementId` が null のため＝版 1.3、監査 M1）。
   - それ以外（`FREEE_ACTIVE_PHASES` と知らない `phase`。知らないものは `'UNKNOWN'` として）→ `phase`・`code`・`overdue`・`progress`・`worker` を写す（`result` は写さない）。`phase !== 'WAITING'` なら `a.unconfirmed = false`。→ 帯。
4. **`freeeFinish(item, fromOverview)`**: `pollTimer` を止めて null → `state.freee.active = null` → `state.freee.result = item` → `renderFreeeBanner()`・`renderFreeePanel()` → `fromOverview` でなければ `loadFreeeOverview()`（件数を新しくする。`current` になるまでは §5.5 の自動の読み直し）。
5. **`renderFreeeBanner()`**: `freeeConfigured()` でない、または `active` も `result` も無い → 中身を空にして `hidden = true`。ほかは `hidden = false` で `div.freee-banner-item` を 1 つ（`active` があればそれ、無ければ `result`）。クラス: 動いている間は付けない／終わりの `DONE`・`PARTIAL`（下見）・`CLOSED_BY_OPS`・`NONE` は ` done`／ほかの終わり（`PARTIAL`（登録）・`STOPPED`・`UNKNOWN_RESULT`・`FAILED`・`INTERRUPTED`・`REJECTED`・`EXPIRED`・`NOT_DELIVERED`）は ` failed`。文は `span` に `freeePhaseText(item)`。`UNKNOWN_RESULT` で `result.open` があれば文の下に `ul` で 1 行ずつ（`li`。`date`・`amount`・`account` のうち null でないものを空白でつなぐ）。終わりの帯と `stalled` の帯には［閉じる］（`button.freee-banner-close`、文「×」、`aria-label`「閉じる」→ `dismissFreeeResult()`）。`stalled` の帯だけ［読み直す］（→ `loadFreeeOverview()`。一覧に `active` があれば `freeeTrack` が見張りを始め直す＝同じ ID でも `pollTimer` が null なので始め直す）。
6. **`dismissFreeeResult()`**: `result = null`。`active` が `stalled` なら `active = null`。→ 帯・欄。

### 5.9 第 2 歩のテスト（`test/freee-bank-ui.test.js`、`fbui N`。返事はすべて架空）

書き方は `cash-only-ui.test.js` と同じ（`browserWorld`・`asyncTest` で 1 本ずつ別のプロセス・`tick`）。時計は `browserWorld(responses, {clock: true, now})` と `advance(ms)`（`advance` は全部のタイマーを 1 回ずつ動かす）。`.steps`・`.workspace` の節はテストの中で `Node` を作り `root` に足す。値は架空: 顧問先 `XX9001`〜、UUID は手で書いた形、名前は「架空 一郎」など。日時の期待値は、テストの中で同じく手元の時刻の `Date` から作る（時間帯に頼らない）。

1. `freeeBank` の無い bootstrap（オーナー）と、`freeeBank:{configured:true}` で `isOwner:false`: `nav-freee.hidden === true`・`webAppFreeeBankOverview` の呼び出し 0・`freee-banner` は `hidden` で子なし・`freee-panel` の中に `button` なし。呼び出しの名前の列が、`freeeBank` の鍵の無い同じ返事のときと同じ。
2. `configured`: `nav-freee` が出る・bootstrap の後に一覧を 1 回だけ呼ぶ（もう 1 回 `bootstrap()` を呼んでも増えない）。`nav-freee` を押すと `freee-panel` が出て、`.workspace`・`.steps`・`mode-switch`・`cash-panel`・`final-wrap` が隠れる・`nav-freee.className === 'active'`・`nav-import.className === ''`。`nav-import` を押すと戻る（`selectedCustomerId`・`cashMode` は元のまま）。「設定」を押すと `freee-panel` が隠れ `settings-panel` が出る（2 つが同時に出ない）。「設定」から `nav-freee` で開くと `settings-panel` が隠れる。
3. 見張り役の印の 4 つの文と「最後の合図」。`CHECKING` の間は 15 秒ごとに一覧を読み直し、`ALIVE` の返事で止まる。`CHECKING` のままなら 20 回で止まる（21 回目の `advance` で呼び出しが増えない）。欄を閉じると止まる。
4. 表: 件数・残り（内訳）・理由の文（`no_bank_accounts`・`not_in_freee`・知らないコード）・札「クレカ」（`state.customers` にあり現金だけでないときだけ）・選んでいる顧客の行が一番上で `freee-row-selected`・`open ≥ 1` の赤い帯と［登録］が押せない・`remaining` が null の行は「—」で押せない・`lastRun`・止める 1 以上の「（freee で手で処理）」。
5. 押せる条件を 1 つずつ（ほかは全部そろえた状態から 1 つだけ崩す）: `CHECKING`／`STOPPED`／`CLOCK_SKEW`／`worker.busy`／動いている依頼あり／`current` でない／`plan.state` が `failed`／残り 0／`JOURNALS_UNREADABLE`（［登録］は押せず、［下見］［全顧客を下見］は押せる）／一覧の失敗（`problem`）。それぞれ理由の文が `title` に出る。
6. 登録の窓: 名前・下見の日時・内訳・既定の件数＝残りの合計。件数を 3 にして［登録する］→ `webAppFreeeBankStart` の引数がちょうど `{kind:'run', token, managementId, count:3, seen:{planId, sha256, keep, karibarai, epoch, seq}}`（鍵の数も見る）・`seen` は窓を開いたときの 6 つ。件数が `0`・残り+1・空・`2.5`・`-1`・`abc` のとき押せない。下見の窓（全顧客・1 顧客）の引数はちょうど `{kind:'plan', token, all, managementId}`（全顧客は `all:true`・`managementId:null`）。
7. `token`: 窓を開くたびに違う（UUID の形）。呼び出しが失敗（`Error`）した後の押し直しは**同じ `token`・同じ `count`**（件数の欄は押せない・欄の値を変えても送る値は同じ）。窓を閉じて開き直すと新しい `token`。
8. 窓を開いた後に一覧が読み直されて件数・`seq` が変わっても、送る `seen` は開いたときの値。
9. `STALE_VIEW`・`CUSTOMERS_NOT_CURRENT`・`BAD_COUNT` → 窓が閉じる・`stale` の文・一覧の読み直し 1 回・見張りは始まらない（`webAppFreeeBankStatus` 0）。
10. `ok:true` → 帯が `WAITING` の文・15 秒ごとに `webAppFreeeBankStatus`（引数は依頼 ID）・返事を待っている間（`defer`）は `advance` しても重ねて呼ばない。`LOGIN_WAIT` の文・`RUNNING` の数（下見と登録）・`overdue` の文・`worker:'STOPPED'` の文。`duplicate:true` も同じに見張る。
11. 終わり: `DONE`（登録・下見）→ 帯の文・タイマーが止まる（`intervals` から消える）・一覧の読み直し 1 回。`PARTIAL`（登録・下見）・`STOPPED`・`FAILED`（`LOGIN_TIMEOUT`・`CHILD_X`）・`INTERRUPTED`・`EXPIRED` の文。`UNKNOWN_RESULT` → `.failed` の帯に `open` の行（`<img src=x onerror=…>` の口座名がそのまま文字で出る）。`REJECTED` の `code` ごとの文（`LOCKED`・`PROFILE_BUSY`・`PLAN_NOT_CURRENT`・知らないコード）と「登録は始まっていません」。`NOT_DELIVERED` の文。［閉じる］で帯が消える。
12. F5: bootstrap の後の一覧に `active`（`RUNNING`）→ `freee-panel` を開かなくても帯が出て見張りが始まる。一覧の `active` が終わりの状態（`DONE`）→ 帯に結果・見張りは始まらない・一覧の読み直しは増えない。
13. 古い返事を捨てる: 一覧を 2 回続けて呼び（`defer`）、先の返事が後から来ても使わない。状態の返事の `requestId` が違えば捨てる（帯が変わらない）。
14. 動いている間は［下見］［登録］［全顧客を下見］が押せない。窓で送信中（`defer`）は［登録する］［やめる］が押せない・もう 1 回押しても呼び出しは 1 回・`cancel`（Esc）で閉じない（`preventDefault` が呼ばれる）・`nav-import` を押しても欄が閉じない。
15. 6 時間（`FREEE_POLL_LIMIT_MS` を超える `advance`）で見張りを止めて `stalled` の文を出す。帯の［読み直す］で一覧を読み、`active` があれば見張りが始め直す。［閉じる］で帯が消える。
16. `FREEE_BANK_START_UNCONFIRMED`（`requestId` つき）→ 窓が閉じる・返った `requestId` で見張りが始まる・帯は `unconfirmed` の文（「確かめられませんでした」を含み、「送りました」を含まない）。状態が `RECEIVED` になると普通の文に変わる。`NOT_DELIVERED` で「依頼は届きませんでした」。**作る呼び出しが失敗したとき（ファイルが無い）も、サーバーの返事はこの形**なので、画面は同じに振る舞う（この 1 本で両方を表す）。
17. 悪い文字（`<img src=x onerror=…>`）の名前・口座名・`code` が文字のまま出る。`Node` の `innerHTML`・`outerHTML`・`innerText` に代入すると落ちる偽物を `phase9-format-registration.test.js` の流儀で入れて、欄・帯・窓を描く。
18. `crypto` が無い（`{crypto: null}`）・`randomUUID` も `getRandomValues` も無い物 → 窓が開かず `noCrypto` の文・`webAppFreeeBankStart` の呼び出し 0。`randomUUID` が無く `getRandomValues` だけ → UUID の形の `token`（15 文字目が `4`）。
19. 状態の返事の形: `{phase:'NONE'}`（`requestId` なし）→ 終わり「この依頼は閉じられました」。`{phase:'UNKNOWN', code:'FREEE_BANK_NOT_READY'}` → 見張りを続ける（「状態を確かめています…」）。返事が `null`・`'x'` → `failed` の文・見張りは続く。呼び出しの失敗 → 「状態を確かめられませんでした。続けて確かめます」・次の回も聞く。
20. `REQUEST_ACTIVE`（`ok:false`）→ 窓が閉じる・「ほかの依頼が動いています」の文・一覧の読み直し 1 回。その一覧に `active` があれば帯が出る。
21. 失敗の後の［やめる］: 1 回送って `Error` → ［やめる］→ 一覧の読み直し 1 回。送る前の［やめる］→ 読み直し 0。
22. ナビ: 顧客登録の呼び出しの最中（`registrationLocked`）は `nav-freee.disabled === true`。取込の最中（`isMutationBusy`）は押しても開かない。
23. 今の画面の式: `freeeOpen:false` で、`settingsOpen`（true・false）×「現金を選んだ顧客あり／なし」の 4 つの組み合わせで、`applyViewMode()` の後の `.steps`・`.workspace`・`final-wrap`・`cash-panel`・`mode-switch` の `hidden` が、版 1.1 の式（§5.4 の 3 から `freee` を外したもの）と同じ。

**変異**（入れて回し、赤になるテストを記録して戻す。戻した後に `false &&`・`true ||`・`// U` などが本体に残っていないことを grep で確かめる）: `U1` `configured` でなくてもボタンを出す／`U2` `seen` を送る直前の一覧から取る／`U3` `count` を残りの合計に置き換えて送る／`U4` 押し直しで `token` を作り直す／`U5` `open ≥ 1` でも［登録］を押せる／`U6` `CHECKING` でも押せる／`U7` 動いている間も押せる／`U8` 状態の返事の依頼 ID を見ない／`U9` `UNKNOWN_RESULT` を `DONE` と同じ帯にする／`U10` 名前を `textContent` でなく HTML として入れる（今あるテストも赤になる＝想定どおり）／`U11` 押し直しで件数の欄を読み直して `request` を作り直す／`U12` `FREEE_BANK_START_UNCONFIRMED` を失敗として見張らない／`U13` 送信中でも窓を閉じられる／`U14` 一覧を bootstrap のたびに読む／`U15` 6 時間の上限を外す。

### 5.11 監査の直し（版 1.3。上の本文より、こちらが勝つ）

Opus 5.5 xhigh 監査（Critical 0・High 0・Medium 2・Low 6）と Claude の読みで足したもの。

1. **（M1）終わりの返事の印**: §5.8 の 3 のとおり、`freeeFinish` に渡す物は `requestId`・`kind`・`all`・`managementId` を見張っている依頼の値で上書きする（返事の null で「全顧客」と出さない）。
2. **（M2）ブラウザが窓を閉じたとき**: `freee-confirm` に `close` のリスナーを足す。`state.freee.dialog` が残っていて `sending` でなければ、`closeFreeeDialog` と同じ片付け（状態を空・`request !== null && message !== ''` なら一覧を読む。窓の `close()` は呼ばなくてよい）。`sending` なら何もしない。`freeeDialogUncertain` は、窓が閉じていれば（`el['freee-confirm'].open !== true`）開き直す（`showModal()`、無ければ `setAttribute('open', 'open')`）。成功・`ok:false` の道は今のまま。
3. **（L1）古い一覧の返事が新しい見張りを消さない**: `state.freee.trackSeq`（数。始めは 0）を足し、`freeeTrack` が新しく見張りを始めるとき（同じ ID の写すだけの道でないとき）と `freeeFinish` で 1 足す。`loadFreeeOverview` は呼ぶ前に `trackSeq` を控え、返事のときに変わっていれば、返事の `active` は使わない（`overview` には入れる＝表・見張り役の印には使う。`activeUnreadable` も出さない）。
4. **（L2）同じ ID の写すだけの道**: `freeeTrack` の同じ ID の道でも `failed = false` にし、`phase` が `FREEE_ACTIVE_PHASES` に無ければ `'UNKNOWN'` にする（`applyFreeeStatus` と同じ）。
5. **（L3）残りの数の確かめ**: `freeeCanRun` は `remaining.keep`・`remaining.karibarai` が 0 以上の整数（`Number.isInteger`）で、合計が 1 以上のときだけ通す（ほかは `why.nothing`）。`openFreeeDialog('run')` も同じ確かめを通らなければ開かない。
6. **（L4）設定が無くなったとき**: `bootstrap` で `configured` が true から false に変わったら: 送信中でない窓は閉じる（`closeFreeeDialog`）・`freeeOpen` が true なら `closeFreee` と同じ見せ方に戻す・見張り（`pollTimer`）と自動の読み直しを止める・`state.freee.bootLoaded = false`（後で true に戻ったら、そのときの bootstrap で一覧を 1 回読む）・帯は `renderFreeeBanner` で隠れる（`active`・`result` は残してよい）。
7. **（L5）止まった帯の［読み直す］**: `active.stalled = false`・`since = Date.now()`・`failed = false`・`inFlight = false` にして `pollTimer` を始め直し、続けて `loadFreeeOverview()`。（一覧に `active` が無くても、次の問い合わせで終わりの状態が分かる。）
8. **（Claude）下見を止めたときの文**: `STOPPED` の帯は、登録なら今の文、下見なら「{対象}の下見を止めました（{コードの文}）」（登録の件数は出さない）。
9. **直さず記録（L6）**: 下見の窓を開いている間に自動の読み直しで状態が変わっても、送る前に押せる条件を確かめ直さない（サーバーの G1・G3・G4 が断る。窓の中の数は変えない決まり＝§5.5）。
10. **テストの追加**（`fbui 24` から。番号は続けてよい）: 1〜8 のそれぞれ／一覧の `active` に正しい依頼 ID が無い → `activeUnreadable` の文・ボタンが全部押せない／始める返事の形が悪い（`null`・`ok:true` で UUID なし・`ok:false` で `code` なし・`FREEE_BANK_START_UNCONFIRMED` で `requestId` なし）→ 窓は開いたまま・`uncertain` の文・押し直しは同じ印／同じ ID の一覧が見張りの最中に来る → タイマーは 1 つ・`since` は変わらない／終わりの後の一覧が `current:false` → 欄が開いていれば 15 秒ごとに読み直す。
11. **変異の追加**: `V1` 終わりの返事の `all`・`managementId` を返事のまま使う／`V2` `close` のリスナーを外す／`V3` `trackSeq` の比べを外す／`V4` 残りの整数の確かめを外す／`V5` 設定が無くなっても見張りを止めない／`V6` 止まった帯の［読み直す］で見張りを始め直さない。

### 5.10 文（`TEXT.freeeBank`。`TEXT` の中に `Object.freeze` で足す）

この表の文をそのまま使う（`{…}` は入れる値）。

**`worker`**: `ALIVE`「見張り役: 動いています」／`CHECKING`「見張り役: 確かめ中です（30 秒ほどかかります）」／`STOPPED`「見張り役: 止まっています。このパソコンが起動していて、Google ドライブの同期が動いているか確かめてください」／`CLOCK_SKEW`「見張り役のパソコンの時計がずれています。依頼は出せません」／`lastSeen(clock)`「（最後の合図 {clock}）」。

**`customers`**: `MISSING`「まだ下見がありません。［全顧客を下見］から始めてください」／`UNREADABLE`「件数のまとめを読めませんでした。しばらくして［読み直す］を押してください」／`JOURNALS_UNREADABLE`「登録の記録が読めないため、登録はできません（下見はできます）。Claude に知らせてください」／`notCurrent`「前の依頼の結果を、まとめに反映しているところです…」／`busy`「見張り役は別の作業中です」／`loading`「読み込んでいます…」／`empty`「表に出す顧問先がありません」。

**`why`**（押せない理由）: `notLoaded`「一覧を読めていません。［読み直す］を押してください」／`loading`「読み込んでいます…」／`active`「依頼が動いています。終わるまで待ってください」／`sending`「依頼を送っています…」／`busy`「見張り役は別の作業中です」／`journals`「登録の記録が読めないため、登録はできません」／`notCurrent`「前の依頼の結果を反映しているところです」／`notPlanned`「下見が済んでいません」／`open`「結果が分からない行があります」／`nothing`「登録する行が残っていません」。

**`reason`**（`plan.reasonCode`）: `no_bank_accounts`「口座の連携なし」／`not_in_freee`「freee に見つかりません」／そのほか「下見できませんでした（{code}）」（null なら「下見できませんでした」）。

**表の文**: 札「クレカ」／止める「（freee で手で処理）」／見つからなかった行「（freee で手で登録した行など）」／無い値「—」／残りの内訳「（そのまま {keep}・仮払金 {karibarai}）」／最後の登録「・{n} 件」／`openWarning(n)`「結果が分からない行が {n} 件あります。freee で確かめてください（確かめた後の片付けは Claude に頼んでください）」。

**`dialog`**: 上の §5.7 の 3 の文。`uncertain(kind)`「送れたか分かりません。もう一度［{登録する|下見する}］を押してください（同じ依頼として扱われ、二重にはなりません）」。

**ほか**: `noCrypto`「このブラウザでは使えません（安全な乱数を作れません）」／`stale`「表示が古くなっていました。件数を読み直しました。もう一度確かめてください」／`overviewFailed`「口座明細の一覧を読めませんでした: 」／`activeUnreadable`「動いている依頼の状態を読めませんでした。［読み直す］を押してください」。

**帯（`freeePhaseText(item)`。頭に「口座明細: 」）**。`{対象}` は `freeeCustomerLabel(item.managementId)`（全顧客の下見は「全顧客」）。`r` は `item.result`（null なら括弧の数を出さない）。`{コードの文}` は `freeeCodeText(item.code)`（空なら括弧ごと出さない）。

| `phase` | 文 |
|---|---|
| `WAITING` | 依頼を送りました。見張り役が受け取るのを待っています… |
| `WAITING`（`unconfirmed`） | 依頼が書けたかどうか確かめられませんでした。書けていれば見張り役が受け取り、このまま進みます。書けていなければ 12 分ほどで「依頼は届きませんでした」と出ます（それまで次の依頼は出せません） |
| `RECEIVED` | 受け取りました。始めています… |
| `LOGIN_WAIT` | このパソコンに開いた freee の窓でログインしてください（10 分で時間切れになります） |
| `RUNNING`（下見） | {対象}を下見しています（{companiesDone}/{companiesTotal} 社）※ `progress` が無ければ括弧を出さない |
| `RUNNING`（登録） | {対象}を登録しています（{pressed}/{maxRows} 件）。freee の窓を触らないでください ※ 同じ |
| `UNKNOWN` | 状態を確かめています… |
| 動いている間の足し | `overdue` →「。長くかかっています。freee の窓が止まっていないか見てください」／`worker === 'STOPPED'` →「。見張り役が止まっています」／`failed` →「。状態を確かめられませんでした。続けて確かめます」 |
| `stalled` | 長い間、状態が変わりません。［読み直す］を押してください |
| `DONE`（登録） | {対象}の登録が終わりました（登録 {r.registered} 件） |
| `DONE`（下見） | {対象}の下見が終わりました（{r.companies.done} 社） |
| `PARTIAL`（登録） | {対象}の登録は一部だけ終わりました（登録 {registered} 件・見つからなかった行 {notFound} 件・未実行 {notRun} 件） |
| `PARTIAL`（下見） | 下見が終わりました。読めなかった顧問先があります（完了 {done}・停止 {stopped}・失敗 {failed}・freee に無い {notInFreee}） |
| `STOPPED` | {対象}の登録を止めました（登録 {registered} 件）（{コードの文}） |
| `UNKNOWN_RESULT` | 結果が分からない行があります。freee で確かめてください（確かめて片付けるまで、{対象}は登録できません） |
| `FAILED`・`INTERRUPTED` | できませんでした（{コードの文}）。登録のときは続けて「登録の途中だった場合は、表の「残り」で進みを確かめてください」 |
| `REJECTED` | 見張り役が依頼を受けませんでした（{コードの文}）。登録は始まっていません |
| `EXPIRED`・`NOT_DELIVERED` | 依頼は届きませんでした（登録は始まっていません）。見張り役とドライブの同期を確かめて、やり直してください |
| `CLOSED_BY_OPS`・`NONE` | この依頼は閉じられました |

**`codes`**（`freeeCodeText(code, detail)`。表に無いコードは「コード: {code}」、`CHILD_` で始まるものは「登録のプログラムが断りました（コード: {code}）」、null は `''`）:

- サーバー（§4.13）: `BAD_REQUEST`「依頼の形が正しくありませんでした。画面を開き直してください」／`FREEE_BANK_NOT_READY`「口座明細の準備が済んでいません。Claude に知らせてください。」＋`detail.missing` があれば「足りないもの: 」と `missing` の文を「・」でつなぐ／`FREEE_BANK_STATE_INVALID`「依頼の控えを読めません。Claude に知らせてください」／`REQUEST_ACTIVE`「ほかの依頼が動いています。終わるまで待ってください」／`WORKER_NOT_ALIVE`「見張り役が動いていることを確かめられませんでした。［読み直す］で印を確かめてください」／`WORKER_BUSY`「見張り役は別の作業中です。終わってから出してください」／`CUSTOMERS_UNREADABLE`「件数のまとめを読めませんでした。しばらくしてやり直してください」／`UNKNOWN_CUSTOMER`「この顧問先は見張り役の一覧にありません。先に全顧客の下見をしてください」／`JOURNALS_UNREADABLE`「登録の記録が読めないため、登録はできません。Claude に知らせてください」／`NOT_PLANNED`「この顧問先は下見が済んでいません。先に［下見］をしてください」／`OPEN_RECORD`「結果が分からない行があります。freee で確かめてください（確かめた後の片付けは Claude に頼んでください）」／`FREEE_BANK_WRITE_FAILED`「依頼を書けませんでした（登録は始まっていません）。しばらくしてやり直してください」。
- 見張り役（設計書 §5・§13.2）: `UNREADABLE`「依頼のファイルを読めませんでした」／`BAD_FORMAT`・`UNKNOWN_KIND`「依頼の形が違いました」／`BUSY`「見張り役が別の作業中でした」／`LOCKED`「前の実行の片付けが要ります。Claude に知らせてください」／`PROFILE_BUSY`「freee の専用の窓が開いたままです。閉じてからやり直してください」／`PLAN_NOT_FOUND`・`PLAN_NOT_CURRENT`・`PLAN_HASH_MISMATCH`・`CUSTOMER_NOT_IN_PLAN`・`MAX_ROWS_TOO_LARGE`・`PLAN_UNUSABLE`「下見をやり直してください」／`JOURNAL_UNREADABLE`「登録の記録が読めません。Claude に知らせてください」／`LOGIN_TIMEOUT`「ログインが時間切れでした」／`SPAWN_FAILED`「登録のプログラムを起動できませんでした」／`NO_SUMMARY`・`SUMMARY_MISMATCH`「結果のまとめを確かめられませんでした。Claude に知らせてください」／`CHILD_FATAL`「途中で止まりました」／`STOP_FILE`「止める合図で止めました」（`OPEN_RECORD` はサーバーと同じ文）。
- `missing` の文: `QUEUE_FOLDER`「受け渡しフォルダの設定」／`WORKER_ID`「見張り役の ID の設定」／`OWNER`「オーナーのメールアドレス」／`QUEUE_NOT_IN_ROOT`「受け渡しフォルダがマイドライブの直下にありません」／`QUEUE_NOT_PRIVATE`「受け渡しフォルダが共有されています」／`QUEUE_SUBFOLDERS`「受け渡しフォルダの中のフォルダ」／`WORKER_FOLDERS`「見張り役がまだ 1 回も動いていません」／そのほかはコードのまま。

## 6. 実装の順と、入れるまでの手順

1. 利用者の了解 → この仕様をコミット。
2. **第 1 歩（サーバー）**: worktree・go-job（OpenCode。依頼書はこの仕様の節を指す。**受け渡しフォルダの ID・見張り役の ID・顧客名を依頼書に書かない**。§4.15 と変異の消し忘れの grep を入れる）→ Claude が差分を全部読む・テスト → Opus 5.5 xhigh 監査 → 了解で main へ ff → main で全テスト → 了解で `clasp push`（gas-push-171 の見込み。スコープは変わらない）→ `clasp run-function` で:
   1. `opsFreeeBankPrepare('<フォルダの名前>', '<見張り役の ID>')` 見るだけ（値は手元の `worker.config.json` から Claude がその場で渡す。リポジトリには書かない）→ 利用者の許可（「書いてよい」）→ `true`。
   2. `opsFreeeBankCheck()` を 2 回（30 秒あけて）→ 見張り役が `ALIVE`・まとめが `OK`。
   - この時点で画面は何も変わらない（入口のボタンは第 2 歩）。
3. **第 2 歩（画面）**: worktree・go-job → 読む・テスト → 監査 → 了解で main へ ff・全テスト → 了解で `clasp push`（gas-push-172 の見込み）→ 受入（§7）。
4. 受入の後、了解で GitHub へ push・worktree とブランチの片付け。別プロジェクトの設計書 §10 の C の記録は、あちらの会話で（このプロジェクトからはあちらを書き換えない）。

## 7. 受入（利用者。このパソコンで、見張り役が動いている状態で）

1. F5 → 上の並びに［口座明細(freee)］が出る → 押すと「見張り役: 確かめ中です」→ 30 秒ほどで「動いています」。表に、見張り役が下見した顧問先が出る。
2. クレカ・現金の画面は今までどおり（顧客を選ぶ・切り替え・記帳）。
3. 1 顧客の［下見］→ 窓 →［下見する］→ 帯「依頼を送りました」→「下見しています」→「下見が終わりました」。表の下見の日時と件数が新しくなる。途中で F5 を押しても帯が戻る。
4. ［全顧客を下見］（1 時間ほど。月次の作業のときでよい）。その間にクレカの作業ができる。
5. **登録**（利用者が顧問先と件数を決めたときに）: ［登録］→ 窓の数が表と同じ → 件数を少なくして［登録する］→ 帯の件数が進む → 終わりの帯 → 表の「残り」が減る → freee の画面で中身を確かめる。
6. 見張り役を止めた状態（Claude が利用者の了解で止める）: 3 分ほどで「止まっています」になり、［下見］［登録］が押せない。動かし直すと戻る。
7. 2 つのタブで同じ画面を開き、片方で依頼を出した後にもう片方で［下見］→「ほかの依頼が動いています」。

## 8. Claude の判断（利用者の決定ではないもの。違えば直す）

1. 入口を上の並びのボタンにし、全顧問先を 1 つの表で出す（§5.2。§11 の 1 で確かめる）。
2. 動いている依頼の控えは、マスターのタブでなくスクリプトプロパティに持つ（Sheets の読取の上限を食わない。設計書 §12「新しいタブは作らない」）。
3. 1 回限りの印（G5）は画面が作る UUID。サーバーが配る形にしない（窓を開くたびの往復を増やさない。二重の押し・再送を止める役目は同じ）。下見にも当てる。
4. `webAppBootstrap` には `{configured}` だけを足し、合図・まとめ・動いている依頼は別の入口で読む（§4.11 の 2）。
5. エラーのカタログ（`06_ErrorCatalog.gs`）にコードを足さない（今あるテスト `phase0` を変えないため。文は画面の表で持つ）。
6. 「まとめが今のものか」（設計書 §4.4）は、**画面が知っている依頼**（控えの `lastWorkerEnded`）とだけ比べる。
7. 見張り役が別の依頼で忙しいとき（合図の `busy`）は、依頼を出す前に断る（`WORKER_BUSY`）。
8. 終わりの監査が書けなければ控えを空にしない（F5）。
9. 画面から頼める下見は「全顧客」か「1 顧客」。複数の顧客を選んだ下見（約束の上はできる）は足さない。
10. 下見にも軽い確認の窓を出す（freee の窓が開くことを先に知らせる）。
11. 見張りの上限は 6 時間（全顧客の下見は長くて 3 時間で見張り役が止める。登録は 2 時間で `overdue`）。
12. 終わった依頼の掃除（90 日）と、詰まった控えを閉じる運用関数を第 1 歩に入れる。
13. 結果が分からない行の日付・金額・口座名は画面にだけ出し、監査には件数だけを書く。
14. （版 1.2）確認の窓で呼び出しが失敗した後の押し直しは、1 回目と**同じ依頼**（印も件数も同じ）を送る。件数を変えたいときは窓を閉じて開き直す（新しい印になる。1 回目が届いていれば、サーバーが `REQUEST_ACTIVE` で断る）。同じ印で件数だけ違う依頼を送ると、1 回目が届いていたときに「前の依頼 ID」が返り、画面の件数と実際の件数が食い違うため。
15. （版 1.2）`FREEE_BANK_START_UNCONFIRMED` の帯の文は「書けたかどうか確かめられませんでした」とし、「送りました」とは書かない。作る呼び出しが本当に失敗したとき（ファイルが無い）もサーバーは同じ返事を返す（§4.8 の 13）ので、どちらでも正しい文にする。届いていなければ 12 分ほどで「依頼は届きませんでした」になる。
16. （版 1.2）状態の返事に依頼 ID の無い短い形（`{phase:'NONE'}`・控えやフォルダが読めないときの `{phase:'UNKNOWN', code}`）は、画面が聞いた依頼のものとして扱う。依頼 ID がある返事は、聞いた ID と違えば捨てる。
17. （版 1.2）一覧を読むのは、最初の bootstrap の後・欄を開いたとき・［読み直す］・依頼の終わり・依頼を断られたとき・自動の読み直し（欄が開いている間だけ・多くて 20 回）。bootstrap は登録の後にも呼ばれるが、そのたびには読まない（Drive を読む回数を増やさない）。
18. （版 1.2）欄を閉じても、読み込み中の一覧の返事は捨てない（帯と見張りに使う）。帯と見張りは、どの画面でも続く。

## 9. 直さず記録するもの（先に分かっている弱さ）

1. 受け渡しフォルダに書ける者（オーナーのアカウントを使える人・このパソコンで動くプログラム）が偽の依頼を置ける（設計書 §6.3 の残る穴。§11 の 8 で利用者が受け入れ済み）。画面は、自分が出した依頼しか見張らない。
2. 画面を通らない依頼（Claude が手で置いたものなど）が終わった後は、まとめの `basedOnRequestId` が画面の知らない ID になり、［登録］が押せないままになる。**画面から下見を 1 回やり直すと戻る。**
3. 共有の確かめは、受け渡しフォルダと子フォルダまで。中の 1 つ 1 つのファイルが別に共有されていないかは見ない。
4. 依頼ファイルを書いた後に画面のサーバーが落ち、確かめができなかったときは、12 分（G11）たつまで次の依頼を出せないことがある。
5. キャッシュが消えると（6 時間・混み具合）、「前に見たものより古いファイル」の見張りは最初からになる。登録の了解は G1 の 6 つの値の比べが守る。
6. 事業所名は freee の名前のまま出る（クレカの顧客一覧の名前と違うことがある）。
7. 2 つのプロパティを入れる前に第 2 歩だけを入れても何も出ない（順は §6）。
8. 起動直後・スリープ明けの同期の遅れは測っていない（設計書 §13.3）。遅れが 3 分を超えると「止まっています」と出て、依頼が出せない（止まる側）。
9. （監査 L4）掃除（`opsFreeeBankSweep`）は依頼 1 つにつき Drive を数回呼ぶ。依頼が数百たまると、見るだけでも 6 分の上限に届くかもしれない。届いたら、状態のフォルダを 1 回で読む形・1 回の件数の上限を足す。
10. （監査 L6）画面の側で閉じた依頼（G11・運用）を、見張り役が後から終わらせる（同期が大きく遅れて `EXPIRED` など）と、まとめの `basedOnRequestId` が画面の知らない終わりになり、［登録］が押せないままになる。2 と同じく、**画面から下見を 1 回やり直すと戻る。**
11. （監査 L7）本物の GAS でしか分からない点。どれも止まる側で、準備の見るだけ（§6 の 2.1）と第 2 歩の試しで分かる: `Folder.getSharingPermission()` が、共有していないマイドライブのフォルダで `NONE` を返すか／`Folder.getEditors()` に持ち主が入らないか（どちらかが違えば、準備がいつも `QUEUE_NOT_PRIVATE`）／`google.script.run` が値 null の鍵（全顧客の下見の `managementId:null`）を落とさないか（落とすなら全顧客の下見がいつも `BAD_REQUEST`）／作った直後の `getFilesByName` に、作ったファイルが出るか（出なければ依頼のたびに `FREEE_BANK_START_UNCONFIRMED`。依頼は届いていて、状態のファイルが出れば普通に進む）。
12. 作る呼び出しが本当に失敗したとき（ファイルが無い）も、控えは残る。G11 が閉じるまで 12 分ほど、次の依頼が出せない（4 と同じ待ち。§4.8 の 13）。

## 10. 変えてよいファイル（まとめ）

- 第 1 歩: 新しい `src/68_FreeeBank.gs`・`src/80_WebApp.gs`（§4.11 だけ）・`test/freee-bank.test.js`・`test/gas-stubs.js`・`test/gas-harness.js`（足すだけ）・`test/webapp-settings-load.test.js`（`wsl 5` の数字だけ）
- 第 2 歩: `src/81_WebAppUi.html`・`test/freee-bank-ui.test.js`・`test/kw26-ui-helpers.js`（足すだけ。§5.1 の 3 つ）
- 触らない: `02`・`03`・`06`・`59`・`62`・`65`〜`67`・`10`〜`58`・`70`・`71`・`appsscript.json`・直下の `src/`（ジョブ）・別プロジェクト `freee自動登録`

## 11. 利用者に確かめること

1. **入口と見せ方**: 設計書 §8.1 は「顧客を選んだ後の切り替え（クレカ明細｜現金レシート）に［口座明細(freee)］を足し、顧客ごとの欄を出す」案だった。この仕様は、**上の並び（取込・記帳の隣）にボタンを置き、全顧問先を 1 つの表で出す**形にした。理由: 月次は「全顧客を下見 → 顧問先ごとに件数を見て登録」の順で、全体の表が作業の場になる／クレカに登録していない顧問先（今は大半）は左の顧客一覧に無いので、顧客を選んでからの形では出せない。どちらにするか。→ **2026-12-11 利用者「了解」＝上の並びのボタン＋全顧問先の表。あわせて仕様の全体（§8 の Claude の判断を含む）も了解。**

## 12. 記録

### 12.1 第 1 歩（サーバー）の実装と監査（2026-12-11）

- worktree `receipt-20261211-freee-bank`・ブランチ `go/freee-bank`（main `d9f1a2c` から）。始める前の全テスト 2574/2671（97 は `test/fixtures/` が無い ENOENT）。
- go-job 5 回（OpenCode・`opencode-go/deepseek-v4.1-flash`）: 1 回目＝実装とテスト（34 分で報告なしに終わった。変異は未着手）／2 回目＝今あるテスト 2 本の直し（`diag 8`＝偽のファイルに足した欄が見えていた・`pace 3`＝`fb` のテストが時計を戻していなかった。どちらも今あるテストは変えずに直した）とテストの追加・変異 M1〜M13／3 回目＝変異 M14〜M24／4 回目＝監査の直し／5 回目＝再監査の Low の直し。**変異 M1〜M24 は全部、`fb` のテストが赤になった**（M23 は今ある `cashrun 11` も赤＝G9 のとおり）。
- ブランチのコミット `ebf0a3d`（6 ファイル。新しい `68_FreeeBank.gs` 1,522 行・`freee-bank.test.js` 59 本）。Claude が各回の差分を全部読み、worktree で全テスト **2633/2730**（落ちたのは始める前と同じ 97 件だけ）。`68` に `UrlFetchApp`・`freee.co.jp`・`getLastUpdated` は無い。
- **Opus 5.5 xhigh 監査**: Critical 0・High 0・Medium 3・Low 7。直しの差分の再監査: Critical・High・Medium 0（前の指摘は全部「直った」）・新しい Low 4。Medium と Low は、次の 3 つを除いて全部直した。直さず記録＝§9 の 9（掃除の時間）・10（閉じた依頼を見張り役が後で終わらせたとき）・11（本物の GAS で確かめる 4 点）。
- **仕様から変えた所（止まる側へ。版 1.1 の本文に写した）**:
  1. §4.8 の 13: 依頼ファイルを作る呼び出しの後は、確かめが「1 個・同じ中身」でなければ、**控えを戻さず** `FREEE_BANK_START_UNCONFIRMED`（Claude の判断と監査の Medium。版 1.0 は「0 個なら控えを戻す」）。
  2. §4.12: `opsFreeeBankCloseActive` に閉じる依頼の ID の引数（見せた依頼だけを閉じる・先に普通の閉じ方・12 分より若い依頼は閉じない・読めて動いている依頼は閉じない）／`opsFreeeBankCheck` は読むだけ／準備と掃除の書き込みはロックの中（掃除のごみ箱入れはロックの外）／準備は見せた動作と違えば書かない。
  3. 見張り役の ID は 1 つの依頼の中で 1 回だけ読む（§4.8 の 14）。`isTrashed()` が投げたら「読めない」。終わりの監査は依頼と理由ごとに 1 回。
- 再監査の後に入れた Low 4 つ（5 回目）は、変えた行と関係するテストの確かめだけ（共通の決まりどおり、再々監査はしていない）。
- 残っている小さいもの（記録だけ）: `fb 9d` の前半（キャッシュの読みが投げる）は、覚えを空にする行が無くても緑（後半の書きが投げる方で守っている）。
- **main への取り込み（2026-12-11 夜）**: 利用者の了解でブランチへ main を merge（`aeaf7c0`）→ main を ff。main で全テスト 2730/2730（`fb` 59 本緑）。
- **本番（2026-12-11 20:23）**: 利用者の指示で `clasp push`＝**gas-push-171**（反映の前の本番＝gas-push-170 で 67/67 一致、後の本番＝HEAD で 68/68 一致。`appsscript.json` は変わらず＝再認可なし）。1 回目の push は通信の失敗（`request to https://script.googleapis.com/... failed, reason:`。理由の表示なし）で終わったが、直後の pull で本番が gas-push-170 のままと確かめてから、やり直して通った。タグは手元だけ。
- **準備の見るだけ（2026-12-11 夜）**: 利用者の了解で `opsFreeeBankPrepare('<フォルダの名前>', '<見張り役の ID>')`（値は手元の設定からその場で渡した）→ `{ok:true, missing:[], action:'SET'}`。これで §9 の 11 の 4 点のうち 2 点が本物の GAS で分かった: 共有していないマイドライブのフォルダで `getSharingPermission()` は `NONE`・`getEditors()` に持ち主は入らない（どちらかが違えば `QUEUE_NOT_PRIVATE` だった）。残りの 2 点（`google.script.run` の null・作った直後の `getFilesByName`）は第 2 歩の試しで分かる。
- **準備の書き込み（2026-12-11 20:44 ごろ）**: 利用者の「書いてよい」で `opsFreeeBankPrepare(..., true)` → `{ok:true, missing:[], action:'SET'}`（監査 `FREEE_BANK_PREPARE` の後に 2 つのプロパティ・読み返し一致）。後の見るだけ → `action:'ALREADY_SET'`。
- **確かめ**: `opsFreeeBankCheck()` 1 回目（20:45）→ `{ok:true, ready:true, worker:'CHECKING', customers:{state:'OK', current:true, count:1}, active:null, missing:[]}`（心拍をまだ 1 回しか見ていないので `CHECKING`）。2 回目（20:46、約 50 秒後）→ `worker:'ALIVE'`・ほかは同じ。
- **まだしていないこと**: GitHub への push（main とタグ gas-push-171）・第 2 歩（画面。§5）。

### 12.2 第 2 歩（画面）の実装と監査（2026-12-11）

- worktree `receipt-20261211-freee-bank-ui`・ブランチ `go/freee-bank-ui`（main `b79ee95` から）。始める前の全テスト 2633/2730（97 は `test/fixtures/` が無い ENOENT）。
- go-job 1 回目（OpenCode・`opencode-go/deepseek-v4.1-flash`、約 65 分）: `81_WebAppUi.html` +約 1,170 行・新しい `test/freee-bank-ui.test.js`（`fbui 1〜23`）・`kw26-ui-helpers.js` は足すだけ（3 か所）。変異 U1〜U15 は全部 `fbui` が赤（U10 は今ある走査のテストも赤の見込み）。仕様からの小さな選び 9 つ（起動のときの `renderFreeeBanner()`・文の入れ物の分け方・理由の文を関数に・知らない見張り役の状態は STOPPED の文・`planId` などが `undefined` も「下見が済んでいない」ほか）は、監査で全部「安全」。
- Claude が UI の差分を全部・テストの要所を読み、worktree で全テスト **2656/2753**（落ちたのは始める前と同じ 97 本＝名前で一致）。消し忘れ・`innerHTML` の語なし。
- **Opus 5.5 xhigh 監査**: Critical 0・High 0・Medium 2・Low 6。送る道（確かめの窓で押したときだけ・1 回の了解で 1 回・押し直しは同じ依頼）・設定が無いときに今と同じ・文字はすべて `textContent`・タイマーは、どれも問題なし。M1（`recent` の道の返事で帯が「全顧客」になる）・M2（ブラウザが送信中に窓を閉じると窓の状態が残り、［下見］［登録］が効かず、届いたかもしれない依頼の帯が出ない）と Low 1〜5・Claude の 1 点（下見を止めたときも「登録を止めました」）を §5.11 の形で直す。L6 は記録だけ（§5.11 の 9）。
- go-job 2 回目（fix1、約 35 分）: §5.11 の 1〜8 を入れ、`fbui 24〜34` を足した（`kw26-ui-helpers.js` は変わらず）。変異 V1〜V6 は全部 `fbui` が赤。U1〜U15 は、直しで触った道の 7 つを回し直して赤、残り 8 つは関数もテストも変えていないので前の結果のまま（U10 は `innerHTML` の語を書く変異なので、この回は回していない）。sbx の中の出力の書き出しと一時ファイルの削除は go-job の許可で拒まれた（一時ファイルは Claude が消した）。
- Claude が直しの差分を全部読み、worktree で全テスト 1 回目 2666/2764（`gt 8`「3000 must not appear in audits」＝前からある不安定な税区分のテスト。画面と無関係）・2 回目 **2667/2764**（落ちたのは始める前と同じ 97 本＝名前で一致・`fbui` 34 本緑）。
- **同じ監査役の再監査（直しの差分だけ）: Critical・High・Medium 0＝監査の出口は満たした**。M1・M2・L1〜L3・L5・下見を止めたときの文は「直った」、L4 は「送信中でないときは直った」。
- **直さず記録（Low。再監査で出たもの）**:
  1. N1: 依頼を送っている最中に設定が無くなる（bootstrap の `configured` が false になる）と、欄は開いたまま・返事が来ると帯の見えない見張りが動く／窓が開き直す。押し直しは同じ印でサーバーが重ねて作らず、準備が無ければ `FREEE_BANK_NOT_READY` で断る（止まる側）。［取込・記帳］で戻れる。
  2. N2: 設定が false → true と戻る間に依頼が終わると、帯が「動いている」のまま止まり、ボタンも押せない（F5 で戻る）。設定が false になるのは、bootstrap でプロパティの読みが一時的に失敗したときだけ。
  3. N3: 止まった帯の［読み直す］の直前に状態の問い合わせが残っていると、同じ依頼の問い合わせが 2 つ重なることがある（読むだけ・同じ依頼なので害なし）。
  4. テストの穴: `fbui 26` は、古い一覧の返事の `active` に依頼 ID が無い形だけを試している（別の依頼 ID・終わりの状態を持つ古い返事が新しい見張りを消さないことは、実装を読んで確かめたがテストは無い）。`fbui 29` は送信中の場合（N1）と N2 を試していない。
- ブランチ `go/freee-bank-ui` に **`92b7d54`**（3 ファイル。push していない）。**main へは未取り込み＝利用者の了解待ち**（main はブランチを切った後に仕様のコミットが進んだので、ff の前にブランチへ main を merge する）。
- **main への取り込み（2026-12-12）**: 利用者の了解（「よい」）でブランチへ main を merge（`6d2295e`）→ main を ff（作業ツリーの 2 本を CRLF に戻して `git update-index --refresh` → ff → 変わった 3 本を LF に直し `git show HEAD:` と cmp 一致）→ **main で全テスト 2764/2764**（`fbui` 34 本緑）。GitHub へは未 push・`clasp push` はまだ（gas-push-172 の見込み・利用者の了解待ち）。worktree とブランチは残している。
- **本番（2026-12-12 17:00）**: 利用者の了解（「よい」）で `clasp push`＝**gas-push-172**（反映の前の本番＝gas-push-171 で 68/68 一致・今の版との違いは `81_WebAppUi.html` だけ、後の本番＝HEAD で 68/68 一致。`appsscript.json` は変わらず＝再認可なし。タグは手元だけ）。後の見るだけ: `opsFreeeBankCheck()` 1 回目＝`{ok:true, ready:true, worker:'CHECKING', customers:{state:'OK', count:1, current:true}, active:null}`・約 50 秒後の 2 回目＝`worker:'ALIVE'`（ほかは同じ）。
- **受入（2026-12-12）: §7 の 1〜3 は利用者が合格とした**（入口と見張り役の印・クレカと現金の画面は今までどおり・1 顧客の下見が帯の文どおりに進んで終わり、F5 でも帯が戻る）。帯が「依頼を送りました」で進んだので、§9 の 11 の 4 点目（作った直後の `getFilesByName` に作ったファイルが出るか）は本物の GAS で通った（`FREEE_BANK_START_UNCONFIRMED` にならなかった）。残りの 1 点（`google.script.run` が全顧客の下見の `managementId:null` を落とさないか）は §7 の 4 で分かる。**残り**: §7 の 4〜7（利用者の都合のよいとき。5 の登録は顧問先と件数を利用者が決めたとき）。
