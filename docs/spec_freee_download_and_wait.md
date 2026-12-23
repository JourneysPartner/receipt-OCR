# クレカ明細: freee 取込用の自動ダウンロード・一時的な失敗のやり直し・取り込み直しの待ちの表示 仕様 1.1

- 2026-12-23 起こした。取り込み直しの受入（12-23）で出た利用者の依頼 3 つ:
  - **(a)** freee 取込用 Excel を作ったら、そのままダウンロードされる（今は［freee 取込用 Excel を作る］→［ダウンロード］の 2 段）。新しいタブは開かない。
  - **(b)** freee 取込用を作るときに Google 側の一時的な失敗（`drive.files.create` の `Transient failure`）で止まり、英語のまま「管理者へ連絡してください」と出た。自動でやり直し、だめなら日本語で知らせる。
  - **(c)** 取り込み直しの実行中（20〜30 秒）に、待っていることがわかる表示を出す。
- 2026-12-23 1.1: 監査（Opus 5.5 xhigh の役。C0・H0・M4・L7）を受けて直した（§11）。利用者に見える違いは 2 つ: 行数が合わないときの注意の文（§6.1 `rowCount`）と、取り込み直しを実行すると最終確認が「古い」になること（§7.4）。
- 本番への反映は 1 回にまとめる（利用者）。
- リスク: 高として扱う（freee に入れるファイルの中身・一時ファイルの作成と削除）。監査は Opus 5.5 xhigh。
- 実装は worktree の go-job（OpenCode + Go）。Claude はコード・テストを書かない。
- パスは以下すべて `クレカ明細自動仕訳/` から。もとの仕様は `work/spec_freee_export.md`（以下「もとの仕様」）と `docs/spec_card_reimport.md`。
- **この仕様書・実装・テストに、実在の顧客名・顧客 ID・Drive の ID・明細の中身を書かない**（リポジトリは公開）。

## 1. 確かめた事実

1. 2 段なのは、サーバーの返事を待った後の `window.open` がポップアップとして止められるため（`src/81_WebAppUi.html` の `createFreeeExport` の説明）。
2. GAS の画面は iframe の中で動く。Google の公式の表では、その iframe に `allow-downloads` が付いている（`developers.google.com/apps-script/guides/html/restrictions`、12-23 確認）。画面のスクリプトがファイルを保存することは禁じられていない。**ただし「返事の後に自動で保存が始まる」ことは本番の画面で未確認**（§9 の受入 1）。始まらなくても、今と同じボタンで取れる形にする。
3. Drive API の `files.export`（`GET https://www.googleapis.com/drive/v3/files/{fileId}/export?mimeType=…`）は、Google スプレッドシートを xlsx のバイト列で返す。上限 10 MB。必要な権限は `drive`。`drive` と `script.external_request` は `src/appsscript.json` に**もうある**＝権限の足しも承認のやり直しも要らない。
4. Google の公式は、500・502・503・504・429 と、403 のうち回数の制限（rate limit）を「間を空けてやり直す」としている。
5. `freeeExportCreate_`（`src/46_FreeeExport.gs`）で一時的な失敗をやり直すのは、転記シートの読取（`freeeReadDestination_`）だけ。`Drive.Files.create`・`Sheets.Spreadsheets.get`・`batchUpdate`・読み返しは 1 回で諦める。今あるやり直しは番号（429・500・503）だけを見る所が多く、文だけの `Transient failure` は当たらないことがある。
6. 英語の文は `classifyMenuError_`（`src/96_Menu.gs`）の最後の枝（どれにも当たらない誤り）が作る。
7. 作る処理は転記シートに 1 セルも書かない。失敗したら一時ファイルを消す。消せなかったもの・応答だけが失われたものは、`appProperties` の印を頼りに `freeeCleanupOldExports_` が 60 分後に消す。**だから `create` をやり直しても、余った空の一時ファイルが、60 分たった後の次の作成のときまで作業用フォルダに残るだけで、freee や転記シートには影響しない。**
8. 取り込み直しは「押す → 下見（`webAppPreviewReimport`）→ 確認の窓 → 実行（`webAppReimportFile`）→ 一覧の読み直し」。待ちは下見と実行の 2 か所。今は `formatSetBusy(true)` でボタンが灰色になるだけ。
9. 記帳の待ち（`wait-dialog`）に、大きな字が点滅する見た目（`.wait-big`）がもうある。

## 2. 決めたこと（Claude の判断。2026-12-23 利用者が了解）

1. **(a) は、作る返事に Excel の中身も一緒に入れて返し、画面が保存する**。新しいタブは開かない。サーバーの入口は増やさない（ファイルの ID を画面から受け取る入口を作らずに済む）。
2. 自動の保存が始まらないときのために、ボタンは残す。名前は［もう一度ダウンロード］に変わる。押すと手元の中身からもう一度保存する（これも新しいタブなし）。
3. Excel の中身を取り出せなかったときは、作った一時ファイルは残し、**今までどおりの［ダウンロード］ボタン**（新しいタブ）に戻る。作ること自体は失敗にしない。
4. **(b) は freee 取込用だけに入れる**。ほかの操作（記帳・確定など）には書き込みの途中で止まるものがあり、「待ってもう一度」が正しいとは限らないので、`classifyMenuError_` は変えない。
5. **(c) は画面の真ん中に窓を出す**。大きな字「取り込み直しています」が点滅し、経過の時間が動く。終わると自動で閉じる。押す前の下見（数秒）にも「確かめています」を出す。
6. 隣の［Excel ダウンロード］は変えない（押した時にすぐ開くので 1 段）。

## 3. 作業範囲

- 変える: `src/46_FreeeExport.gs`・`src/80_WebApp.gs`（`webAppCreateFreeeExport` だけ）・`src/81_WebAppUi.html`。
- テスト: `test/freee-export.test.js`・`test/freee-export-ui.test.js`・`test/phase8-webapp.test.js` に足す。`test/gas-stubs.js`・`test/kw26-ui-helpers.js` は足りないものを**足すだけ**。
- 変えない: 上に無いファイル全部。特に `96_Menu.gs`（`classifyMenuError_`）・`01_DataAccessCore.gs`・`69_FileReimport.gs`・`90_Utils.gs`・`appsscript.json`。`97_Ops.gs` は開かない。
- 既存のテストの期待値を変えない・消さない・弱めない（fx 1〜27・fxu 1〜10・reimport の全部）。

## 4. 安全の条件（すべてテストで確かめる）

- S1 転記シートへの書込は 0、転記シートの読取は今と同じ回数（fx 25）。
- S2 監査（`FREEE_EXPORT`）は、作れたとき**ちょうど 1 件**。やり直しで増えない。`appendAudit` はやり直さない。
- S3 一時ファイルの読み返し（`freeeVerifyWritten_`）が通ったものだけを Excel にする。読み返しと監査より前に取り出さない。
- S4 取り出しの失敗で、一時ファイルを消さない・例外を投げない・`ok: true` を変えない。
- S5 取り出した Excel の行の数が、作った行の数と違うとわかったときは、自動で渡さない（§5.4 の 5）。
- S6 作る途中（取り出しより前）の失敗では、今までどおり一時ファイルを消す。
- S7 返事を待つ間に顧客・転記先・最終確認が変わったら、または取り込み直しを実行したら、**保存しない**（遅れた返事は捨てる）。取り込み直しより前に作ったものは、［もう一度ダウンロード］でも出さない（§7.4）。別の顧客のファイルが落ちてこない。
- S8 認可の誤り（`AuthorizationError`）・中身の誤り・監査の失敗は「一時的な失敗」にしない。今と同じ止まり方をする。
- S9 アクセストークン・ファイルの ID・店名・摘要を、新しく足す記録（`Logger.log`）・返事のキー・お知らせに出さない（今ある `exportSpreadsheetId` は除く）。
- S10 やり直しの待ちは 1 回の実行で合計 30 秒まで（転記シートの読取の待ちも数える。読取は今の 3 回を減らさない）。作り始めから 4 分たったら、もうやり直さず、取り出しも始めない。
- S11 取り込み直しの窓は表示だけ。サーバーへ送る引数・呼ぶ回数・確認の窓・お知らせの文は 1 文字も変わらない。例外のときも必ず閉じる。

## 5. サーバー

### 5.1 `freeeTransientError_(error)` → 真偽（`46`・新規）

上から順に:

1. `error` が無い、または `error instanceof AuthorizationError` → `false`。
2. `error.code` が `'TRANSIENT_SHEETS_ERROR'`・`'TRANSIENT_DRIVE_ERROR'` → `true`。
3. `Number(error.code || error.status || (error.details && error.details.code))` が 429・500・502・503・504 → `true`。
4. `String(error.message)` が次のどれかを含む（大文字小文字を問わない）→ `true`:
   `Transient failure`／`Internal error`／`Internal Server Error`／`Backend Error`／`Service unavailable`・`Service is unavailable`・`Service temporarily unavailable`／`Empty response`／`server error occurred`／`rate limit exceeded`／`Service <名前> failed while accessing`／`timed out while accessing`／`currently unavailable`／`Service error`／`サービスエラー`／`サーバー エラーが発生`（空白なしも）／`接続できなくなりました`。
5. それ以外 → `false`。**文の中の数字（`500` など）だけでは真にしない**（「500 行目」などを取り違えないため）。

### 5.2 `freeeWithRetry_(retry, label, fn)`（`46`・新規）

- `retry` は `{sleptMs: 0, count: 0, startedAt: Date.now()}`。始めから 4 分（`FREEE_EXPORT_RETRY_DEADLINE_MS_`）を過ぎていたら、やり直さずに投げる。`freeeExportCreate_` の始めに 1 つ作り、全部の呼出しで使い回す。
- `fn()` を最大 4 回（最初の 1 回＋やり直し 3 回）。
- 例外が `freeeTransientError_` で `false`、または 4 回目なら、そのまま投げる。
- 待ちは `computeBackoffMs(attempt)`（`attempt` は 1・2・3）。`retry.sleptMs + 待ち > 30000`（定数 `FREEE_EXPORT_RETRY_BUDGET_MS_`）なら待たずに投げる。
- 待つ前に `Logger.log('FREEE_EXPORT retry ' + label + ' ' + attempt)`。誤りの文は出さない（ID が入りうる）。

### 5.3 `freeeExportCreate_` に入れる所

| label | 包む呼出し | やり直してよい理由 |
|---|---|---|
| `open` | `SpreadsheetApp.openById(destinationId)` と `getSheetByName` | 読むだけ |
| `name` | `DriveApp.getFileById(destinationId).getName()` | 読むだけ |
| `create` | `Drive.Files.create(...)` | §1 の 7 |
| `meta` | `Sheets.Spreadsheets.get(exportFileId, ...)` | 読むだけ |
| `write` | `Sheets.Spreadsheets.batchUpdate(...)` | 自分の一時ファイルへ、同じ所に同じ値を書くだけ |
| `verify` | `freeeVerifyWritten_(...)` | 読むだけ |

- 包まない: `appendAudit`（S2）・`freeeCleanupOldExports_`（今も失敗を飲み込む）・`finalReviewReconcile_`・`freeeCardNamesRowFor_`（自分のやり直しがある）。
- `freeeReadDestination_` は、`transientFailure` の式に `|| freeeTransientError_(error)` を足し、文の中の番号は前後が数字でないときだけ当てる（`/(?:^|\D)(?:429|500|503)(?:\D|$)/`。「1500」を 500 と取り違えない）。`retry` を受け取り、待った時間を `sleptMs` に足す（回数は変えない）。
- `create` より後の失敗で一時ファイルを消す `catch` はそのまま（S6）。

### 5.4 `freeeExportDownload_(exportFileId, expectedRowCount, retry)`（`46`・新規。例外を投げない）

返す値は `{download: {base64, mimeType, bytes} | null, problem: null | コード}`。

0. 始めから 4 分を過ぎていたら、呼ばずに `problem: 'TIME_BUDGET'`。
1. `freeeWithRetry_(retry, 'export', ...)` の中で `UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(exportFileId) + '/export?mimeType=' + encodeURIComponent(<xlsx の MIME>), {method: 'get', headers: {Authorization: 'Bearer ' + ScriptApp.getOAuthToken()}, muteHttpExceptions: true})`。
   - xlsx の MIME は `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`。
   - `fetch` 自体が投げたとき、状態が 429・500・502・503・504 のとき、403 で本文に `rateLimitExceeded`（大文字小文字を問わない）があるときは、`code` にその番号（投げたときは 503）を入れた `Error('export failed')` を投げてやり直させる。
   - 最後まで駄目 → `problem: 'TEMPORARY'`。
2. 状態が 200 以外 → `problem: 'HTTP_ERROR'`。
3. `response.getBlob().getBytes()`。空、または先頭 2 バイトが `P`・`K`（80・75）でない → `'NOT_XLSX'`。
4. 8 MB（`8 * 1024 * 1024`）を超える → `'TOO_LARGE'`。
5. 行の数の確かめ: `Utilities.unzip(Utilities.newBlob(bytes, 'application/zip'))` から `xl/worksheets/` で始まり `.xml` で終わる最初の 1 つを読み、`<c r="列行" …>…<v>` の形のセル（値のあるセル）の行番号の最大を取る。
   - 取れて、`expectedRowCount`（データ行＋見出しの 1）と**違う** → `'ROW_COUNT'`。
   - シートの XML に `<sheetData` があるのに、セル（`<c` のタグ）が 1 つも無い（空のシート）→ `'ROW_COUNT'`（`rowCheck=MISMATCH`）。
   - 形が思ったものと違って**取れない**（`unzip` が投げた・セルはあるが行番号や値が読めない）→ 止めない。記録に `rowCheck=UNREADABLE` を残して進む。中身は読み返し（S3）で確かめ済みで、今のダウンロードにもこの確かめは無い。Google の xlsx の中の形は手元に見本が無く未確認なので、受入で記録を見る（§9 の 3）。
6. `Utilities.base64Encode(bytes)` で返す。`problem: null`。
7. どこで投げても `catch` で `{download: null, problem: 'UNEXPECTED'}`。
8. 終わりに 1 行: `Logger.log('FREEE_EXPORT_DOWNLOAD ' + JSON.stringify({problem, bytes, rowCheck, retries: retry.count, ms}))`（`rowCheck` は `OK`・`MISMATCH`・`UNREADABLE`・`NONE`。S9）。

呼ぶ所: `freeeExportCreate_` の **`appendAudit` の後**、成功の返事を作る直前。成功の返事（もとの仕様 §3.13）に `download` と `downloadProblem` の 2 つを足す。ほかのキーは変えない。

### 5.5 `freeeTemporaryStop_(error, destinationId)`（`46`・新規）と `80` の入口

- `error.freeeAuditFailure === true` → `null`（S8。`appendAudit` が投げたとき、`freeeExportCreate_` が**同じ誤り**にこの印を付けて投げ直す。文がどうであれ、監査の失敗は今と同じ止まり方）。
- `freeeTransientError_(error)` が偽 → `null`。
- `isSheetsQuotaError_(error)` が真（429・`Quota exceeded`）→ `null`。今ある日本語（「読取の割当（1分あたりの上限）を超えました。1分ほど待って…」）に任せる。
- それ以外 → `freeeExportStop_('TEMPORARY', 'GOOGLE_TEMPORARY', [freeeStopEntry_('GOOGLE_TEMPORARY')], destinationId)`。`Logger.log('FREEE_EXPORT temporary failure')` を 1 行。
- `webAppCreateFreeeExport` は、`webAppInvoke_` に渡す関数の中身全体（認可・顧客・転記先の確かめを含む）を `try` で包み、`catch` で `freeeTemporaryStop_` が `null` でなければそれを返し、`null` なら**同じ誤りをそのまま投げる**（S8）。

## 6. 画面: freee 取込用（`81`）

### 6.1 文（`TEXT.freee` に足す。今ある文は変えない）

| キー | 文 |
|---|---|
| `autoDownloaded(rows)` | freee 取込用 Excel をダウンロードしました（N 行）。始まらないときは［もう一度ダウンロード］を押してください。 |
| `downloadAgain` | もう一度ダウンロード |
| `download` | ダウンロード |
| `rowCount(rows)` | freee 取込用を作りましたが、取り出した Excel の行数が合わなかったので、自動では渡しませんでした。［ダウンロード］を押して開き、データが N 行あるか確かめてから freee に取り込んでください。 |
| `connection` | 通信が途切れました。1〜2 分待ってから、もう一度［freee 取込用 Excel を作る］を押してください。 |
| `codes.GOOGLE_TEMPORARY` | Google 側の一時的な不具合です。1〜2 分待ってから、もう一度［freee 取込用 Excel を作る］を押してください。（改行）転記シートの中身は変わっていません。何度か試しても同じときは管理者へ連絡してください。 |

`GOOGLE_TEMPORARY` は今の止めの道（`freeeStopNotice` → 上のお知らせとボタンの横）をそのまま通る。ボタンの横には 1 行目が出る。

### 6.2 `saveBase64File(base64, mimeType, fileName)` → 真偽（新規）

`atob` → `Uint8Array` → `new Blob([bytes], {type: mimeType})` → `URL.createObjectURL` → `<a>`（`href`・`download = fileName`・`style.display = 'none'`）を `document.body` に足して `click()` → 外す → 60 秒後に `URL.revokeObjectURL`。全体を `try` で包み、投げたら `false`。`target` は付けない。

### 6.3 `createFreeeExport` の成功の枝

古い返事を捨てる確かめ（要求の番号・転記先）は今のまま、**保存より前**にある（S7）。

1. `state.freeeExport` を今の 4 つのキーで作る。
2. `result.download` に中身（`base64`）があれば `saveBase64File(...)`（名前は `result.fileName`）。`true` なら `state.freeeExport.file = {base64, mimeType, fileName}`、文は `autoDownloaded(rows)`、ボタンの字は `downloadAgain`。
3. `download` が無い、または `false` なら、`file` を持たず、文は今の `created(rows)`、ボタンの字は `download`＝今と同じ動き。ただし `result.downloadProblem === 'ROW_COUNT'` のときは、文を `rowCount(rows)` にし、同じ文を上のお知らせ（`warning`）にも出す。
4. 税区分の空・不一致の承知の文は、どちらの場合も今と同じく後ろに足す。ボタンを出す。
5. `catch`: `error.name` か `error.message` が `NetworkError`・`Connection failure` を含むなら `TEXT.freee.connection`、ほかは今の `failureMessage(error)`。お知らせとボタンの横の両方。

### 6.4 `downloadFreeeExport`（ボタン）

転記先の確かめと 30 分の期限は今のまま（中身を持っていても 30 分で終わり。転記シートが後から直されていることがあるため）。その後、`info.file` があれば `saveBase64File`。`true` なら文を今の `downloaded(日時)` にして終わる。`file` が無い・`false` なら今の `window.open` の道。

`resetFreeeExport` は `state.freeeExport = null` なので中身も消える。ボタンの字を `download` に戻す行だけ足す。`createFreeeExport` の頭の説明（2 段の理由）は新しい動きに書き直す。

## 7. 画面: 取り込み直しの待ちの窓（`81`）

### 7.1 置くもの

`reimport-dialog` の隣に `<dialog id="busy-dialog" class="wait-dialog" aria-labelledby="busy-title" aria-describedby="busy-desc">`。ボタンは無い。中は:

- `<p id="busy-title" class="wait-big waiting blink">`（今ある見た目。動きを減らす設定では点滅しない）
- `<p>`：今ある `progress-arrows` の矢印＋`<span id="busy-elapsed">`「経過 0:12」（`formatElapsed`）
- `<p id="busy-desc">`・`<p id="busy-late" hidden>`

id は要素を集める一覧に足す。

### 7.2 関数

- `openBusyDialog(title, desc)`: 前の時計を止める → 文を入れ、`busy-late` を隠し、経過 0:00 → 開いていなければ `showModal`（無ければ `open` を付ける）→ 1 秒ごとの時計。
- `closeBusyDialog()`: 時計を止めて閉じる。開いていなくても安全。
- 経過が 90 秒以上で `busy-late` を出す: 「いつもより時間がかかっています。7 分たっても終わらないときは、画面を読み込み直してください。途中で止まっていれば、ファイル一覧に［取り込み直しの続き］が出ます。」
- `cancel`（Esc）は `preventDefault()`。それでもブラウザが閉じたときは開き直さない（処理は続き、終わればお知らせが出る）。

### 7.3 `reimportFileAttempt` に入れる所

| いつ | 大きな字 | 説明 |
|---|---|---|
| `webAppPreviewReimport` を待つ間 | 確かめています | 「A.csv」の取引・要確認・転記先の行を数えています。 |
| `webAppReimportFile` を待つ間 | 取り込み直しています | 「A.csv」を取込待ちに戻しています。20〜30 秒ほどかかります。終わるまでこの画面を閉じないでください。 |
| 同じく、続きのとき（`preview.resume === true`） | 続きを実行しています | 「A.csv」の取り込み直しの続きを実行しています。終わるまでこの画面を閉じないでください。 |

それぞれ `try { … } finally { closeBusyDialog(); }`。**確認の窓とお知らせを出すより前に閉じる**。名前は今の `reimportMessageFileName` で出す。

### 7.4 取り込み直しと freee 取込用（監査 M4）

確認の窓で「実行」を選んだ後、`webAppReimportFile` を**呼ぶ直前**に `staleFinalReviewForReimport()`（新規）を呼ぶ。転記先の行が消えるので、最終確認も、作ってある・作っている途中の freee 取込用も古くなるため。返事の成否によらず戻さない。

- `state.finalRequest += 1`（読んでいる途中の最終確認の返事も捨てる）・`state.finalLoading = false`・`state.finalReviewedFor = null`・`resetFreeeExport()`。
- 呼ぶ前に最終確認が開かれていた、または読んでいる途中だったときだけ、`final-verdict`（`stale`）と `showFinalSummary('stale', …)` に「ファイルを取り込み直したため、最終確認の結果は古くなりました。「最終確認を表示」を押し直してください。」。どちらでもなければ何も出さない。
- 下見・確認の窓でやめたときは呼ばない。お知らせの文・サーバーへの引数は変えない（S11）。

## 8. テストと変異

### 8.1 足すテスト（値は全部架空）

サーバー（`test/freee-export.test.js`）:

- fx 28: `create` が `Transient failure`（`code` 無し）で 1・2・3 回失敗して次に成功 → `ok: true`、監査 1 件、待ちが 1・2・3 回。
- fx 29: `create` が 4 回とも失敗 → `stage: 'TEMPORARY'`・`code: 'GOOGLE_TEMPORARY'`、呼出しはちょうど 4 回、監査 0、例外なし。
- fx 30: `create` がファイルを作った後に `Transient failure` を投げ、次に成功 → 返る ID は 2 つ目、監査 1 件、残った 1 つ目は 61 分後の実行で消える。
- fx 31: `meta`・`write`・`verify`・`open`・`name` がそれぞれ 1 回だけ一時的に失敗 → 成功。それぞれずっと失敗 → `GOOGLE_TEMPORARY`、作った一時ファイルは残らない。
- fx 32: 一時的でない誤り（`write failed`・`audit failed`・「500 行目が不正」・認可の誤り）は、やり直さず今と同じ例外。
- fx 33: 429・`Quota exceeded` は最後に今ある日本語の文（`1分ほど待って`）で投げる。
- fx 34: 待ちの合計が 30 秒を超えない（`RETRY_BASE_BACKOFF_MS` を大きくして確かめる）。
- fx 35: 取り出しの正常 → `download.base64` を戻すと仕込んだバイト列、URL・MIME・`Authorization` が正しい、取り出しは監査の後。
- fx 36: 403・404・`PK` でない・空・8 MB 超・行数の違い・500 が続く・`fetch` が投げる → `ok: true`・`download: null`・それぞれの `downloadProblem`、一時ファイルは残る、監査 1 件。
- fx 37: `unzip` が投げる・セルの形が違う → `download` は渡る、記録は `rowCheck` が `UNREADABLE`。
- fx 38: 記録・返事に、トークン・ファイルの ID（返事の `exportSpreadsheetId` を除く）・摘要が出ない。

画面（`test/freee-export-ui.test.js`）:

- fxu 11: `download` つきの返事 → 保存が 1 回・名前と中身が正しい・`window.open` 0 回・文とボタンの字。
- fxu 12: ［もう一度ダウンロード］→ もう 1 回保存・`window.open` 0 回。31 分後は保存せず、作り直しを促す。
- fxu 13: `download: null`、または保存が投げる → 今の文・［ダウンロード］・押すと `window.open`。
- fxu 14: 待つ間に転記先を変える／最終確認が古くなる／顧客を変える → 保存 0 回。
- fxu 15: 不一致を承知して作り直した返事でも、保存は 1 回だけ。
- fxu 16: `GOOGLE_TEMPORARY` の文（お知らせとボタンの横）。英語が無い。もう一度押せる。
- fxu 17: `NetworkError` の失敗 → `connection` の文。ほかの失敗は今の文。

取り込み直し（`test/phase8-webapp.test.js`）:

- reimport U8: 下見の間「確かめています」→ 確認の窓が開く時には閉じている → 実行の間「取り込み直しています」→ 返事で閉じ、お知らせが出る。
- reimport U9: 続きのときの文。やめたら実行の窓は出ない。
- reimport U10: 下見・実行が失敗の返事／例外でも窓が閉じ、時計が止まる。
- reimport U11: 経過が進む・90 秒で `busy-late`・Esc で `preventDefault`。

監査の後に足すもの（1.1）:

- fx 36 に: 空のシート（`<sheetData/>`、セルの無い行だけ）→ `ROW_COUNT`。403 で `rateLimitExceeded` → やり直す。
- fx 39: `appendAudit` が一時的に見える文で投げても、**画面の入口**（`webAppCreateFreeeExport`）から `GOOGLE_TEMPORARY` にならず、今と同じ例外。
- fx 40: 2 か所以上が失敗しても待ちの合計は 30 秒以内。4 分を過ぎたらやり直さない・取り出しを始めない（`TIME_BUDGET`、`ok: true`）。
- fx 41: 転記シートの読取で「Max rows: 1500」のような文はやり直さず、一時的な失敗にもしない。§5.1 に足した文は当たる。
- fxu 18: `ROW_COUNT` → `rowCount` の文（横とお知らせ）・保存 0 回・［ダウンロード］。
- reimport U12: 作っている途中／作った後／最終確認を読んでいる途中に取り込み直す → 遅れた返事で保存 0 回・［もう一度ダウンロード］は消える・最終確認は「古い」。失敗の返事・例外でも同じ。やめたときは何も変わらない。

試験の助け: `gas-stubs.js` に `Utilities.base64Encode`・`unzip`、`fetch` の返事に `getBlob`、`Drive.Files.create` の失敗の仕込み。`kw26-ui-helpers.js` に `document.body`・`Node.click`・`atob`・`Blob`・`URL` の偽物。10 秒以上の `setTimeout` は `unref()` する（60 秒の後始末で子プロセスが終わらなくなるのを防ぐ）。

### 8.2 変異（入れて赤を確かめ、戻す）

| # | 変異 | 赤になるはず |
|---|---|---|
| Y1 | 文での判定（§5.1 の 4）を外す | fx 28 |
| Y2 | 何でも一時的とみなす | fx 32 |
| Y3 | `appendAudit` もやり直しで包む・取り出しを監査の前に置く | fx 32・fx 35 |
| Y4 | 待ちの合計の上限を外す | fx 34 |
| Y5 | 取り出しの失敗で一時ファイルを消す、または投げる | fx 36 |
| Y6 | 行数の違いを見ない | fx 36 |
| Y7 | 行数が読めないとき止める | fx 37 |
| Y8 | 画面: 古い返事の確かめより前に保存する | fxu 14 |
| Y9 | 画面: 30 分の期限を、中身があるとき飛ばす | fxu 12 |
| Y10 | 画面: 保存が失敗してもボタンの道に戻らない | fxu 13 |
| Y11 | 画面: `finally` をやめて成功のときだけ閉じる | reimport U10 |
| Y12 | 画面: 確認の窓を出した後に閉じる | reimport U8 |
| Y13 | 空のシートを `UNREADABLE` で通す | fx 36 |
| Y14 | 監査の失敗の印を付けない | fx 39 |
| Y15 | label ごとに別の `retry` を使う | fx 40 |
| Y16 | 画面: `staleFinalReviewForReimport` を呼ばない／返事が成功のときだけ呼ぶ | reimport U12 |
| Y17 | 画面: `ROW_COUNT` でも今の文を出す | fxu 18 |

## 9. 本番での手順

1. worktree（ブランチ `go/freee-download-wait`、main から）→ go-job 1 回目＝サーバー（§5）→ 2 回目＝画面（§6・§7）→ Claude が差分を全部読む → Opus 5.5 xhigh の監査（Critical・High は 0 に、Medium は直すか記録）。
2. 利用者の了解 → main へ取り込み → main で全テスト → `clasp push`（反映は 1 回、`gas-push-176` の見込み）→ `docs` に記録。GitHub への push は反映の後。
3. 受入（利用者）:
   1. F5 → 最終確認 →［freee 取込用 Excel を作る］→ **新しいタブが開かずに Excel が落ちてくる**。［もう一度ダウンロード］でも落ちてくる。
   2. その Excel を開き、行数が画面の「N 行」と同じ。次に freee へ取り込むとき、今までどおり通る。
   3. Claude が本番の記録（`FREEE_EXPORT_DOWNLOAD`）で `problem` と `rowCheck` を見る。
   4. 次に取り込み直しを使うとき、「確かめています」「取り込み直しています」の窓が出て、終わると消える。**このためだけに本物のファイルを戻さない**。
   5. 一時的な失敗（b）は本番でわざと起こせない。テストで確かめ、次に起きたときに記録（`FREEE_EXPORT retry`）を見る。
4. 自動の保存がブラウザに止められたとき: ［もう一度ダウンロード］で取れる。記録し、直し方を利用者と決める。
5. 戻すとき: `gas-push-175` の状態へ戻す。データの形は変えていないので、戻すだけで済む。

## 10. 今回しないこと

- ［Excel ダウンロード］の動き、ほかの操作の英語の誤りの文（§2 の 4）。
- freee 取込用を作っている間の大きな窓。今の「freee 取込用を作っています…」（ボタンの横）のまま。同じ窓を使えるので、希望があれば足せる。
- 取り込み直しそのものの速さ。

## 11. 実装と監査の記録

1. **サーバー（12-23）**: go-job 1 回（21 分・$0.13）、ブランチ `go/freee-download-wait` の `e61460a`。fx 28〜38、変異 Y1〜Y7 は全部赤。
2. **画面（12-23）**: go-job 1 回（36 分・$0.11）、`912849d`。fxu 11〜17・reimport U8〜U11、変異 Y8〜Y12 は全部赤。
3. **全テスト（12-23・worktree）**: 8 つに分けて同時に流し 2753/2850（168 秒）。落ちた 97 件は全部 `test/fixtures/` が無いため（ENOENT）。
4. **監査（12-23、Opus xhigh）**: Critical 0・High 0・Medium 4・Low 7。
   - M1 空のシートが行数の確かめを通る → §5.4 の 5 を直す。M2 `ROW_COUNT` が利用者に見えない → §6.1・§6.3。M3 監査の記録の失敗が「一時的」になり S8 に反する → §5.5。M4 取り込み直しをしても freee 取込用が古くならない（前からの穴。自動の保存で広がる）→ §7.4。
   - L1（番号の取り違え）・L2（足りない文）・L3（4 分の上限）・L4（待ちの合計）・L5 の 403・L7（この仕様の言い方）も直す。
   - 直さず記録: L5 の後半（`fetch` が投げたら権限の失敗でもやり直す。最後は今のボタンに戻るので害なし）、L6（バイト列の受け渡しが 3 回。ふつうの大きさでは問題なし）。
5. **監査の直し（12-23）**: go-job 1 回、`5180a47`。fx 36 の追加分・39〜41、fxu 18、reimport U12、変異 Y13〜Y17 は全部赤。全テスト（worktree）2758/2855、落ちた 97 件は全部 `test/fixtures/` が無いため（ENOENT。前と同じ数）。
6. **直した部分の再監査（12-23、Opus xhigh、`5180a47` だけ）**: Critical 0・High 0・Medium 0・Low 4。M1〜M4 は全部閉じた＝出口を満たした。Low は直さず記録:
   - D1 書式だけの空のセルがある空シートは `MISMATCH` でなく `UNREADABLE` になり、ファイルが渡る（Google がそう書き出すかは不明）。直すなら `<sheetData` があり `<v`・`<is` が 1 つも無いとき `MISMATCH`。**受入で本番の記録の `rowCheck` が `OK` かを必ず見る。**
   - D2 取り込み直しが何も変えずに止まったときも、最終確認の欄に「ファイルを取り込み直したため…」と出る（安全側。最終確認を開き直せばよい）。直すなら「取り込み直しを実行したため」。
   - D3 取り込み直しの後、上の手順の表示が 5 のまま残ることがある（見た目だけ）。直すなら `staleFinalReviewForReimport` に `setStep()`。
   - D4 前後が数字でない単独の「500」などは一時的な失敗と見なす（読み取り 3 回と待ちの後、日本語の文で止まる）。
7. **本番反映（12-23 19:11、利用者の了解）**: ブランチを main へ取り込み（`bf2ee89`）→ main で全テスト 2855/2855（8 つに分けて同時に、139 秒）→ 反映前の本番は `gas-push-175` と 69/69 一致、main との違いは `46`・`80`・`81` の 3 つだけ → `clasp push`（`gas-push-176`）→ 反映後の本番は main と 69/69 一致。残りは受入（§9 の 3）。
