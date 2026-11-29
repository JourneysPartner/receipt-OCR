# カードフォルダの中のフォルダを読む・「インポートシート」を読まない 仕様書

作成日：2026-11-29
版：1.0
読者：本仕様だけを読んで実装する実装者（AI を含む）。書いてあることは変えない。書いていないことは安全側（読まない・止める側）で決め、決めたことは全部報告する。
前提：ファイルの走査（`src/10_DriveScanner.gs`）・画面のサーバー側（`src/80_WebApp.gs`）・形式の登録（`src/19_FormatRegistration.gs`）・freee のカード名（`src/47_FreeeCardNames.gs`、`spec_freee_card_names.md`）・診断（`src/97_Ops.gs` の `opsDiagnoseCustomerFolder`）・明細の第 3 段（`spec_formats_phase3.md`）。

改訂履歴：
- 1.0（2026-11-29）：初版。利用者の決定（2026-11-29）：(1) カードフォルダの中の「家族カード」フォルダは、そのままで読めるようにする。(2) その明細は親のカードの明細として一緒に扱う（同じ一覧・同じ転記シート・同じ freee のカード名）。(3) 「インポートシート」フォルダは動かさないが、読まない。細部は Claude の判断（§9）。

**この仕様書と、実装・テストには、実在の顧客名・顧客 ID・Drive の ID・明細の中身（店名・金額・カード番号・名義人）・実在のカード会社のフォルダ名を書かない。**リポジトリは公開である。テストの値はすべて架空にする（例：`K9001`・`カードA`・`カードB`・`家族カード`・`架空ストア`）。「インポートシート」「家族カード」は一般の言葉なので書いてよい。

**危うさの区分：高。**どのファイルを取り込むか（記帳する・しない）を変える。§8 の安全の条件を、テストで 1 つずつ確かめる。

---

## 1. 何を作るか

### 1.1 背景（事実）

顧客の明細フォルダ（顧客マスターの `sourceFolderId`。以下「根」）の直下に、カードごとのフォルダ（以下「カードフォルダ」）がある。

- 取込の走査 `listFilesRecursively_`（`10`）は、根の下を何段でもたどる。ただしファイルに付ける `folderName`（カード名の取得元）は**ファイルのすぐ上のフォルダの名前**である。カードフォルダの中に「家族カード」フォルダがあると、その中のファイルの `folderName` は `家族カード` になる。
- 画面とその取込の入口は「カードフォルダ＝根の直下・ファイル＝カードフォルダの直下」を前提にしている。`80` の 7 か所と `19` の 2 か所が `folder.getFiles()`（直下だけ）で「このカードのファイル」を決めている。そのため、カードフォルダの中のフォルダにある明細は、画面の一覧に出ず、［記帳を実行］でも取り込まれない。
- 根の下に「インポートシート」という名前のフォルダがある。中身は明細ではない。今は画面のカードの一覧にカードとして出て、走査の対象にもなる。

### 1.2 本仕様がすること

1. **読まないフォルダの名前を決まりにする**（§2）。名前が「インポートシート」のフォルダは、根の下のどの段にあっても、取込の走査・画面のカードの一覧・画面のファイルの一覧・freee のカード名の欄・診断で、中に入らない。
2. **カードフォルダの中のフォルダにあるファイルを、そのカードのファイルとして扱う**（§3〜§5）。画面の一覧に出し、［記帳を実行］で取り込み、ファイルごとの操作（形式の確認・要修正・取込待ちへ戻すなど）もできる。転記シートと freee のカード名は、カードフォルダ（根の直下のフォルダ）のものを使う。
3. **`folderName`（カード名の取得元）を、根の直下のフォルダの名前にする**（§3.2）。
4. **画面のファイルの一覧に、中のフォルダの名前を小さく添える**（§6）。同じ名前のファイルを見分けるため。
5. **診断も読まないフォルダに入らない**（§7）。

### 1.3 変えないもの・しないこと

- 処理済みファイルの再走査（`getFileMetadataBatch`・`scanProcessedFilesForChange`）は、読まないフォルダも今までどおりたどる（§8 の S5。たどらないと、そこに登録済みのファイルが「無くなった」と見えるため）。
- ショートカットの扱い（ファイルを指すものは読む・フォルダを指すものはたどらない）は変えない。
- 「仕入れ専用」（ファイル名で決まる）・形式の判定・抽出・用途・転記・要確認の中身は変えない。
- `webAppFolderFile_` の引数と、今ある戻り値の項目は変えない。
- `59_CustomerRegistration.gs`・`02_CustomerMaster.gs`・`71_RunOrchestrator.gs`・`24_Parser_Generic.gs` は変えない。
- フォルダを動かす・名前を変える・消す処理は作らない（Drive への書込は 0 のまま）。
- `test/gas-stubs.js` は変えない（足りなければ止めて報告）。

---

## 2. 読まないフォルダの名前

### 2.1 定数（`src/00_Config.gs` の末尾に足す）

```
// 明細フォルダの下で、中を読まないフォルダの名前。
// 比べ方は sourceFolderNameKey_（NFKC・空白を全部除く）で、全体が一致したときだけ。
var IGNORED_SOURCE_FOLDER_NAMES_ = Object.freeze(['インポートシート']);
// 画面がカードフォルダの中をたどる深さの上限（カードフォルダ自身が 0）。
var SOURCE_FOLDER_MAX_DEPTH_ = 8;
```

### 2.2 関数（`src/10_DriveScanner.gs`。`listFilesRecursively_` の前に置く）

```
/**
 * フォルダ名を比べるための形にする。
 * @param {*} name
 * @return {string} NFKC にして、空白（半角・全角・タブ・改行）を全部除いた文字列。null・undefined は ''。
 */
function sourceFolderNameKey_(name)

/**
 * 中を読まないフォルダの名前か。
 * @param {*} name
 * @return {boolean}
 */
function isIgnoredSourceFolderName_(name)
```

`sourceFolderNameKey_` の処理：
1. `name === null || name === undefined` なら `''`。
2. `String(name).normalize('NFKC').replace(/[\s　]/g, '')` を返す。

`isIgnoredSourceFolderName_` の処理：
1. `key = sourceFolderNameKey_(name)`。`key === ''` なら `false`。
2. `IGNORED_SOURCE_FOLDER_NAMES_` の各要素を `sourceFolderNameKey_` に通したものと `key` が**全体で一致**すれば `true`、そうでなければ `false`。

例：`インポートシート`・`ｲﾝﾎﾟｰﾄｼｰﾄ`（半角カナ）・`　インポート シート `（空白入り）は `true`。`インポートシート2`・`インポートシート（旧）`・`インポート`・`家族カード`・`''`・`null`・`123` は `false`。例外は出さない。

---

## 3. 取込の走査（`src/10_DriveScanner.gs`）

### 3.1 `listFilesRecursively_(folderId, options)`

引数を 1 つ足す：`options`（省略可）。`options.skipIgnoredFolders === true` のときだけ、読まないフォルダに入らない。

処理（変わるところだけ）：
1. `var skipIgnored = Boolean(options) && options.skipIgnoredFolders === true;`
2. 待ち行列の要素を `{id, name, depth}` にする。最初は `{id: String(folderId), name: null, depth: 0}`。
3. 一覧の 1 件がフォルダのとき：
   - `skipIgnored && isIgnoredSourceFolderName_(file.name)` なら、待ち行列に入れない（中をたどらない）。
   - そうでなければ `{id: String(file.id), name: current.depth === 0 ? String(file.name || '') : current.name, depth: current.depth + 1}` を入れる。
4. 一覧の 1 件がファイルのとき：今までどおり `Object.assign({}, file, {folderName: current.name})`。

結果：`folderName` は、根の直下のファイルなら `null`（今と同じ）、カードフォルダの直下のファイルならカードフォルダの名前（今と同じ）、**カードフォルダの中のフォルダ（何段でも）のファイルなら、いちばん上のカードフォルダの名前**（今はすぐ上のフォルダの名前）。

訪問済みの記録（`visited`）・ページ送り・`driveListPage_` は変えない。深さの上限は足さない（今と同じ）。

### 3.2 呼び出し元

- `scanUnprocessedFiles`：`listFilesRecursively_(customer.sourceFolderId, {skipIgnoredFolders: true})` に替える。ほかは変えない。
- `getFileMetadataBatch`：**変えない**（`options` を渡さない）。

---

## 4. 画面のサーバー側（`src/80_WebApp.gs`）

### 4.1 新しい関数（`webAppDirectChildFolder_` の直後に置く）

```
/**
 * カードフォルダのファイル。中のフォルダ（読まない名前を除く）もたどる。
 * @param {!Folder} folder カードフォルダ（根の直下のフォルダ）
 * @return {!Array<{file: !File, subFolderPath: (string|null)}>}
 *   subFolderPath はカードフォルダの直下なら null、
 *   中のフォルダなら名前を ' / ' でつないだ文字列（例：'家族カード'、'家族カード / 旧'）。
 */
function webAppCardFolderEntries_(folder)

/** webAppCardFolderEntries_ の file だけの配列。 */
function webAppCardFolderFiles_(folder)
```

`webAppCardFolderEntries_` の処理：
1. `queue = [{folder: folder, path: [], depth: 0}]`、`visited = Object.create(null)`（フォルダの ID）、`seenFiles = Object.create(null)`（ファイルの ID）、`entries = []`。
2. `queue` が空になるまで先頭を取り出す（`shift`）。
   1. `id = String(current.folder.getId())`。`visited[id]` なら次へ。`visited[id] = true`。
   2. `webAppIteratorToArray_(current.folder.getFiles())` の各ファイルについて、`seenFiles` に無ければ `entries.push({file: file, subFolderPath: current.path.length ? current.path.join(' / ') : null})` して `seenFiles` に入れる。
   3. `current.depth >= SOURCE_FOLDER_MAX_DEPTH_` なら子はたどらない。
   4. `webAppIteratorToArray_(current.folder.getFolders())` から `isIgnoredSourceFolderName_(child.getName())` のものを除き、名前の昇順・同じなら ID の昇順に並べ、`{folder: child, path: current.path.concat([String(child.getName() || '')]), depth: current.depth + 1}` を `queue` の末尾に足す。
3. `entries` を返す。

例外は握りつぶさない（今の `folder.getFiles()` と同じく、呼び出し元へ出す）。**カードフォルダの直下しか無いとき、`entries` の中身と順は今の `webAppIteratorToArray_(folder.getFiles())` と同じになる**（増える Drive の呼び出しは、フォルダ 1 つにつき `getFolders()` 1 回）。

### 4.2 `webAppDirectChildFolder_(customer, folderId)`

ID が一致したフォルダの名前が `isIgnoredSourceFolderName_` で `true` なら、**返さず**、今と同じ `AuthorizationError('選択されたフォルダはこの顧客の直下にありません。')` を出す（読まないフォルダは、カードフォルダとして選べない）。ほかは変えない。

### 4.3 「このカードのファイル」を決めている 7 か所を替える

次の 7 か所の `webAppIteratorToArray_(folder.getFiles())` を `webAppCardFolderFiles_(folder)` に替える（変数名は今のまま。前後の処理は変えない）。行番号は 2026-11-29 の main のもの：

| 関数 | 行 | 何に使っているか |
|---|---|---|
| `webAppFormatContext_` | 52 | 形式の確認・試し読み・保存・要修正へ回す、の対象ファイルを引く |
| `webAppRequeueFormatFiles` | 92 | 再検査へ戻すファイルを引く |
| `webAppRecheckCustomerFixFile` | 159 | 要修正を取込待ちへ戻すファイルを引く |
| `webAppRecoverStuckFile` | 189 | 止まったファイルを取込待ちへ戻すファイルを引く |
| `webAppListFolder`（ファイルの一覧） | 442 | §4.4 |
| `webAppListDestinations` | 518 | このカードの転記先を引く |
| `webAppImportCall_`（`folderData`） | 984 | 取込の候補・待ちを、このカードのファイルに絞る `directFileIds` |

`webAppImportCall_` では `directFileIds` という名前はそのままでよい（中身が「このカードの全部のファイル」になる）。`folderData.folder` はカードフォルダのままなので、`webAppCardFolderNameSafe_(folderData.folder)`（転記シートの名前と freee のカード名）は**カードフォルダの名前**のままである ── ここは変えない。

**`80` に、ほかに「カードフォルダの直下だけ」を前提にした場所を見つけたら、直さずに止めて報告する。**

### 4.4 `webAppListFolder(customerId, folderId)`

- カードの一覧（`folderId` が空のとき）：`folders` から `isIgnoredSourceFolderName_(folderName)` のものを除く。並び順は今のまま。
- ファイルの一覧：
  1. `var entries = webAppCardFolderEntries_(folder);`
  2. `files = entries.map(function(entry) { var item = webAppFolderFile_(entry.file, stateByFileId, nowMs); item.subFolderPath = entry.subFolderPath; return item; })`。
  3. 最後の並べ替えを、(1) `subFolderPath` が `null` のものを先、(2) `subFolderPath` の昇順、(3) `fileName` の昇順、(4) `fileId` の昇順、にする。**全部が `null` のときは今と同じ順になる。**
  4. ほか（復旧できるかの印・形式不明の要確認・要修正と失敗の理由）は変えない。

### 4.5 `webAppCardFolderNamesByFileId_(customer, fileIds)`（要確認の一覧に出すカード名）

1. `folderNames`（根の直下のフォルダの ID → 名前）を作るとき、`isIgnoredSourceFolderName_` のフォルダは入れない。
2. ファイルごとに、今と同じく `DriveApp.getFileById(fileId).getParents()` を順に見て、`folderNames` にあれば、その名前を入れて終わる（**ここまでは今と同じ動き・同じ Drive の呼び出し回数**）。
3. 無かったとき**だけ**、上へたどる：
   1. `frontier` ＝ 手順 2 で見た親のうち、ID が `String(customer.sourceFolderId)` でないもの。`visited` に入れる。
   2. `depth = 1` から `SOURCE_FOLDER_MAX_DEPTH_` まで：`frontier` の各フォルダの `getParents()` を見て、`folderNames` にあればその名前を入れて終わる。無ければ、ID が根でなく `visited` に無い親を次の `frontier` にする。`frontier` が空になったら終わる。
4. 見つからなければ `null`（今と同じ）。ファイルごとの `try/catch` は今のまま（例外は `null`）。

結果：カードフォルダの中のフォルダにあるファイルの要確認には、**カードフォルダの名前**が出る。根の直下のファイル・顧客の外のファイル・根の直下の読まないフォルダの中のファイルは `null`。カードフォルダの中の読まないフォルダにあるファイルは、たどる途中では見分けず、カードフォルダの名前が出る（表示だけで、取込にも操作にも使わない。そのファイルの要確認は S1 により新しくはできない）。

---

## 5. 形式の登録と freee のカード名

### 5.1 `src/19_FormatRegistration.gs`（2 か所）

- `formatFolderHistory_`（303 行）の `webAppIteratorToArray_(folder.getFiles())`
- `formatSave_` の「同じフォルダのほかの形式不明」（859 行）の `webAppIteratorToArray_(context.folder.getFiles())`

を、どちらも `webAppCardFolderFiles_(…)` に替える。ほかは変えない。

### 5.2 `src/47_FreeeCardNames.gs` の `freeeCardNamesCardFolders_(customer)`

`folders` に入れるとき、`isIgnoredSourceFolderName_(folder.getName())` のフォルダを入れない。ほかは変えない。

読まないフォルダの名前に当てたカード名が既に保存されていた場合は、今ある決まりどおり「フォルダの無い当て方（`orphans`）」として画面に出る（消せる）。新しい処理は足さない。

---

## 6. 画面（`src/81_WebAppUi.html` の `renderFiles`）

ファイル名のセル（`index === 0`）で、`file.subFolderPath` が空でない文字列のときだけ、`appendDriveFileName(td, file.fileId, value)` の**前**に、`span` を 1 つ足す：

- `className`：`file-subfolder`
- 中身：`textContent = file.subFolderPath + ' / '`（**`innerHTML` を使わない**）

CSS は 1 つ足す：`.file-subfolder { color: <今ある薄い文字の色>; font-size: <今ある小さい文字の大きさ>; }`（今ある補助の文字の値に合わせる。新しい色は作らない）。

`subFolderPath` が `null`・`undefined`・空文字・文字列でないときは何も足さない（今と同じ見た目）。ほかの画面（取込の結果の文・要確認）は変えない。

---

## 7. 診断（`src/97_Ops.gs` の `opsDiagnoseCustomerFolder`）

**`97_Ops.gs` は文字列の中に NUL バイトを 2 つ含む。**ファイル全体を書き直さず、該当の場所だけを置換で直す。直した後に NUL の数が 2 のままであることを確かめて報告する（`node -e "console.log(require('fs').readFileSync('src/97_Ops.gs').filter(b => b === 0).length)"`）。`rg`・`grep` は `-a` を付けないとこのファイルに掛からない。

変更：
1. `report` の最初の形に `ignoredFolders: []` を足し、`report.counts` に `ignoredFolders: 0` を足す。
2. `visit` の中の子フォルダの繰り返しで、`isIgnoredSourceFolderName_(children[j].getName())` なら、`visit` を呼ばずに `report.counts.ignoredFolders += 1` と `report.ignoredFolders.push(path.concat([String(children[j].getName())]))` をして次へ進む。
3. ほかは変えない（診断は読むだけのまま。ショートカットの指す先のフォルダ `diagExamineFolderTarget_` は変えない）。

---

## 8. 安全の条件（テストで確かめる）

- **S1：読まないフォルダの中のファイルは、取り込まれない。**`scanUnprocessedFiles` の候補に入らない。画面のカードの一覧にフォルダが出ない。そのフォルダの ID を `folderId` に渡した画面の呼び出し（一覧・記帳・ファイルごとの操作）は `AuthorizationError`。カードフォルダの中の読まないフォルダにあるファイルの ID を渡したファイルごとの操作は「選択されたファイルはこのフォルダにありません。」で止まる。
- **S2：別のカードのファイルが混ざらない。**カード A の中のフォルダにあるファイルは、カード B の一覧・記帳・ファイルごとの操作に現れない。
- **S3：中のフォルダが無いカードの動きは変わらない。**一覧の中身と順、記帳の結果、要確認のカード名が今と同じ。今ある全部のテストが、§10 に書いた直し以外そのまま通る。
- **S4：止まる。**フォルダが輪になっていても（自分の子孫が自分を子に持つ）、`webAppCardFolderEntries_` は終わる。深さ `SOURCE_FOLDER_MAX_DEPTH_` より下はたどらない。2 つのフォルダに置かれた同じファイルは 1 回だけ出る。
- **S5：再走査は読まないフォルダも見る。**`getFileMetadataBatch` は、読まないフォルダの中のファイルの情報を今までどおり返す。
- **S6：名前は全体の一致だけ。**`インポートシート2` などは読む。
- **S7：カード名はカードフォルダの名前。**中のフォルダのファイルの `folderName`（走査）・要確認のカード名・転記シートと freee のカード名に渡る名前は、どれも根の直下のフォルダの名前で、`家族カード` にならない。
- **S8：Drive へ書かない。**本仕様で足す処理は Drive への書込 0。
- **S9：実サンプルの固定データのテスト**は worktree では ENOENT で落ちる（直さない）。

---

## 9. Claude の判断の記録（利用者の決定ではないもの）

1. **「家族カード」という名前に限らず、カードフォルダの中のフォルダは全部読む**（読まない名前を除く）。取込の走査は元から全部の段をたどっていて、画面だけが直下に限っていた。名前で限ると、別の名前の同じ使い方（例：会員の名前のフォルダ）がまた読めなくなる。
2. **読まない名前は全体の一致**（NFKC・空白を除く）。部分の一致にすると、名前にこの言葉を含むカードフォルダを黙って読まなくなる。黙って読まないより、余分に見えるほうが気づける。
3. **読まないフォルダは、根の下のどの段にあっても読まない**（根の直下でも、カードフォルダの中でも）。
4. **再走査は変えない**（S5）。読まないフォルダに既に登録済みのファイルがあっても、「無くなった」という要確認を新しく出さない。
5. **画面がたどる深さは 8 段**（診断と同じ）。走査には上限が無いので、9 段より下のファイルは画面の記帳では取り込まれない（止まる側）。
6. **ファイルの一覧に中のフォルダの名前を添える。**親と家族で同じ名前のファイル（月の名前など）を見分けるため。カードの一覧・転記シート・freee のカード名は分けない（利用者の決定：親と一緒）。
7. **読まないフォルダの ID を渡した呼び出しは、直下に無いフォルダと同じ例外にする。**新しい文言を足さない。

---

## 10. テスト（新しいファイル `test/card-subfolders.test.js`。名前は `csf N: …`）

作り物だけで書く。フォルダは `gas-stubs.js` の `createFolder(id, {name, parentId, fileIds})`（`subFolderIds` で入れ子になる。`DriveApp` と `Drive.Files.list` の両方がそれを返す）。走査は `test/phase6-drive-scanner.test.js`、画面は `test/phase8-webapp.test.js`、freee のカード名は `test/freee-card-names.test.js`、診断は `test/formats-phase3.test.js` の fp3 23、画面の描き方は `test/files-panel-layout.test.js`・`test/kw26-ui-helpers.js` の作り方にならう。

以下、根の下の作りは「根／カードA／（直下のファイル a1）」「根／カードA／家族カード／（f1）」「根／カードA／家族カード／旧／（f2）」「根／カードA／インポートシート／（x1）」「根／カードB／（b1）」「根／インポートシート／（x2）」を基本にする。

**§2 名前**
- csf 1：`isIgnoredSourceFolderName_` が §2.2 の例のとおり（`true` 3 つ・`false` 7 つ）。例外を出さない。

**§3 走査**
- csf 2：`scanUnprocessedFiles` の候補の `folderName` が、a1＝`カードA`、f1＝`カードA`、f2＝`カードA`、b1＝`カードB`、根の直下のファイル＝`null`（S7）。
- csf 3：x1・x2 は候補に入らない（S1）。名前が `インポートシート2` のフォルダの中のファイルは候補に入る（S6）。
- csf 4：`getFileMetadataBatch([x1, x2, f1], {folderIds: [根]})` は 3 つとも返す（S5）。
- csf 5：`listFilesRecursively_(根)`（`options` なし）は x1・x2 を含む。`{skipIgnoredFolders: 'true'}`・`{skipIgnoredFolders: 1}` も含む（`=== true` だけが効く）。

**§4 画面**
- csf 6：`webAppCardFolderEntries_(カードA)` が a1（`null`）・f1（`'家族カード'`）・f2（`'家族カード / 旧'`）をこの順で返し、x1 を含まない。
- csf 7：カードフォルダの直下しか無いカード B では、`webAppCardFolderFiles_` の中身と順が `webAppIteratorToArray_(folder.getFiles())` と同じ（S3）。
- csf 8：輪（`旧` の子に `家族カード` を足す）でも終わり、各ファイルは 1 回だけ（S4）。同じファイルを 2 つのフォルダに置いても 1 回だけ。深さ 9 段目のフォルダのファイルは出ず、8 段目のファイルは出る。
- csf 9：`webAppListFolder(顧客, null)` のカードの一覧に `インポートシート` が無く、`カードA`・`カードB` は今と同じ順（S1）。
- csf 10：`webAppListFolder(顧客, カードA)` のファイルが a1・f1・f2 の順で、`subFolderPath` が `null`・`'家族カード'`・`'家族カード / 旧'`。x1 は無い。`webAppListFolder(顧客, カードB)` は b1 だけで `subFolderPath` は `null`（S2）。
- csf 11：`webAppListFolder(顧客, 根の直下のインポートシートの ID)` は `AuthorizationError`（文言は直下に無いフォルダと同じ）。記帳の入口（`webAppImportCall_` を呼ぶ公開の関数）に同じ ID を渡しても同じ例外で、ファイルの状態・取引ログ・転記先への書込が 0（S1）。
- csf 12：カード A の記帳で、a1・f1・f2（どれも最後の更新から 10 分以上）が取り込まれ、x1 は取り込まれない（恒久ファイルインデックスに x1 の行ができない）。転記先の複製に渡るカードフォルダの名前は `カードA`（freee のカード名を `カードA` に当ててあれば B1 に書かれ、`家族カード` に当てた名前は使われない。S7）。
- csf 13：カード A の直下にファイルが無く、中のフォルダにだけファイルがあるとき、記帳が「ファイル無し」で早く戻らず、f1 が取り込まれる。
- csf 14：f1 が 10 分たっていないとき、カード A の記帳の戻り値の `waitingFiles.count` に数えられる。カード B の記帳では数えられない（S2）。
- csf 15：カード B の記帳で f1・f2 は取り込まれない（S2）。
- csf 16：f1 が形式不明の要確認のとき、`webAppExplainUnknownFile(顧客, カードA, f1)` が「このフォルダにありません」を出さずに進む。`webAppExplainUnknownFile(顧客, カードB, f1)` と `(顧客, カードA, x1)` は `AuthorizationError`（S1・S2）。
- csf 17：f1 が要修正のとき `webAppRecheckCustomerFixFile(顧客, カードA, f1)` が `ok: true`。f1 が `FAILED` のとき `webAppRecoverStuckFile(顧客, カードA, f1)` が今ある直下のファイルと同じ結果。`webAppRequeueFormatFiles(顧客, カードA, [f1])` が f1 を `skipped: NOT_FORMAT_UNKNOWN`（ファイルが無い、ではなく要確認が無い、の道）か `requeued` で扱う。
- csf 18：`webAppListDestinations(顧客, カードA)` が f1 の取引の転記先を数える。カード B では数えない。
- csf 19：`webAppCardFolderNamesByFileId_` が a1＝`カードA`、f1＝`カードA`、f2＝`カードA`、b1＝`カードB`、x1＝`カードA`（カードフォルダの中の読まないフォルダは、たどる途中では見分けない。表示だけなので許す）、x2＝`null`、根の直下のファイル＝`null`、顧客の外のファイル＝`null`。a1・b1 のときの `getParents` の呼び出し回数が今と同じ（今あるテスト `phase8-webapp.test.js` の回数の確かめが通る）。

**§5**
- csf 20：`formatFolderHistory_(カードA, …)` が f1 の処理ログの形式を数える。
- csf 21：`freeeCardNamesCardFolders_` に `インポートシート` が無い。`インポートシート` に当てた保存済みの名前は、開く処理（`freeeCardNamesStart_`）の `orphans` に出る。

**§6 画面の描き方**
- csf 22：`subFolderPath: '家族カード'` のファイルの行に、クラス `file-subfolder` の `span`（中身 `家族カード / `）がファイル名の前にある。`subFolderPath: null` の行には無い。`subFolderPath` に `<b>` を入れても要素にならず文字のまま出る。

**§7 診断**
- csf 23：診断が `インポートシート` の中のファイルを調べず（`counts.examined` に入らない）、`counts.ignoredFolders` が 2、`ignoredFolders` に 2 つの道がある。`家族カード` の中のファイルは今までどおり調べる。

**既存のテスト**
- 2 段以上の入れ子のファイルの `folderName` に「すぐ上のフォルダの名前」を期待しているテストがあれば、§3.1 のとおりに直してよい。直したテストと理由を全部報告する。
- 診断の `report` の形を丸ごと比べているテストは、`ignoredFolders` の 2 項目のぶんだけ直してよい。報告する。
- それ以外の既存テストが赤になったら、テストを直さず実装を見直す。見直しても赤なら止めて報告する。

---

## 11. 変異（入れて回し、赤になるテストを記録して戻す）

| 番号 | 変異 | 赤になるはず |
|---|---|---|
| R1 | `isIgnoredSourceFolderName_` を部分の一致（`indexOf`）に | csf 1・csf 3 |
| R2 | `sourceFolderNameKey_` から NFKC を外す | csf 1 |
| R3 | `listFilesRecursively_` の子の名前を今までどおり `file.name` に | csf 2 |
| R4 | `scanUnprocessedFiles` が `skipIgnoredFolders` を渡さない | csf 3 |
| R5 | `getFileMetadataBatch` が `skipIgnoredFolders: true` を渡す | csf 4 |
| R6 | `skipIgnored` を `Boolean(options.skipIgnoredFolders)` に | csf 5 |
| R7 | `webAppCardFolderEntries_` が読まない名前を除かない | csf 6・csf 16 |
| R8 | `webAppCardFolderEntries_` から `visited` を外す | csf 8（終わらないので、テストに回数の上限を置く） |
| R9 | `webAppDirectChildFolder_` の名前の確かめを外す | csf 11 |
| R10 | `webAppImportCall_` の `directFileIds` を `folder.getFiles()` に戻す | csf 12・csf 13 |
| R11 | `webAppListFolder` のカードの一覧の絞りを外す | csf 9 |
| R12 | `webAppCardFolderNamesByFileId_` の上へたどる処理を外す | csf 19 |
| R13 | `webAppCardFolderNamesByFileId_` が根を越えてたどる（根の ID の確かめを外す） | csf 19（顧客の外・根の直下）か、足りなければテストを足して報告 |
| R14 | `freeeCardNamesCardFolders_` の絞りを外す | csf 21 |
| R15 | 画面の `span` を `innerHTML` で作る | csf 22 |
| R16 | 診断の絞りを外す | csf 23 |

---

## 12. 実装の歩（1 歩ごとにテストを足して全体を回す）

1. §2・§3（`00`・`10`）＋ csf 1〜5 ＋ R1〜R6。
2. §4.1〜§4.4（`80`）＋ csf 6〜18 ＋ R7〜R11。
3. §4.5・§5（`80`・`19`・`47`）＋ csf 19〜21 ＋ R12〜R14。
4. §6（`81`）＋ csf 22 ＋ R15。
5. §7（`97`。NUL の数を確かめる）＋ csf 23 ＋ R16。

## 13. 変えてよいファイル

`src/00_Config.gs`・`src/10_DriveScanner.gs`・`src/19_FormatRegistration.gs`（§5.1 の 2 か所）・`src/47_FreeeCardNames.gs`（`freeeCardNamesCardFolders_` だけ）・`src/80_WebApp.gs`・`src/81_WebAppUi.html`（`renderFiles` と CSS 1 つ）・`src/97_Ops.gs`（`opsDiagnoseCustomerFolder` だけ）・`test/card-subfolders.test.js`（新規）・§10 の「既存のテスト」に書いた直し。ほかは変えない。

## 14. 本番での手順と受入

### 14.1 手順（Claude。どの書込も利用者の了解を得てから）

1. 監査（Opus xhigh）→ 了解 → main へ ff → main で全テスト → 前の pull で本番と一致 → `clasp push` → 後の pull → タグ → GitHub へ push。
2. 本番で動かす運用関数は無い（マスターは変えない）。
3. 1 人目の顧客の診断をもう一度流し、形式不明が 9 → 7（「インポートシート」の 2 本が消える）、`counts.ignoredFolders` と `ignoredFolders` の道が見込みどおりであることを確かめる。**ここで「インポートシート」の実際の名前が §2.1 と一致しているかが分かる**（消えなければ名前が違う＝利用者に聞いて定数を直す）。

### 14.2 受入（利用者）

1. 画面のカードの一覧に「インポートシート」が出ない。
2. 親のカードを開くと、「家族カード」の中の明細が「家族カード / 」の印つきで一覧に並ぶ。
3. ［記帳を実行］で、親の明細と家族カードの明細が同じ転記シートに入る。転記シートのカード名（B1）は親のカードの名前。

## 15. 実装と監査の記録

### 15.1 実装（2026-11-29）

- worktree のブランチ `go/card-subfolders`、go-job 2 回（OpenCode・Go の DeepSeek V4.1 Flash。実装と、監査の後のテストの直し）。
- 変わったファイル：`src/00_Config.gs`・`src/10_DriveScanner.gs`・`src/19_FormatRegistration.gs`（2 か所）・`src/47_FreeeCardNames.gs`・`src/80_WebApp.gs`・`src/81_WebAppUi.html`・`src/97_Ops.gs`（`opsDiagnoseCustomerFolder` だけ。NUL は 2 個のまま）・`test/card-subfolders.test.js`（新規、csf 1〜25）・`test/phase6-csv-excel-same.test.js`（診断の `counts` に `ignoredFolders: 0`）・`test/phase8-webapp.test.js`（`rf 4`）。
- worktree の全テスト 2341/2438（落ちるのは固定データが無い ENOENT の 97 件だけ。作業前は 2316/2413）。変異 R1〜R16 は全部赤。
- 実装者の判断：
  - `rf 4` の期待値を `null` からカードフォルダの名前に変えた（§4.5 と両立しないため。§10 の許す直しの外だが、中身は正しい。題も合わせて直した）。
  - `webAppDirectChildFolder_` は、フォルダの名前が読めない（`getName()` が例外）ときは今までどおりフォルダを返す（今ある `fcn 31`「フォルダ名が読めなくても記帳を止めない」を赤にしないため）。
  - `webAppCardFolderEntries_` は、`getId`・`getFolders` を持たない作り物のフォルダも受ける（今ある `pvr 15` などの作り物のため。本物のフォルダでは通らない道）。
  - csf 8 の呼び出しの上限は 12／csf 19 に「根が輪の途中にある」場合を足した（R13 のため）。

### 15.2 監査（Opus xhigh、2026-11-29）：Critical 0・High 0・Medium 1・Low 8

- **M1（記録して進める。Claude の判断）：`webAppDirectChildFolder_` は、名前が読めない「インポートシート」のフォルダを通してしまう。**
  - 記帳は入らない：取込の候補は走査（Drive の一覧の名前で除く）とカードのファイルの重なりなので、走査の側で落ちる。
  - 通るのは、画面のファイルの一覧と、ファイルごとの操作（形式の確認・要修正・取込待ちへ戻す）だけ。条件は「そのフォルダの ID は読めるが名前だけ読めない」かつ「カードの一覧に出ていないそのフォルダの ID が送られる」。
  - 直さない理由：止める側（例外を外へ出す）にすると、今ある決まり（`spec_freee_card_names.md` の S10、テスト `fcn 31`）と逆になる。どちらを優先するかは次にここを触るときに決める。
- **L1〜L2・L6（直した）：**テストの弱いところ。csf 17 の再検査は要確認を立てて `requeued` まで確かめる／csf 7 は 3 本で順を確かめる／csf 24（中のフォルダの下の「インポートシート」）・csf 25（形式保存の「同じフォルダのほかの形式不明」）を足した／csf 11 にファイルごとの操作を足した／csf 22 の意味の無い確かめを消した／`rf 4` の題を直した。変異（`80` の 92 行・`19` の 859 行を元に戻す）で csf 17・csf 25 が赤になることを確かめた。
- **L3（本番反映の前に確かめる）：「インポートシート」の中に既に登録済みのファイルがあると、画面から戻せなくなる。**`DISCOVERED` は害が無い（そのまま残る）。形式不明の要確認は「その他の要確認」から閉じられる。`FAILED`・`VALIDATING`・`WRITING`・要修正のファイルは画面の戻すボタンに届かなくなる（運用関数では戻せる）。**§14.1 の 1 の `clasp push` の前に、本番で途中の状態のファイルと開いた要確認の数を確かめる。**
- **L4（記録）：**カードフォルダの中をたどるとき、根や別のカードフォルダに行き着いたら入らない、という守りは無い。Drive は 1 つのフォルダに親を 1 つしか持たせないので、今は起きない。
- **L5（記録）：**作り物のフォルダを受ける守り（§15.1）は、本物では通らない道。
- **L7（記録。前からある動き）：**カードの中のショートカットが「インポートシート」の中のファイルを指していれば読む（ショートカットは変えない＝§1.3）。2 つのカードに置かれた古いファイルは両方に出る。
- **L8（記録）：**フォルダの名前を 2 回読む場所がある（Drive の呼び出しが少し増える）。
### 15.3 本番への反映（2026-11-29、利用者の了解「よい」）

- ブランチを main の上へ載せ替え、main `61e8028` へ ff（8 ファイルを CRLF に戻して通し、10 ファイルを LF に戻して HEAD と一致・`97` の NUL 2 個）。main で全テスト 2438/2438。
- 監査 L3 の確かめ（push の前）：`opsCountFileStates` ＝ `COMPLETED=149 DISCOVERED=2 activeLeases=0 openReviews=0`。途中の状態のファイルも開いた要確認も 0。
- 前の pull：本番 64 ファイルが `gas-push-163` と一致。`clasp push`（23:00 ごろ）→ 後の pull で HEAD と 64 ファイル一致 → タグ `gas-push-164` → GitHub へ main とタグ。
- 本番で動かした運用関数は無い。
- 1 人目の顧客の診断（読むだけ）：
  - `counts.ignoredFolders` 1、`ignoredFolders` は明細フォルダの直下の「インポートシート」1 つ（名前は §2.1 と一致した）。
  - 形式不明 9 → 7（「インポートシート」の 2 本が消えた）。調べた本数 77 → 75、判定できた本数 66（変わらず）。
  - カードフォルダの中の「家族カード」は 1 つ・明細 1 本で、判定できている。
- 受入（§14.2）は利用者の確認待ち。

- 監査が確かめたこと：§2〜§7 は仕様どおり／「カードの直下だけ」を前提にした場所は `src/` に残っていない／中のフォルダの無いカードでは結果と順が同じ／定期の取込は無く、画面の外の入口（`importRunReport`）も走査で除く。

