# クレカ明細: 未払金の「補助科目」にカード名を持つ顧客への対応 仕様 1.2

- 2026-12-26 1.2: 直した所だけの監査（C0・H0・M1・L3）を受けた直しを §15 に足した。§14 までと食い違うところは §15 が勝つ。
- 2026-12-26 1.1: 監査（C0・H0・M1・L6）を受けた直しを §14 に足した。ほかの節と食い違うところは §14 が勝つ。
- 2026-12-26 起こした。同じ日に利用者が 1.0 を了解した。発端: ほとんどの顧客はカード名を勘定科目にしているが、一部の顧客は「未払金」の補助科目にカード名を持つ。勘定科目 CSV を登録しても、そのカードが候補に出ない。
- 利用者の決定（2026-12-26）: 「未払金／カード名」の組も候補に並べる。転記シートの B1 には組で入れ、freee 取込用 Excel を作るときに、勘定科目とカード側の取引先（または品目）に分ける。一覧に無い名前なら Excel を作らずに止める。雛形と、カード名を勘定科目にしている顧客の動きは変えない。内訳管理の CSV にカードが無い場合は、画面でカード名を手で登録する。
- 同じ日に実物で確かめた結果、発端の顧客の内訳管理（取引先）の CSV は見出しだけで 0 行だった。→ **この版は画面での手の登録だけにする**。内訳管理の CSV の取り込みは作らない（§12）。
- Claude の判断（利用者に伝える）:
  - 補助科目として扱う勘定科目は「未払金」だけ（定数 1 つ）。
  - 補助科目のカードを登録した顧客で、B1 が「未払金」だけのときは、どのカードか分からないので Excel を作らずに止める。
  - 使っている（フォルダに対応づけた）カード名は、先に対応を外すまで消せない。
- リスク: 高（freee に入る仕訳の勘定科目と取引先が変わる・表の列を 1 つ足す）。監査は Opus xhigh。
- 実装は worktree の go-job（OpenCode + Go）。Claude はコード・テストを書かない。
- パスは `クレカ明細自動仕訳/` から。もとの仕様: `work/spec_freee_card_names.md`・`work/spec_freee_export.md`・`docs/spec_freee_card_folders.md`。
- 実在の顧客名・顧客 ID・カード名・取引先名を、仕様・コード・テストに書かない（リポジトリは公開）。

## 1. 確かめた事実（2026-12-26、main `ae131ed`）

freee（公式ヘルプ、ブラウザで読んだ）:

1. freee に独立の「補助科目」は無い。取引に付ける**取引先**・**品目**（と口座名）がそれに当たる（articles/208582426）。
2. 勘定科目 CSV に内訳（取引先・品目との組）は入らない。別の「内訳管理」の CSV がある（articles/203309660）。内訳管理を設定していない事業所では 0 行になる（実物で確認）。
3. 振替伝票のインポートは、`貸方取引先`（255 文字以内）・`貸方品目`（30 文字以内）・借方側の同じ列に名前を書ける。**未登録の名前は freee に新しく登録される**（articles/204847430）。1 文字違うと別の取引先ができる。
4. `貸方補助科目` の列は他社ソフトからの移行のためのもので、取り込みの画面で割り当てを選ぶ必要がある。→ 使わない。取引先・品目の列に直に書く。

このシステム:

5. 表「freeeカード科目」は 11 列（A〜K）。読取は `A1:K` の 1 回（`freeeCardNamesReadTable_`）。見出しの確かめは先頭の 11 列だけを見る（`freeeCardNamesHeaderMatches_`）。書込は `A{n}:K{n}`。
6. `row.candidates`（C 列）は、`freeeCardNamesStart_`・`freeeCardNamesSave_`・`freeeCardWriteCardName_`（以上 `47`）と `freeeCardFoldersParseNames_`・`freeeCardFoldersPlan_`（`49`）が「選べる名前」として使う。`row.accountNames`（B 列）は、`46` の `CARD_NAME_NOT_IN_FREEE` が使う。
7. 雛形の取込用: 出金の行は R（貸方勘定科目）＝B1 で、U（貸方取引先）・X（貸方品目）は空。入金の行は D（借方勘定科目）＝B1 で、G（借方取引先）・J（借方品目）は空。**カード側の取引先・品目はいつも空いている。**
8. `46` は取込用の値を読んで検査し、`exportRows` に写して一時ファイルへ書き、読み返す。写すところで値を差し替えれば、雛形も転記シートも変えずに済む。

## 2. 言葉

| 言葉 | 意味 |
|---|---|
| 親の科目 | 定数 `FREEE_CARD_SUB_PARENT_ = '未払金'` |
| 補助のカード | `{kind, name}`。`kind` は `'PARTNER'`（取引先）か `'ITEM'`（品目）、`name` は freee の取引先名・品目名そのもの |
| 組の名前 | `親の科目 + '／' + name`（全角の `／` U+FF0F）。例 `未払金／見本カード`。候補・対応（D 列）・B1 にはこの文字列が入る |
| フォルダの名前 | 補助のカードは `name` だけ。勘定科目のカードは今どおり勘定科目名 |

**組の名前を `／` で切って分けてはならない。** カード名に `／` が入ることがある。分けるときは、いつも登録済みの一覧と完全一致で引く（§4.3）。

## 3. 安全の条件（すべてテストで確かめる）

- **S1** 補助のカードが 1 つも無い顧客では、画面の候補・表の A〜K・B1・freee 取込用 Excel の中身・止めの種類が、今と同じ。
- **S2** freee 取込用 Excel に、組の名前（`未払金／…`）が 1 セルも残らない。残るなら作らない。
- **S3** 分けたときに変わるのは、カード側の「勘定科目」と「取引先か品目」の 2 セルだけ。相手側・日付・金額・税区分・摘要は 1 文字も変わらない。
- **S4** カード側の取引先・品目の欄に、もう値があるときは上書きせずに止める。
- **S5** B1 が、登録した補助のカードにも CSV の勘定科目にも無いときは止める。補助のカードを登録した顧客で B1 が親の科目だけのときも止める。
- **S6** 勘定科目 CSV の差し替え・対応の保存で、補助のカードの登録が消えない。
- **S7** 対応づけに使っている補助のカードは消せない。
- **S8** 版が違えば何も書かない。監査を先に書き、書けなければ表に書かない。書いた後に読み返す（今の `freeeCardNamesWriteRow_` のとおり）。
- **S9** 転記シート・雛形に書くセルは増えない（B1 だけ）。
- **S10** 雛形・ほかの顧客の行・表の A〜K の見出しは変えない。
- **S11** ログにカード名・取引先名を出さない。

## 4. サーバー `src/47_FreeeCardNames.gs`

### 4.1 表に L 列「補助のカード」を足す

- 定数: `FREEE_CARD_NAMES_SUB_HEADER_ = '補助のカード'`、`FREEE_CARD_NAMES_TOTAL_WIDTH_ = 12`、`FREEE_CARD_SUB_PARENT_ = '未払金'`、`FREEE_CARD_SUB_SEPARATOR_ = '／'`、`FREEE_CARD_SUB_MAX_ = 50`、`FREEE_CARD_SUB_MAX_LENGTH_ = {PARTNER: 255, ITEM: 30}`。
- **`FREEE_CARD_NAMES_HEADERS_`・`FREEE_CARD_NAMES_WIDTH_`（11）は変えない。**A〜K の確かめは今のまま。
- L のセルは `[{"kind":"PARTNER","name":"…"}, …]` の JSON。空は「無し」。
- 読取 `freeeCardNamesReadTable_(sheet)`: `sheet.getMaxColumns() >= 12` なら `A1:L`、小さければ今どおり `A1:K`（範囲がシートの外に出ると API が失敗するため）。読取の回数は 1 回のまま。`header`・`rows[].values` は 12 列に埋める。
- 見出し: L1 は `''` か `補助のカード` だけを許す。ほかの文字なら `FREEE_CARD_TABLE_INVALID`（`{row: 1, column: 'L', reason: 'HEADER_MISMATCH'}`）。
- 書込 `freeeCardNamesWriteRow_`: `newRow` を 12 要素にし、`A{n}:L{n}` に書く。**L1 が空なら**、行を書く前に `ensureSheetWidth_(sheet, 12)` → `SpreadsheetApp.flush()` → L1 に見出しを RAW で書く。タブを新しく作るときは、見出しを 12 個まとめて書く。
  - 監査が先の順は変えない。L1 の見出しの書込も、監査の後に行う。
  - 読み返しと `freeeCardNamesRowMatches_` は 12 列で比べる。
- 前の版に戻しても壊れない: 前の版は A〜K だけを読み書きし、L は残る。対応の値が組の名前の行は、前の版では「CSV に無い」（`NOT_IN_CSV`）になる。**前の版に戻している間は、補助のカードを使う顧客の対応の保存と CSV の差し替えをしない**（組の名前の対応が外れるため）。

### 4.2 行を読む `freeeCardNamesParseRow_`

- `freeeCardNamesParseSubCards_(raw, accountNames, rowNumber)` を足す。1 つでも外れたら `freeeCardNamesRowInvalid_(rowNumber, 'L', reason)`:
  - 空 → `[]`。配列でない → `NOT_ARRAY`。50 件超 → `TOO_MANY`。
  - 1 件ごとに `freeeCardSubNormalize_`（§4.4）を通す。外れたら、その理由。
  - 組の名前が `accountNames` にある → `CONFLICT`。照合の鍵（`freeeCardNamesNameKey_(name)`）が同じものが 2 つ → `DUPLICATE`。
- 返す値に足す・変える:
  - `csvCandidates`: C 列そのもの（今までの `candidates`）。
  - `subCards`: `[{kind, name, label}]`（`label` は組の名前。登録の順）。
  - `candidates`: `csvCandidates` の後ろに `subCards` の `label` を並べたもの。**選べる名前の一覧として使う所は、そのまま `candidates` を見る**（`Start_`・`Save_`・`WriteCardName_`・`49`）。
- **C 列へ書き戻す所は `csvCandidates` を使う**（`freeeCardNamesSave_` の `newRow`）。`candidates` を書くと、組の名前が C 列に入って次の読取が `NOT_IN_ACCOUNTS` で壊れる。

### 4.3 名前を引く部品

```
freeeCardSubByLabel_(row, label)      → subCards の 1 件か null（完全一致だけ）
freeeCardFolderNameFor_(row, name)    → 補助のカードなら name（カード名）、ほかは name をそのまま
```

### 4.4 1 件を確かめる `freeeCardSubNormalize_(entry)`

返す値は `{ok: true, value: {kind, name}}` か `{ok: false, reason}`。

- オブジェクトでない → `ENTRY_INVALID`。`kind` が 2 つのどちらでもない → `KIND_INVALID`。
- `name` が文字列でない・前後の空白を外して空・制御文字を含む → `NAME_INVALID`。
- `name.length` が kind の上限を超える → `NAME_TOO_LONG`。
- `name` に `○`・`〇`・`◯` を含む・`freeeCardFoldersIsPlaceholder_(name)`・`isIgnoredSourceFolderName_(name)` → `NAME_UNUSABLE`（B1 が `CARD_NAME_PLACEHOLDER` で止まる・フォルダに使えない）。
- 返す `name` は前後の空白だけを外したもの。全角半角・途中の空白は変えない（freee の名前と同じにするため）。

### 4.5 登録する `freeeCardNamesSaveSubCards_(auth, customer, subCards, expectedVersion)`

`subCards` は登録後の**全部の一覧** `[{kind, name}]`（足す・外す・種類を変えるのも、全部これ 1 つ）。

1. `freeeCardNamesVersionOk_(expectedVersion, 1)` でない → `STALE`。
2. 配列でない・50 件超 → `{ok: false, code: 'SUB_INVALID', detail: {index: null, reason: 'LIST_INVALID'}}`。1 件ごとに §4.4。外れたら `SUB_INVALID`（`{index, reason}`）。照合の鍵が同じもの → `SUB_INVALID`（`{index, reason: 'DUPLICATE'}`）。
3. `withScriptLock_` の中で:
   1. `freeeCardNamesRowFor_` → 無ければ `NO_CSV`、版が違えば `STALE`。
   2. `accountNames` に親の科目が無い → `SUB_NO_PARENT`。
   3. 組の名前が `accountNames` にある → `SUB_INVALID`（`{index, reason: 'CONFLICT'}`）。
   4. 今の一覧にあって新しい一覧に無い組の名前が、`mappings` の値に使われている → `SUB_IN_USE`（`{name, folderName}`。最初の 1 つ）。
   5. `kind`・`name`・順が全部同じ → `{ok: true, version: 今の版, changed: false}`。何も書かない。
   6. `newRow` は A〜J を今のまま（C は `csvCandidates`）、K は版 + 1、L は新しい一覧の JSON。JSON が 45,000 文字を超えれば `SUB_INVALID`（`LIST_INVALID`）。
   7. 監査 `type: 'FREEE_CARD_SUB'`、`before`/`after` は `{version, subCards: [{kind, name}]}`、`reason: 'WEBAPP'`。`freeeCardNamesWriteRow_` で書く。
4. 返す値: `{ok: true, version, changed: true, subCardCount}`。

### 4.6 CSV の差し替え `freeeCardNamesUploadCsv_`

- `newRow` の L に今の一覧をそのまま入れる（S6）。新しい行なら `''`。
- 新しい CSV の勘定科目に、登録済みの組の名前と同じものがある → 何も書かず `{ok: false, code: 'CSV_SUB_CONFLICT', detail: {name}}`。
- 新しい CSV に親の科目が無く、補助のカードがある → 書かずに `CSV_SUB_PARENT_MISSING`。
- `invalidMappings` は、`parsed.candidates` に今の `label` を足した一覧で調べる。
- 返す `csv.candidateCount` と、監査の `candidateCount` は、CSV の候補の数（今と同じ意味）。

### 4.7 開く `freeeCardNamesStart_`

- 返す値に `subCards: [{kind, name, label, folderName}]`（`folderName` は対応に使っているフォルダの名前、無ければ `null`）と、`subParent: '未払金'`、`subParentAvailable`（CSV に親の科目があるか）を足す。
- `csv.candidateCount` は `csvCandidates.length`。
- `suggestion`: 照合の鍵を `freeeCardNamesNameKey_(freeeCardFolderNameFor_(row, name))` で作る。フォルダ「見本カード」に `未払金／見本カード` を提案できる。同じ名前の勘定科目と補助のカードが両方あれば 2 件になり、提案しない（今の決まりのまま）。

### 4.8 B1 に書く `freeeCardWriteCardName_`

変えない。対応の値（組の名前）が `candidates` にあるので、そのまま B1 に入る。

## 5. サーバー `src/49_FreeeCardFolders.gs`

- 計画の項目に `newFolderName = freeeCardFolderNameFor_(row, name)` を足す。`accountName` は候補の名前（組の名前）のまま。
- **フォルダの名前として使う所を、全部 `newFolderName` に替える**: `keyCounts` の鍵・同名のフォルダの照合・`IsPlaceholder_`・`isIgnoredSourceFolderName_`（以上 `Plan_`）、`accountKey`・`setName`・`createFolder`・読み返しの比較（以上 `ApplyItem_`）、対応の保存の `folderName`（`Run_`。`accountName` は組の名前）。
- `token` の材料に `newFolderName` を足す。
- 監査の `items`・画面へ返す項目（`PublicItem_`・`outItems`）に `newFolderName` を足す。
- `docs/spec_freee_card_folders.md` の S1〜S12 は、そのまま守る。

## 6. サーバー `src/46_FreeeExport.gs`

### 6.1 止める（§3.9 の CONTENT。今の `CARD_NAME_*` の場所）

`CARD_NAME_PLACEHOLDER` でなければ、今と同じ 1 回の `freeeCardNamesRowFor_` の結果で、上から順に:

1. 行が無い → 今どおり何もしない。
2. `sub = freeeCardSubByLabel_(row, String(cardName))` が見つかった → §6.2 の分け方を計算し、問題があれば `CARD_SIDE_INVALID`（`{count, rows: [{importRow, reason}]}`、`rows` は 30 件まで）。
3. `String(cardName)` が親の科目と同じで、`row.subCards.length > 0` → `CARD_NAME_NEEDS_SUB`。
4. `accountNames` に無い → 今どおり `CARD_NAME_NOT_IN_FREEE`。`row.subCards.length > 0` のときだけ `hasSubCards: true` を付ける。

### 6.2 分ける `freeeSplitCardSide_(dataRows, cardName, sub)`

純粋な関数。`dataRows` も中の `cells` も書き換えず、写しを返す。`{rows: [{importRow, cells}], problems: [{importRow, reason}]}`。

1 行ごとに（番号は 0 始まり。`D`=3・`G`=6・`J`=9・`R`=17・`U`=20・`X`=23）:

- `credit = cells[17] === cardName`、`debit = cells[3] === cardName`。
- 両方 true・両方 false → `CARD_SIDE_UNCLEAR`（どちらがカード側か分からない）。
- 勘定科目のセル（17 か 3）を親の科目に替える。
- 書く先: `PARTNER` は 20 か 6、`ITEM` は 23 か 9。**もう空でない値がある → `CARD_TAG_OCCUPIED`**（S4）。空なら `sub.name` を入れる。
- 替えた後の 32 セルのどれかが `cardName` と同じ → `LABEL_LEFT`（S2。摘要などに入っていた場合も止める）。

### 6.3 書く

- 補助のカードなら、`exportRows` に `freeeSplitCardSide_` の `rows` の `cells` を使う。ほかは今どおり `dataRows` の `cells`。
- 行の検査・入力用との照合・最終確認の照合・合計・`emptyTaxRows` は、今どおり元の `dataRows` で行う（変えるのは書き出しだけ）。
- 読み返し（`freeeVerifyWritten_`）は `exportRows` と比べるので、今のまま分けた後の値を確かめる。
- 監査の `after` に `cardSubKind`（`PARTNER`・`ITEM`・`null`）を足す。名前は入れない。

## 7. 入口 `src/80_WebApp.gs`

`webAppFreeeCardNamesSaveSubCards(customerId, subCards, expectedVersion)` を足す。形は `webAppFreeeCardNamesSave` と同じ（`authorizeOwner`・`loadSettingsFromProperties`・`CUSTOMER_INACTIVE`・`TABLE_INVALID`）。

## 8. 画面 `src/81_WebAppUi.html`（「設定」→「freee のカード名」）

### 8.1 新しい節「3. 補助科目のカード（使っている顧客だけ）」

「2. 勘定科目 CSV」の後に置く。今の 3・4 は 4・5 になる。CSV を登録済みのときだけ出す。

- 説明: 「カード名を、勘定科目ではなく「未払金」の補助科目（freee の取引先か品目）にしている顧客だけ、ここで登録します。」
- 登録済みの一覧: `カード名`・`freee での種類`（取引先／品目）・`［外す］`。無ければ「登録はありません。」。対応に使っているもの（`folderName` が null でない）は［外す］を押せず、「「（フォルダ名）」で使用中」と出す。
- 足す所: 複数行の入力欄（1 行に 1 つ）、種類の選択（`取引先`／`品目`。初めは `取引先`）、［登録する］。
- 注意（入力欄の下）: 「freee の取引先（品目）の画面から、名前をそのままコピーして貼ってください。1 文字でも違うと、取り込むときに freee に新しい取引先（品目）ができます。」
- 親の科目が CSV に無い（`subParentAvailable` が false）: 入力欄と［登録する］を押せなくし、「登録した勘定科目 CSV に「未払金」がないため、使えません。」と出す。

### 8.2 動き `saveFreeeCardSubCards(nextList, doneMessage)`

- ［登録する］: 入力を行で分け、前後の空白を外し、空の行を捨てる。今の一覧に足す。**同じ名前で種類が違うものは、種類を替える**（2 つにしない）。同じ名前で同じ種類は足さない。足すもの・替えるものが無ければ「もう登録されています。」と知らせて終わる。
- 確認の窓（`formatConfirm`）: 題「補助科目のカード」、本文は「（顧客名）に、次のカードを登録します。」、1 行ずつ「・（カード名）（取引先）」、最後に「freee にある名前と 1 文字も違わないことを確かめてください。」
- ［外す］: 確認の窓「「（カード名）」の登録を外します。freee の取引先・品目は変わりません。」
- 窓の後の世代・顧客・作業中の確かめ、`freeeCardMutating` と作業中の数の持ち方、失敗の知らせ、成功の後の `loadFreeeCardStart` は、`uploadFreeeCardCsv` と同じ形。
- 下の表に未保存の変更があるとき（`freeeCardFolderHasUnsavedTableChanges()`）は、［登録する］・［外す］を押せず、「下の表に、まだ保存していない変更があります。先に［保存する］を押してください。」と出す（読み直しで消えるため）。
- 作業中・顧客を変えたときに、入力欄を空にする（`resetFreeeCardState`・`loadFreeeCardStart`）。登録に失敗したときは、入力を残す。

### 8.3 フォルダを用意する節（4 になる）

- 候補の並びに組の名前が出る。`freeeCardFolderStateFor(name)` の「同じ名前のフォルダ」は、補助のカードでは `subCards` の `name`（カード名）で調べる。
- 確認の窓: 右側は `newFolderName`。`accountName` と違うときだけ、後ろに「（freee：未払金／見本カード）」を付ける。
- 補助のカードを登録している顧客では、候補の「未払金」に「補助科目のカードがあるので選べません」と付けて選べなくする（［すべて選ぶ］でも選ばない）。

### 8.4 対応の表（5 になる）

- 選択肢に組の名前が並ぶ。値も表示も組の名前。
- 補助のカードを登録している顧客で「未払金」を選んだ行の状態に「どのカードか分かりません。「未払金／（カード名）」を選んでください」と出す。保存は止めない（今の保存の決まりを変えない。Excel を作るときに §6.1 の 3 で止まる）。

### 8.5 文言

| コード | 文 |
|---|---|
| `SUB_INVALID` | `detail.reason` ごと。`NAME_INVALID`「（n）件目の名前が空か、使えない文字を含んでいます。」／`NAME_TOO_LONG`「（n）件目の名前が長すぎます（取引先 255 文字・品目 30 文字まで）。」／`NAME_UNUSABLE`「（n）件目の名前は使えません（○を含む名前や、読み飛ばすフォルダと同じ名前）。」／`DUPLICATE`「（n）件目とよく似た名前が、もう一覧にあります。」／`CONFLICT`「（n）件目と同じ名前の勘定科目が CSV にあります。」／ほか「補助科目のカードを登録できませんでした。」 |
| `SUB_NO_PARENT` | 登録した勘定科目 CSV に「未払金」がないため、登録できません。 |
| `SUB_IN_USE` | 「（name）」は「（folderName）」で使っています。先に下の表で対応を変えて保存してください。 |
| `CSV_SUB_CONFLICT` | 新しい CSV の勘定科目「（name）」が、補助科目のカードと同じ名前です。先に補助科目のカードの登録を外してください。 |
| `CSV_SUB_PARENT_MISSING` | 新しい CSV に「未払金」がありません。補助科目のカードを使っているため、登録しませんでした。 |
| `CARD_NAME_NEEDS_SUB`（freee 取込用） | 入力用シートの B1 が「未払金」だけなので、どのカードか分かりません。「未払金／（カード名）」の形にしてください。 |
| `CARD_SIDE_INVALID`（freee 取込用） | カードの勘定科目と補助科目を分けられない行が（n）件あります（取込用の（行番号）行目）。取込用シートの数式が変わっていないか確かめてください。 |
| `CARD_NAME_NOT_IN_FREEE` で `hasSubCards` | 入力用シートの B1（カード名）「（名前）」は、登録した勘定科目 CSV にも補助科目のカードにもありません。freee の名前と同じにしてください（前後の空白・全角半角も同じに）。 |

（n）件目は、送った一覧の中の番号ではなく、その名前を出す（「「（名前）」は…」）。名前が取れないときだけ番号を使う。

## 9. テスト

代役（`test/gas-stubs.js`）に `getMaxColumns` を小さくできる手段が要れば足す。ほかの代役は変えない。

### 9.1 `test/freee-card-sub.test.js`（新規、fcs）

1. fcs 1（S1）補助のカードが無い顧客: `Start_` の `candidates`・`folders`・`csv` が今と同じ、CSV の差し替え・対応の保存で書く A〜K が今と同じ、L は `''`。
2. fcs 2 L 列が無い（11 列しかない）シートでも読める。最初の登録で L1 に見出しが入り、行に JSON が入る。
3. fcs 3 L1 に違う文字 → `TABLE_INVALID`、何も書かない。
4. fcs 4 登録・追加・外す・種類の変更。版が 1 ずつ増え、`candidates` に組の名前が CSV の候補の後ろに並ぶ。C 列は CSV の候補だけのまま。
5. fcs 5（S8）版が違う → `STALE`、書込 0・監査 0。監査が失敗 → 表の書込 0（L1 の見出しも書かない）。
6. fcs 6 §4.4 の理由を 1 つずつ。`／` を含む名前は登録でき、組の名前で正しく引ける。
7. fcs 7（S7）使用中のものを外す → `SUB_IN_USE`、書込 0。対応を外した後なら外せる。
8. fcs 8（S6）CSV の差し替えで L が残る。`CSV_SUB_CONFLICT`・`CSV_SUB_PARENT_MISSING` は書込 0。組の名前の対応は `invalidMappings` に出ない。
9. fcs 9 対応の保存で L と C が変わらない。組の名前を対応に保存でき、もう一度読める。
10. fcs 10 提案: フォルダ「見本カード」に組の名前を提案。同じ名前の勘定科目もあれば提案しない。
11. fcs 11 複製の B1 に組の名前が入り、`WRITTEN`。書くセルは B1 だけ（S9）。
12. fcs 12 フォルダの用意: 改名・新規作成のフォルダ名はカード名だけ、対応は組の名前。同名の勘定科目と両方を選ぶと `AMBIGUOUS_NAME`。カード名のフォルダがもうあれば `FOLDER_EXISTS`。
13. fcs 13 `token` が `newFolderName` の違いで変わる（下見と実行の間に種類・名前を変えたら版で `STALE`）。
14. fcs 14 ほかの顧客の行・A1〜K1 は変わらない（S10）。ログに名前が出ない（S11）。

### 9.2 `test/freee-export.test.js` に足す（fx 42〜）

15. fx 42 取引先・出金: R＝未払金・U＝カード名。ほかの 30 列は元と同じ（S3。1 セルずつ比べる）。
16. fx 43 取引先・入金: D＝未払金・G＝カード名。品目の出金・入金は X・J。
17. fx 44（S2・S4）カード側の取引先に値がある・どちら側か分からない・摘要が組の名前と同じ → `CARD_SIDE_INVALID`、一時ファイルを作らない。
18. fx 45（S5）B1 が親の科目だけ → `CARD_NAME_NEEDS_SUB`。補助のカードが無い顧客では、B1 が「未払金」でも今どおり作れる。
19. fx 46 一覧に無い組の名前 → `CARD_NAME_NOT_IN_FREEE`（`hasSubCards: true`）。
20. fx 47（S1）補助のカードがある顧客でも、B1 が普通の勘定科目名なら、書き出す中身は今と同じ。
21. fx 48 `freeeSplitCardSide_` が元の `dataRows` を書き換えない。表の読取は 1 回のまま。監査に名前が出ない。

### 9.3 画面 `test/freee-card-sub-ui.test.js`（新規、fcsu）

22. fcsu 1 節の出方（CSV なし・あり・親の科目なし）、見出しの番号。
23. fcsu 2 複数行の入力 → 送る一覧、空行・重なり・種類の変更、確認の窓の文、窓で「やめる」。
24. fcsu 3 使用中は外せない。外すと送る一覧から消える。
25. fcsu 4 窓の間に顧客・版が変わったら送らない。作業中・未保存の変更があるときは押せない。
26. fcsu 5 失敗の文（§8.5 の全部）、失敗のときに入力が残る。成功の後の読み直し。
27. fcsu 6 フォルダの節: カード名での「フォルダがあります」、確認の窓の「（freee：…）」、「未払金」を選べない。
28. fcsu 7 対応の表の組の名前と、「未払金」を選んだ行の注意。
29. fcsu 8 freee 取込用の止めの文 3 つ。

今あるテストで変えてよいのは、入口の数（`webapp-settings-load.test.js` の wsl 5: 40 → 41、直の数 36 → 37）、見出しの番号、表の幅（11 → 12）を見ているところだけ。変えた所は報告する。

### 9.4 わざと壊す（それぞれ赤になること）

R1 `Save_` が C 列に `candidates` を書く（fcs 9）／R2 CSV の差し替えで L を空にする（fcs 8）／R3 使用中の確かめを外す（fcs 7）／R4 組の名前を `／` で切って分ける（fcs 6）／R5 フォルダの名前に組の名前を使う（fcs 12）／R6 カード側を貸方と決めつける（fx 43）／R7 取引先の上書きの確かめを外す（fx 44）／R8 `CARD_NAME_NEEDS_SUB` を外す（fx 45）／R9 分けずに書き出す（fx 42）／R10 L1 の見出しを監査より先に書く（fcs 5）／R11 版の確かめを外す（fcs 5）／R12 画面で種類の変更を 2 件にする（fcsu 2）。

## 10. 実装の歩

1. **第 1 歩（サーバー）**: §4〜§7・§9.1・§9.2・R1〜R11。触るファイル: `src/47`・`src/49`・`src/46`・`src/80`・`test/freee-card-sub.test.js`・`test/freee-export.test.js`・§9.3 の最後に挙げた今あるテスト・代役。
2. **第 2 歩（画面）**: §8・§9.3・R12。
3. 監査（Opus xhigh）→ 直し → 直した所の監査 → main へ取り込み → 全テスト。

## 11. 本番に入れる前と、受入

1. push の手順は今までどおり。利用者の了解の後で行う。**push の前に**、本番の表「freeeカード科目」の L 列が空であることを読むだけで確かめる（L1 に別の文字があると、全顧客の表が読めなくなるため）。
2. push の直後に、登録済みの顧客を 1 件、読むだけで開き、表が今までどおり読めることを確かめる（L 列はまだ空）。
3. 受入（利用者、発端の顧客で）:
   1. 補助科目のカードを登録する（名前は freee からコピー）。候補に「未払金／（カード名）」が出る。
   2. カードフォルダに対応づけて保存する。
   3. 記帳する。転記シートの B1 が「未払金／（カード名）」になる。
   4. freee 取込用 Excel を作り、開いて見る。貸方勘定科目が「未払金」、貸方取引先（か品目）がカード名、借方取引先がお店の名前。
   5. freee の取り込みの確認の画面で、**カード名が「新規登録」に出ていない**ことを確かめてから登録する。出ていたら登録せずにやめて、名前の違いを直す。
   6. freee の補助残高で、前からあるカードの残高に足されている。
   7. カード名を勘定科目にしている顧客でも 1 回作り、今までと同じ形になる。

## 12. 今回はしないこと

- 内訳管理の CSV・取引先の CSV の取り込み（内訳管理を設定していない顧客では空になるため。手の登録で困ったら考える）。
- 「未払金」以外の勘定科目の補助科目。
- 作成済みの転記シートの B1 を直すこと（今どおり利用者が手で直す。「未払金／（カード名）」と入れれば Excel は作れる）。
- 今の「Excel ダウンロード」（転記シートそのまま）を分けた形にすること。**補助科目の顧客で、そのファイルを freee に取り込んではならない**（「未払金／…」という勘定科目ができる）。freee には［freee 取込用 Excel を作る］のファイルを使う。
- freee API での確認。

## 13. 記録

- 2026-12-26 第 1 歩（サーバー、`862cae9`）: 関連 236/236、わざと壊す R1〜R11 は全部赤。
- 2026-12-26 第 2 歩（画面、`b605fb9`）: 関連 175/175、R12 赤。
- 2026-12-26 監査（Opus xhigh、`3c36a08..b605fb9`）: C0・H0・M1・L6 → §14。第 3 歩（`7eb0265`）で直した。関連 222/222、R13〜R18 赤。
- 2026-12-26 直した所だけの監査（Opus xhigh、`b605fb9..7eb0265`）: C0・H0・M1・L3 → §15。第 4 歩で 4 件とも直した。関連 229/229、R19〜R25 赤。差分は Claude が全部読んだ。
- 全テストは作業場所で 2881/2978（落ちた 97 は、手元専用の固定データが無い `ENOENT` だけ）。main での結果は PROGRESS.md に書く。
- 決めたこと: `NAME_HAS_PARENT` の文は、名前が分かるときは「「（名前）」は「未払金／」を付けずに、カード名だけを入れてください。」と名前を出す（ほかの `SUB_INVALID` の文と同じ形）。

## 14. 監査（Opus xhigh、2026-12-26、`3c36a08..b605fb9`）と 1.1 の直し

結果: C0・H0・M1・L6。S2 だけが成り立っていなかった（M1）。

### 14.1 サーバー

1. **M1（S2）** `46` に純粋な関数 `freeeCardLabelProblems_(rows, cardRow)` を足す。`rows` は書き出す行（分けたときは `cardSplit.rows`、分けないときは `dataRows`）。返す値は `[{importRow, reason: 'LABEL_LEFT'}]`（1 行に 1 件まで）。
   - `cardRow.subCards.length === 0` なら `[]`（S1）。
   - 32 セルのどれかが、**登録済みのどれかの `label`** と同じ → 1 件。
   - D（3）・R（17）が文字列で、`未払金／` で始まり、`cardRow.accountNames` に無い → 1 件（登録を外した組の名前・書き間違い）。
   - 呼ぶのは、B1 が補助のカードのときと、B1 が CSV の勘定科目にあるとき（B1 そのもので止まるときは呼ばない）。問題があれば `CARD_SIDE_INVALID` で止める。
   - `freeeSplitCardSide_` の中の `LABEL_LEFT` の確かめは無くし、この関数に一本化する。
2. **L1** `CARD_SIDE_INVALID` の `count` と `rows` は、**1 行に 1 件**（最初の理由だけ）。順は、分け方の問題 → 同じ行に無ければ `LABEL_LEFT`。`rows` は行番号の順に並べる。
3. **L4** `freeeCardNamesSaveSubCards_`: 新しい一覧が今の一覧から減らしただけ（どの 1 件も、今の一覧に同じ `kind`・`name` がある）なら、親の科目が CSV に無くても `SUB_NO_PARENT` にしない。

### 14.2 画面

1. 何も入力せずに［登録する］を押したら「カード名を入れてください。」と知らせる（「もう登録されています。」は、入力があって全部登録済みのときだけ）。
2. **L2** `freeeCardFolderHasUnsavedTableChanges()`: 「外す」の印が 1 つでもあるか、触った行のうち、今の選択が保存済みの値（無ければ空）と違うものが 1 つでもあれば真。選んで元に戻しただけ・提案を「（未設定）」にしただけなら偽。
3. **L3** `loadFreeeCardStart(customerId)`: 今と同じ顧客の読み直しでは、補助のカードの入力欄と種類の選択を残す。顧客が変わったときと、補助のカードの登録が成功したときは空にする。
4. **L4** 親の科目が CSV に無いとき（`subParentAvailable` が false）でも、使っていないカードの［外す］は押せる（今のまま）。
5. `CARD_SIDE_INVALID` の文を「カードの勘定科目と補助科目を分けられない行が（n）件あります（取込用の（行番号）行目）。相手の勘定科目に「未払金／（カード名）」が入っていないか、取込用シートの数式が変わっていないか確かめてください。」に替える。

### 14.3 テスト（足すもの）

- **fx 49**（M1）B1＝カード A の組・相手の科目＝カード B の組 → `CARD_SIDE_INVALID`（`LABEL_LEFT`）、一時ファイルを作らない。
- **fx 50**（M1）B1＝普通の勘定科目・相手の科目＝カード B の組／登録に無い `未払金／…` → 止まる。補助のカードが無い顧客では、同じ行でも今どおり作れる。相手の科目が `未払金` だけなら止まらない。CSV に本当にある勘定科目 `未払金／…` なら止まらない。
- **fx 51**（L1）1 行に問題が 2 つ → `count: 1`。31 行に問題 → `count: 31`・`rows` は 30 件。
- **fcs 15**（L4）「未払金」の無い CSV の行に補助のカードが残っている → 減らすことはでき、足すこと・種類を変えることは `SUB_NO_PARENT`。
- **fcs 16**（L5）読み返しの L 列だけが違う → `WRITE_VERIFY_FAILED`。
- **fcs 17**（L5）L1 の見出しは書けて行の書込が失敗 → 失敗を返す。もう一度の登録で正しくなり、見出しは 1 つ。
- **fcs 18**（L5）前の版が A〜K だけを書いた後（版が 1 進み、L はそのまま）でも、補助のカードが読める。
- **fcs 14** を強くする: 登録・フォルダの用意の実行（改名まで）・B1 の書込の失敗を通した後のログに、カード名が無い（途中で `clearLogs()` しない）。
- **fcsu 9** 空の入力の知らせ。選んで元に戻した・提案を「（未設定）」にしたときに、登録と［外す］とフォルダの用意が押せる。
- **fcsu 10**（L3）対応の保存・CSV の差し替えの後に入力が残る。顧客を変えたとき・登録の成功の後は空になる。
- **fcsu 11**（L5）［外す］の窓の間に顧客・版が変わったら送らない。
- わざと壊す: R13 別のカードの組の名前を見ない（fx 49）／R14 分けたときだけ調べる（fx 50）／R15 問題の数を数える（fx 51）／R16 読み返しを 11 列に戻す（fcs 16）／R17 未保存を「触ったか」だけで決める（fcsu 9）／R18 いつも入力を消す（fcsu 10）。

### 14.4 直さず記録すること

- 勘定科目 CSV を登録していない顧客が、B1 に手で組の名前を書いた場合は止まらない（§6.1 の 1 の決めどおり。CSV が無い顧客は、今も B1 の名前を確かめていない）。
- カード側の欄の数値の 0・空白だけの文字は「空」とみなして上書きする（今の決まりどおり）。

## 15. 直した所だけの監査（Opus xhigh、2026-12-26、`b605fb9..7eb0265`）と 1.2 の直し

結果: C0・H0・M1・L3。前の M1（S2）は直っている。新しい M1 は §14.2-3 の直しで入ったもの。

### 15.1 直し

1. **M1** `81` の `openFreeeCardForRegisteredCustomer`: `loadFreeeCardStart(customerId)` の前で `state.freeeCardCustomerId` を入れている 1 行を消す（`loadFreeeCardStart` が自分で入れる）。先に入れると「同じ顧客の読み直し」と見なされ、前の顧客の入力欄と種類が次の顧客に残る。
2. **L1** `47` の `freeeCardSubNormalize_`: 前後の空白を外した名前が `未払金／` か `未払金/`（半角）で始まるなら `{ok: false, reason: 'NAME_HAS_PARENT'}`（`NAME_TOO_LONG` の後、`NAME_UNUSABLE` の前）。親の名前と区切りは定数から作る。途中に `／` があるだけの名前は今どおり使える。
   - `81` の `SUB_INVALID` の文: 「（n）件目は「未払金／」を付けずに、カード名だけを入れてください。」
3. **L1 の続き** `46` の `freeeCardLabelProblems_`: D・R の確かめは、前後の空白を外した文字が `未払金／` か `未払金/`（半角）で始まり、**もとの文字**が `accountNames` に無いときに 1 件。`accountNames` にあるなら止めない。
4. **L2** `81`: 入力欄と種類を空にするのは、**登録**が成功したときだけ。［外す］が成功したときは残す（`saveFreeeCardSubCards` の `expected` に `clearInput: true` を渡すのは `registerFreeeCardSubCards` だけ）。

### 15.2 テスト（足すもの）

- **fcsu 12**（M1）顧客 A で名前を入れ種類を「品目」にしたまま、「顧客一覧への登録」で顧客 B を登録し［続けて freee のカード名を設定］を押す → 入力欄は空・種類は「取引先」。
- **fcsu 13**（L2）名前を入れ種類を「品目」にしたまま、別のカードを［外す］→ 入力と種類が残る。`NAME_HAS_PARENT` の文。
- **fcs 19**（L1）`未払金／見本カード`・前後に空白の付いたもの・`未払金/見本カード` は `SUB_INVALID`（`NAME_HAS_PARENT`）で、何も書かない。`見本／カード`・`未払金カード` は登録できる。
- **fcs 20**（L3）「未払金」の無い CSV の行でも、対応で使っているカードは外せない（`SUB_IN_USE`）。
- **fx 52**（L3）補助のカードが 2 つ、B1＝1 つ目の組。**2 つ目**の組の名前が D・R 以外の列（相手側の取引先、摘要）にある → `LABEL_LEFT`。
- **fx 53**（L1・L3）登録に無い `未払金／…` が R にある／前に空白の付いた ` 未払金／…`／半角の `未払金/…` → 止まる。その文字が CSV の勘定科目にあるなら止まらない。
- **fx 54**（L3）取込用の 2 行目が `LABEL_LEFT`、3 行目が分け方の問題 → `rows` は 2 行目・3 行目の順、`count: 2`。
- わざと壊す: R19 消した 1 行を戻す（fcsu 12）／R20 ［外す］でも空にする（fcsu 13）／R21 `NAME_HAS_PARENT` を外す（fcs 19）／R22 登録済みの 1 つ目の組だけを見る（fx 52）／R23 頭の確かめを D だけにする（fx 53）／R24 並べ替えを外す（fx 54）／R25 親が無いとき `SUB_IN_USE` を見ない（fcs 20）。
