# 明細の読み方 第 3 段（足りない形式・会員の見出し行・明細 1 行のファイルの判定） 仕様書

作成日：2026-11-29
版：1.0
読者：本仕様だけを読んで実装する実装者（AI を含む）。書いてあることは変えない。書いていないことは安全側で決め、決めたことは全部報告する。
前提：形式の定義と投入（`src/04_Provisioning.gs`）・形式の判定（`src/13_CardDetector.gs`）・抽出と除外（`src/24_Parser_Generic.gs`）・「仕入れ専用」（`spec_purchase_only.md`）・診断（`src/97_Ops.gs` の `opsDiagnoseCustomerFolder`、`spec_csv_excel_same.md` §3.6〜§3.8）。

改訂履歴：
- 1.0（2026-11-29）：初版。利用者の依頼「明細の形式の残りを進める」（2026-11-29）。中身の切り分けは Claude の判断（§9）。

**この仕様書と、実装・テストには、実在の顧客名・顧客 ID・Drive の ID・明細の中身（店名・金額・カード番号・名義人）を書かない。**リポジトリは公開である。テストの値はすべて架空にする（例：`K9001`・`架空ストア`・`甲野 太郎 様`・`テストカード`）。

---

## 1. 何を作るか

### 1.1 背景（事実。2026-11-29 に本番の 1 人目の顧客の明細フォルダを診断した結果。中身はここに写さない）

79 本のうち、判定できたのは 37 本、形式不明は 40 本（ほかに PDF 1・フォルダへのショートカット 1）。形式不明の内訳と、本仕様で扱うかどうか：

| 何が足りないか | 本数の目安 | 本仕様 |
|---|---|---|
| (a) イオン系の 10 列（用途が J 列。`aeon_x9` は 9 列・用途 I） | 14 | **§3 で形式を足す** |
| (b) 三井住友系の 6 列・用途の列なし（「仕入れ専用」。1 行目は氏名行で見出しの行が無い。`smbc_family_x7` の予備は判定の語が `様` だけなので作られない＝`spec_purchase_only.md` §2.3 の 7） | 8 | **§4 で形式を足す** |
| (c) 明細が 1 行だけで、下に「日付が空・金額あり」の合計行があるファイルが、登録済みの形式でも形式不明になる（判定の標本 2 行のうち 1 行しか型が合わず、過半数にならない） | 1〜4 | **§2 で判定を直す** |
| (d) 三井住友系の家族カード：会員ごとの見出し行（1 行目と同じ「氏名 様・番号・カード名」の 3 つの文字）が明細の途中にあり、日付の読めない取引として要確認になる（1 本に 3〜5 行） | 判定できた 3 本 | **§5 で除外の規則を足す** |
| (e) 診断が「仕入れ専用」の予備（`detectFileFormat_`）を使わないので、取込では読めるファイルも診断では形式不明と出る | — | **§6 で診断を直す** |
| (f) リクルートカードなど、まだ一度も登録していないカードの形式 | 3 | 扱わない（利用者が画面で登録する。§2 の直しが入れば明細 1 行のファイルも登録後に読める） |
| (g) 出金・入金・残高の列を持つ形（銀行の入出金明細の形） | 1 | 扱わない（入金の扱いは利用者の決定が要る） |
| (h) 見出しのセルが欠けたファイル・カードフォルダの中のフォルダ・明細ではないフォルダ | 5 | 扱わない |

### 1.2 本仕様がすること

1. **判定の過半数は「日付のある標本」で数える**（§2）。
2. **形式 `aeon_x10` を足す**（§3）。
3. **形式 `smbc_family_x6` を足す**（§4。用途の列なし）。
4. **三井住友系の形式に、会員の見出し行を除く規則 `member` を足す**（§5）。
5. **本番のカード形式マスターへ入れる関数 `installPhase3Formats(apply)`**（§7。既定は見るだけ）。
6. **診断を取込と同じ判定にする**（§6）。

### 1.3 変えないもの・しないこと

- 取込の流れ（`71`）・用途の決め方（`31`）・画面（`80`・`81`）・形式の登録（`19`）は変えない。
- `detectorProfileSamples_` と `detectorTableWidth_` は変えない（**表の幅の数え方は今のまま**。変えると、画面で登録済みの形式の幅が合わなくなる）。
- `purposeAbsentVariant_` の条件（判定の語 3 つ以上・`sectionBreakRule` があれば作らない）は変えない。
- `applyExclusionRules` の本体は変えない（規則はデータで足す）。
- 金額の読める行を黙って除外する規則は足さない。
- 取込の往復（Sheets・Drive の読み書き）を増やさない。

---

## 2. 判定の過半数を「日付のある標本」で数える（`13_CardDetector.gs`）

### 2.1 今の動き

`matchesColumnProfile(sheet, formatRow)` は、`detectorProfileSamples_` が集めた標本（データ開始行から、日付の列か金額の列のどちらかが空でない行を最大 `sampleRows` 行）のうち、必須の列の型が合う行が過半数（`conforming * 2 > samples.length`）なら真。

明細 1 行＋合計行（日付が空・金額あり）のファイルは、標本 2 行・型が合う 1 行で `1 * 2 > 2` が偽になり、形式不明になる。

### 2.2 新しい関数

```
/**
 * 標本のうち、日付の列が空でない行。1 行も無ければ標本をそのまま返す。
 * @param {!Array<!Array<*>>} samples detectorProfileSamples_ の戻り値
 * @param {!Object} formatRow
 * @return {!Array<!Array<*>>}
 */
function detectorDatedSamples_(samples, formatRow)
```

処理：
1. `dateIndex = parserDateColumnIndex_(formatRow)`。
2. `dateIndex < 0` なら `samples` を返す。
3. `dated = samples.filter(row => !isParserBlank_(row[dateIndex]))`。
4. `dated.length > 0` なら `dated`、0 なら `samples` を返す。

「空でない」だけを見る。日付として読めるかは見ない（読めない文字の行は標本に残り、型が合わない行として数える＝今と同じ）。

### 2.3 `matchesColumnProfile` の変更

- 標本 `samples` の集め方、`!samples.length` のときの偽、幅 `width` の計算（`detectorTableWidth_(rows, formatRow.headerRow, samples)`）と上限・下限の比べ方は**変えない**（幅は今までどおり全部の標本から）。
- 過半数だけ変える：`var judged = detectorDatedSamples_(samples, formatRow);` とし、`conforming` を `judged` から数え、`return conforming * 2 > judged.length;`。

### 2.4 ほかの呼び出し元

`detectorProfileSamples_` を直接使う場所（`19_FormatRegistration.gs` の幅の計算、`formatNearest_` など）は変えない。`matchesColumnProfile` を通る場所は全部この動きになる。

---

## 3. 形式 `aeon_x10`（`04_Provisioning.gs` の `ANNOTATED_FORMAT_SPECS_`）

`aeon_x9` の定義を写し、次だけ変えた要素を `aeon_x9` の直後に足す：

| 項目 | 値 |
|---|---|
| `formatId` | `'aeon_x10'` |
| `formatName` | `'イオン系Excel（10列・数値YYMMDD・用途J）'` |
| `purposeColumn` | `'J'` |
| `columnProfile` | `{minColumns: 10, maxColumns: 10, sampleRows: 5, columns: [` `aeon_x9` と同じ 3 つ `]}` |

`keywordRule`・`headerRow: 8`・`dataStartRow: 9`・`dateColumn: 'A'`・`merchantColumn: 'C'`・`amountColumn: 'G'`・`cardNameRule`・`sectionBreakRule`・`exclusionRule`・`countTotalRule`・`billingRule`・`fileTypes` は `aeon_x9` と同じ値を**書き下す**（参照で共有しない。一覧は 1 要素ずつ読める形のままにする）。

---

## 4. 形式 `smbc_family_x6`（同じ一覧）

`smbc_family_x7` の定義を写し、次だけ変えた要素を `smbc_family_x7` の直前に足す：

| 項目 | 値 |
|---|---|
| `formatId` | `'smbc_family_x6'` |
| `formatName` | `'三井住友系Excel（6列・用途の列なし）'` |
| `purposeColumn` | 書かない（プロパティを置かない） |
| `columnProfile` | `{minColumns: 6, maxColumns: 6, sampleRows: 5, columns: [` `smbc_family_x7` と同じ 3 つ `]}` |
| `exclusionRule.rules` | `smbc_family_x7` の 2 つ（`deposit`・`total`）＋§5 の `member` |

`amountFallbackColumn: 'F'`・`cardNameRule`・`billingRule` などは `smbc_family_x7` と同じ値を書き下す。

用途の列が無い形式の動きは今ある決まりのまま（`spec_purchase_only.md` §4・§5）：ファイル名が「仕入れ専用」なら全行 `仕入れ`、そうでなければ用途が全行空で要修正（転記しない）。**本仕様で `31`・`71` は変えない。**

---

## 5. 会員の見出し行を除く規則 `member`

### 5.1 規則

```
var SMBC_MEMBER_RULE_ = Object.freeze({id: 'member', target: 'cell', column: 'A',
  match: 'contains', value: '様', onlyWhenDateEmpty: true});
var SMBC_MEMBER_FORMAT_IDS_ = Object.freeze(
  ['smbc_family_x6', 'smbc_family_x7', 'smbc_family_x8', 'smbc_family_x9']);
```

`DOCOMO_DEPOSIT_RULE_` と同じ理由で、`ANNOTATED_FORMAT_SPECS_` より前に置く。

意味：**日付の列（A）のセルに `様` があり、日付として読めない行は取引ではない。**三井住友系の家族カードでは、会員ごとの明細の前に 1 行目と同じ形の行（A＝`氏名 様`、B＝番号、C＝カード名）が入る。C は文字なので金額は読めない。

`column` は A に固定する（4 つの形式とも日付の列は A）。**行全体（`target: 'row'`）で見ない** ── 店名に `様` を含み日付が読めない本物の取引を黙って落とさないため。A に `様` が無い行（A が空で B に `様`、など）はこの規則に当たらず、今までどおり要確認になる。

### 5.2 一覧の定義へ足す

`ANNOTATED_FORMAT_SPECS_` の `smbc_family_x7`・`smbc_family_x9` と、§4 の `smbc_family_x6` の `exclusionRule.rules` の末尾に `SMBC_MEMBER_RULE_` を足す。`installSmbcXlsxFormat`（`smbc_family_x8`）の `rules` の末尾にも足す。`smbc_family_csv` は退役済みなので変えない。

---

## 6. 診断を取込と同じ判定にする（`97_Ops.gs` の `diagExamineFile_`）

**`97_Ops.gs` は文字列の中に NUL バイトを 2 つ含む。**ファイル全体を書き直さず、該当の関数だけを置換で直す。直した後に NUL の数が 2 のままであることを確かめて報告する（`node -e "console.log(require('fs').readFileSync('src/97_Ops.gs').filter(b => b === 0).length)"`）。

変更は `diagExamineFile_` の中だけ：

1. `detections`（シートごとの `detectFormatWith`）は**残す**（`item.candidates` を作るのに使う）。
2. `var result = aggregateSheetDetections(detections, {...})` を、`var result = detectFileFormat_(usable, sheets, read.fileType, name, {origin: 'DISCOVERY', fileName: name, fileType: read.fileType, sourceId: id});` に替える。
3. `result.status === 'RESOLVED'` で `result.purposeColumnAbsent === true` のとき：`item.purposeColumnAbsent = true` を足し、`format` を `Object.assign({}, format, {purposeColumn: null})` にしてから `parseFile` と `extractBillingYearMonth` に渡す（`71` の §3.3 と同じ）。
4. それ以外の出力（`status`・`formatId`・`formatVersion`・`rows`・`billing`・`txCount`・`purposeBlank`・`dateUnreadable`・`amountUnreadable`・`merchantBlank`・`excluded`・`stopReason`・`nameTotal`・`nearest`・`shape`・`details`）は変えない。
5. 診断は読むだけのまま（書込 0）。

---

## 7. 本番へ入れる関数（`04_Provisioning.gs`）

```
/**
 * 第 3 段の形式と規則をカード形式マスターへ入れる。既定は見るだけ（何も書かない）。
 * @param {boolean=} apply true のときだけ書く
 * @return {{apply:boolean, formats:!Array<!Object>, memberRule:!Array<!Object>}}
 */
function installPhase3Formats(apply)
```

処理の順：

1. `loadSettingsFromProperties()`。`var doApply = apply === true;`
2. **新しい形式（`aeon_x10`・`smbc_family_x6`）：**それぞれ `ANNOTATED_FORMAT_SPECS_` から `formatId` で定義を取り、`Object.assign({parserKind: 'generic', version: 1, revisionReason: 'NEW'}, spec)` を作る。
   - `loadFormatDefinitions({formatId: id})`（全部の版）が 1 行でもあれば `{formatId, action: 'ALREADY_EXISTS'}`（有効・無効を問わない。**同じ ID を二重に入れない・無効にした形式を勝手に戻さない**）。
   - 無ければ、見るだけのとき `{formatId, action: 'WOULD_INSTALL'}`、`doApply` のとき `installCardFormat(...)` を呼び `{formatId, action: 'INSTALLED', version, rowNumber}`。
3. **規則 `member`：**`SMBC_MEMBER_FORMAT_IDS_` のそれぞれについて `loadFormatDefinitions({formatId: id, enabled: true})[0]` を読む。
   - 無い → `{formatId, action: 'NOT_INSTALLED'}`。`valid` でない → `{formatId, action: 'INVALID_DEFINITION'}`。
   - `exclusionRule.rules` に `id === 'member'` がある → `{formatId, action: 'ALREADY_SET'}`。
   - 無ければ、**本番に入っている今の定義**の `exclusionRule` を深く写し（`JSON.parse(JSON.stringify(...))`）、`rules` の末尾に `SMBC_MEMBER_RULE_` の写しを足したものを「あるべき値」にする（コードの定義で置き換えない。`installDocomoDepositRules` と同じ考え）。見るだけのとき `{formatId, action: 'WOULD_ADD'}`。
   - `doApply` のとき、足す形式が 1 つ以上あれば `patchFormatField_('exclusionRule', wanted, 'ENHANCEMENT')` を **足す形式だけ**を入れた `wanted` で 1 回呼び、その結果から `{formatId, action: 'ADDED', version}` を作る。
   - 手順 2 の直後に読むので、`doApply` で入れたばかりの `smbc_family_x6` は `ALREADY_SET` になる（定義に `member` が入っている）。見るだけのときは `NOT_INSTALLED` と出る ── そのままでよい。
4. 結果を `Logger.log(JSON.stringify(result, null, 2))` して返す。

`installCardFormat`・`patchFormatField_`・`loadFormatDefinitions` は変えない。形式の読み込みのキャッシュ（`forgetFormatDefinitions_`）が要るかは実装で確かめ、手順 2 の書込の後に手順 3 が古い一覧を読まないようにする（テスト fp3 13）。

---

## 8. 安全の条件（テストで確かめる）

- S1：金額の列が数として読める行は、`member` では除外されない（A に `様` があるときだけ当たり、その行の C は見ない ── ただし A に `様` があり C が数の行は見出し行ではないので、**テストでこの行が除外されることを固定し、§9 の 4 に書いた理由を注釈に残す**）。
- S2：A が日付として読める行は、ほかの列に `様` があっても取引のまま。
- S3：`installPhase3Formats()`（引数なし・`false`・`'true'`・`1`）は 1 セルも書かない。
- S4：`installPhase3Formats(true)` を 2 回続けて呼ぶと、2 回目は 1 セルも書かない。
- S5：`member` を足した新しい版は、元の版の `amountFallbackColumn`・`cardNameRule`・`billingRule`・`columnProfile`・`answers`・既存の `rules` をそのまま持つ。
- S6：判定の幅は変わらない（日付の無い標本が右へはみ出していれば、今までどおり上限を超えて偽）。
- S7：実サンプルの固定データのテスト（`phase6-real-samples.test.js` ほか）は worktree では ENOENT で落ちる（直さない）。main で流したときに、今ある期待値が 1 つも変わらないこと（変わったら実装を止めて報告）。

---

## 9. Claude の判断の記録（利用者の決定ではないもの）

1. **(b) は予備の条件をゆるめず、用途の列の無い形式を 1 つ足す。**`様` だけの形式の予備を許すと、別のカードの 6 列を「仕入れ専用」の名前だけで読んでしまう（`spec_purchase_only.md` §13）。形式として足せば、「仕入れ専用」でない 6 列は用途が空で要修正に落ち、転記されない。
2. **(c) は「日付のある標本」だけで過半数を数える。**幅は変えない。日付の列が空の行は、どの形式でも取引の型の見本にならない（合計行・会員値引の行）。
3. **(a) は画面の登録に任せず、初期の形式として足す。**本数が最も多く、列の並びは `aeon_x9` と同じで用途の列だけが違う。
4. **`member` は A の `様` だけを見る。**A に `様` があれば日付ではないので、その行が取引である見込みは無い（取引なら A は日付）。
5. **(f)(g)(h) は扱わない。**(f) は画面で登録できる。(g) は入金の列の意味を利用者に聞いてから。(h) は 1〜2 本ずつで、ファイルの側を直すほうが早い。

---

## 10. テスト（新しいファイル `test/formats-phase3.test.js`。名前は `fp3 N: …`）

作り物の表だけで書く（`test/purchase-only.test.js` の作り方にならう）。`test/gas-stubs.js` は変えない（足りなければ止めて報告）。

**§2 判定**
- fp3 1：明細 1 行＋合計行（日付が空・金額あり）の表が、その形式で `matchesColumnProfile` 真（今は偽）。
- fp3 2：日付のある標本 3 行のうち 2 行の型が合わなければ偽（日付の無い行を足しても真にならない）。
- fp3 3：日付のある標本が 0 行なら、全部の標本で数える（今と同じ結果）。
- fp3 4：日付の無い標本が上限より右にセルを持てば偽（幅は全部の標本から。S6）。
- fp3 5：`detectorDatedSamples_` は日付の列が無い形式（`dateIndex < 0`）で標本をそのまま返す。

**§3 `aeon_x10`**
- fp3 6：定義が `formatRowFromValues_`（`cardFormatRowValues_` を通した行）で `valid`。
- fp3 7：10 列の作り物の表が、`aeon_x9`・`aeon_x10` の両方がある中で `aeon_x10` だけに当たる。9 列は `aeon_x9` だけ。
- fp3 8：`parseFile` で用途が J 列から読まれ、「分割・ボーナス払い明細」の見出しで打ち切られる。

**§4 `smbc_family_x6`**
- fp3 9：定義が `valid`、`purposeColumn` が空。
- fp3 10：6 列の作り物の表（1 行目が氏名行）が、`smbc_family_x6`・`x7`・`x8`・`x9` がある中で `x6` だけに当たる。7 列は `x7` だけ。
- fp3 11：ファイル名が「仕入れ専用」の 6 列は、`detectFileFormat_` が普通の判定で `RESOLVED`（`purposeColumnAbsent` は付かない）、`resolvePurposes` の結果が全行 `仕入れ`。
- fp3 12：ファイル名が「仕入れ専用」でない 6 列は、用途が全行空（要修正の道。`purchase-only.test.js` で用途の列なしの形式を確かめているテストと同じ確かめ方）。

**§5 `member`**
- fp3 13：明細の途中の行（A＝`甲野 太郎 様`、B＝文字、C＝文字）が `excludedRows` に `ruleId: 'member'` で入り、取引にならない（4 つの形式それぞれ）。
- fp3 14：A が読める日付で B に `様` を含む行は取引のまま（S2）。
- fp3 15：A が空で B に `様`、C が数の行は `member` で除外されない。
- fp3 16：A に `様` があり C が数の行は `member` で除外される（S1。注釈つき）。

**§7 `installPhase3Formats`**
- fp3 17：見るだけ（引数なし・`false`・`'true'`・`1`）は書込 0、`WOULD_INSTALL`・`WOULD_ADD`・`NOT_INSTALLED` を返す（S3）。
- fp3 18：`true` で 2 つの形式が入り、入っていた三井住友系の形式に `member` が足され、ほかの項目が元の版と同じ（S5）。旧い版は無効で残る。
- fp3 19：2 回目の `true` は書込 0、全部 `ALREADY_EXISTS`・`ALREADY_SET`（S4）。
- fp3 20：`aeon_x10` が無効の版だけ残っているとき、`ALREADY_EXISTS` で入れ直さない。
- fp3 21：三井住友系の形式が 1 つも入っていなくても例外を出さず `NOT_INSTALLED`。
- fp3 22：本番の今の定義に、コードに無い規則（例：`{id: 'extra', …}`）があれば、`member` を足した後も残る。

**§6 診断**
- fp3 23：「仕入れ専用」の名前で予備に当たる表は、診断の項目が `status: 'RESOLVED'`・`purposeColumnAbsent: true`・`txCount` を持つ。
- fp3 24：同じ表で「仕入れ専用」でない名前なら今までどおり `UNKNOWN_CARD_FORMAT`・`nearest`・`shape`。

**既存のテスト**
- 形式の一覧の数や ID を固定しているテスト（`phase6-format-batch1.test.js` など）は、2 つ増えたぶんだけ直してよい。直したテストと理由を全部報告する。
- それ以外の既存テストが赤になったら、テストを直さず実装を見直す。見直しても赤なら止めて報告する。

---

## 11. 変異（入れて回し、赤になるテストを記録して戻す）

| 番号 | 変異 | 赤になるはず |
|---|---|---|
| R1 | `matchesColumnProfile` の過半数を `samples` に戻す | fp3 1 |
| R2 | `detectorDatedSamples_` が 0 行でも `dated` を返す | fp3 3 |
| R3 | 幅を `judged` から数える | fp3 4 |
| R4 | `aeon_x10` の `purposeColumn` を `'I'` に | fp3 8 |
| R5 | `aeon_x10` の `maxColumns` を消す | fp3 7 |
| R6 | `smbc_family_x6` の `maxColumns` を 7 に | fp3 10 |
| R7 | `SMBC_MEMBER_RULE_` の `target` を `'row'` に | fp3 14 か fp3 15 |
| R8 | `SMBC_MEMBER_RULE_` の `onlyWhenDateEmpty` を消し `column` を `'B'` に | fp3 14 |
| R9 | `installPhase3Formats` の `doApply` を `Boolean(apply)` に | fp3 17 |
| R10 | 新しい形式の存在確認を `enabled: true` だけに | fp3 20 |
| R11 | `member` の「あるべき値」をコードの定義から作る | fp3 22 |
| R12 | 診断で `purposeColumn: null` にしない | fp3 23 |

---

## 12. 実装の歩（1 歩ごとにテストを足して全体を回す）

1. §2（`13`）＋ fp3 1〜5 ＋ R1〜R3。
2. §3・§4・§5 の定義（`04`）＋ fp3 6〜16 ＋ R4〜R8、既存の一覧のテストの直し。
3. §7（`04`）＋ fp3 17〜22 ＋ R9〜R11。
4. §6（`97`。NUL の数を確かめる）＋ fp3 23〜24 ＋ R12。

## 13. 変えてよいファイル

`src/04_Provisioning.gs`・`src/13_CardDetector.gs`・`src/97_Ops.gs`（`diagExamineFile_` だけ）・`test/formats-phase3.test.js`（新規）・形式の一覧の数を固定している既存テスト。ほかは変えない。

## 14. 本番での手順と受入

### 14.1 手順（Claude。どの書込も利用者の了解を得てから）

1. 監査（Opus xhigh）→ 了解 → main へ ff → main で全テスト → 前の pull で本番と一致 → `clasp push` → 後の pull → タグ → GitHub へ push。
2. `installPhase3Formats()`（見るだけ）の結果を利用者に見せる → 了解 → `installPhase3Formats(true)` → もう一度見るだけで `ALREADY_*` だけになることを確かめる。
3. 1 人目の顧客の診断をもう一度流し、形式不明の数と、三井住友系の「日付の読めない行」の数を前（2026-11-29：形式不明 40）と比べる。
4. **注意：**`member` を足すと三井住友系の形式の版が上がる。取込の途中（要確認待ち）の三井住友系のファイルを「取込待ちに戻す」と、見出し行の要確認が取引ログに残ったまま読み直しになる。手順 2 の前に、三井住友系で要確認待ちのファイルが無いことを利用者に確かめる。

### 14.2 受入（利用者）

1. イオン系（10 列）の明細が［記帳を実行］で読める。
2. 6 列の「仕入れ専用」（三井住友系）が読め、全行が仕入になる。
3. 家族カードの明細で、会員の見出し行が要確認に出ない。

## 15. 実装と監査の記録

### 15.1 実装（2026-11-29）

- worktree のブランチ `go/formats-phase3`、go-job 1 回（OpenCode・Go の DeepSeek V4.1 Flash）。コミット `10b1bf8`。
- 変わったファイル：`src/04_Provisioning.gs`・`src/13_CardDetector.gs`・`src/97_Ops.gs`（`diagExamineFile_` だけ。NUL は 2 個のまま）・`test/formats-phase3.test.js`（新規、fp3 1〜24）・`test/phase9-format-registration.test.js`（`coll 5` の期待値に `member` を 1 行。`smbc_family_x9` の規則が増えたため）。
- worktree の全テスト 2316/2413（落ちるのは固定データが無い ENOENT の 97 件だけ。作業前は 2292/2389）。変異 R1〜R12 は全部赤。R5 は初め fp3 7 が緑だったので「11 列はどの形式にも当たらない」を足した。
- 実装者の判断：fp3 3 は日付を必須にしない形式で確かめる／診断の fp3 23・24 は CSV と `ucs_family` の予備で作る／`forgetFormatDefinitions_()` を 2 回の書込の後に呼ぶ。

### 15.2 監査（Opus xhigh、2026-11-29）：Critical 0・High 0・Medium 1・Low 2

- **M1（記録して進める。Claude の判断）：`smbc_family_x6` が、用途の少ない 7 列の明細を拾いうる。**表の幅は見出しの行と先頭 5 行の標本から数える（§1.3 で変えないと決めた）。三井住友系は 1 行目が氏名行（A〜C）なので、7 列の明細でも G1 が空で先頭 5 行の用途が空なら幅は 6 になる。今までは形式不明だったが、これからは `smbc_family_x6` で読まれ、G 列（用途）を読まない。
  - 「仕入れ専用」のファイル：全行 `仕入れ` で、決定どおり。
  - それ以外：用途が全行空で要修正に落ち、転記されない（止まる側）。ただし顧客には「全行の用途が空」と伝わる。
  - それ以外で、ファイル名に当たる使用用途補完マスターの行があるとき：全行がその用途で転記され、G 列に書いてあった用途は使われない。**ここだけが黙って違う用途になる道。**
  - 直さない理由：幅の数え方を変えるか、用途の列の無い形式に「上限より右にセルがあれば当てない」を足すことになるが、後者は 6 列の「仕入れ専用」で G 列に備考（返品の印）がある実物を形式不明に戻してしまう。同じ種類の危うさは今もある（8 列で H が空の明細が 7 列の形式に当たる）。次の仕様で、ファイル名が「仕入れ専用」でないときだけ止める形を検討する。
- **L1：テストの弱いところ。**fp3 2 は前の実装でも偽／fp3 12 は `resolvePurposes` までで、取込の最後（要修正・転記 0 行）まで見ていない／M1 のテストが無い／S5 は `smbc_family_x7` でだけ確かめている。
- **L2：`coll 5` の直しは仕様 §10 の「止めて報告」の範囲だったが、実装者が直して報告した。**期待値そのものは正しい。
- 手順への注意：§14.1 の 3 の診断では、形式不明の数だけでなく、ファイルごとの状態が `RESOLVED` から `AMBIGUOUS` に変わっていないかも比べる（画面で登録済みの同じ形の形式があるとぶつかる）。固定データのテスト（S7）は main で流す。

### 15.3 本番への反映（2026-11-29、利用者の了解）

- main `589b456` で全テスト 2413/2413（固定データの期待値は 1 つも変わらず＝S7）。
- 前の pull：本番 64 ファイルが `gas-push-162` と一致。手元との違いは `04`・`13`・`97` の 3 本だけ。`clasp push`（19:41）→ 後の pull で 64 ファイル一致 → タグ `gas-push-163` → GitHub へ main とタグ（CI・Cloud Run の更新とも成功）。
- §14.1 の 4：利用者は「わからない」。Claude が本番で数えた ── `opsCountFileStates` ＝ `COMPLETED=149 DISCOVERED=2 activeLeases=0 openReviews=0`、`opsCountReviewsByType` ＝ `(none)`。全顧客で要確認待ちのファイルも開いた要確認も 0 なので進めた。
- `installPhase3Formats()`（見るだけ）：`aeon_x10`・`smbc_family_x6` が `WOULD_INSTALL`、`smbc_family_x7`・`x8`・`x9` が `WOULD_ADD`（`x6` は `NOT_INSTALLED`＝§7 の見込みどおり）。
- `installPhase3Formats(true)`：`aeon_x10` v1（88 行目）・`smbc_family_x6` v1（89 行目）を `INSTALLED`。`member` は `smbc_family_x7` v6・`smbc_family_x8` v7・`smbc_family_x9` v6 で `ADDED`、`x6` は `ALREADY_SET`。もう一度の見るだけは全部 `ALREADY_EXISTS`／`ALREADY_SET`。
- 1 人目の顧客の診断（読むだけ）を前後で比べた：
  - 判定できた本数 39 → 68、形式不明 40 → 9（全体は 81 → 79 本。利用者が 2 本を移した）。
  - 新しく読めたもの：`aeon_x10` 13 本（イオン 4・コジマ 3・コスモ 6）、`smbc_family_x6` 8 本（オーナーズゴールド 3・ゴールドポイント 5。全部「仕入れ専用」）、明細 1 行＋合計行などで落ちていた UCS 5 本・エポス 4 本（§2 の直し）。
  - 三井住友系の「日付の読めない行」12 → 1、「金額の読めない行」11 → 0。見出し行が外れた 3 本は取引の数がその分だけ減った（70→67・57→53・60→56）。残る 1 行は A に `様` の無い行で、今までどおり要確認になる。
  - `RESOLVED` から `AMBIGUOUS` に変わったファイルは 0（§15.2 の注意）。
  - 残る形式不明 9 本：リクルート 3（利用者が画面で登録）・「インポートシート」フォルダ 2（読まなくてよい＝次の仕様）・コジマ 2・UCS 1・イオン 1（§1.1 の (h) ほか。個別に見る）。
- 受入（§14.2）は利用者の記帳待ち。
