# クレカ明細: 勘定科目 CSV からカードフォルダを用意する 仕様 1.1

- 2026-12-26 1.1: 監査（C0・H0・M3・L9）を受けた直しを §15 に足した。ほかの節と食い違うところは §15 が勝つ。
- 2026-12-26 起こした。同じ日に利用者が 1.0 を了解した。発端: 新しく登録した顧客がまだ明細を入れておらず、カードのフォルダが全部「〇〇〇カード」という初期名のまま。対応（カードフォルダ → freee のカード名）はフォルダの**名前**で覚えるので、同じ名前が何個もあると設定できない。
- 利用者の決定（2026-12-26）:
  1. 「設定」→「freee のカード名」の画面で、勘定科目 CSV のカード候補から**人が選んだものだけ**を用意する（候補には「未払金」そのものなど、カードでない科目も入るため）。
  2. 初期名のままで中が空のフォルダは**名前を変えて**使う。足りない分は**新しく作る**。
  3. 用意したフォルダの対応（フォルダ → freee のカード名）も一緒に保存する。
  4. フォルダは消さない。余った「〇〇〇カード」はそのまま残す。
  5. 変える前に、何をどう変えるかを確認の窓に出す。
  6. 「インポート」という名前のフォルダも、「インポートシート」と同じように読み飛ばす。
- Claude の判断（利用者に伝える）:
  - 「中が空」は、**中のどの深さにもファイルが 1 つも無い**こと。空のフォルダだけが入っているものは「空」とみなす（雛形に月別の空フォルダがあっても名前を変えられるように）。
  - 候補は最初、全部チェックなし。
  - 同じ名前のフォルダがもうある候補は選べない。その対応は、今ある表と［保存する］で決める。
- リスク: 高（顧客に見える Drive のフォルダ名を変える・フォルダを作る・記帳の B1 に入る対応を書く）。監査は Opus 5.5 xhigh。
- 実装は worktree の go-job（OpenCode + Go）。Claude はコード・テストを書かない。
- パスは `クレカ明細自動仕訳/` から。もとの仕様: `work/spec_freee_card_names.md`・`work/spec_card_subfolders.md`。
- 実在の顧客名・顧客 ID・Drive の ID・カード名を、仕様・コード・テストに書かない（リポジトリは公開）。

## 1. 今の仕組み（2026-12-26 に main `3a58788` で確かめた）

1. CSV と対応は、マスターのタブ「freeeカード科目」に顧客ごとに 1 行ある（`src/47_FreeeCardNames.gs`）。候補は、表示名（決算書）が `未払金` の勘定科目名の全部。
2. 対応の鍵は、フォルダ名の前後の空白を外したもの（`freeeCardNamesFolderKey_`）。同じ名前のフォルダは画面で 1 行にまとまる。
3. 画面を開くと、候補のうち照合の鍵（`freeeCardNamesNameKey_`＝NFKC・空白なし・英小文字）がフォルダ名と同じものが**ちょうど 1 つ**なら、選んだ状態で出る（`suggestion`）。保存は［保存する］を押したとき。だから、フォルダだけできて対応の保存に失敗しても、開き直して［保存する］で直せる。
4. `freeeCardNamesSave_(auth, customer, changes, expectedVersion)` は、フォルダが今あること・候補にあること・版を確かめ、監査を先に書いてから 1 行を書き、読み返す。自分でロックを取る。
5. **`withScriptLock_` は入れ子にできない**（`src/01_DataAccessCore.gs`）。ロックの待ちは最長 60 秒で、取れなければ `LEASE_CONFLICT` の例外。取込・確定も同じロックを使うので、長く持ってはならない。
6. カードフォルダの ID は、名前を変えても変わらない。ファイルの状態・取引は ID で引くので、空のフォルダの改名は記帳の記録に影響しない。
7. 読み飛ばすフォルダ名は `src/00_Config.gs` の `IGNORED_SOURCE_FOLDER_NAMES_`（今は `インポートシート` だけ）。`isIgnoredSourceFolderName_` が全体の一致で比べ、取込の走査・カードの一覧・ファイルの一覧・この設定の画面・`97` の診断が使う。
8. Web アプリはデプロイした本人の権限で動き、Drive の権限はもうある。`appsscript.json` は変えない。

## 2. 作るもの・触る範囲

| ファイル | 変えること |
|---|---|
| `src/49_FreeeCardFolders.gs`（新規） | §4〜§6 の部品 |
| `src/80_WebApp.gs` | 入口 2 つ（§7） |
| `src/00_Config.gs` | `IGNORED_SOURCE_FOLDER_NAMES_` に `'インポート'` を足す（§8） |
| `src/81_WebAppUi.html` | §9 の画面 |
| `test/gas-stubs.js` | フォルダの `setName` と失敗の差し込み（§10.1） |
| `test/kw26-ui-helpers.js` | 入口の名前の一覧に 2 つ足す |
| `test/freee-card-folders.test.js`・`test/freee-card-folders-ui.test.js`（新規） | §10 |
| `test/card-subfolders.test.js` | csf 1 の `インポート` を「読まない」の側へ移すだけ |
| `test/webapp-settings-load.test.js` | wsl 5 の入口の数を 38 → 40 にするだけ（題名も。1.0 の実装で見つけた） |

ほかの `src` は変えない（`47` も 1 行も変えない）。既にあるテストの期待値は、上の csf 1・wsl 5 のほかは変えない。

## 3. 安全の条件（すべてテストで確かめる）

- **S1** Drive に対してするのは、明細フォルダ直下のフォルダの**改名**と、直下への**フォルダの作成**だけ。消さない・動かさない・ゴミ箱に入れない・共有を変えない・ファイルには触らない。
- **S2** 改名するのは、(a) 今も明細フォルダの直下にあり、(b) 名前が今も初期名（§4.1）で、(c) ゴミ箱になく、(d) 中のどの深さにもファイルが無いフォルダだけ。改名の**直前に**同じロックの中で確かめ直す。確かめられない（例外・深さの上限）ときは改名しない。
- **S3** 同じ照合の鍵のフォルダがあれば、改名も作成もしない。作る直前にも確かめる。
- **S4** 名前に使うのは、保存済みの CSV の候補にある勘定科目名だけ。画面から来たフォルダ ID・フォルダ名は使わない。
- **S5** 確認の窓で見せた計画と、実行の時の計画が違えば、何も変えずに `CHANGED_SINCE_PREVIEW`。
- **S6** 下見（Preview）は、入口の共通の処理のほか何も書かない。
- **S7** 始めの監査が書けなければ、Drive を変えない。
- **S8** 対応を保存するのは、改名・作成を読み返して確かめ、改名の後も空だったフォルダだけ。今ある対応は、ほかの鍵のものを変えない。
- **S9** 途中で止まっても、もう一度行えば続きからできる。二重にフォルダを作らない。どこまでできたかを画面に出す。
- **S10** オーナーだけ（`authorizeOwner`）。有効な顧客だけ。
- **S11** ロックは 1 つのフォルダごとに取り直す。入れ子にしない。
- **S12** `Logger.log` にカード名・フォルダ名・ID を出さない（コードと件数だけ）。

## 4. 部品 `src/49_FreeeCardFolders.gs`

関数はすべて名前の末尾を `_` にする（画面から直接呼べないように）。

### 4.1 定数と小さな関数

```js
var FREEE_CARD_FOLDERS_MAX_ITEMS_ = 50;          // 1 回に選べる数
var FREEE_CARD_FOLDERS_BUDGET_MS_ = 240000;      // 新しい 1 件を始めてよい時間
var FREEE_CARD_FOLDERS_PLACEHOLDER_ = /^[〇○◯]+カード$/;   // U+3007・U+25CB・U+25EF
```

- `freeeCardFoldersIsPlaceholder_(name)`: `freeeCardNamesNameKey_(name)` が `FREEE_CARD_FOLDERS_PLACEHOLDER_` に当たれば `true`。「〇〇〇カード」「○○ カード」は当たる。「〇〇〇カード2」「〇〇〇カード のコピー」「〇〇銀行カード」「カード」は当たらない。
- `freeeCardFoldersLive_(customer)`: 明細フォルダの直下のフォルダを `[{folder, folderId, folderName, folderKey, nameKey}]` で返す。`isTrashed()` が `true` のものと `isIgnoredSourceFolderName_` のものを除く。並びは `freeeCardNamesCardFolders_` と同じ（名前、同じなら ID）。例外は外へ投げる。
- `freeeCardFoldersHasNoFiles_(folder)`: 中を幅優先でたどり、ファイル（ショートカットも）が 1 つでもあれば `false`。**ゴミ箱のファイルも、読み飛ばす名前のフォルダの中も数える**（安全側）。訪ねた ID を覚えて輪を避ける。`SOURCE_FOLDER_MAX_DEPTH_` より深いフォルダが残れば `false`。例外が出たら `false`。

### 4.2 `freeeCardFoldersParseNames_(accountNames, candidates)`

- 配列でない・0 件・50 件より多い・文字でない要素がある・同じ名前が 2 つ・候補に無い名前がある → `{ok: false, code: 'SELECTION_INVALID'}`。
- 通れば `{ok: true, names}`。`names` は**候補の順**に並べ直したもの。

### 4.3 `freeeCardFoldersPlan_(customer, row, names)`（読むだけ）

`row` は `freeeCardNamesRowFor_` の返り値。戻り値は `{items, renameCount, createCount, skipCount, placeholdersLeft, token}`。

1. `live = freeeCardFoldersLive_(customer)`。
2. `names` を順に見て、1 件ずつ次の上から決める。

| 条件 | action | reason |
|---|---|---|
| 候補の**全体**に、照合の鍵が同じ名前が 2 つ以上ある（全角と半角だけの違いなど） | `SKIP` | `AMBIGUOUS_NAME` |
| 名前が初期名、または読み飛ばす名前 | `SKIP` | `NAME_UNUSABLE` |
| `live` に照合の鍵が同じフォルダがある | `SKIP` | `FOLDER_EXISTS` |
| `live` のどれかの `folderKey` に、この名前が対応として保存済み | `SKIP` | `MAPPED_ELSEWHERE`（`folderName` にそのフォルダ名） |
| 空の初期名フォルダが残っている | `RENAME` | — |
| それ以外 | `CREATE` | — |

3. 空の初期名フォルダは `live` の順に使う。中を調べる（`freeeCardFoldersHasNoFiles_`）のは、`RENAME` に要る数がそろうまで。中にファイルがあったものは飛ばして次を見る。
4. 1 件の形: `{accountName, action, folderId, folderName, reason}`。`RENAME` の `folderId`・`folderName` は今のもの。無い欄は `null`。
5. `placeholdersLeft` ＝ `live` の初期名フォルダの数 − `renameCount`（中が空でないものも数える）。
6. `token` ＝ `sha256Hex(utf8Bytes(JSON.stringify([customerId, sourceFolderId, row.version, items の [accountName, action, folderId, reason]])))`。

## 5. 下見 `freeeCardFoldersPreview_(auth, customer, accountNames, expectedVersion)`

1. `freeeCardNamesVersionOk_(expectedVersion, 1)` でなければ `STALE`。
2. `row = freeeCardNamesRowFor_(customer.customerId)`。無ければ `NO_CSV`。`row.version !== expectedVersion` なら `STALE`。
3. §4.2 → §4.3。
4. `renameCount + createCount === 0` なら `{ok: false, code: 'NOTHING_TO_DO', detail: {items}}`。
5. `{ok: true, version, token, renameCount, createCount, skipCount, placeholdersLeft, items}` を返す。`items` から `folderId` は外す。

ロックは取らない。

## 6. 実行 `freeeCardFoldersRun_(auth, customer, accountNames, expectedVersion, token)`

1. `startedAt = apiClockNow_()`。§5 の 1〜4 をもう一度行う。`token` が文字でない、または作り直したものと違えば `{ok: false, code: 'CHANGED_SINCE_PREVIEW'}`。
2. **始めの監査**: `withScriptLock_` の中で行を読み直し、版が違えば `STALE`。`appendAuditRowsUnlocked_` で 1 行書いて `SpreadsheetApp.flush()`。失敗は `REQUIRED_LOG_WRITE_FAILED` の例外（`makeCatalogError_`）。
   - `type: 'FREEE_CARD_FOLDERS'`、`targetType: 'CUSTOMER'`、`targetId`・`customerId`＝顧客 ID、`before: {version, items: RENAME の [{folderId, folderName}]}`、`after: {phase: 'START', items: RENAME と CREATE の [{accountName, action, folderId}]}`、`reason: 'WEBAPP'`。
3. `RENAME`・`CREATE` の 1 件ずつ:
   1. 始める前に `apiClockNow_() - startedAt > FREEE_CARD_FOLDERS_BUDGET_MS_` なら、残り全部を `NOT_DONE`・`TIME_BUDGET` にして 4 へ。
   2. `withScriptLock_(function() { return freeeCardFoldersApplyItem_(customer, item); })`。
   3. 例外なら、その件を `FAILED`（reason は `error.code` が `LEASE_CONFLICT` なら `LOCK_BUSY`、ほかは `DRIVE_ERROR`）、残り全部を `NOT_DONE`・`STOPPED` にして 4 へ（権限が無いなどは、次も同じ失敗になるため）。
4. **対応の保存**: `status === 'DONE'` の件があれば、**ロックの外で** `freeeCardNamesSave_(auth, customer, changes, expectedVersion)` を 1 回。`changes` は `[{folderName: accountName, accountName: accountName}]`。
   - `ok` → `mapping: {status: 'SAVED', changed}`。`ok` でない・例外 → `mapping: {status: 'FAILED', code}`（例外は外へ投げない。Drive はもう変わっているため）。`DONE` が 0 件 → `{status: 'NONE'}`。
5. **終わりの監査**: `withScriptLock_` の中で 1 行。`after: {phase: 'END', items: [{accountName, action, folderId, status, reason}], mapping}`、`before: ''`。書けなければ投げずに `auditIncomplete: true`。
6. `{ok: true, items: [{accountName, action, status, reason, folderName}], mapping, placeholdersLeft, auditIncomplete}` を返す。`items` は `SKIP` も含む（`status: 'SKIPPED'`）。`placeholdersLeft` は計画の値に、改名できなかった `RENAME` の数を足す。

### 6.1 `freeeCardFoldersApplyItem_(customer, item)`（ロックの中で呼ぶ）

1. `live` を読み直す。照合の鍵が `item.accountName` と同じフォルダがあれば `SKIPPED`・`FOLDER_EXISTS`。
2. `RENAME`:
   1. `live` から `item.folderId` を探す。無い・初期名でない → `SKIPPED`・`TARGET_CHANGED`。
   2. `freeeCardFoldersHasNoFiles_` が `false` → `SKIPPED`・`NOT_EMPTY`。
   3. `folder.setName(item.accountName)`。
   4. `DriveApp.getFolderById(item.folderId).getName()` が同じ文字でなければ `FAILED`・`VERIFY_FAILED`。
   5. もう一度 `freeeCardFoldersHasNoFiles_`。`false` なら `FAILED`・`FILLED_DURING_RENAME`（確かめと改名の間に顧客がファイルを入れた。名前は戻さない。対応は保存しない。画面で知らせて人が見る）。
   6. `DONE`。
3. `CREATE`: `DriveApp.getFolderById(customer.sourceFolderId).createFolder(item.accountName)` → `getFolderById(新しい ID).getName()` が同じ文字なら `DONE`、違えば `FAILED`・`VERIFY_FAILED`。できた ID を監査用に返す。
4. 戻り値は `{status, reason, folderId}`。

止まり方のまとめ（S9）:

| 止まった所 | 残る形 | 直し方 |
|---|---|---|
| 始めの監査 | 何も変わっていない | もう一度押す |
| 途中の 1 件 | 済んだ分だけ改名・作成済み | もう一度選んで押す（済んだ分は `FOLDER_EXISTS` で選べない） |
| 強制終了（6 分） | 同上。対応は未保存 | 開き直すと同じ名前が選ばれて出る →［保存する］ |
| 対応の保存 | フォルダはできている | 同上 |

## 7. 入口 `src/80_WebApp.gs`

`webAppFreeeCardNamesSave` の下に、同じ形（`webAppInvoke_` → `authorizeOwner('WEBAPP:freeeカード名')` → `loadSettingsFromProperties()` → `getCustomerById` → 有効でなければ `CUSTOMER_INACTIVE` → `FREEE_CARD_TABLE_INVALID` は `TABLE_INVALID`）で 2 つ足す。

- `webAppFreeeCardFoldersPreview(customerId, accountNames, expectedVersion)`
- `webAppFreeeCardFoldersRun(customerId, accountNames, expectedVersion, token)`

## 8. 「インポート」を読み飛ばす

`IGNORED_SOURCE_FOLDER_NAMES_` を `['インポートシート', 'インポート']` にする。比べ方は変えない（全体の一致だけ。`インポート2`・`インポート済み` は今までどおり読む）。

- **全顧客に効く。**明細フォルダの下のどの段でも、この名前のフォルダの中は読まない。
- 中に取り込み済み・要確認のファイルがあると、画面から扱えなくなる。**本番に入れる前に確かめる**（§12 の 2）。
- 「インポート」に対応を保存していた顧客では、「今の明細フォルダに無いカードフォルダの対応」に出る。記帳には使われない。

## 9. 画面 `src/81_WebAppUi.html`

### 9.1 形

`freee-card-csv-section` と `freee-card-map-section` の間に足す。今の「3. カードフォルダと freee のカード名」は「4. …」にする。

```html
<section id="freee-card-folders-section" class="settings-step" aria-labelledby="freee-card-folders-heading" hidden>
  <h3 id="freee-card-folders-heading" class="subheading">3. カードのフォルダを用意する</h3>
  <div class="muted">この顧客が使っているカードを選んでください。初期名（〇〇〇カード）のままの空のフォルダは、選んだカードの名前に変えます。足りない分は新しく作ります。「未払金」など、カードでない科目は選ばないでください。</div>
  <div class="action-row">
    <button id="freee-card-folders-all" type="button" class="button">すべて選ぶ</button>
    <button id="freee-card-folders-none" type="button" class="button">すべて外す</button>
  </div>
  <div id="freee-card-folders-list" class="settings-list"></div>
  <div id="freee-card-folders-hint" class="muted"></div>
  <div class="action-row">
    <button id="freee-card-folders-run" type="button" class="button primary" disabled>フォルダを用意する</button>
  </div>
</section>
```

新しい id は `el` の一覧に足す。文字は全部 `textContent`。

### 9.2 状態と描画

- `state.freeeCardFolderPicks`（`Set`。勘定科目名）。`loadFreeeCardStart` と `resetFreeeCardState` で空にする。
- `freeeCardFolderStateFor(name)`: 照合の鍵は `registrationNameKey(x).toLowerCase()`。
  - 同じ鍵のフォルダがある → `{selectable: false, text: 'フォルダがあります'}`
  - `savedAccountName === name` のフォルダがある → `{selectable: false, text: '「（フォルダ名）」に対応済みです'}`
  - それ以外 → `{selectable: true, text: ''}`
- `renderFreeeCardFolders()` を `renderFreeeCard()` から呼ぶ。CSV があり候補が 1 件以上のときだけ節を出す。候補を CSV の順に 1 行ずつ、`label` の中のチェックボックス＋名前＋（あれば）灰色の文で出す。選べない行はチェックなし・`disabled`。
- 作業中（`freeeCardBusy > 0 || freeeCardMutating`）は全部 `disabled`。
- 下の表に**人が変えてまだ保存していない所**（`state.freeeCardSelections` か `state.freeeCardRemovals` が空でない）があれば、ボタンを `disabled` にし、`hint` に「下の表に、まだ保存していない変更があります。先に［保存する］を押してください。」。自動で出た提案だけなら止めない。
- そのほかの `hint`: 選んだ数が 0 →「カードを選んでください。」、1〜50 →「N 件を選んでいます。」、50 超 →「1 回に選べるのは 50 件までです。」（ボタンは `disabled`）。
- 「すべて選ぶ」は選べる行だけを選ぶ。

### 9.3 押したとき `prepareFreeeCardFolders()`

1. 作業中・未保存の変更あり・0 件・50 件超なら何もしない。顧客 ID・世代・版・選んだ名前（候補の順）を先に決めておく。
2. `freeeCardMutating = true`・`freeeCardSetBusy(1)` → `webAppFreeeCardFoldersPreview` に `[customerId, names, version]`。返ったら作業中を戻す（`finally`）。失敗は `showNotice(…, 'error')` で終わる。
3. `formatConfirm('カードのフォルダを用意する', 文)`。文は:

```
（顧客名）の明細フォルダを、次のように変えます。顧客にも見えるフォルダです。

名前を変える（N 件）
・〇〇〇カード → （カード名）
新しく作る（N 件）
・（カード名）
変えない（N 件）
・（カード名）：（理由）

freee のカード名の対応も一緒に保存します。
初期名のまま残るフォルダ：N 個（消しません）
```

   0 件の見出しは出さない。
4. 取り消し、または窓の間に顧客・世代・版が変わった・ほかの作業中になったら、サーバーを呼ばずにやめる（`uploadFreeeCardCsv` と同じ）。
5. もう一度作業中にして、`webAppFreeeCardFoldersRun` に `[customerId, names, version, token]`。
6. `ok` なら、先に `loadFreeeCardStart(customerId)` で読み直し、その後に知らせを出す。
   - 全部 `DONE`（`SKIPPED` は計画の `SKIP` だけ）で `mapping.status === 'SAVED'`・`auditIncomplete` でない → `success`「カードのフォルダを用意しました（名前の変更 N 件・新しく作成 N 件）。freee のカード名の対応も保存しました。」
   - それ以外 → `warning`「カードのフォルダの用意が、途中までになりました（済み N 件・できなかったもの N 件）。」＋明細に、できなかった件「（カード名）：（理由）」。`mapping.status === 'FAILED'` なら明細に「対応を保存できませんでした。下の表を確かめて［保存する］を押してください。」、`auditIncomplete` なら「監査ログの終わりの記録を書けませんでした。」。
   - `取込・記帳` で同じ顧客を選んでいれば（現金だけの顧客を除く）`loadFolders(state.selectedCustomerId, state.viewGeneration)` を呼び、カードの一覧を新しくする。
7. `ok` でない・例外 → `error` の知らせ。例外（通信が切れたなど）のときは、変わったかもしれないので `loadFreeeCardStart` で読み直してから知らせる。

### 9.4 文言

`TEXT.freeeCard.codes` に足す:

| code | 文 |
|---|---|
| `SELECTION_INVALID` | 選んだカードを確かめられませんでした。顧客を選び直してください。 |
| `NOTHING_TO_DO` | 用意するフォルダがありません（選んだカードは、もうフォルダがあるか、作れない名前です）。 |
| `CHANGED_SINCE_PREVIEW` | 確認の後に明細フォルダの中が変わったため、何も変えませんでした。もう一度押してください。 |

理由は `TEXT.freeeCard.folderReason(reason, folderName)`:

| reason | 文 |
|---|---|
| `AMBIGUOUS_NAME` | よく似た名前の勘定科目が 2 つ以上あります |
| `NAME_UNUSABLE` | フォルダの名前に使えません |
| `FOLDER_EXISTS` | 同じ名前のフォルダがもうあります |
| `MAPPED_ELSEWHERE` | 「（フォルダ名）」に対応済みです |
| `TARGET_CHANGED` | フォルダの名前が先に変わっていました |
| `NOT_EMPTY` | フォルダにファイルが入っていました |
| `FILLED_DURING_RENAME` | 名前を変えている間にファイルが入りました。中を確かめてください |
| `VERIFY_FAILED` | 変わったかを確かめられませんでした |
| `LOCK_BUSY` | ほかの処理が動いていました。少し待ってからもう一度押してください |
| `DRIVE_ERROR` | Google ドライブの操作に失敗しました |
| `TIME_BUDGET`・`STOPPED` | まだ行っていません。もう一度押してください |
| ほか | できませんでした（コード：…） |

## 10. テスト

値は全部架空。既にある `freee-card-names.test.js`・`freee-card-names-ui.test.js` の世界の作り方をまねる。

### 10.1 代役（`test/gas-stubs.js`）

- フォルダに `setName(name)` を足す（名前を変え、`recordDrive('renameFolder', id, {name})`）。`DRIVE_WRITE_OPS_` に `'renameFolder'` を足す。
- `setFolderMutationFailure(op, spec)`: `op` は `rename`・`create`。`spec` は `{onCall, mode}` で、`mode` は `before`（変えずに投げる）・`after`（変えてから投げる）・`ignore`（投げずに名前を変えない／別の名前で作る）。`reset()` で消える。
- 計画と 1 件の間・改名と確かめの間に、フォルダやファイルを足すのは、今ある口 `gas.stubs.onDriveOp(fn)`（Drive の操作のたびに呼ばれる）で行う。

### 10.2 サーバー（`test/freee-card-folders.test.js`）

- **fcf 1** 初期名の判定: §4.1 の当たる例・当たらない例。
- **fcf 2** 空の判定: 空／空の子フォルダだけ → `true`。直下・孫・読み飛ばす名前のフォルダの中・ゴミ箱のファイル・ショートカット・深さの上限・例外 → `false`。
- **fcf 3** 計画: 初期名 2 個（空）と候補 3 件 → 改名 2・作成 1、候補の順、`placeholdersLeft` 0。
- **fcf 4** 計画: 初期名 3 個のうち 1 個にファイル → それを使わない・`placeholdersLeft` に数える。
- **fcf 5** 計画の `SKIP` 4 種。`MAPPED_ELSEWHERE` に `folderName`。今は無いフォルダに残った古い対応は `MAPPED_ELSEWHERE` にしない。
- **fcf 6** ゴミ箱の初期名フォルダは改名しない。ゴミ箱の同名フォルダは `FOLDER_EXISTS` にしない。
- **fcf 7** 下見は Drive もシートも監査も書かない（S6）。`items` に `folderId` が無い。
- **fcf 8** 選び方の誤り（§4.2 の全部）・`NO_CSV`・`STALE`・`NOTHING_TO_DO`。
- **fcf 9** 実行の成功: フォルダ名・ID が変わらない（改名）・作成・対応・版 +1・監査が START → `FREEE_CARD_MAPPING` → END。余った初期名フォルダが残る。Drive の書込は `renameFolder`・`createFolder` だけ（S1）。
- **fcf 10** 今ある別の対応は変わらない（S8）。鍵が同じ古い対応（フォルダは無い）は新しい値に変わる。
- **fcf 11** 下見の後に、フォルダが増えた・初期名フォルダにファイルが入った・版が変わった → 何も変えない（S5）。`token` が空・でたらめでも同じ。
- **fcf 12** 始めの監査が書けない → Drive の書込 0（S7）。
- **fcf 13** 計画の後・1 件目のロックの前に、同名フォルダができた → `SKIPPED`・`FOLDER_EXISTS`。初期名フォルダの名前が変わった → `TARGET_CHANGED`。ファイルが入った → `NOT_EMPTY`。ほかの件は進む。
- **fcf 14** 改名の直後にファイルが入る → `FILLED_DURING_RENAME`・対応を保存しない。
- **fcf 15** 2 件目の改名・作成で例外（`before`・`after`）→ 1 件目は `DONE` で対応も保存、2 件目 `FAILED`、3 件目 `NOT_DONE`・`STOPPED`。もう一度下見 → 実行して、フォルダが二重にならない（S9）。
- **fcf 16** 名前が変わっていない（`ignore`）→ `VERIFY_FAILED`・対応を保存しない。
- **fcf 17** 時間切れ（時計を差し替え）→ 残りが `TIME_BUDGET`。済んだ分の対応は保存。
- **fcf 18** ロックが取れない → `LOCK_BUSY` で止まる。1 件ごとにロックを取り直し、入れ子にならない（S11）。
- **fcf 19** 対応の保存が `STALE`・例外 → `ok: true`・`mapping.status: 'FAILED'`。開き直すと `suggestion` に出る。
- **fcf 20** 終わりの監査が書けない → `ok: true`・`auditIncomplete: true`。
- **fcf 21** オーナーでない・有効でない顧客 → 2 つの入口とも拒み、Drive を読まない（S10）。
- **fcf 22** `Logger` に架空のカード名・フォルダ名・ID が出ない（S12）。
- **fcf 23** 「インポート」: カードの一覧・この画面・取込の走査に出ない。`インポート2` は出る。

### 10.3 画面（`test/freee-card-folders-ui.test.js`）

- **fcfu 1** CSV が無い・候補 0 件では節が出ない。候補の順に出て、最初は全部チェックなし・ボタンは押せない。
- **fcfu 2** フォルダがある候補・対応済みの候補は選べず、理由が出る。「すべて選ぶ」は選べる行だけ。
- **fcfu 3** 下見に 3 つの引数、実行に 4 つの引数（候補の順・版は数）。確認の窓の文が §9.3 のとおり。
- **fcfu 4** 取り消したら実行を呼ばない。窓の間に顧客が変わっても呼ばない。
- **fcfu 5** 成功の知らせ・読み直し。`取込・記帳` で同じ顧客を選んでいれば一覧も読み直し、別の顧客なら読み直さない。
- **fcfu 6** 途中までの知らせ（理由・対応の失敗・監査の失敗）。
- **fcfu 7** 未保存の変更があると押せない。提案だけなら押せる。
- **fcfu 8** 作業中は全部押せず、失敗・例外の後は戻る。例外の後は読み直す。
- **fcfu 9** 名前を HTML として解釈しない。
- **fcfu 10** 51 件選ぶと押せない。

### 10.4 わざと壊して赤になること

R1 改名の直前の空の確かめを外す（fcf 13）／R2 改名の後の確かめを外す（fcf 14）／R3 `token` を比べない（fcf 11）／R4 始めの監査の失敗を無視する（fcf 12）／R5 作る直前の同名の確かめを外す（fcf 13・15）／R6 `VERIFY_FAILED` でも対応を保存する（fcf 16）／R7 ゴミ箱を除かない（fcf 6）／R8 例外の後も続ける（fcf 15）／R9 初期名の決まりを `/カード$/` に緩める（fcf 1・5）／R10 対応の保存の例外を外へ投げる（fcf 19）／R11 画面で窓の後の確かめを外す（fcfu 4）／R12 子フォルダの中を見ない（fcf 2）。

## 11. 実装の歩

1. **第 1 歩（サーバー）**: §4〜§8・§10.1・§10.2・csf 1・`kw26-ui-helpers.js`。R1〜R10・R12。
2. **第 2 歩（画面）**: §9・§10.3。R11。
3. 監査（Opus 5.5 xhigh、差分と直接関わるコード）→ 直し → main へ取り込み → 全テスト。

## 12. 本番に入れる前と、受入

1. push の手順は今までどおり（前の本番と一致 → push → 一致 → タグ）。利用者の了解の後で行う。
2. **push の前に**、有効な顧客の明細フォルダの下に「インポート」という名前のフォルダがあるか、中にファイル（特に取り込み済み・要確認）があるかを、読むだけで調べる。あれば利用者に聞く。
3. 受入（利用者）:
   1. 発端の顧客を選ぶ。「インポート」が表に無い。カードの候補が並び、全部チェックなし。
   2. まず 1 件だけ選んで押す。確認の窓に「〇〇〇カード → （カード名）」と、残る数が出る。**改名でなく「新しく作る」と出たら、実行せずに知らせる**（初期名の丸の文字が §4.1 と違うか、中にファイルがある）。
   3. 実行 → ドライブでフォルダ名が変わり、表が「保存済み」になる。
   4. 残りのカードを選んで実行する。余った「〇〇〇カード」が残っている。
   5. 明細が届いた後の最初の記帳で、転記シートの B1 に freee のカード名が入る。

## 13. 今回はしないこと

- 余った「〇〇〇カード」を消す・ゴミ箱に入れる。
- 一度付けたカード名を元に戻すボタン（間違えたらドライブで名前を直し、表で選び直す）。
- 顧客を登録する前の画面でフォルダを作る。
- CSV からカードだけを自動で見分ける。
- 法人の顧客（登録がまだ個人だけのため）。

## 14. 記録

### 14.1 実装（2026-12-26、すべて go-job）

- 第 1 歩（サーバー・`3bb31f2`）: 関連テスト 121/121、R1〜R10・R12 は全部赤。
- 第 2 歩（画面・`78887f8`）: 関連テスト 165/165、R11 は赤。
- 第 3 歩（§15 の直し・`43a8913`）: 関連テスト 178/178、R13〜R17 は全部赤。
- 第 3 歩の後の全テスト（worktree）: 2835/2932。落ちた 97 件は全部、手元だけの固定データ（`test/fixtures/`）が worktree に無いことによる `ENOENT`。main へ取り込んだ後の全テストは `PROGRESS.md` に書く。

### 14.2 監査

- 1 回目（`9c47a7b..78887f8`）: C0・H0・M3・L9 → §15。
- 2 回目（直した所だけ、`78887f8..43a8913`）: C0・H0・M0・L2。§15.1〜§15.3 は全部直っている。S1〜S12 を弱めた所は無い。L2 件は §15.4 に記録した。

### 14.3 本番の調べ（§12 の 2、読むだけ、2026-12-26）

- 有効な顧客 5 件。直下の「インポート」は 2 件の顧客に 1 つずつ、どちらも中のファイルは 0。奥の階層に同じ名前のフォルダは無い。読み飛ばしても、取り込み済み・要確認のファイルは影響を受けない。
- 初期名の丸は U+3007 で、§4.1 の決まりに合う。

## 15. 監査（Opus xhigh、2026-12-26、`9c47a7b..78887f8`）と 1.1 の直し

監査は C0・H0・M3・L9。ほかの節と食い違うところは、この節が勝つ。

### 15.1 サーバー（`src/49_FreeeCardFolders.gs`）

1. **M3** 改名の直前に、名前とゴミ箱をもう一度見る。§6.1 の 2 の「空の確かめ」の**後**、`setName` の直前に `fresh = DriveApp.getFolderById(item.folderId)` を取り、`fresh.isTrashed() === true` か初期名でなければ `SKIPPED`・`TARGET_CHANGED`。改名は `fresh.setName(...)`。空の確かめは数秒かかることがあり、その間に顧客が付けた名前を上書きしないため。
2. **L4** `FREEE_CARD_FOLDERS_BUDGET_MS_ = 150000`（後ろにロックの待ちが最大 3 回・各 60 秒ある）。
3. **L5** 「調べられなかった」と「ファイルがある」を分ける。`freeeCardFoldersContentState_(folder)` を足し、`EMPTY`・`HAS_FILES`・`UNKNOWN`（例外・深さの上限）を返す。`freeeCardFoldersHasNoFiles_(folder)` は `=== 'EMPTY'` を返すだけにする（計画はこれを使う。今と同じ）。§6.1 では、改名の前が `HAS_FILES` → `SKIPPED`・`NOT_EMPTY`、`UNKNOWN` → `SKIPPED`・`CHECK_FAILED`。改名の後が `HAS_FILES` → `FAILED`・`FILLED_DURING_RENAME`、`UNKNOWN` → `FAILED`・`CHECK_FAILED`（どちらも対応は保存しない）。

### 15.2 画面（`src/81_WebAppUi.html`）

1. **M1** 実行を呼んでから結果の知らせを出し終わるまで（読み直しを含む）、`freeeCardMutating` と作業中の数を持ち続ける（顧客を選び直せない）。`try` / `finally` で必ず戻す。**実行を呼んだ後は、どの道でも知らせを出さずに終わらない。**それでも顧客・世代が変わっていたら、知らせの頭に「（顧客名）：」を付けて出す。
2. **M2** 実行の後に読み直した結果に、`savedAccountName === null` で `suggestion` が文字のフォルダが 1 つでもあれば、明細に「下の表に、まだ保存していない対応があります。確かめてから［保存する］を押してください。」を足し、知らせの種類は `success` でなく `warning` にする（成功の文はそのまま）。実行が例外のときも同じ明細を足し、その前に「どこまで進んだかは、下の表で確かめてください。」を足す（種類は `error` のまま）。`mapping.status === 'FAILED'` の文（§9.3）を出すときは、同じ意味の文を重ねない。
3. **L6** `取込・記帳` の一覧の読み直し（`loadFolders`）は `await` し、**その後に**結果の知らせを出す（一覧の失敗の知らせに上書きされない）。
4. **L7** 下見と実行の間、`hint` を「フォルダを調べています…」「フォルダを用意しています。数分かかることがあります。このままお待ちください。」にする（`state.freeeCardFolderPhase` ＝ `''`・`'PREVIEW'`・`'RUN'`）。
5. 文言を直す・足す（**L1・L3・L5**）:

| reason | 文 |
|---|---|
| `FILLED_DURING_RENAME` | 名前を変えている間にファイルが入りました。中のファイルがこのカードのものかを確かめるまで、下の表の対応を保存しないでください |
| `CHECK_FAILED` | 中にファイルが無いことを確かめられませんでした。中を確かめてください |
| `LOCK_BUSY` | ほかの処理が動いていました。少し待ってから、もう一度選んで押してください |
| `TIME_BUDGET`・`STOPPED` | まだ行っていません。もう一度選んで押してください |

### 15.3 テスト（足すもの）

- **fcf 24**（M3）空の確かめの間（`onDriveOp` の `listFiles`）に、顧客がフォルダの名前を変えた・ゴミ箱に入れた → `TARGET_CHANGED`。顧客の名前が残る。
- **fcf 25**（L5）改名の前・後で中を読めない → `CHECK_FAILED`、対応を保存しない。
- **fcf 26**（L9）違う名前の候補 51 件 → `SELECTION_INVALID`、50 件は通る。
- **fcf 27**（L9）全角・空白・大文字小文字だけ違う同名フォルダ → 計画でも 1 件の直前でも `FOLDER_EXISTS`。
- **fcf 28**（L9）計画の後・始めの監査のロックの中で版が変わった → `STALE`、Drive の書込 0・監査 0。
- fcf 9 の S1 の確かめを、`createFile`・`addEditor`・ゴミ箱・削除も含めて「`renameFolder`・`createFolder` 以外の書込の操作が記録に無い」にする（代役の `DRIVE_WRITE_OPS_` は変えず、`getDriveOps()` を見る）。
- **fcfu 11**（M1）実行の後の読み直しを遅らせる → その間は顧客を選べず、知らせが必ず出る。読み直しが失敗しても作業中が 0 に戻る。
- **fcfu 12**（M2）読み直した結果に未保存の提案 → `warning` と明細。例外の後も同じ。提案が無ければ今までどおり `success`。
- **fcfu 13**（L6・L7）一覧の読み直しが失敗しても結果の知らせが残る。作業中の `hint`。
- わざと壊す: R13 直前の名前の確かめを外す（fcf 24）／R14 読み直しの前に作業中を戻す（fcfu 11）／R15 未保存の提案を見ない（fcfu 12）／R16 計画の同名の比べ方を名前そのものにする（fcf 27）／R17 始めの監査のロックの中の版の確かめを外す（fcf 28）。

### 15.4 直さず記録すること

- **L2** ゴミ箱の同名フォルダがあると、画面では「フォルダがあります」と出て選べないことがある（表も同じ見え方。今ある `47` の一覧がゴミ箱を除かないため）。ゴミ箱を空にすれば選べる。
- **L8** 初期名「〇〇〇カード」そのものに対応を保存していると、残った初期名フォルダにもその対応が効く。初期名の行に対応を保存しないこと。
- 作ったばかりのフォルダが Drive の一覧にすぐ出ないと、対応の保存が全部失敗しうる（開き直して［保存する］で直る）。その直後の作り直しで二重になる恐れは、実物で起きたら考える。
- **2 回目の監査 L1** 用意と対応表の読み直しが済んだ後、左の一覧の読み直し（`webAppListFolder`）の返事が来ないと、結果の知らせが出ず、設定の画面が作業中のまま残る。画面を読み直せば戻り、ドライブと対応の中身には影響しない。直すなら、一覧を読み直す前と後の 2 回、同じ知らせを出す。
- **2 回目の監査 L2** 空の確かめの数秒の間に、顧客が空の初期名フォルダを明細フォルダの外へ移すと、外にあるそのフォルダの名前が変わり、同じ回の対応の保存が全部失敗する（表から保存し直せる）。空のフォルダなので害は小さい。直すなら、改名の直前に親も確かめる。
