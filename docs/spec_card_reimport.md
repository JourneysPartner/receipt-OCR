# クレカ明細: 管理者がファイルを「取り込み直す」 仕様 1.3

- 2026-12-17 起こした（1.0 案）。発端: 2 桁年の不具合（gas-push-173 で直した）より前に記帳したイオンカード 4 本が、日付の空いた行を書いたまま【処理中】になった。直したプログラムで読み直したいが、画面から戻す道が無い。
- 2026-12-20 1.1 案: Codex のレビュー（`docs/review_spec_card_reimport_codex_20261217.md`。Critical 4・High 12・Medium 7・Low 1）を受けて書き直した。対応は §11。
- 2026-12-22 1.3: 第 1 歩の実装を読んで見つけた食い違いを 2 つ直した（§5.7 F6 の印の消す行・§5.10 の 4 の索引に無い行・§5.8 C1 の止まり方）。テスト T6・T32 を足した。記録は §10。
- 2026-12-20 1.2 案: Opus 5.5 xhigh のレビュー（`docs/review_spec_card_reimport_opus_20261220.md`。Critical 0・High 1・Medium 3・Low 10）を受けて直した。いちばん大きな変更は**順番**: 取引ログ・要確認を先に無効にし、転記先の行はその後で取引 ID を頼りに消す（§5 の頭）。対応は §13。
- 利用者の決定:
  - （12-17）戻せるのは【処理中】（`REVIEW_WAIT`）と【済】（`COMPLETED`）。
  - （12-17）使えるのはシステム管理者以上（`ROLE.SYSTEM_ADMIN`。止まったファイルを戻すボタンと同じ）。
  - （12-17）ボタンはカードのファイル一覧の各ファイルの横。管理者にだけ出す。
  - （12-17）イオンの 4 本（要確認の日付 19 件）は手で直さず、この機能で戻す。それが受入を兼ねる。
  - **（12-20）freee の守り**: freee に取り込んだかどうかはシステムに記録が無い（§1 の 9）。だから【済】のファイルは、確認の窓で「このファイルの取引は freee にまだ取り込んでいません」にチェックを入れたときだけ実行できる（サーバーも確かめる）。【処理中】は注意の文だけ。取引ログで freee の状態が `IMPORTED`・`NEEDS_FREEE_FIX` の取引が 1 件でもあれば、今までどおり止める。
- リスク: 高（転記先の行を消す・取引ログと取引インデックスを無効にする・ファイルの状態を戻す）。監査は Opus 5.5 xhigh。
- 実装は worktree の go-job（OpenCode + Go）。Claude はコード・テストを書かない。
- 対象のコードは `クレカ明細自動仕訳/`（GAS）。パスは以下すべて `クレカ明細自動仕訳/` から。

## 1. 今の仕組み（コードで確かめた事実。2026-12-20 に main で読んだ）

1. 取り込み直しの中身は、開発者用の `opsReprocessFile(fileId)`（`src/97_Ops.gs`）に既にある。順は: 転記先の決定 → リース（`WRITE_ONLY`）→ `cancelTransactions({choice: 'REPROCESS'})`（`src/53_CancelRestoreManager.gs`。取引 1 件ずつ `CANCELED` → 行を消す → 最後に `supersede` で無効）→ 開いている要確認を `EXCLUDED`（`updateReviewStatus`。列 2・28〜30・32 だけ書き、詳細の列 26 は書かない）→ `clearSubmittedContentHash` → `applyCancelFileState(…, 'REPROCESS')`（`CANCELED` を経て `DISCOVERED`）→ 監査。本番で 2026-09-06・09-29・11-22 に使った。取引 1 件ずつ書くので遅く、11-22 に 52 件で 6 分の上限に当たった。
2. **`withScriptLock_` は入れ子にできない。**中の呼出しが終わるとロックを外し（`lock.releaseLock()`）、外側は持っていないのに続ける（`src/01_DataAccessCore.gs` 108〜131 行）。`clearTransactionRows`・`clearSubmittedContentHash`・`updateTransactionStatus`・`supersede`・`appendAudit`・`acquireLease`・`releaseLeaseById`・`transitionFileState` の中の書込は自分でロックを取るか、ロックの外で呼ぶ前提なので、**ロックの中から呼んではならない**。ロックの中で使ってよいのは `…Unlocked_` の関数と、読むだけの関数（`assertLeaseHeldForWrite` を含む）。ロックの待ちが時間切れになると、`withScriptLock_` は `LEASE_CONFLICT` の例外を投げる（117 行）。
3. `clearTransactionRows` は行番号とリースだけを見て消す（その行に誰の取引 ID があるかは見ない）。`verifyWrittenValues` は B・F・I・K・M（と値を渡した G・C）だけを比べ、取引 ID の列と L 列は見ない。
4. 転記先の行は、ほかのファイルの「対象外」の後の詰め（`58` の `compactDestinationAfterExclusion_`）で上へ動くことがある。詰めは 1 つのロックの中で、動かす前に印（Script Properties `DESTINATION_COMPACTION_PENDING`）を書き、動いた取引の取引ログ AE を直す。**同じ顧客にほかのリースが 1 つでもあれば詰めない**（`OTHER_LEASE`。`58` の 526〜533 行）。
5. ほかのファイルの取込は、空いた行を上から予約する（`reserveDestinationRows` → `findEmptyRows`。ロックの中）。取引 ID が入っている行は空ではないので予約されない。Web アプリの記帳は、リースのあるファイルを飛ばす（`80` の 1281〜1293 行）。
6. リースは「顧客＋ファイル」ごと。`acquireLease` はリース表に 1 行足し、`releaseLeaseById` は監査（`LEASE_RELEASE`）を 1 行足してリースの行を消す。実行が 6 分で強制終了されると `finally` は走らず、リースは残る。心拍は取った時刻のまま（`renewHeartbeat` は誰も呼ばない）。持ち主が止まっていると言える閾値は `leaseForceReleaseMinSeconds_()`（設定 `LEASE_FORCE_RELEASE_MIN_SECONDS`、**既定 600 秒**・下限 420 秒）。
7. **`WRITE_ONLY` のリースは、ファイルの状態に関わらず、心拍から 300 秒（`HEARTBEAT_TIMEOUT_SECONDS`）で「止まったリース」と見なされ**（`leaseStallCheck_`。`11` の 305〜312 行）、開発者用の `opsReleaseStalledLeases`・`opsRecoverStuckFiles`（`97`）が閾値の後に外す。**要確認の確定（例 `51` の取引先の確定。155〜181 行）は、取引ログの行番号（AE）の行に、その行に誰の ID があるかを確かめずに書く。**だから「取引ログは生きているのに、その行はもう空けた（ほかの取引に使われたかもしれない）」という途中の形を、リースだけで守ってはならない（1.1 の穴。§13 の H1）。
8. 取引ログは追記だけで、行は動かない（`src/61_TransactionLog.gs` の先頭の説明）。無効（AP＝`false`）の取引は `getTransactionsForFile_`・`getTransaction` に出ない。`supersede` は取引ログ（AP・AQ・AS）と取引インデックス（9 列目＝有効・11 列目）を書く。取引インデックスは顧客と登録年（`registeredAt` の先頭 4 文字）ごとのシート `getTxIndexSheet(customerId, year, false)` にあり、同じ取引 ID の行が世代ごとに積まれる。一意でなければならないのは**有効な行**だけ（`findTxIndexRecord_`）。
9. 取込の時に前年の利用日として外した取引は、`CANCELED` で登録され、転記先（AC・AD・AE）を持たない（`makeTransactionRow_` の `priorYearExcluded`）。人が対象外にした取引（`51`・`57`）は `CANCELED` で、AC・AD・AE は残る（行は空けてある）。`DELETED_ACCEPTED` は人が行を消したのを認めた取引（`54` の `acceptDeletion`。行の不在は自分では確かめない）。`registerPrepared` は有効な `COMMITTED`・`CANCELED`・`DELETED_ACCEPTED` を終端として飛ばすので、取り込み直すには**有効な取引を全部**無効にする必要がある。
10. 取り込み直すと、人が対象外にした取引も**取込の判定だけで**決まる。日付・取引先が自動で決まれば、聞かれずにそのまま記帳される（要確認は取込が見つけた条件のときだけ立つ。`50` の `registerPendingReviews`・`70` の 236〜249 行）。
11. **freee の状態（取引ログ M 列）が `NOT_IMPORTED` → `IMPORTED` になる経路はコードに無い。**`updateFreeeStatus` を呼ぶのは `54` の `IMPORTED → NEEDS_FREEE_FIX`（元が `IMPORTED` のときだけ）と `NEEDS_FREEE_FIX → IMPORTED` だけ。freee 取込用 Excel（`46`）は転記先の「取込用」タブ全体から作り、取引にもファイルにも印を付けない（監査 `FREEE_EXPORT` は転記先単位）。だから「freee に取り込んだか」はシステムでは分からない（12-20 の決定の理由）。
12. 内容ハッシュ: `clearSubmittedContentHash(fileId)` は処理ログと永久ファイル索引の両方の提出時ハッシュを消す（自分でロックを取る）。消さないと同じファイルの取込が INV-07 で止まる。同じ顧客の**別のファイル**に同じ内容があれば、重複の判定（`41`）は今までどおり働く。取込は始めに処理ログの 1 列目（`runId`）を書く（`createOrUpdateProcessLog`）。
13. 状態の遷移: `REVIEW_WAIT`・`COMPLETED` から `DISCOVERED` へは直接行けない。`CANCELED` を経る（INV-10）。`transitionFileState` は処理ログと永久索引の状態を書き、`updateFilePrefix` で Drive のファイル名の接頭辞を変える。名前の変更に失敗すると処理ログの改名状態（`PROCESS_FIELD_COLUMNS_.renameState`＝32 列目）が `PENDING_RETRY`（上限に達すると `FAILED_MAX_RETRY`）になり、`retryPendingRenames` が `PENDING_RETRY` だけを後でやり直す（遷移そのものは成功する）。`rewindFileForReimportAudited_` は状態を直接 `DISCOVERED` に書くので、接頭辞を直さない ── この機能では使わない。
14. Web アプリの入口はすべて `webAppInvoke_` を通り、頭で設定を読み（`loadSettingsFromProperties`。知らないキーは無視して「無視したキー」に数える）、詰めの印が残っていれば直す（`repairPendingDestinationCompaction_`）。Web アプリと実行 API の公開範囲は `MYSELF`（デプロイした本人だけ）。名前の末尾が `_` でない関数は、画面のスクリプトから直接呼べる。
15. スクリプトのプロパティは 1 つの値が 9 KB（バイト）まで。プレフィックス付きのキーを並べて使う前例がある（`95_Notifications.gs` の通知の記録）。

## 2. 作るもの

- 新しい部品 `src/69_FileReimport.gs`。外から呼ぶのは `reimportPreview_`（読むだけ）と `reimportRun_`（実行）、一覧のための `reimportPendingFileIds_`。**関数はすべて名前の末尾を `_` にする**（画面のスクリプトから直接呼べないように。§1 の 14）。
- `src/80_WebApp.gs`: 入口 `webAppPreviewReimport`・`webAppReimportFile`。`webAppListFolder` が各ファイルに `canReimport`・`reimportPending` を付ける。
- `src/81_WebAppUi.html`: ファイル一覧の「取り込み直す」「取り込み直しの続き」ボタン、専用の確認の窓（freee のチェック付き）、結果の知らせ。
- テスト `test/file-reimport.test.js`（新規）と、画面のテストを `test/phase8-webapp.test.js` に足す。

## 3. 作業範囲

- 変える: `src/69_FileReimport.gs`（新規）・`src/80_WebApp.gs`・`src/81_WebAppUi.html`。テスト（新規と `phase8-webapp.test.js` への追加）。
- 変えない: ほかの `src` ファイルは 1 行も変えない（`11`・`43`・`45`・`53`・`57`・`58`・`61`・`00`・`03`・`05`・`06`・`96`・`97` を含む）。既にあるテストの期待値も変えない。
- 呼んでよい既存の関数・定数（中身は変えない）:
  - 読む: `getProcessLogRecord_`・`getPermanentFileIndexRecord_`・`getFileState`・`getTransactionsForFile_`・`txLogFromRecord_`・`txHasDestinationRow_`・`txDestinationEmpty_`・`allReviewRecords_`・`allReviewRecordsAndAuditTail_`・`buildIndex`・`getRowByTxId`・`getAllValuesByRow`・`readDestinationRows_`・`canonicalReadValuesEqual`・`excludeBatchClearColumns_`・`excludeBatchRowIsClear_`・`getTxIndexSheet`・`txIndexSpreadsheet_`・`findRowsByColumnValues_`・`readRowsByNumbers_`・`activeLeases_`・`leaseForceReleaseMinSeconds_`・`removableStatePrefixRegex_`・`menuFileStateLabel_`・`hasRole`・`toBool`。
  - 書く（§5 の手順のとおりにだけ）: `acquireLease`・`releaseLeaseById`・`assertLeaseHeldForWrite`（読むだけだが書く前の門）・`withScriptLock_`・`appendAuditRowsUnlocked_`・`clearSubmittedContentHash`・`transitionFileState`・`Sheets.Spreadsheets.Values.batchUpdate`・`PropertiesService.getScriptProperties()` の `getProperty`・`setProperty`・`deleteProperty`・`getProperties`。
  - そのほか: `PROCESS_FIELD_COLUMNS_`・`generateId`・`nowIso_`・`a1Range_`・`quoteSheetName_`・`transactionLogSheet_`・`reviewSheet_`・`auditSheet_`・`masterSpreadsheet_`・`sha256Hex`・`utf8Bytes`・`partnerBatchClockNow_`・`apiReadCount_`・`faultInjectionPoint`・定数 `TX_STATUS`・`FILE_STATE`・`FREEE_IMPORT_STATUS`・`LEASE_PURPOSE`・`ROLE`・`REVIEW_EXCLUDE_REASON`・`DICT_INVALIDATION_REASON`・`RENAME_STATE`・`TRANSACTION_LOG_WIDTH_`・`TX_INDEX_WIDTH_`・`AUDIT_WIDTH_`・`AuthorizationError`・`IntegrityError`。
  - **使わない**: `applyCancelFileState`（間に停止点を置けない。同じ 2 段を `transitionFileState` で書く。§5.12）・`clearTransactionRows`（ロックの入れ子になる。§1 の 2）・`verifyWrittenValues`（取引 ID と L を見ない。§1 の 3）・`resolveFileDestination_`（終端の取引を数えず、シート名を顧客設定で補う。§5.3 の 6）・`cancelTransactions`・`supersede`・`updateReviewStatus`（1 件ずつで遅い）・`rewindFileForReimportAudited_`（§1 の 13）・`forceReleaseLease`。

## 4. 安全の条件（すべてテストで確かめる）

- S1 **確認と実行の食い違いを書かない。**`reimportPreview_` が返す `token`（§5.3 の 11）は、顧客 ID・ファイル ID・状態・転記先・取引（ID・行・状態・freee・AC/AD/AE・分類・消す行と、その行の消す列の今の値）・開いている要確認（ID・状態・種別・取引 ID）・人の判断の数・手直しの数から作る。`reimportRun_` はリースを持ってから同じ材料で作り直し、違えば何も書かずに `CHANGED_SINCE_PREVIEW`。さらに最初の書込の直前に、**同じロックの中で**転記先を読み直して確かめる（§5.7 の F7）。
- S2 **止める理由が 1 つでもあれば、作業中の印も転記先・取引ログ・取引インデックス・要確認・処理ログ・Drive のファイル名も書かない。**書いてよい例外は、リース表の 1 行とその解放の監査（`LEASE_RELEASE`）1 行、§5.7 F2 の「`RI_` の残りのリース」を外すときのリース表の行の削除とその監査 1 行、入口の共通の直し（詰めの印の修復。§1 の 14）だけ。確認（`reimportPreview_`）はリースも取らず、入口の共通の直しのほかは何も書かない。
- S3 **freee**: 取引ログの freee の状態が `IMPORTED`・`NEEDS_FREEE_FIX` の取引が 1 件でもあれば止める（`FREEE_IMPORTED`）。`NOT_IMPORTED` 以外の値（空・知らない値）も止める（`DATA_MISMATCH`）。状態が `COMPLETED` のファイルは、`request.notImportedToFreee === true` でなければ止める（`FREEE_CONFIRMATION_REQUIRED`）。
- S4 **消すのは、そのファイルの取引の ID が入っている行だけ。**行の決め手は取引 ID（転記先の索引で 1 か所）。ほかの取引の ID がある行・ID の無い行には触らない。ほかのファイルの取引・要確認・辞書には触らない。
- S5 **行を消したら、同じロックの中で転記先を読み直して確かめる**: (a) このファイルの取引 ID が転記先に 1 つも残っていない、(b) 消した行の消す列（取引 ID・B・F・I・K・M、列対応にある L・C、条件の合う G ＝ 印の `cols`）が全部空、(c) 消す前に転記先にあった**ほかの**取引 ID が全部まだある。(b) が外れれば `DESTINATION_VALUE_MISMATCH`、(a)・(c) が外れれば `DESTINATION_ROW_MOVED`（人の並べ替えなど。ロックは人の手の編集を止めない）。
- S6 **途中で止まっても、もう一度押せば同じ終わりの状態になる。**最初の書込の前に、作業中の印（§5.2）を書く。印がある間は、そのファイルのリースを持ち続け（他の操作・取込はそのファイルに書けない。完了の手順の最後の一瞬＝§5.12 の 6 と 7 の間だけは例外）、二度目は印の計画どおり続きから進む。二度消し・別の取引の行の消去・監査の重複や欠け・取引インデックスの取り残しが起きない。
- S7 **リースが外されても壊れない。**リースは開発者用の関数で外されうる（§1 の 7）。だから、取引ログ・要確認を**先に**無効にし（段階 LOG）、転記先の行はその後で消す（段階 ROWS）。途中の形は「取引は無効・要確認は閉じた・行にはまだ ID と値がある」で、ほかの操作はその行に書かない（取引が見つからない・行は空でない）。さらに、書く段階（LOG・ROWS・HASH・STATE）の前には毎回 `assertLeaseHeldForWrite` を呼ぶ。
- S8 ファイルの状態は必ず `CANCELED` を経て `DISCOVERED` へ（`transitionFileState` の 2 段。`applyCancelFileState` と同じ。INV-10）。印の無い【処理中】・【済】以外のファイルは何もしない（`STATE_CHANGED`）。
- S9 認可: 入口は `authorize(ROLE.SYSTEM_ADMIN, customerId, …)`。`REVIEWER` は確認も実行もできない。部品の関数も `hasRole(context.role, ROLE.SYSTEM_ADMIN)` を確かめる。顧客・実行者・役割は入口の認可の結果（`scope`）だけから取り、画面からは受け取らない。ファイルは「その顧客の、そのカードフォルダの中」にあり、処理ログ・永久索引・各取引・各要確認の顧客 ID がすべて一致しなければならない。
- S10 1 回の実行は 6 分の上限に収まる。読取の往復回数は取引の数に比例しない（§7 の T12）。時間は入口に入った時刻から数え（`context.startedAt`）、各段階の前に見て、足りなければ印を残したまま止まる（`TIME_BUDGET`。続きは二度目）。
- S11 記録（`Logger.log`）は §5.14 のキーだけ。店名・金額・ファイル名・ファイル ID・取引 ID・取引先名・転記先の ID は出さない。
- S12 辞書（取引先・科目）には触らない。
- S13 形式不明（`FORMAT_UNKNOWN`）の要確認が開いているファイルは、サーバーでも止める（`FORMAT_UNKNOWN`）。
- S14 1 つのファイルの取引は 300 件まで（`REIMPORT_MAX_TRANSACTIONS_`）。超えるときは止める（`TOO_MANY_TRANSACTIONS`）。印が 9 KB に収まるため（§5.2）。
- S15 ロックを入れ子にしない（§1 の 2）。自分でロックを取る関数は、ロックの外でだけ呼ぶ。

## 5. 部品 `src/69_FileReimport.gs`

段階は **LOG → ROWS → HASH → STATE** の順。LOG で取引ログ・取引インデックス・要確認・監査を書き（転記先には触らない）、ROWS で転記先の行を取引 ID で探して消し、HASH で内容ハッシュを消し、STATE でファイルを取込待ちに戻す。

時計: 経過時間は `partnerBatchClockNow_()`、印の `runningSince` とリースの心拍の古さは `Date.now()` と `new Date(ISO).getTime()`（`webAppRecoverStuckFile` と同じ）で測る。

### 5.1 定数

```
REIMPORT_MARKER_PREFIX_ = 'CARD_REIMPORT_PENDING:'   // 印のキー＝これ＋fileId
REIMPORT_MAX_TRANSACTIONS_ = 300
REIMPORT_MARKER_MAX_BYTES_ = 8500                   // utf8Bytes(JSON).length
REIMPORT_START_BUDGET_MS_ = 180000                  // 印を書く前に見る（入口から 3 分）
REIMPORT_TIME_BUDGET_MS_ = 240000                   // 各段階の前に見る（入口から 4 分）
REIMPORT_STATUS_CODES_ = ['PREPARED', 'WRITING', 'COMMITTED', 'REVIEW_REQUIRED',
                          'CANCELED', 'DELETED_ACCEPTED']   // 印の中の状態は添字で持つ
REIMPORT_LIVE_STATUSES_ = ['PREPARED', 'WRITING', 'COMMITTED', 'REVIEW_REQUIRED']
REIMPORT_TXLOG_BATCH_ = 100    // 取引ログ 1 回の batchUpdate の取引の数（1 件 3 範囲）
REIMPORT_INDEX_BATCH_ = 200    // 取引インデックス（1 件 2 範囲）
REIMPORT_REVIEW_BATCH_ = 80    // 要確認（1 件 4 範囲）
REIMPORT_CLEAR_MAX_RANGES_ = 5000   // 転記先の消去 1 回の範囲の上限（行の途中で切らない）
```

### 5.2 作業中の印（Script Properties）

キーは `REIMPORT_MARKER_PREFIX_ + fileId`。値は次の JSON（`JSON.stringify`）。**取引 ID は入れない**（長く、9 KB を超えるため）。取引は取引ログの行番号で持つ（取引ログの行は動かない。§1 の 8）。

```
{v: 2, opId: 'RI_…', customerId, fileId,
 fromState: 'REVIEW_WAIT' | 'COMPLETED',
 actor, role, at,                       // 始めた人・役割・日時（ISO）。記録のためだけ
 runningSince: ISO | null,              // 今これを進めている実行が始めた時刻。止まったら null
 lastCode: string | null,               // 最後に止まった理由のコード
 dest: null | {id: 転記先スプレッドシート ID, sheet: シート名},
 cols: [消す列の番号, …],              // excludeBatchClearColumns_(destCustomer) の column（昇順）。dest が null なら []
 step: 'LOG' | 'ROWS' | 'HASH' | 'STATE',
 tx: [[取引ログの行番号, 計画の時の転記先の行（無ければ 0）, 状態の添字], …],   // 行番号の昇順・重複なし
 counts: {transactions, rowsToClear, openReviews},
 done: {rowsCleared: 0, reviewsClosed: 0},
 processRunId: null | string}           // HASH の後に処理ログ 1 列目を写す（§5.11）
```

関数:

- `reimportMarkerKey_(fileId)`: キーを返す。
- `readReimportMarker_(fileId)`: 無ければ `null`。読めない・JSON でない・次のどれかに当たれば `{broken: true}`: `v !== 2`／`opId` が `'RI_'` で始まらない／`fileId` が引数と違う／`customerId` が空／`fromState` が 2 つ以外／`step` が 4 つ以外／`tx` が配列でない、要素が整数 3 つ（行番号 ≥ 2、転記先の行 ≥ 0、添字 0〜5）でない、行番号が昇順・重複なしでない／`dest` が `null` でも `{id, sheet}`（空でない文字列）でもない／`dest` が `null` なのに転記先の行が 0 でない要素がある・`cols` が空でない／`dest` があるのに `cols` が正の整数の昇順の配列でない／`counts`・`done` の各値が 0 以上の整数でない／`runningSince`・`lastCode`・`processRunId` が `null` でも文字列でもない。
- `writeReimportMarker_(marker)`: `utf8Bytes(JSON.stringify(marker)).length` が `REIMPORT_MARKER_MAX_BYTES_` を超えれば `IntegrityError('REIMPORT_MARKER_TOO_LARGE')`（計画の段階で止めているので、ここに来るのは不具合）。`setProperty`。
- `deleteReimportMarker_(fileId)`: `deleteProperty`。
- `reimportPendingFileIds_()`: `getProperties()` のキーのうち `REIMPORT_MARKER_PREFIX_` で始まるものの fileId を、`Object.create(null)` の集合で返す。

印を書く所（これ以外では書かない）: §5.7 F7 の 4 と 6（ロックの中）、§5.8 C1（ロックの中）、§5.9 の 7（LOG のロックの中）、§5.10 の 9（ROWS のロックの中）、§5.11（ロックの外）、§5.6 の共通の出口（ロックの外）。消すのは §5.12 の 7 だけ。同じファイルの印を 2 つの実行が同時に進めないことは、リースと `runningSince`（§5.8 C1）で守る。

### 5.3 共通: `reimportPlan_(customerId, fileId, context)`（内部・読むだけ）

`reimportPreview_` と `reimportRun_`（印が無いとき）が使う。`context` は `{customer, actor, role, startedAt}`（入口の認可の結果。§6.1）。何も書かない。

手順:

1. `process = getProcessLogRecord_(fileId)`・`permanent = getPermanentFileIndexRecord_(fileId)`。どちらかが `null` なら `{ok: false, code: 'STATE_CHANGED', state: null}`。処理ログの顧客 ID（`PROCESS_FIELD_COLUMNS_.customerId` の列）か永久索引の顧客 ID（`values[1]`）が `customerId` と違えば `AuthorizationError('選択されたファイルはこのフォルダにありません。')`。
2. `state` = 処理ログの状態（`PROCESS_FIELD_COLUMNS_.internalState` の列）。`fileName` = 永久索引の元ファイル名（`values[2]`）から `removableStatePrefixRegex_()` の接頭辞を外したもの。`REVIEW_WAIT`・`COMPLETED` 以外なら `{ok: false, code: 'STATE_CHANGED', state, stateLabel: menuFileStateLabel_(state), fileName}`。
3. （欠番。1.1 の 3 は 2 に入れた）
4. `targets = getTransactionsForFile_(fileId)`（有効な取引だけ）。`blockers` を空で始め、各取引について:
   - `tx.customerId !== customerId`、`transactionStatus` が `REIMPORT_STATUS_CODES_` に無い、同じ `fullTxId` が 2 つ以上 → `DATA_MISMATCH`。
   - `freeeStatus` が `IMPORTED`・`NEEDS_FREEE_FIX` → `FREEE_IMPORTED`。それ以外で `NOT_IMPORTED` でない → `DATA_MISMATCH`。
   - `targets.length > REIMPORT_MAX_TRANSACTIONS_` → `TOO_MANY_TRANSACTIONS`（1 回だけ）。
   - `blockers` は `{code, count}`（同じ code は数を足す）。
5. 要確認: `reviews = allReviewRecords_()` のうち `String(review.fileId) === fileId` のもの。
   - `review.customerId` が `customerId` と違うものがあれば `DATA_MISMATCH`。
   - `openReviews` = 状態が `OPEN`・`IN_PROGRESS` のもの（`reviewId` の昇順）。種別 `FORMAT_UNKNOWN` が 1 つでもあれば `FORMAT_UNKNOWN`。
   - `personDecisions` = 状態 `RESOLVED`、または `EXCLUDED` で除外理由が `REVIEWER_JUDGEMENT` のものの数。
   - `reviewerExcluded` = 状態 `CANCELED` の取引のうち、`EXCLUDED`・除外理由 `REVIEWER_JUDGEMENT` の要確認がその `fullTxId` を持つものの数（人が対象外にした取引。§1 の 10）。
6. 転記先（**`resolveFileDestination_` は使わない**）。各取引の AC（`destinationSpreadsheetId`）・AD（`destinationSheetName`）を生のまま見る（空の判定は `txDestinationEmpty_`）:
   - AC あり・AD 空 → `UNRECORDED_DESTINATION`（シート名を推測しない）。
   - AC 空で、状態が `REIMPORT_LIVE_STATUSES_` のどれか、または `txHasDestinationRow_(tx)` が真 → `UNRECORDED_DESTINATION`（旧い取込の行。画面からは戻さない）。
   - AC 空・AE 空・状態が `CANCELED`・`DELETED_ACCEPTED` → 転記先なしで構わない（取込の時に外した前年分など、書かれたことの無い取引。§1 の 9）。
   - AC・AD がそろった取引の (AC, AD) が 2 種類以上 → `DESTINATION_MISMATCH`。1 種類ならそれが `dest`、0 なら `dest = null`。
   - `dest` があれば `destCustomer = Object.assign({}, context.customer, {destinationSpreadsheetId: dest.id, destinationSheetName: dest.sheet})`。
   - **ここまでに `blockers` があれば 7〜10 を飛ばし**、11・12 へ（返す数は `transactions`・`openReviews`・`personDecisions`・`reviewerExcluded` だけ。重い読取をしない）。
7. 行の分類。`dest` があれば、**行番号を持つ取引が無くても** `index = buildIndex(destCustomer, {valuesOnly: true})` を 1 回読む。各取引 `T`（`hits` ＝ 索引でその ID がある行の一覧、`X` ＝ `T` の AE）:

   | hits | AE | そのほか | 結果 |
   |---|---|---|---|
   | 2 つ以上 | — | — | 止める `DESTINATION_ROW_CONFLICT` |
   | 1 つ（行 R） | 空、または X ＝ R | — | `CLEAR`（行 R を消す） |
   | 1 つ（行 R） | X ≠ R | — | 止める `DESTINATION_ROW_MISMATCH` |
   | 0 | 空 | — | `NO_ROW` |
   | 0 | X | 行 X の消す列と取引 ID が全部空（`excludeBatchRowIsClear_`） | `ALREADY_EMPTY` |
   | 0 | X | 行 X にほかの ID がある・ID は無いが値がある・X が索引の外 | 生きた取引なら止める `DESTINATION_ROW_MISMATCH`。終端（`CANCELED`・`DELETED_ACCEPTED`）なら `NO_ROW`（その行には触らない） |

   - 生きた取引 2 つ以上が同じ AE を指す → `DESTINATION_ROW_CONFLICT`。
   - 終端の取引で `CLEAR` になったもの（ID が行に残っていた。§1 の 9 で「空のはず」の行）は `terminalRows` に数える（止めない。確認に出す）。
   - `dest = null` のときは全部 `NO_ROW`（6 で、そうなれるのは書かれたことの無い終端の取引だけ）。
   - `CLEAR` の取引は `snapshot` を持つ: 行 R の消す列（`excludeBatchClearColumns_(destCustomer)` の各列）の値を `getAllValuesByRow(index, R)` から取り、`String(値 === undefined || 値 === null ? '' : 値)` にした配列。
8. 手直しの跡（止めない。確認に出すだけ）。`CLEAR` で状態が `COMMITTED`・`REVIEW_REQUIRED` の取引について:
   - `current = readDestinationRows_(destCustomer, [R], index)[R]`。`destCustomer.columnMapping.G` があれば `current.g = getAllValuesByRow(index, R)[G − 1]`。
   - `tx.verified` の `b・f・i・k・m` が全部空（`''`・`null`・`undefined`）なら `uncheckedRows` に数える（比べる元が無い）。
   - そうでなければ、`b・f・i・k・m` を `canonicalReadValuesEqual(key, tx.verified[key], current[key])` で比べる。`tx.verified.g`・`tx.verified.c` が `undefined` でないときは、`g`・`c` を `String(x === undefined || x === null ? '' : x)` どうしで比べる（`294` と `'294'` を同じに見る）。1 つでも違えば `manualEdits` に数える。
9. 取引インデックスの確かめ（**書く前**）。取引を（顧客 ID、年）で分ける。年は `Number(String(tx.registeredAt).slice(0, 4))`（`findTxIndexRecord_` と同じ）で、2000〜2100 の整数でなければ `TX_INDEX_MISMATCH`。分けたまとまりごとに `sheet = getTxIndexSheet(customerId, year, false)`（`null` なら `TX_INDEX_MISMATCH`）、`found = findRowsByColumnValues_(sheet, 1, ids, TX_INDEX_WIDTH_)`。各取引の**有効な行**（9 列目が `toBool` で真）がちょうど 1 つで、その行の 2 列目＝`customerId`・3 列目＝`fileId`・8 列目＝取引ログの freee の状態でなければ `TX_INDEX_MISMATCH`。
10. 印の大きさ: §5.2 の形の印を作り、`utf8Bytes(JSON.stringify(印)).length` が `REIMPORT_MARKER_MAX_BYTES_` を超えれば `TOO_MANY_TRANSACTIONS`。
11. `token = sha256Hex(utf8Bytes(JSON.stringify(material)))`。`material` はこの順の配列:
    `['REIMPORT_V1', customerId, fileId, state, dest ? [dest.id, dest.sheet] : null,`
    ` targets を fullTxId の昇順で [fullTxId, _rowNumber, transactionStatus, freeeStatus, String(AC), String(AD), String(AE), kind, clearRow（無ければ 0）, snapshot（無ければ null）],`
    ` openReviews を reviewId の昇順で [reviewId, status, reviewType, String(fullTxId || '')],`
    ` personDecisions, manualEdits, uncheckedRows]`
    （`blockers` があるときも作る。画面は `blockers` があれば実行を出さない。）
12. 戻り値:

```
{ok: true, state, stateLabel, fileName, dest, destCustomer, index,
 targets: [{tx, statusCode, kind, clearRow, snapshot}],   // kind: 'CLEAR' | 'ALREADY_EMPTY' | 'NO_ROW'
 openReviews, blockers, token,
 counts: {transactions, rowsToClear（CLEAR の数）, alreadyEmpty, noRow, terminalRows,
          openReviews, personDecisions, reviewerExcluded, manualEdits, uncheckedRows,
          canceledOrDeleted（状態 CANCELED・DELETED_ACCEPTED の数）}}
```

### 5.4 止める理由（`blockers` の `code`）と画面の文

| code | いつ | 画面の文 |
|---|---|---|
| `FREEE_IMPORTED` | §5.3 の 4 | freee に取り込み済みの印がある取引が N 件あります。取り込み直すと freee と帳簿が食い違うので、画面からは戻せません。 |
| `DATA_MISMATCH` | §5.3 の 4・5 | このファイルの取引か要確認の記録が食い違っています（顧客・状態・freee の状態）。開発者へ連絡してください。 |
| `TOO_MANY_TRANSACTIONS` | §5.3 の 4・10 | 取引が多すぎて（300 件まで）、画面からは取り込み直せません。開発者へ連絡してください。 |
| `FORMAT_UNKNOWN` | §5.3 の 5 | 形式が分からないファイルです。先に「形式を登録」から扱ってください。 |
| `UNRECORDED_DESTINATION` | §5.3 の 6 | 古い取込のため、転記先の行を確かめられません。画面からは戻せません。開発者へ連絡してください。 |
| `DESTINATION_MISMATCH` | §5.3 の 6 | このファイルの取引が 2 つ以上の転記先に分かれています。開発者へ連絡してください。 |
| `DESTINATION_ROW_MISMATCH` | §5.3 の 7 | 転記先の行が取引の記録と合いません（行が動いたか、手で消した・書き換えた可能性があります）。開発者へ連絡してください。 |
| `DESTINATION_ROW_CONFLICT` | §5.3 の 7 | 同じ転記先の行を指す取引が 2 つあります。開発者へ連絡してください。 |
| `TX_INDEX_MISMATCH` | §5.3 の 9 | 取引インデックスの記録が取引ログと合いません。開発者へ連絡してください。 |

文の N は `count`。`blockers` があっても `reimportPreview_` は `ok: true` で数を返す（画面は理由を出し、実行のボタンを出さない）。

### 5.5 `reimportPreview_(customerId, fileId, context)`

- 引数の誤り（空の文字列・`context.customer.customerId !== customerId`）は何も読まずに `TypeError`。`hasRole(context.role, ROLE.SYSTEM_ADMIN)` が偽なら `AuthorizationError`。
- `marker = readReimportMarker_(fileId)`:
  - `{broken: true}`、または `marker.customerId !== customerId` → `{ok: false, code: 'REIMPORT_PENDING_BROKEN'}`。
  - 印がある（処理ログか永久索引が読めなければ `REIMPORT_PENDING_BROKEN`）→ `{ok: true, resume: true, step: marker.step, state, fileName, counts: Object.assign({}, marker.counts, marker.done), token: marker.opId, running, waitMinutes, blockers: [], requiresFreeeConfirmation: false}`。`running` は `runningSince` が空でなく、今との差が `leaseForceReleaseMinSeconds_()` 秒以内のとき真、`waitMinutes` はそのとき `Math.max(1, Math.ceil((閾値 − 経過秒) / 60))`、ほかは 0。`fileName` は §5.3 の 2 と同じ。
- 印が無い → `plan = reimportPlan_(…)`。`plan.ok` が偽ならそれ。真なら `{ok: true, resume: false, state, stateLabel, fileName, counts, blockers, token, requiresFreeeConfirmation: state === 'COMPLETED'}` だけを返す（索引・取引の中身は返さない）。
- 何も書かない（リースも取らない）。

### 5.6 `reimportRun_(customerId, fileId, context, request)`

- `request` は `{token, notImportedToFreee}`。`token` は空でない文字列、`notImportedToFreee` は真偽値（違えば `TypeError`。入口が必ず真偽値にして渡す。§6.1）。引数と役割の確かめは §5.5 と同じ。`context.startedAt` は数（入口に入った時の `partnerBatchClockNow_()`）。
- 経過 ＝ `partnerBatchClockNow_() − context.startedAt`。`readsAtStart = apiReadCount_`。
- 監査の `actor` と要確認の 28・31 列は、**今押した人**（`context.actor`・`context.role`）。印の `actor`・`role` は始めた人の記録で、書込には使わない。
- `marker = readReimportMarker_(fileId)`。`{broken: true}` か顧客 ID 違い → `{ok: false, code: 'REIMPORT_PENDING_BROKEN'}`（何も書かない）。印があれば §5.8（続き）、無ければ §5.7（新しく始める）。
- 戻り値（成功）: `{ok: true, fileId, fileName, previousState: marker.fromState, nextState: 'DISCOVERED', canceled: marker.tx.length, rowsCleared: marker.done.rowsCleared, reviewsClosed: marker.done.reviewsClosed, renameState, resumed, ms, reads}`。`renameState` は処理ログの改名状態（`OK`・`PENDING_RETRY`・`FAILED_MAX_RETRY`）。
- 戻り値（止まった）: `{ok: false, code, fileName, …}`。code は §5.4 の表・`STATE_CHANGED`（`state`・`stateLabel` 付き）・`CHANGED_SINCE_PREVIEW`・`FREEE_CONFIRMATION_REQUIRED`・`LEASE_CONFLICT`・`STILL_RUNNING`・`TIME_BUDGET`・`INTERRUPTED`・`REIMPORT_PENDING_BROKEN`。

**印を書いた後の止まり方（共通の出口 `reimportExit_`）**: 印を書いた後に例外か止める判断が起きたら、例外を外へ投げずに次をして返す。

1. `try { faultInjectionPoint('REIMPORT_EXIT_HANDLER'); 印を読み直し、runningSince = null・lastCode = 止まった理由のコード にして書く } catch (ignored) {}`（強制終了を試験で作るための停止点。止まったら何もしない＝強制終了と同じ形）。
2. **リースは外さない**（印がある間はリースを持ち続ける。S6）。
3. 記録（§5.14）。
4. `{ok: false, code: 'INTERRUPTED', detailCode, step: 印の step, rows, fileName}` を返す。`detailCode` は例外の `code`（無ければ `'UNEXPECTED'`）か止めた理由。`rows` は `DESTINATION_VALUE_MISMATCH`・`DESTINATION_ROW_MOVED` のときだけ、問題の転記先の行番号（昇順）。
5. 以下の §5.8〜§5.12 で「BROKEN」と書いた所（印と実際の記録の食い違い）は、その段階では何も書かずにこの出口へ来て、`code: 'REIMPORT_PENDING_BROKEN'`（`detailCode` は食い違いの場所を表す短いコード。例 `TXLOG_ROWS`・`TX_INDEX`・`FILE_STATE`・`COLUMNS`）を返す。

### 5.7 新しく始める（印が無いとき）

- F1. `opId = generateId('RI')`。
- F2. リース: `leaseId = acquireLease(customerId, fileId, opId, context.actor, LEASE_PURPOSE.WRITE_ONLY)`。例外の `code` が `LEASE_CONFLICT` なら:
  - `leases = activeLeases_()` のうち `fileId` が一致するもの。**1 つも無ければ**（ロックの待ちの時間切れ。§1 の 2）、何も書かずに `{ok: false, code: 'LEASE_CONFLICT', waitMinutes: 1, staleLease: false}`。
  - 全部が `runId` が `'RI_'` で始まり、心拍（`lastHeartbeat`）から閾値（`leaseForceReleaseMinSeconds_()`）秒を過ぎ、しかも `readReimportMarker_(fileId)` が `null` なら（前の取り込み直しが印を書く前に強制終了した残り）、それぞれ `releaseLeaseById(lease.leaseId, 'REIMPORT_STALE_LEASE')` をしてから、もう一度だけ `acquireLease`。
  - それ以外、または 2 回目も衝突 → 何も書かずに `{ok: false, code: 'LEASE_CONFLICT', waitMinutes, staleLease}`。`waitMinutes` はいちばん新しいリースが閾値を過ぎるまでの分（過ぎていれば 0）、`staleLease` は全部が閾値を過ぎているとき真（ほかの操作の残り。画面は「開発者へ連絡」）。
  - ほかの例外はそのまま投げる。
- F3. 以下を `var keepLease = false; try { … } finally { if (!keepLease) releaseLeaseById(leaseId, 'REIMPORT_DONE'); }` の中で行う。**印を書いた瞬間から `keepLease = true`**（完了の手順 §5.12 の 6 で自分で外すまで）。
- F4. `plan = reimportPlan_(customerId, fileId, context)`（リースを持ってから読む）。`plan.ok` が偽ならそれを返す。`plan.token !== request.token` → `CHANGED_SINCE_PREVIEW`。`plan.blockers` があれば `{ok: false, code: blockers[0].code, blockers}`。`plan.state === 'COMPLETED'` で `request.notImportedToFreee !== true` → `FREEE_CONFIRMATION_REQUIRED`。ここまで何も書かない（リースの行だけ）。
- F5. 経過が `REIMPORT_START_BUDGET_MS_` を超えていれば `{ok: false, code: 'TIME_BUDGET'}`（何も書かない）。
- F6. 印を作る（まだ書かない）: §5.2 の形。`runningSince = nowIso_()`・`step = 'LOG'`・`cols = dest ? excludeBatchClearColumns_(destCustomer) の column の昇順 : []`・`tx` は `plan.targets` を取引ログの行番号（`tx._rowNumber`）の昇順に `[行番号, CLEAR の取引だけ消す行（clearRow）・ほかの分類（ALREADY_EMPTY・NO_ROW）は 0, 状態の添字]`（1.3: 1.2 は「CLEAR 以外は AE の数」だったが、それだと NO_ROW の終端の取引の AE の行に ID の無い値があるとき ROWS が `DESTINATION_VALUE_MISMATCH` で止まり、「その行には触らない」（§5.3 の 7）と食い違う。§10 の 1.3）・`counts = {transactions, rowsToClear, openReviews}`・`done = {rowsCleared: 0, reviewsClosed: 0}`・`processRunId = null`・`actor`・`role` は `context` から。
- F7. **確かめと段階 LOG（1 つの `withScriptLock_` の中）**:
  1. `assertLeaseHeldForWrite(fileId, leaseId)`（リースと詰めの印の門）。
  2. `dest` があれば `fresh = buildIndex(destCustomer, {valuesOnly: true})` を読み直し、**全部の取引**を §5.3 の 7 の表でもう一度分類する。分類・消す行・`snapshot` のどれか 1 つでも計画と違えば、何も書かずに `{ok: false, code: 'CHANGED_SINCE_PREVIEW'}`（ロックを出て F3 の `finally` でリースを外す）。
  3. `faultInjectionPoint('REIMPORT_BEFORE_MARKER')`。
  4. `writeReimportMarker_(marker)`、`keepLease = true`。**ここからが最初の書込。**以後の例外・止める判断は §5.6 の共通の出口へ（ロックの中で起きた例外は、ロックを出てから出口へ）。
  5. `faultInjectionPoint('REIMPORT_AFTER_MARKER')`。
  6. §5.9 の LOG の中身（`reimportLogLocked_(marker, context, {resumed: false})`）を、**このロックの中で**行う。
- F8. 段階 ROWS・HASH・STATE（§5.10〜§5.12）へ。`resumed = false`。

### 5.8 続きから（印があるとき）

- C1. **取りかかりの印（1 つの `withScriptLock_` の中）**: 印を読み直す（壊れていれば `REIMPORT_PENDING_BROKEN`）。
  - `request.token !== marker.opId` → `CHANGED_SINCE_PREVIEW`。
  - `runningSince` が空でなく、今との差が閾値（`leaseForceReleaseMinSeconds_()`）秒以内 → `{ok: false, code: 'STILL_RUNNING', waitMinutes}`（別の実行が進めている。二重に進めない）。
  - `activeLeases_()` のうちこのファイルのもの: `runId === marker.opId` のリースがあれば、それを `leaseId` にする。ほかの `runId` のリースがあれば `{ok: false, code: 'LEASE_CONFLICT'}`。
  - `marker.runningSince = nowIso_()`・`marker.lastCode = null` にして書く。
  - ここで返すときは何も書かない（印を書く前に返す）。
  - **C1 のロックが時間切れになった・C1 の中で例外が出たときも、印を書かない（共通の出口を使わない）**（1.3）。ロックの時間切れ（`withScriptLock_` の `LEASE_CONFLICT`）は `{ok: false, code: 'LEASE_CONFLICT', waitMinutes: 1, staleLease: false}` を返し、ほかの例外はそのまま投げる。理由: 共通の出口は `runningSince` を `null` に書く。ほかの実行が進めている最中（ロックを長く持っている）にそれをすると、三つ目の押下が `STILL_RUNNING` をすり抜け、同じ `opId` のリースを自分のものとして二重に進める。
- C2. `leaseId` が無ければ（前の実行のリースが外された・完了の手順でリースだけ外して止まった）`acquireLease(customerId, fileId, marker.opId, context.actor, LEASE_PURPOSE.WRITE_ONLY)`。衝突 → 共通の出口（`detailCode: 'LEASE_CONFLICT'`）。
- C3. 以後は共通の出口を使う（リースは完了の手順でだけ外す）。`resumed = true`。
- C4. 状態の確かめ: `state = getFileState(fileId)`（例外 → BROKEN）。`step` が `LOG`・`ROWS`・`HASH` なら `state === marker.fromState` でなければ BROKEN。`STATE` は §5.12 が自分で見る。
- C5. `dest` があれば `destCustomer`（`context.customer` に `dest` を当てたもの。`getCustomerById` は使わない）を作り、`excludeBatchClearColumns_(destCustomer)` の列が印の `cols` と同じでなければ BROKEN（`COLUMNS`。途中で顧客マスターの列対応が変わった）。
- C6. 印の `step` から続ける: `LOG` なら時間を見て（§5.9 の頭）1 つの `withScriptLock_` の中で `assertLeaseHeldForWrite(fileId, leaseId)` → `reimportLogLocked_(marker, context, {resumed: true})`。続けて ROWS・HASH・STATE。

### 5.9 段階 LOG: `reimportLogLocked_(marker, context, options)`（ロックの中で呼ぶ）

呼ぶ前に経過が `REIMPORT_TIME_BUDGET_MS_` を超えていれば、共通の出口（`detailCode: 'TIME_BUDGET'`）。F7 から呼ぶときは F5 で見ているので要らない。転記先には触らない。

1. `current = allReviewRecordsAndAuditTail_()`。
2. 取引ログの行を読む: `logRows = readRowsByNumbers_(transactionLogSheet_(), 印の行番号, 5, [fileId], TRANSACTION_LOG_WIDTH_)`。`null` なら BROKEN。各行を `txLogFromRecord_` にし、`customerId` が違えば BROKEN。各行について:
   - 有効（AP 真）なら、J（状態）が印の状態か `CANCELED` でなければ BROKEN（`CANCELED` は、前の試みで J だけ書けた場合）。
   - 無効なら、AQ（無効化の理由）が `CANCEL_REPROCESS` でなければ BROKEN（前の試みで書いた行だけが無効でありうる）。
3. 取引インデックス: §5.3 の 9 と同じく（顧客、年）で分け、`getTxIndexSheet(customerId, year, false)`（`null` → BROKEN）・`findRowsByColumnValues_(sheet, 1, ids, TX_INDEX_WIDTH_)`。各取引の有効な行が 1 つ → 書く対象（その行の 2 列目・3 列目が顧客・ファイルと違えば BROKEN）。0 → 済み（**印があることが「計画の時に 1 つだった」ことの証拠**。§5.3 の 9 で確かめてから印を書いている）。2 つ以上 → BROKEN。**ここまで何も書かない。**
4. 要確認: `current.reviews` のうち `fileId` が一致し状態が `OPEN`・`IN_PROGRESS` のもの。顧客 ID が違うものがあれば BROKEN（書く前）。
5. 監査の行（前もって ID を決める）: 印の `tx` の i 番目（0 から）の取引ごとに
   `{auditId: opId + '-T' + i, type: 'CANCEL', actor: context.actor, targetType: 'TRANSACTION', targetId: fullTxId, customerId, before: {AP: true, transactionStatus: 印の状態}, after: {AP: false, transactionStatus: (印の状態が DELETED_ACCEPTED ならそのまま、ほかは 'CANCELED'), operationId: opId}, reason: 'CANCEL_REPROCESS'}`。
   `options.resumed` のときは、`findRowsByColumnValues_(auditSheet_(), 1, 全 auditId, 1)` で既にある ID を調べ、無いものだけを書く対象にする（重複も欠けも起こさない）。
6. 書く（この順。どれも同じ値を何度書いてもよい）:
   1. 取引インデックス: 書く対象の各行へ 9 列目＝`false`・11 列目＝`now`。`txIndexSpreadsheet_().getId()` へ、`REIMPORT_INDEX_BATCH_` 件ずつの `batchUpdate`（1 件の 2 範囲は同じ回に載せる）。`faultInjectionPoint('REIMPORT_AFTER_INDEX')`。
   2. 取引ログ: **印の全取引**の行へ J（10）＝`CANCELED`（印の状態が `DELETED_ACCEPTED` の取引は J を書かない）・AP:AQ（42〜43）＝`[false, 'CANCEL_REPROCESS']`・AS（45）＝`now`（1 件 3 範囲。`DELETED_ACCEPTED` は 2 範囲）。L 列（12）には書かない。`REIMPORT_TXLOG_BATCH_` 件ずつ（**1 件の範囲は同じ回に載せる**）。`faultInjectionPoint('REIMPORT_AFTER_TXLOG')`。
   3. 要確認: 4 の各行へ 2 列目＝`EXCLUDED`、28〜30 列目＝`[context.actor, now, 'CANCEL_FILE']`、`context.role` があれば 31 列目＝`context.role`、32 列目＝`REVIEW_EXCLUDE_REASON.CANCELED`（1 件 4 範囲）。**26 列目（詳細）は書かない**（`updateReviewStatus` の `CANCEL_FILE` と同じ）。`REIMPORT_REVIEW_BATCH_` 件ずつ。`faultInjectionPoint('REIMPORT_AFTER_REVIEWS')`。
   4. 監査: 5 の書く対象を `appendAuditRowsUnlocked_(entries, current.auditTail)` で 1 回。`faultInjectionPoint('REIMPORT_AFTER_AUDIT')`。
7. `marker.done.reviewsClosed += 4 の数`・`step = 'ROWS'` にして印を書く。

### 5.10 段階 ROWS（1 つの `withScriptLock_` の中）

前に時間を見る（§5.9 の頭と同じ）。`dest` が `null` なら転記先を読まず、`step = 'HASH'` にして印を書いて終わる（ロックも要らない）。

1. `assertLeaseHeldForWrite(fileId, leaseId)`。
2. 取引ログの行を読む（§5.9 の 2 と同じ読み方。`null`・顧客違い → BROKEN）。ここで取引 ID の集合 `ourIds` を得る。
3. `before = buildIndex(destCustomer, {valuesOnly: true})`。`otherIds` ＝ `before.byTxId` のキーのうち `ourIds` に無いもの。
4. 印の各取引について（`c` ＝ 印の転記先の行）:
   - `before` で ID が 1 か所（行 R）→ R を消す（場所は問わない。ID がその取引の持ち主の証拠。行は並べ替え・詰めで動いていてもよい）。
   - 2 か所以上 → BROKEN（`DUPLICATE_ROW`）。
   - 0 か所で `c > 0`: 行 `c` が索引に無い（`getAllValuesByRow(before, c)` が `null`。人が下の行を消して表が縮んだなど）→ 済み（1.3）。行 `c` が空（`excludeBatchRowIsClear_(getAllValuesByRow(before, c), 印の cols の形)`）→ 済み。行 `c` にほかの ID がある → 済み（空けた後にほかの取込が使った。触らない）。行 `c` に ID が無く値がある → `DESTINATION_VALUE_MISMATCH`（`rows` に `c`。人が書いた値を消さない）。
   - 0 か所で `c === 0` → 済み。
   - `DESTINATION_VALUE_MISMATCH` が 1 つでもあれば、何も書かずに共通の出口。
5. 消す: 行ごとに印の `cols` の各列へ `a1Range_(dest.sheet, 行, 列, 列)`・`[['']]` を積み、`Sheets.Spreadsheets.Values.batchUpdate({valueInputOption: 'RAW', data}, dest.id)`。範囲が `REIMPORT_CLEAR_MAX_RANGES_` を超えるときは行の境で分けて複数回。消す行が 0 なら書かない。
6. `faultInjectionPoint('REIMPORT_AFTER_CLEAR')`。
7. 確かめ（S5）: 消した行があれば `after = buildIndex(destCustomer, {valuesOnly: true})` を 1 回読み、
   - 消した各行の印の `cols` が全部空でなければ → `DESTINATION_VALUE_MISMATCH`（`rows`）。
   - `ourIds` のどれかが `after` にある、または `otherIds` のどれかが `after` に無い → `DESTINATION_ROW_MOVED`（`rows` は消した行）。
   - どちらも印は `step: 'ROWS'` のまま共通の出口。二度目は 4 から（ID が残っていれば消し、無ければ済み）。
8. `marker.done.rowsCleared += 消した行の数`。
9. `step = 'HASH'` にして印を書く。

### 5.11 段階 HASH（ロックの外）

前に時間を見る（§5.9 と同じ）。`assertLeaseHeldForWrite(fileId, leaseId)`。`ok = clearSubmittedContentHash(fileId)`（自分でロックを取る）。`ok` が偽（処理ログも永久索引も無い）なら BROKEN。`faultInjectionPoint('REIMPORT_AFTER_HASH')`。`marker.processRunId = String(getProcessLogRecord_(fileId).values[PROCESS_FIELD_COLUMNS_.runId − 1])`（取込が始まると変わる。§1 の 12）・`step = 'STATE'` にして印を書く。

### 5.12 段階 STATE（ロックの外。自分でロックを取る関数だけを使う）

前に時間を見る（§5.9 と同じ）。

1. `process = getProcessLogRecord_(fileId)`（無ければ BROKEN）。`state` ＝ その状態、`active = getTransactionsForFile_(fileId).length`。
2. **古い印か**: `process` の runId が `marker.processRunId` と違う、または提出時の内容ハッシュ（`PROCESS_FIELD_COLUMNS_.submittedContentHash` の列）が空でない → もう取込が走った後の古い印（6 と 7 の間で止まり、その後に取込が走った）。監査も遷移もせず、6 と 7 だけして（§5.8 C2 で取ったリースを外し、印を消す）`{ok: true, code: 'ALREADY_DONE', …}` を返す。
3. `assertLeaseHeldForWrite(fileId, leaseId)`。
4. 場合分け:
   - `state === marker.fromState` で `active === 0` → `transitionFileState(fileId, state, 'CANCELED', null)` → `faultInjectionPoint('REIMPORT_AFTER_CANCELED')` → `transitionFileState(fileId, 'CANCELED', 'DISCOVERED', null)`（`applyCancelFileState` と同じ 2 段を、停止点を挟むために自分で書く）。
   - `state === 'CANCELED'` → `transitionFileState(fileId, 'CANCELED', 'DISCOVERED', null)`（印がある＝この操作の途中で止まった【取消済】。§1 の 13 のとおり接頭辞も直る）。
   - `state === 'DISCOVERED'` で `active === 0` → 何もしない（遷移は済んでいる）。
   - それ以外 → BROKEN（`FILE_STATE`）。
   - `faultInjectionPoint('REIMPORT_AFTER_DISCOVERED')`。
5. ファイルの監査: `{auditId: opId + '-F', type: 'REVIEW_RESOLVE', actor: context.actor, targetType: 'FILE', targetId: fileId, customerId, before: {fileState: marker.fromState}, after: {fileState: 'DISCOVERED', operation: 'REIMPORT_FILE', operationId: opId, canceled: marker.tx.length, rowsCleared: marker.done.rowsCleared, reviewsClosed: marker.done.reviewsClosed}, reason: 'WEBAPP'}`。1 つの `withScriptLock_` の中で、`resumed` のときは `findRowsByColumnValues_(auditSheet_(), 1, [auditId], 1)` で無いときだけ `appendAuditRowsUnlocked_([entry])`。
6. リースを外す: `releaseLeaseById(leaseId, 'REIMPORT_DONE')`。`faultInjectionPoint('REIMPORT_AFTER_LEASE_RELEASE')`。
7. 印を消す: `deleteReimportMarker_(fileId)`。
8. `renameState` ＝ 処理ログの改名状態（`getProcessLogRecord_` で読み直す）。
9. 記録（§5.14）をして、成功の戻り値（§5.6）を返す。

**順番の理由**: リースを外してから印を消す。逆にすると、間で止まったときに「印は無いのにリースだけ残る」形になり、取込も画面の操作もそのファイルに届かなくなる。この順なら、間で止まっても印が残るので画面に［取り込み直しの続き］が出て、押すと 4 の「`DISCOVERED`・`active === 0`」から 5〜7 を終える（その間に取込が走っていれば 2 で `ALREADY_DONE`）。

### 5.13 途中で止まったとき（まとめ）

| 止まった所 | 残るもの | 途中の形 | 二度目に押すと |
|---|---|---|---|
| F7 の 4 より前（印を書く前） | リースの行（強制終了のときだけ） | 何も変わっていない | 新しく始める。前のリースは `RI_` の残りとして F2 で外す（閾値の後） |
| LOG の途中（インデックス・取引ログ・要確認・監査のどこか） | 印（LOG）・リース | 取引の一部だけ無効 | LOG をやり直す。インデックスは有効な行だけ書く、取引ログと要確認は同じ値を書き直す、監査は無い ID だけ書く |
| LOG の後・ROWS の前 | 印（ROWS）・リース | 取引は全部無効・要確認は閉じた・行に ID と値が残る（ほかの操作はこの行に書かない。S7） | 転記先で ID を探して消す |
| ROWS の消去の後・確かめの前 | 印（ROWS）・リース | 行は空。空いた行をほかの取込が使うことがある | ID は 0 か所＝済み。ほかの ID の入った行には触らない |
| 確かめで値が残った・行が動いた | 印（ROWS）・リース | 人の手の編集が重なった | 値の残り → また `DESTINATION_VALUE_MISMATCH`（人が片付ければ進む）。行が動いた → ID が残っていれば消し直して進む（消えたほかの取引の行は開発者が版の履歴で戻す） |
| HASH の途中・後 | 印（HASH）・リース | ハッシュが消えた／まだ | ハッシュの消去をやり直す（何度でもよい） |
| STATE: 【取消済】で止まった | 印（STATE）・リース | 【取消済】 | `CANCELED → DISCOVERED` から続ける |
| STATE: 監査の前後 | 印（STATE）・リース | 取込待ち | 遷移は済み。監査は無いときだけ書く |
| STATE: リースを外した後・印を消す前 | 印（STATE） | 取込待ち | 印だけ消して終わる（その間に取込が走っていれば `ALREADY_DONE`） |
| 強制終了（`finally` も出口も走らない） | 印（`runningSince` 入り）・リース | 上のどれか | 閾値がたつまでは `STILL_RUNNING`（待ちの分を出す）。過ぎたら続きから |
| リースが開発者用の関数で外された | 印 | 上のどれか | C2 でリースを取り直して続ける。LOG より後なら、その間にほかの操作がこのファイルの行に書くことはない（S7） |

### 5.14 記録（S11）

成功・止まった・例外のどれでも 1 行だけ: `Logger.log('REIMPORT ' + JSON.stringify(obj))`。`obj` のキーは**この 13 個だけ**: `opId`（無ければ `null`）・`code`（成功は `'OK'`）・`detailCode`・`step`・`state`・`resumed`・`canceled`・`rowsCleared`・`alreadyEmpty`・`noRow`・`reviewsClosed`・`ms`・`reads`。値は数・コード・真偽・`opId` だけ。

## 6. 画面

### 6.1 `src/80_WebApp.gs`

- 共通の確かめ `webAppReimportContext_(customerId, folderId, fileId, operation, startedAt)`（内部）: `scope = authorize(ROLE.SYSTEM_ADMIN, String(customerId), {operation})`・`customer = scope.customers[0]`・`folder = webAppDirectChildFolder_(customer, folderId)`・`file = webAppCardFolderFiles_(folder)` のうち ID が `fileId` のもの（無ければ `AuthorizationError('選択されたファイルはこのフォルダにありません。')`）。`{customer, actor: scope.userEmail, role: scope.role, startedAt, file}` を返す。
- `webAppPreviewReimport(customerId, folderId, fileId)`: `var startedAt = partnerBatchClockNow_();`（`webAppInvoke_` の**前**に取る）→ `webAppInvoke_` の中で `ctx = webAppReimportContext_(…, 'WEBAPP:取り込み直しの確認', startedAt)` → `reimportPreview_(String(customerId), String(fileId), ctx)` を返す。
- `webAppReimportFile(customerId, folderId, fileId, request)`: 同じく `startedAt` を先に取り、同じ確かめ（operation `'WEBAPP:取り込み直し'`）→ `reimportRun_(String(customerId), String(fileId), ctx, {token: request && typeof request.token === 'string' ? request.token : '', notImportedToFreee: Boolean(request && request.notImportedToFreee === true)})`（`request` のほかのキーは見ない）。`ok` のときは `webAppRecheckCustomerFixFile` と同じ形で `waitMinutes` を足して返す（ショートカットは指す先で決める）。
- `webAppListFolder`: 各ファイルに次を足す。Sheets の読取は増やさない（`reimportPendingFileIds_()` は Script Properties を 1 回読むだけ）。
  - `isAdmin = hasRole(selected.scope.role, ROLE.SYSTEM_ADMIN)`。
  - `reimportPending = isAdmin && pending[file.fileId] === true`（管理者でなければ常に偽）。
  - `canReimport = isAdmin && !reimportPending && (state が REVIEW_WAIT か COMPLETED) && !file.formatReviewId`。
  - `reimportPendingFileIds_()` が例外のときは、全ファイル `canReimport = false`・`reimportPending = false`（一覧は止めない）。

### 6.2 `src/81_WebAppUi.html`

- `gasCall` に 2 つ足す（`webAppPreviewReimport` は引数 3、`webAppReimportFile` は引数 4）。
- 専用の確認の窓を足す（共有の `confirm-dialog` は変えない）。形は `freee-confirm` にならう:

```html
<dialog id="reimport-dialog" aria-labelledby="reimport-title">
  <div class="dialog-header"><h2 id="reimport-title"></h2></div>
  <div class="dialog-body">
    <ul id="reimport-lines"></ul>
    <label id="reimport-ack-row" hidden>
      <input id="reimport-ack" type="checkbox">
      このファイルの取引は、freee にまだ取り込んでいません。
    </label>
  </div>
  <div class="dialog-actions">
    <button id="reimport-cancel" type="button" class="button">やめる</button>
    <button id="reimport-submit" type="button" class="button danger"></button>
  </div>
</dialog>
```

  - `el` の一覧に 7 つの ID（`reimport-dialog`・`reimport-title`・`reimport-lines`・`reimport-ack-row`・`reimport-ack`・`reimport-cancel`・`reimport-submit`）を足し、`reimport-submit`・`reimport-cancel`・`reimport-ack`（`change`）の受け手を付ける。
  - `function reimportConfirm(preview, file)` は Promise を返し、`{go: true, notImportedToFreee}` か `{go: false}` で解く。チェックの行は `preview.requiresFreeeConfirmation` のときだけ出し、出しているときはチェックするまで `reimport-submit` を `disabled` にする。開くたびにチェックを外す。
- `renderFiles`: `file.canReimport === true` の行に `'取り込み直す'`、`file.reimportPending === true` の行に `'取り込み直しの続き'` のボタン（`className = 'button'`、`disabled = isMutationBusy()`）を、ほかのボタンと同じ形（`br` の後）で足す。押すと `reimportFileFlow(file)`。`reimportPending` の行は状態の欄に「取り込み直しが途中です」を添える。
- `async function reimportFileFlow(file)`（呼出しの顧客・フォルダは `state.selectedCustomerId`・`state.selectedFolderId`）:
  1. `isMutationBusy()` なら何もしない。`formatSetBusy(true)`。
  2. `preview = await gasCall('webAppPreviewReimport', [state.selectedCustomerId, state.selectedFolderId, file.fileId])`。
     - `ok` が偽: `STATE_CHANGED` は「『名』は状態が変わっています（現在: <stateLabel>）。一覧を読み直しました。」（warning）。`REIMPORT_PENDING_BROKEN` は「取り込み直しの記録が食い違っています。続きは実行できません。開発者へ連絡してください。」（error）。終わる。
     - `preview.running` が真: 「別の画面で取り込み直しが進んでいます。あと <waitMinutes> 分たってから、もう一度押してください。」（warning）。終わる。
     - `blockers` があれば、§5.4 の文をつないで `showNotice(…, 'error')`。実行しない。
  3. 窓の中身（`reimport-lines` に 1 行ずつ。0 件の項は出さない）:
     - 続き（`preview.resume`）のとき: 題「取り込み直しの続き」・ボタン「続きを実行する」。「『名』の取り込み直しが途中で止まっています（<段階の名前>）。続きから実行します。」「取引 <transactions> 件・転記先の行 <rowsToClear> 行のうち、<rowsCleared> 行は空にしてあります。」と、最後の行（下）。段階の名前: `LOG`＝取引の記録を無効にするところ、`ROWS`＝転記先の行を空にするところ、`HASH`・`STATE`＝取込待ちに戻すところ。
     - 新しく始めるとき: 題「取り込み直す」・ボタン「取り込み直す」。順に:
       - 「『名』を取り込み直します。転記先の行を <rowsToClear> 行空にし、このファイルの取引 <transactions> 件を無効にします。」
       - 「開いている要確認 <openReviews> 件を閉じます。」
       - 「人が確定・対象外にした要確認 <personDecisions> 件の判断は消えます。取り込み直したとき、もう一度聞かれるものと、自動で記帳されるものがあります。」
       - 「人が対象外にした取引が <reviewerExcluded> 件あります。取り込み直すと、聞かれずに記帳されることがあります。取込後に確かめてください。」
       - 「対象外・削除済みのはずなのに転記先に残っていた行が <terminalRows> 行あります。これも空にします。」
       - 「転記先で手で直した跡のある行が <manualEdits> 行あります。直した内容は消えます。」
       - 「手で直したかを確かめられない行が <uncheckedRows> 行あります。」
       - 状態が `REVIEW_WAIT` のとき「freee 取込用 Excel を作って freee に取り込んでいたら、freee 側も直す必要があります。」
       - 状態が `COMPLETED` のとき「【済】のファイルです。freee に取り込んでいないことを確かめてから、下にチェックを入れてください。」
       - 「取り込み直すと、行はそのときの空いた行に上から入ります（元の位置に戻るとは限りません）。」
     - 最後に必ず「元に戻す操作はありません。取り込むのは［記帳を実行］を押したときです。」
  4. やめたら終わる。了解なら `result = await gasCall('webAppReimportFile', [state.selectedCustomerId, state.selectedFolderId, file.fileId, {token: preview.token, notImportedToFreee: 答えの notImportedToFreee === true}])`。結果:
     - `ok`（`code` なし）: 「『名』を取込待ちに戻しました（行 <rowsCleared> 行を空にし、要確認 <reviewsClosed> 件を閉じました）。［記帳を実行］で取り込みます。」＋ `renameState === 'PENDING_RETRY'` なら「ファイル名の【処理中】／【済】は少し後で外れます。」、`'FAILED_MAX_RETRY'` なら「ファイル名の【処理中】／【済】を外せませんでした。開発者へ連絡してください。」＋待ちがあれば待ちの文（`recoverStuckFile` と同じ）。`success`。
     - `ok` で `code === 'ALREADY_DONE'`: 「『名』の取り込み直しは前に終わっていました。記録を片付けました。」`success`。
     - `CHANGED_SINCE_PREVIEW`: 「確認の後にこのファイルの取引・要確認・転記先の行が変わりました。もう一度押してください。」`warning`。
     - `FREEE_CONFIRMATION_REQUIRED`: 「freee に取り込んでいないことのチェックが必要です。」`warning`。
     - `LEASE_CONFLICT`: `staleLease` なら「前の処理が止まったまま、このファイルを使っています。開発者へ連絡してください。」`error`。ほかは「このファイルは別の処理が使っています。少し待ってからもう一度押してください。」`warning`。
     - `STILL_RUNNING`: 2 と同じ文。`warning`。
     - `TIME_BUDGET`: 「時間内に終わりませんでした。何も変えていません。もう一度押してください。」`warning`。
     - `INTERRUPTED`: 「『名』の取り込み直しが途中で止まりました。［取り込み直しの続き］を押すと続きから実行します。」`warning`。`detailCode === 'DESTINATION_VALUE_MISMATCH'` なら代わりに「転記先の <rows> 行目に、手で書いた値が残っています。その行を確かめて片付けてから、［取り込み直しの続き］を押してください。」`error`。`detailCode === 'DESTINATION_ROW_MOVED'` なら代わりに「操作中に転記先の行が動きました（並べ替えなど）。ほかの取引の行を消した可能性があります。続きを押す前に開発者へ連絡してください（スプレッドシートの版の履歴で戻せます）。」`error`。
     - `REIMPORT_PENDING_BROKEN`: 2 と同じ文。`error`。
     - `STATE_CHANGED`: 2 と同じ文。
     - §5.4 の code: その文。`error`。
     - 例外: `failureMessage(error)`。`error`。
  5. `finally` で `formatSetBusy(false)`、その後 `loadFiles(state.selectedCustomerId, state.selectedFolderId, state.viewGeneration)` で一覧を読み直す（`recoverStuckFile` と同じ）。

## 7. テスト（`test/file-reimport.test.js`。架空の表だけで作る）

書込の数え方: ハーネスの `writeLog`・`apiCallCounts.batchUpdate`・`propertyWrites` と、監査・リース・要確認・取引ログ・インデックス・処理ログ・転記先の各表の中身を、前後で比べる。「書込 0」はリースの 1 行とその解放の監査 1 行を除いて 0（S2）。監査の行を比べるときは `LEASE_RELEASE` の行を別に数える。強制終了は、停止点の例外に加えて `REIMPORT_EXIT_HANDLER` も止める設定で作る（出口が何もしない＝`finally` が走らないのと同じ形）。時間は「閾値」＝`leaseForceReleaseMinSeconds_()`（テストの設定値から読む。数を書き込まない）。

| # | 確かめること |
|---|---|
| T1 | 確認: `REVIEW_WAIT` のファイル（確定 3・要確認 2・人が確定した要確認 1・手で直した行 1（B）・C だけ手で直した行 1・C が数 `294` と文字 `'294'` で違うだけの行 1（手直しに数えない）・検証値の無い行 1・人が対象外にした取引 1・前年分で外した取引 1）で `counts` がちょうど合う（`reviewerExcluded` ＝ 1）。書込 0。`token` は同じ材料なら同じ、`fileId`・顧客だけ違えば違う |
| T2 | 実行（`REVIEW_WAIT`）: 消す列が全部空（取引 ID・L・C・G を含む）・取引ログの J＝`CANCELED`・AP＝`false`・AQ＝`CANCEL_REPROCESS`・L 列は前と同じ・インデックスの有効＝`false`・開いた要確認は `EXCLUDED`（理由 `CANCELED`・操作 `CANCEL_FILE`・26 列は前と同じ）・内容ハッシュが空（処理ログと永久索引の両方）・状態 `DISCOVERED`（両方）・ファイル名に接頭辞なし・監査（取引ごと 1 行＋ファイル 1 行、ID は `opId-Tn`・`opId-F`）・リースが無い・印が無い |
| T3 | 実行（`COMPLETED`）: `notImportedToFreee: true` で T2 と同じ。付けないと `FREEE_CONFIRMATION_REQUIRED`・書込 0 |
| T4 | T2 の後に同じファイルを取り込む（既存の取込の入口）: `DUPLICATE_CONTENT`・INV-07 で止まらず、取引は同じ ID で新しく有効に登録され、行はそのときの空いた行に上から入る。同じ顧客の**別のファイル**と同じ内容の取引は、今までどおり重複として扱われる |
| T5 | freee: `IMPORTED` 1 件 → 確認の `blockers` に `FREEE_IMPORTED`、実行も同じ・書込 0。`NEEDS_FREEE_FIX` も同じ。空・知らない値 → `DATA_MISMATCH` |
| T6 | 行の分類（§5.3 の 7 の表の各行）: ID が 2 か所 → `DESTINATION_ROW_CONFLICT`／ID が AE と別の行 → `DESTINATION_ROW_MISMATCH`／生きた取引の AE の行にほかの ID・ID 無しで値あり → `DESTINATION_ROW_MISMATCH`／終端の取引で同じ形 → `NO_ROW` でその行に触らない／AE が空でも ID が 1 か所にある（予約だけされた取引）→ `CLEAR`。止めるものは書込 0 |
| T7 | 転記先: AC あり AD 空 → `UNRECORDED_DESTINATION`／AC 空の生きた取引 → 同じ／AC 空・AE 空の終端（前年分）だけ → 止めずに `NO_ROW`・転記先を読まない／(AC, AD) が 2 種類 → `DESTINATION_MISMATCH`（このとき `buildIndex` を呼ばない）。書込 0 |
| T8 | 顧客の食い違い: 処理ログ・永久索引の顧客違い → `AuthorizationError`／取引 1 件・要確認 1 件の顧客違い → `DATA_MISMATCH`。書込 0 |
| T9 | 確認の後の変化: 要確認を 1 件確定した／C 列だけ手で直した／転記先の行が詰めで動いた → どれも `CHANGED_SINCE_PREVIEW`・書込 0（リース以外）。ほかのファイルの確認の `token` を渡す → `CHANGED_SINCE_PREVIEW` |
| T10 | 最初の書込の直前の確かめ（S1）: 計画の後・F7 のロックの前に、ハーネスで転記先の行を差し替える（同じ行に別の ID）→ `CHANGED_SINCE_PREVIEW`・転記先・取引ログ・要確認は 1 つも変わらない・印が無い |
| T11 | 状態 `DISCOVERED`・`CUSTOMER_FIX_REQUIRED`・`CANCELED`・`EXCLUDED`・`VALIDATING`・`FAILED`（印なし）: 確認も実行も `STATE_CHANGED`（`stateLabel`・`fileName` 付き）・書込 0。処理ログが無い → `STATE_CHANGED`（例外にしない） |
| T12 | 読取の往復回数（`apiReadCount_`）が、取引 5・60・300 件（インデックスは 2 年に分ける）で同じ。`batchUpdate` の回数は、§5.9・§5.10 の分け方の式（インデックスは年ごとに ⌈件数/200⌉、取引ログ ⌈件数/100⌉、要確認 ⌈件数/80⌉、転記先 ⌈範囲/5000⌉）どおり。300 件のとき印の `utf8Bytes(JSON)` が 8,500 以下。301 件 → `TOO_MANY_TRANSACTIONS` |
| T13 | 途中で止まる（例外の停止点）: `REIMPORT_BEFORE_MARKER` では例外がそのまま出て、印もリースも残らず書込 0（リースの行と解放の監査を除く）。`REIMPORT_AFTER_MARKER`・`REIMPORT_AFTER_INDEX`・`REIMPORT_AFTER_TXLOG`・`REIMPORT_AFTER_REVIEWS`・`REIMPORT_AFTER_AUDIT`・`REIMPORT_AFTER_CLEAR`・`REIMPORT_AFTER_HASH`・`REIMPORT_AFTER_CANCELED`・`REIMPORT_AFTER_DISCOVERED`・`REIMPORT_AFTER_LEASE_RELEASE` のそれぞれで: 戻り値は `INTERRUPTED`・印が残る（`runningSince` は `null`）・リースが残る（最後の 1 つは印だけ）。続けて確認すると `resume: true`、実行すると T2 と同じ終わりの状態。`LEASE_RELEASE` 以外の監査の行は T2 とちょうど同じ（重複も欠けもない）・監査のハッシュの連鎖が切れていない（`verifyChain`） |
| T14 | 強制終了（T13 の停止点のうち `REIMPORT_BEFORE_MARKER` を除く各点＋`REIMPORT_EXIT_HANDLER`）: すぐ押すと `STILL_RUNNING`（待ちの分）・書込 0。時計を閾値＋1 秒進めて押すと続きから T2 と同じ終わり |
| T15 | 空けた行をほかの取込が使った: `REIMPORT_AFTER_CLEAR` で止めた後、別のファイルの取込（またはハーネスで行に別の ID を書く）→ 続きで、その行には触らず T2 と同じ終わり。ほかのファイルの取引の行は 1 セルも変わらない |
| T16 | 読み返しで値が残る（ハーネスで 1 行の取引 ID 以外の L・M・C・G をそれぞれ残す 4 通り）: `INTERRUPTED`・`detailCode: 'DESTINATION_VALUE_MISMATCH'`・`rows` にその行。もう一度押しても、その行に値があれば同じで、転記先には書かない。人がその行を空にすれば続きで終わる |
| T17 | 終端の取引: 人が対象外にした取引（`CANCELED`・行は空）・前年分（`CANCELED`・転記先なし）・`DELETED_ACCEPTED`（行は無い）・`CANCELED` で ID が行に残っている（`terminalRows`）・`DELETED_ACCEPTED` の AE の行がほかの取引に使われている、の 5 つ。全部無効になり、残っていた行だけ消え、ほかの取引の行には触らない。`DELETED_ACCEPTED` の J は変わらない。T4 のように取り込むと同じ ID で新しく登録される |
| T18 | 取引インデックス: 有効な行が 0（初めから欠けている）・2 つ・顧客違い・年が `registeredAt` から作れない・シートが無い → 確認で `TX_INDEX_MISMATCH`・書込 0。2 年に分かれる取引は両方のシートで無効になる。過去の世代の無効な行は変わらない |
| T19 | 1 回の `batchUpdate` の範囲が取引の途中で切れない: 取引ログ 101 件（2 回に分かれる）で、2 回目の `batchUpdate` を失敗させると、1 回目の 100 件は 3 範囲とも書かれ、101 件目は 1 範囲も書かれていない。続きで T2 と同じ終わり。有効のまま J だけ `CANCELED` の行（ハーネスで作る）があっても、続きは BROKEN にならず終わる |
| T20 | 印: 壊れた JSON・形の違う印（§5.2 の各条件）・顧客違いの印 → 確認も実行も `REIMPORT_PENDING_BROKEN`・書込 0。印の `step` が `LOG`・`ROWS`・`HASH` なのにファイルの状態が `fromState` でない → `REIMPORT_PENDING_BROKEN`（印とリースのほかは書かない）。顧客マスターの列対応が印の `cols` と違う → `REIMPORT_PENDING_BROKEN`（`COLUMNS`） |
| T21 | `STATE` の古い印: 印（`STATE`）を残したまま、ファイルが取り込み直された（処理ログの runId が変わり、内容ハッシュが入った）→ 状態が `REVIEW_WAIT` で有効な取引あり、の形でも、状態が `REVIEW_WAIT`・取引 0（ファイル単位の要確認だけ）の形でも、実行は `ALREADY_DONE` で印とリースだけ片付き、取引・行・要確認・状態・監査は 1 つも変わらない |
| T22 | `RI_` のリースだけ残っている（印なし）: 閾値以内は `LEASE_CONFLICT`（`waitMinutes`）、閾値＋1 秒の後は外して新しく始める。ほかの操作のリース（`runId` が `RI_` でない）が残っている → 時間に関わらず `LEASE_CONFLICT`（閾値を過ぎていれば `staleLease: true`）・書込 0。`acquireLease` がロックの時間切れで `LEASE_CONFLICT` を投げ、リースの行が無い → `staleLease: false`・`waitMinutes: 1` |
| T23 | 詰めの印が残っている（`assertLeaseHeldForWrite` が `DESTINATION_COMPACTION_PENDING`）: 印を書く前なら例外のまま・書込 0（リース以外）。続きの途中なら `INTERRUPTED` |
| T24 | 形式不明: `FORMAT_UNKNOWN` の要確認が開いている → 確認も実行も `FORMAT_UNKNOWN`・書込 0（画面を通さずに呼んでも） |
| T25 | 名前の変更に失敗（Drive の `setName` が例外）: 状態は `DISCOVERED`、`renameState: 'PENDING_RETRY'`、戻り値は `ok: true`。改名の試行回数が上限なら `'FAILED_MAX_RETRY'` |
| T26 | 同じ転記先にある別のファイルの行・取引・要確認・インデックスは 1 つも変わらない。辞書の表も変わらない |
| T27 | 記録: `Logger.log` の `REIMPORT` 行は 1 つの実行で 1 行。キーの集合が §5.14 の 13 個とちょうど同じ。店名・金額・ファイル名・ファイル ID・取引 ID・取引先名・転記先の ID の文字列が出ない（成功・各止まり方・例外の全部で） |
| T28 | 部品の関数を直接呼ぶ: `context.role` が `REVIEWER` → `AuthorizationError`。`context.customer.customerId` が引数と違う → `TypeError`。書込 0 |
| T29 | **リースを外されても壊れない（S7）**: `REIMPORT_AFTER_AUDIT`（LOG の後・ROWS の前）で止め、ハーネスでリースの行を消す（開発者用の関数で外された形）。続けて、このファイルの要確認の確定（取引先の確定・対象外）を呼ぶ → 要確認は閉じているので書かずに止まり、転記先・取引ログは 1 セルも変わらない。別のファイルの取込を走らせても、ID の残る行は予約されない。その後に続きを押すと T2 と同じ終わり |
| T30 | **人の並べ替え（S5 (a)(c)）**: ROWS で転記先を読んだ後・消す前に（`batchUpdate` の前の受け手で）、ハーネスで 2 行を入れ替える → `INTERRUPTED`・`DESTINATION_ROW_MOVED`。続きを押すと、残った自分の ID の行を消して T2 と同じ終わり（入れ替わった先のほかの取引の行が消えたことは、この戻り値で知らせる） |
| T31 | 時間: 入口の `startedAt` を 181 秒前にして実行 → 印を書く前に `TIME_BUDGET`・書込 0（リース以外）。LOG の後で経過が 241 秒になるよう時計を進める → `INTERRUPTED`（`TIME_BUDGET`）、続きで T2 と同じ終わり |
| T6 の追加（1.3） | 終端の取引（`CANCELED`、人が対象外にした形）の AE の行に、ID は無いが値がある（人が手で書いた行）→ 確認は止めず `NO_ROW`・実行は最後まで終わり（`ok: true`）、その行は 1 セルも変わらない。印の `tx` の 2 つ目は、`CLEAR` の取引だけ行番号、ほかは 0。`CLEAR` の行が続きの時に索引の外（表が縮んだ）→ 済みとして進む |
| T32（1.3） | 続き（印あり）の C1 で `withScriptLock_` がロックの時間切れ（`LEASE_CONFLICT`）を投げる → `{ok: false, code: 'LEASE_CONFLICT', waitMinutes: 1, staleLease: false}`・印は 1 バイトも変わらない（`runningSince` を含む）・書込 0。C1 の中で別の例外 → 例外がそのまま出て、印は変わらない |

画面（`test/phase8-webapp.test.js` に足す）:

| # | 確かめること |
|---|---|
| U1 | `webAppPreviewReimport`・`webAppReimportFile` は `REVIEWER` だと認可で拒む。`SYSTEM_ADMIN`・`OWNER_ADMIN` は通る。部品の関数（`reimportPreview_`・`reimportRun_`・`reimportPlan_`）は名前が `_` で終わる |
| U2 | 別のフォルダのファイル・別の顧客のファイル → `AuthorizationError`。`webAppReimportFile` は画面から渡した顧客・実行者・役割を使わない（`request` に `actor`・`role`・`customer` を入れても無視され、認可の結果が使われる）。`request` が `null` でも例外の文で返る（`TypeError` が日本語の文に包まれる） |
| U3 | `webAppListFolder`: `canReimport` は役割（REVIEWER は偽）・状態（`REVIEW_WAIT`／`COMPLETED` だけ真）・`formatReviewId` があると偽・印があると偽。`reimportPending` は印があるファイルだけ真（REVIEWER には偽）。Sheets の読取の回数が増えない。`reimportPendingFileIds_` が例外でも一覧は返る（両方偽） |
| U4 | ボタン: `canReimport` の行に「取り込み直す」、`reimportPending` の行に「取り込み直しの続き」。押すと確認を呼び、`blockers` があれば実行を呼ばずに理由を出す。`running` なら実行を呼ばない |
| U5 | 窓の文: 数が入り、0 件の項は出ない。`reviewerExcluded` の文が出る。`REVIEW_WAIT` は freee の注意の文だけでチェックの行は出ない。`COMPLETED` はチェックの行が出て、チェックするまで実行のボタンが押せない。開き直すとチェックが外れている。続き（`resume`）は段階の名前と「続きを実行する」 |
| U6 | 了解で `webAppReimportFile` を `{token, notImportedToFreee}` 付きで呼ぶ（`COMPLETED` でチェックしたときだけ `true`）。やめれば呼ばない。結果の各 code（§6.2 の 4 の全部。`renameState` の 2 通りと `DESTINATION_ROW_MOVED` を含む）で決めた文と種類が出て、一覧を読み直す |

## 8. 全体のテスト

- worktree で `node test/run-tests.js`（fixtures が無いため落ちる分は除く。落ちたものは名前を挙げる）。ff の後、main のフォルダで全部。

## 9. 受入（利用者・本番）

1. 本番反映（`clasp push`）の後、イオンカードの 4 本（3・5・6・8 月支払い分）の 1 本で「取り込み直す」を押し、**確認の窓だけ見る**（やめる）。止める理由が出ないこと・数（行・要確認 19 件の分）が見込みと合うことを確かめる。止める理由が出たら、ここで開発者が調べる（何も書いていない）。「人が対象外にした取引」の数も控える。
2. 同じファイルで了解して実行する。知らせの数と、ファイル名の【処理中】が外れることを見る。
3. ［記帳を実行］で取り込み直し、日付が入ること・「その他の要確認」の日付の件数が減ることを見る。1 で「人が対象外にした取引」があったときは、その明細が聞かれずに記帳されていないかを確かめる（されていれば対象外にし直す）。
4. 残りの 3 本も同じ。
5. 実行のときの記録（`clasp logs` の `REIMPORT` 行）の `ms`・`reads` を書き残す（6 分と読取の上限への余裕の実測）。
6. 【済】のファイルが手近にあれば、確認の窓でチェックの行が出て、チェックするまで押せないことだけ見る（やめる）。

## 10. 記録

（実装・監査・本番の結果をここに書く）

### 10.1 第 1 歩（サーバー。2026-12-21〜22）

- worktree `%LOCALAPPDATA%\go-job\worktrees\receipt-20261221-card-reimport`・ブランチ `go/card-reimport`（main `dc6cb95` から）。始める前の worktree の全テストは 2782 件（97 件は fixtures が無いための `ENOENT`、`ac 6` は前から不安定）。この PC では全テストに約 20 分かかる（sbx の既定 900 秒では途中で止まる → `SBX_TIMEOUT_SEC` を延ばして流す）。
- go-job 1 回（2026-12-22 0:13〜0:55・42 分・約 $0.32。最初の起動は PC のスリープで止まり、起き直してから流し直した）で `src/69_FileReimport.gs`（新規・1568 行）と `test/file-reimport.test.js`（新規・T1〜T31）。新しいテスト 31/31、近いテスト（`exclude-compaction`・`phase3-cancel`・`phase4-lease-recovery`）と合わせて 96/96。ブランチに `4b15d94`。
- Claude が `69` を全部読んだ。見つけた食い違い（1.3 で仕様を直した）:
  - 印の消す行を「CLEAR 以外は AE の数」で持つと、終端の取引の AE の行に ID の無い値（人が手で書いた行）があるとき、ROWS が `DESTINATION_VALUE_MISMATCH` で止まり、画面が人の書いた値を消すよう求める（データは消えないが、取引ログを無効にしたまま止まる）。→ CLEAR だけ行番号、ほかは 0。索引の外の行は済み。
  - 続きの C1 のロックの時間切れで共通の出口を通ると、ほかの実行が進めている印の `runningSince` を `null` にしうる。→ C1 では印を書かない。
- 直さず記録（Low）: 続きの時、前の実行が要確認を閉じた後・行を消した後（印を書く前）に止まっていると、その分は「済み」として数えられず、ファイルの監査の `after` と画面の知らせの `rowsCleared`・`reviewsClosed` が実際より小さくなる（書く中身は正しい。数の表示だけ）。T13 は監査の ID・種別・重複なし・連鎖で確かめている。

### 10.2 第 2 歩（1.3 の直し・画面。2026-12-22）

- go-job 1 回（13:10〜13:35・25 分・約 $0.15）で 1.3 の直し 3 つ（§5.7 F6・§5.8 C1・§5.10 の 4）と §6（`80`・`81`）、テスト T6b・T32・U1〜U6。Claude が差分を読んだ（問題なし）。ブランチに `0396046`、main（1.3）を merge して `694e992`。
- sbx の全テストは 60 分の上限で 2821 件中 2650 件まで（落ちたのは `ENOENT` 97 件と不安定な `ac 6` だけ）。残りのファイルで、既存のテスト `wsl 5`（画面の入口の 1 行目が `return webAppInvoke_(` か）が落ちた。新しい入口 2 つが §6.1 どおり時刻を先に取るため。

### 10.3 監査（Opus 5.5 xhigh。2026-12-22）と直し

- 対象 `694e992`（`dc6cb95` からの差分と仕様 1.3）。結果 **Critical 0・High 0・Medium 1・Low 6**。行の消し方（自分の取引 ID の行だけ）・LOG → ROWS の順・印とリースと `runningSince` による続き・二重処理や監査の抜けが無いこと・S1〜S15・画面（管理者だけ・`textContent`・freee のチェックをサーバーでも確かめる・二度押し）は、どれも問題なし。Claude が 7 つの指摘を全部コードで確かめた。
- 指摘と直し（全部直した）:
  - M1（テストの穴）: 続きの LOG・HASH・STATE の `assertLeaseHeldForWrite` を消してもテストが通った → T23b（3 段とも、門で止まり、その段の書込が無く、印の段が変わらない）。
  - L1: C5（列の確かめ）で例外が出ると共通の出口を通らず、印が「実行中」のまま 10 分残る → 例外も `COLUMNS`（`REIMPORT_PENDING_BROKEN`）で共通の出口へ（T20b）。
  - L2（テストの穴）: S5 (c)（ほかの取引の ID が消えていない）だけを試すテストが無かった → T30b。
  - L3: ロックを最大 60 秒待った後に時間を見ていない（消した直後に強制終了されると、続きで S5 の確かめが働かない） → F7・続きの LOG・ROWS のロックの中の最初で時間を見る（T31b）。
  - L4: 処理ログが無い `STATE_CHANGED` で画面に「undefined」 → 名前は一覧の名前、状態は「不明」で補う（U7。U6 も「undefined」が無いことを確かめる）。
  - L5: F7 のロックの時間切れ（印を書く前）が例外のまま → C1 と同じ `LEASE_CONFLICT`（待ち 1 分）を返す（T32b）。
  - L6: 印の確かめの抜け → STATE の印は `processRunId` が文字列でなければ壊れた印、`runningSince` は読める日時か `null`、未来の `runningSince` でも待ちは閾値まで（T20c）。
  - `wsl 5`: 入口 38 個。`webAppPreviewReimport`・`webAppReimportFile` は「1 行目が `var startedAt = partnerBatchClockNow_();`・2 行目が `return webAppInvoke_(`」の例外として確かめる（直に呼ぶのは 34 のまま）。既存のテストの期待を変えたのはこれだけ。
- go-job 1 回（16:58〜17:25・27 分・約 $0.11。依頼書は一時フォルダの `go-card-reimport-step3.md`）。変異 X1〜X6（門 3 つ・S5 (c)・ROWS のロックの中の時間・C5 の `try` をそれぞれ消す）で、どれも狙ったテストが落ちることを確かめてから戻した。ファイルごとの実行: `file-reimport` 39/39、`phase8-webapp` 434/434、`webapp-settings-load` 7/7、`files-panel-layout`・`kw26-ui` 全部成功、`phase9-format-registration` は `ENOENT` 68 件だけ（fixtures が無いため。前から）。
- Claude が差分を全部読んだ（`69` の変更 44 行・`81` 30 行・テスト）。C5 で呼ぶ関数は顧客の列の設定を見るだけ（シートを読まない）ので、例外を「印の食い違い」として止めてよい。指摘は全部 Medium 以下なので、直しの再監査はしない（方針: Critical・High の直しだけ再監査）。ブランチに `a2e3d76`。
- 気づき（直さない。§12）: 取り込み直しのリースは心拍が更新されないので、印がある間はメニューの健康診断で「停滞」と出る。

### 10.4 本番反映（2026-12-22）

- 利用者の了解（「よい、main に取り込んで本番に反映して」）で、ブランチへ main を merge（`1dd50f0`）→ main を ff（改行の罠は、中身が HEAD と同じことを確かめてから CRLF にして索引を更新して通した。ff の後、変わった 6 ファイルを LF に戻して `git show HEAD:` と 1 バイトずつ同じことを確かめた）。
- main（fixtures あり）で全テスト **2828/2828**。
- 反映の前に、本番を別のフォルダへ取り寄せて gas-push-174 と 68 ファイルすべて同じ（エディタでの書き換え無し）、関数名・変数名の重なり無しを確かめた。`clasp push`（18:47、69 ファイル）→ 取り寄せ直して HEAD と 69 ファイルすべて同じ。タグ **gas-push-175**（`1dd50f0`）。GitHub へはまだ push していない（受入の後）。
- 次は受入（§9）。

### 10.5 受入（2026-12-23・利用者・本番）

- 1: イオンの 3 月支払い分で確認の窓を見て［やめる］。止める理由は出ず、窓は「行 2 行・取引 2 件・開いている要確認 2 件」。人の判断・人が対象外にした取引・手で直した跡の文は出なかった。**合格**。
- 2: 了解して実行（13:58）。知らせ「…取込待ちに戻しました（行 2 行を空にし、要確認 2 件を閉じました）…」が出て、ファイル名の【処理中】が外れ「未処理（取込待ち）」に。**合格**。
- 3: ［記帳を実行］（14:03、経過 1:12）で 2 行に日付が入り、ファイルは【済】に。**合格**。その時点の「その他の要確認」は 16 件（19 − 2 = 17 の見込みと 1 件違った → 4 で説明がついた）。
- 4: 残りの 3 本も同じ。5 月支払い分の窓だけ「人が確定・対象外にした要確認 1 件の判断は消えます」が出た（人が対象外にした取引は 0）。3 本とも戻した後の記帳（14:14、16 件）で全部が転記され、取引先の要確認 6 件を利用者がまとめて確定（14:18）し、要確認は 0 件。閉じた要確認は 4 本で 2＋2＋3＋11＝18 件、これに 5 月の人の判断 1 件を足して最初の 19 件と合う。**合格**。
- 5: `REIMPORT` の記録（4 本とも `code` OK・`step` STATE・`resumed` false・`alreadyEmpty` 0・`noRow` 0）。行と要確認の数、`ms`、`reads` は次のとおり。4 本とも 6 分と 1 分 60 回の上限に十分の余裕がある。
  - 2 行・要確認 2 件: 28202 ms・34 回
  - 2 行・要確認 2 件: 23437 ms・34 回
  - 3 行・要確認 3 件: 22834 ms・34 回
  - 11 行・要確認 11 件: 19532 ms・34 回
- 6（任意）: 【済】のチェックの行はまだ見ていない（3 月支払い分が【済】になったので、いつでも見られる）。
- 受入で出た声（後で直す候補）: 取り込み直しの間（20〜30 秒）はボタンが灰色になるだけで、「取り込み直しています」のような表示が無く、わかりにくい（§12）。

## 11. レビュー（Codex 2026-12-17）への対応

1.2 で変わったものは「（1.2）」を付けた。

| # | 重さ | 指摘の要旨 | 扱い |
|---|---|---|---|
| 1 | Critical | 部品の関数が画面から直接呼べ、認可を迂回できる | 直した: 部品の関数は全部 `_` 付き。顧客・実行者・役割は入口の認可の結果だけ（§2・§6.1・S9・U1・U2・T28） |
| 2 | Critical | 行の持ち主の確かめと消去が別のロック | 直した: 最初の書込の直前に同じロックの中で転記先を読み直す（F7）。行は ID で探して消し、消した後に同じロックの中で読み直して、自分の ID が残っていない・ほかの ID が消えていないことを確かめる（1.2。§5.10・S5・T10・T30）。人の手の並べ替えはロックで止められないので、見つけて止める |
| 3 | Critical | 空けた行をほかの取込が予約すると、再試行が止まる | 直した: 作業中の印を計画として進み、ほかの ID が入った行は「済み」として触らない（§5.2・§5.10・T15）。（1.2）取引ログを先に無効にするので、途中の形でほかの操作がその行に書くこともない（S7・T29） |
| 4 | Critical | `CANCELED`・`DELETED_ACCEPTED` の行が空とは限らない | 直した: 終端の取引も転記先で ID を探し、残っていれば消す（ID が持ち主の証拠）。AE の行がほかの取引に使われていれば触らない（§5.3 の 7・T17） |
| 5 | High | 行番号の無い取引の「行なし」を証明していない | 直した: 転記先が分かれば、行番号が無くても索引を必ず読み、ID で探す（§5.3 の 7・§5.10・T6）。転記先が分からない生きた取引は止める（§5.3 の 6） |
| 6 | High | 取引インデックスの確かめが行の消去の後・0 件を無条件に許す | 直した: 書く前に全件を確かめる（有効な行がちょうど 1・顧客・ファイル・freee）。0 件を許すのは印がある後だけ（§5.3 の 9・§5.9 の 3・T18） |
| 7 | High | `token` の材料が足りない | 直した（§5.3 の 11・T1・T9） |
| 8 | High | 取引ログの無効化の後に止まると監査を補えない | 直した: 印（取引ログの行番号と元の状態）から監査を作り、前もって決めた監査 ID で、無いものだけ書く（§5.9 の 5・T13） |
| 9 | High | 【取消済】で止まると再実行できない・案の戻し方が接頭辞を直さない | 直した: 印がある【取消済】だけ `transitionFileState(CANCELED→DISCOVERED)` で続ける（§5.12・T13） |
| 10 | High | リースの行と監査は「書込 0」にならない・入口の直し | 直した: S2 に例外を明記（1.2 で `RI_` の残りのリースを外す分も足した） |
| 11 | High | 読み返しが取引 ID・L・M を見ない | 直した: 生のセルを読み、印の `cols`（消す列全部）を見る（§5.10 の 7・T16） |
| 12 | High | 強制終了でリースが残り再実行できない・消す行 0 だと門を通らない | 直した: 印の `opId` と同じ `runId` のリースは引き継ぐ。印の無い `RI_` のリースは閾値（既定 600 秒）の後に外す。門は書く段階ごとに必ず呼ぶ（1.2。S7・§5.7 F2・§5.8 C1・T14・T22・T23） |
| 13 | High | 取引・要確認ごとの顧客を見ない・知らない状態・freee の値を通す | 直した（§5.3 の 4・5・T5・T8） |
| 14 | High | `resolveFileDestination_` の推測・例外の後の戻り値 | 直した: 使わない。AC・AD を生で見る。止める理由が出たら索引を読まない（§5.3 の 6・T7） |
| 15 | High | 400 範囲で取引の途中が切れる | 直した: 取引の数で分ける。（1.2）有効のまま J だけ `CANCELED` の行も続きで受け入れる（§5.9・T19） |
| 16 | High | `IMPORTED` は普段の流れで付かない | 利用者が決めた（12-20）: 【済】は確認のチェック必須・サーバーも確かめる（冒頭・S3・T3・U5） |
| 17 | Medium | 要確認の `previousStatus` が決まっていない | 直した: 詳細（26 列）は書かない（§5.9 の 6 の 3・T2） |
| 18 | Medium | 永久索引の欠け・名前の変更の失敗 | 直した: 計画で両方を確かめる。（1.2）改名の状態を `PENDING_RETRY` と `FAILED_MAX_RETRY` で分けて知らせる（§5.12 の 8・T25） |
| 19 | Medium | 元の位置に戻る保証は無い・別のファイルとの重複 | 直した（§1 の 12・§6.2・T4） |
| 20 | Medium | C・G だけの手直しが分からない | 直した: C・G も比べ、比べる元の無い行は別に数える。（1.2）C・G は文字にして比べる（§5.3 の 8・T1） |
| 21 | Medium | 時間と読取の予算が証明されていない | 直した: 入口の時刻から数え、段階ごとに印を残して止まる（1.2。S10・T12・T31・§9 の 5） |
| 22 | Medium | 補助関数と戻り値の扱いが足りない | 直した（§3・§5.3・§5.9・§6.1） |
| 23 | Medium | 形式不明を一覧でしか止めていない | 直した（S13・T24） |
| 24 | Low | 記録に `runId`・`fileId` が出る | 直した: キーを 13 個に決めた（§5.14・T27） |

## 12. 見つけたが今回は直さないこと・開発者の手順

- 既存の公開関数の中に、名前が `_` で終わらず認可を自分で持たないもの（例 `excludeOtherReviewsBatch`）がある。Web アプリと実行 API の公開範囲が `MYSELF` なので、今はデプロイした本人しか呼べない。スタッフが使うようになる話（メモ staff-access-k-w1）が出たら、まとめて見直す。
- `forceReleaseLease` は顧客の管理者一覧（`customer.admins`）だけを見るので、オーナーが一覧に居ないと外せない（`webAppRecoverStuckFile` も同じ）。この機能は使わない。
- 開発者用の `opsReleaseStalledLeases`・`opsRecoverStuckFiles` は、取り込み直しのリース（`runId` が `RI_`）も「止まったリース」として外す（§1 の 7）。1.2 の順番ではそれでも壊れない（S7）が、**作業中の印（`CARD_REIMPORT_PENDING:` のキー）がある間は、これらを走らせない**。走らせたら、画面の［取り込み直しの続き］で終わらせる。
- 作業中の印は、設定の一覧（`96` の設定の報告）に「無視したキー」として出る。異常ではない。
- 取り込み直しのリース（`runId` が `RI_`）は心拍が更新されないので、印がある間はメニューの健康診断（`96`）で「停滞」と出る（2026-12-22 の監査の気づき）。これを見て `opsReleaseStalledLeases`・`opsRecoverStuckFiles` を走らせない。画面の［取り込み直しの続き］で終わらせる。健康診断で `RI_` のリースを別の言葉で出すのは、後の候補。
- 取り込み直しの実行中（サーバーの返事を待つ 20〜30 秒）に、待っていることがわかる表示を出す（2026-12-23 受入での利用者の声）。今は `formatSetBusy(true)` でボタンが灰色になるだけ。
- **印が `REIMPORT_PENDING_BROKEN` になったときの手順（開発者）**: (1) 印の JSON と `lastCode` を Script Properties で読む。(2) 印の `tx` の取引ログの行・取引インデックス・転記先（ID で探す）・処理ログの状態を読み、どこまで進んだかを確かめる。(3) 足りない書込を手で補うか、元に戻す。(4) 印のキーを消し（`deleteProperty`）、`runId` が印の `opId` のリースを `releaseLeaseById` で外す。(5) 何をしたかを PROGRESS.md に書く。

## 13. レビュー（Opus 5.5 xhigh 2026-12-20）への対応

| # | 重さ | 指摘の要旨 | 扱い |
|---|---|---|---|
| H1 | High | 「取引ログは生きているのに行は空けた」途中の形を、開発者用の関数が外しうるリースだけで守っている。外された後に要確認を確定すると、ほかの取引に使われた行へ書く | 直した: 順番を LOG → ROWS に変えた（取引・要確認を先に無効にし、行は ID で探して後で消す）。書く段階ごとに `assertLeaseHeldForWrite`。開発者用の関数は印がある間は走らせないと §12 に書いた（§5・S7・T29） |
| M1 | Medium | 読み返しは、消す直前の人の並べ替えを見つけられない | 直した: 消した後に同じロックの中で転記先を読み直し、自分の ID が残っていない・ほかの ID が消えていないことを確かめる（`DESTINATION_ROW_MOVED`。S5・§5.10 の 7・T30） |
| M2 | Medium | 人が対象外にした取引は、取り込み直すと聞かれずに記帳されうるのに「もう一度聞かれる」と書いている | 直した: `reviewerExcluded` を数えて別の文で知らせ、受入で確かめる（§1 の 10・§5.3 の 5・§6.2・§9 の 3） |
| M3 | Medium | テスト表の食い違い（T12 の `batchUpdate` の回数・T13 の監査の行数・T14 の停止点・閾値は 600 秒） | 直した（T12・T13・T14・T22・§1 の 6） |
| L1 | Low | `ALREADY_DONE` を状態と取引の数だけで決めている | 直した: HASH の後の処理ログの runId を印に持ち、runId の変化か内容ハッシュで決める。runId が同じで取引があれば BROKEN（§5.11・§5.12 の 2・T21） |
| L2 | Low | `batchUpdate` が丸ごと書かれる前提に頼っている | 直した: 有効のまま J だけ `CANCELED` も受け入れる（§5.9 の 2・T19） |
| L3 | Low | ロックの時間切れでもリースの衝突に見える | 直した（§5.7 F2・T22） |
| L4 | Low | 時間を部品の中から数えている | 直した: 入口で時刻を取って渡す。予算を 3 分・4 分に下げた（§5.1・§6.1・T31） |
| L5 | Low | 実装者が迷う所（続きの時の実行者・時計・画面の変数名・`STATE_CHANGED` の中身・`request` が `null`・印を書く場所） | 直した（§5 の頭・§5.2・§5.3 の 2・§5.6・§6.1・§6.2） |
| L6 | Low | 文の誤り（改名状態は 32 列目・1 件の範囲の数・S2 の例外の漏れ） | 直した（§1 の 13・§5.1・§5.9・S2） |
| L7 | Low | 印の大きさは文字でなくバイト・形の確かめの不足・消す列を毎回作り直している | 直した: バイトで測る・確かめを足す・`cols` を印に持ち、変わっていれば BROKEN（§5.2・C5・T20） |
| L8 | Low | `FAILED_MAX_RETRY` でも「少し後で外れます」と出る | 直した（§6.2・T25） |
| L9 | Low | C・G が数と文字で違うだけで手直しに数える | 直した（§5.3 の 8・T1） |
| L10 | Low | 印が設定の報告に出る・BROKEN の手順が無い | 直した（§12） |
