# 形式不明の残り 4 本（判定の語を 5 つ中 4 つで通す・区切りのある形式でも「仕入れ専用」の予備を作る） 仕様書

作成日：2026-11-29
版：1.0
読者：本仕様だけを読んで実装する実装者（AI を含む）。書いてあることは変えない。書いていないことは安全側で決め、決めたことは全部報告する。
前提：形式の定義と投入（`src/04_Provisioning.gs`）・形式の判定（`src/13_CardDetector.gs`）・抽出（`src/24_Parser_Generic.gs`）・「仕入れ専用」（`spec_purchase_only.md`）・第 3 段（`spec_formats_phase3.md`）。

改訂履歴：
- 1.0（2026-11-29）：初版。利用者の決定（2026-11-29 深夜）2 つを 1 本にした（§1.1）。

**この仕様書と、実装・テストには、実在の顧客名・顧客 ID・Drive の ID・明細の中身（店名・金額・カード番号・名義人）を書かない。**リポジトリは公開である。テストの値はすべて架空にする（例：`K9001`・`架空ストア`・`甲野 太郎 様`・`テストカード`）。

**危うさの段：高。**形式の判定をゆるめる変更で、読み違えると別のカードの明細を黙って違う列で読む。§7 の安全の条件をテストで確かめること。

---

## 1. 何を作るか

### 1.1 背景（事実。2026-11-29 深夜に本番を読むだけで確かめた。中身はここに写さない）

1 人目の顧客の明細フォルダの診断：判定できた 68 本、形式不明 7 本。7 本の内訳：

| 何が足りないか | 本数 | 診断の「近い形式」 | 本仕様 |
|---|---|---|---|
| (a) UCS：見出しのセルが 1 つ空（判定の語が 5 つ中 4 つ）。幅は 11 で合う | 1 | `ucs_family`・段 `KEYWORDS` | **§2・§3** |
| (b) イオン：同じく語が 5 つ中 4 つ（`ご利用カード` が無い）。幅は 10 で合う | 1 | `aeon_x10`・段 `KEYWORDS` | **§2・§3** |
| (c) コジマ：「仕入れ専用」で用途の列が無い 8 列（`aeon_x9` から用途の列を 1 つ除いた幅） | 2 | `aeon_x9`・段 `COLUMNS`（幅 8、形式は 9） | **§4** |
| (d) リクルートカード | 3 | — | 扱わない（利用者が画面で登録する） |

本番のカード形式マスター（2026-11-29 深夜）：

| 形式 | 有効な版 | 判定の語 | 幅 | 区切りの規則 |
|---|---|---|---|---|
| `ucs_family` | 2 | 5 語・`minMatch` 5・`maxRow` 1 | 11 | なし |
| `aeon_x9` | 3 | 5 語・`minMatch` 5・`maxRow` 8 | 9 | `分割・ボーナス払い明細` |
| `aeon_x10` | 1 | 同上 | 10 | 同上 |
| `aeon_x8` | **有効な版なし**（版 1〜3 とも無効） | 同上 | 8 | 同上（版 3） |

**`aeon_x8` は本番では無効、コード（`ANNOTATED_FORMAT_SPECS_`）には残っている。**この違いはテストの作り方に効く（§4.3・§8 の fl 14・15）。

利用者の決定（2026-11-29 深夜）：
1. **(a)(b) は「判定の語 5 つ中 4 つで通す」。**
2. **(c) は形式を足さず、予備の例外を外す。**「仕入れ専用」は用途の列が無くても全行が仕入れになる決まり（`spec_purchase_only.md`）で、区切りの規則がある形式だけ予備を作らないのは Claude が付けた例外だった（同 §2.3 の 5）。

### 1.2 本仕様がすること

1. **コードの定義の `minMatch` を 4 にする**（§2。`ucs_family`・`aeon_x9`・`aeon_x10` の 3 つ）。
2. **本番のカード形式マスターへ入れる関数 `installKeywordRelaxation(apply)`**（§3。既定は見るだけ）。
3. **`purposeAbsentVariant_` から「区切りの規則があれば作らない」を外す**（§4）。

### 1.3 変えないもの・しないこと

- `aeon_x8` の定義は変えない（本番で無効。必要が無い）。ほかの形式の `minMatch` も変えない。
- `detectorEvaluateKeywords_`・`matchesColumnProfile`・`detectorProfileSamples_`・`detectorTableWidth_`・`detectFileFormat_`・`purposeAbsentKeywordRule_`・`purposeAbsentColumnsAreLeft_`・`purposeAbsentHeaderClean_` は変えない。
- `purposeAbsentVariant_` のほかの条件（幅が 1 つに決まっている・用途の列が右端・ほかの列が左・判定の語 3 つ以上）は変えない。
- `parserSectionBreakIndexes_`・`findReadStop`・`checkScanTruncation`・取込の流れ（`71`）・用途の決め方（`31`）・画面（`80`・`81`）・形式の登録（`19`）・診断（`97`）は変えない。
- `installCardFormat`・`patchFormatField_`・`loadFormatDefinitions`・`installPhase3Formats` は変えない。
- 無効にしてある形式を有効に戻さない。形式を新しく足さない。
- 取込の往復（Sheets・Drive の読み書き）を増やさない。

---

## 2. コードの定義（`src/04_Provisioning.gs` の `ANNOTATED_FORMAT_SPECS_`）

次の 3 つの要素の `keywordRule.allOf[0].minMatch` を `5` から `4` にする。語の一覧・`maxRow`・ほかの項目は 1 文字も変えない。

| `formatId` | 語（変えない） |
|---|---|
| `ucs_family` | `支払方法コード`・`支払方法`・`利用日`・`加盟店名称`・`利用金額` |
| `aeon_x9` | `ご利用カード`・`ご利用明細`・`ご利用日`・`ご利用先`・`ご利用金額` |
| `aeon_x10` | 同上 |

それぞれの要素の `keywordRule` の上に、理由の注釈を 1〜2 行で足す（「見出しのセルが 1 つ欠けた明細を読むため 5 語中 4 語で通す。別の形式とは幅と列の型で分かれる」の意味）。

同じ場所に、§3 が使う定数を置く（`ANNOTATED_FORMAT_SPECS_` より後でよい。`PHASE3_NEW_FORMAT_IDS_` の近く）：

```
/** 判定の語を「5 語中 4 語」にゆるめる形式と、その 5 語（本番の定義がこの 5 語のときだけ直す）。 */
var RELAXED_KEYWORD_FORMATS_ = Object.freeze({
  ucs_family: Object.freeze(['支払方法コード', '支払方法', '利用日', '加盟店名称', '利用金額']),
  aeon_x9: Object.freeze(['ご利用カード', 'ご利用明細', 'ご利用日', 'ご利用先', 'ご利用金額']),
  aeon_x10: Object.freeze(['ご利用カード', 'ご利用明細', 'ご利用日', 'ご利用先', 'ご利用金額'])
});
var RELAXED_KEYWORD_FROM_ = 5;
var RELAXED_KEYWORD_TO_ = 4;
```

**知っておくこと（判定は部分一致）：**`detectorEvaluateKeywords_` は、先頭 `maxRow` 行をつないだ文字に語が**含まれるか**で数える。`支払方法` は `支払方法コード` の中にも現れるので、UCS では「`支払方法` のセルだけが空」のとき 5 語とも当たり、「`支払方法コード` のセルだけが空」のとき 4 語になる。テストはこの数え方に合わせる（§8 の fl 2）。

---

## 3. 本番へ入れる関数（`src/04_Provisioning.gs`。`installPhase3Formats` の後に置く）

投入済みの定義が正なので、コードを直しただけでは本番の判定は変わらない。本番の今の定義を読み、`minMatch` だけを直した新しい版を入れる。

### 3.1 補助の関数

```
/**
 * 本番の判定キーワードが「見込みどおりの形」なら、その条件（allOf[0]）を返す。違えば null。
 * 見込みどおり＝allOf がちょうど 1 条件・anyOf が無い（undefined・null・空の配列）・
 * 語が expectedWords と同じ集まり（数も同じ・重なりなし）・maxRow と minMatch が整数。
 * @param {*} keywordRule
 * @param {!Array<string>} expectedWords
 * @return {?Object}
 */
function relaxedKeywordCondition_(keywordRule, expectedWords)
```

処理：
1. `keywordRule` がオブジェクトでなければ `null`。
2. `allOf` が配列で長さ 1 でなければ `null`。
3. `anyOf` が `undefined`・`null`・長さ 0 の配列のどれでもなければ `null`。
4. `condition = allOf[0]`。`condition.keywords` が配列でない、`Number.isInteger(condition.maxRow)` でない、`Number.isInteger(condition.minMatch)` でないなら `null`。
5. 語の比べ方：両方を `normalizeMerchant(String(語))` にして並べ替え、`JSON.stringify` が等しいこと（長さが違えば等しくならない。重なりがあっても等しくならない）。等しくなければ `null`。
6. `condition` を返す。

### 3.2 本体

```
/**
 * 判定の語を「5 語中 4 語」にゆるめた版をカード形式マスターへ入れる。既定は見るだけ（何も書かない）。
 * 本番の今の定義を写して minMatch だけを直す（コードの定義で置き換えない）。
 * @param {boolean=} apply true のときだけ書く
 * @return {{apply:boolean, formats:!Array<!Object>}}
 */
function installKeywordRelaxation(apply)
```

処理の順：

1. `loadSettingsFromProperties()`。`var doApply = apply === true;`。`result = {apply: doApply, formats: []}`。`wanted = Object.create(null)`。
2. `Object.keys(RELAXED_KEYWORD_FORMATS_)` の順（`ucs_family`・`aeon_x9`・`aeon_x10`）に、それぞれ：
   1. `current = loadFormatDefinitions({formatId: id, enabled: true})[0]`。
   2. 無い → `{formatId, action: 'NOT_INSTALLED'}`（無効な版だけがあるときもこれ。**無効な形式を戻さない**）。
   3. `current.valid !== true` → `{formatId, action: 'INVALID_DEFINITION'}`。
   4. `condition = relaxedKeywordCondition_(current.keywordRule, RELAXED_KEYWORD_FORMATS_[id])`。`null` → `{formatId, action: 'UNEXPECTED_RULE'}`（**書かない。**画面や別の後付けで語が変わっていたら触らない）。
   5. `condition.minMatch === RELAXED_KEYWORD_TO_` → `{formatId, action: 'ALREADY_SET'}`。
   6. `condition.minMatch !== RELAXED_KEYWORD_FROM_` → `{formatId, action: 'UNEXPECTED_RULE', minMatch: condition.minMatch}`（3 以下を 4 に上げることも、6 以上を下げることもしない）。
   7. 「あるべき値」＝`JSON.parse(JSON.stringify(current.keywordRule))` の `allOf[0].minMatch` を `RELAXED_KEYWORD_TO_` にしたもの。
   8. 見るだけのとき `{formatId, action: 'WOULD_RELAX', version: current.version}`。`doApply` のとき `wanted[id] = あるべき値` とし、`{formatId, action: 'RELAXED'}` を仮に入れる。
3. `doApply` で `wanted` に 1 つ以上あれば、`patchFormatField_('keywordRule', wanted, 'ENHANCEMENT')` を **1 回**呼ぶ。戻りの各要素について、同じ `formatId` の枠を探し、`entry.skipped` があれば `action = entry.skipped`、無ければ `version = entry.version`。その後 `forgetFormatDefinitions_()`。
4. `Logger.log(JSON.stringify(result, null, 2))` して返す。

`patchFormatField_` は今の版のほかの項目（`columnProfile`・`exclusionRule`・`cardNameRule`・`billingRule`・`sectionBreakRule`・`amountFallbackColumn`・`answers` ほか）を新しい版へ引き継ぎ、古い版を無効にして残す。この関数の中でそれを書き直さない。

---

## 4. 区切りの規則がある形式でも予備を作る（`src/13_CardDetector.gs` の `purposeAbsentVariant_`）

### 4.1 変更

次の 1 行を消す：

```
  if (def.sectionBreakRule) return null;
```

関数の前の注釈に 1〜2 行足す：「区切りの規則（`sectionBreakRule`）はそのまま写す。区切りの見出しは行のどの列にあっても当たり（`parserSectionBreakIndexes_`）、用途の列に頼らないので、用途の列を外しても打ち切りは同じ」。

**ほかは変えない。**`Object.assign({}, def, {...})` で写すので、予備の形は元と同じ `sectionBreakRule` を持つ（同じ物への参照でよい。書き換えない）。

### 4.2 これで変わる動き

- 「仕入れ専用」の名前で、普通の判定が形式不明のファイルだけに効く（`detectFileFormat_` は変えない）。
- `aeon_x9`（9 列・用途 I）の予備＝8 列・用途なし。`aeon_x10` の予備＝9 列。`aeon_x8` が有効なら予備＝7 列。3 つは幅が違うので同時には当たらない。2 つ以上に当たれば今までどおり形式不明（`spec_purchase_only.md` S2）。
- `docomo_family` は `minColumns` 9・`maxColumns` 10 で幅が 1 つに決まらないので、今までどおり予備を作らない。
- 画面で登録した形式が土台の `sectionBreakRule` を引き継いでいる場合（`19` の 432・485 行）、その形式でも予備が作られるようになる。当たる条件（幅がちょうど 1 つ少ない・判定の語・列の型・見出しに `使用用途` が無い・予備が 1 つだけ）は今と同じ。

### 4.3 確かめること（どれもテストで固定する。§8）

1. 予備の形で読んでも、区切りの見出しの行で打ち切る。見出しより下の表の行を取引にしない。
2. 判定の標本と表の幅は見出しより上だけから数える（下の表の列が多くても幅に入らない）。
3. 見出しより下に日付と金額の読める行があれば、`checkScanTruncation` が今までどおり `ok: false` と数を返す（取り残しの知らせ。用途の列は見ていない）。
4. 「仕入れ専用」でない名前には効かない。
5. **本番と同じ形式の集まり（`aeon_x8` なし）**では、8 列の「仕入れ専用」が `aeon_x9` の予備で決まる。**コードの定義の全部（`aeon_x8` あり）**では、同じ 8 列は普通の判定で `aeon_x8` に決まり、予備は動かない（今までどおり。日付 A・店名 C・金額 G は 3 つの形式で同じなので、読む列は変わらない）。

---

## 5. 取込での動き（変更なし。確かめるだけ）

- 予備で決まったファイルは `71` が `Object.assign({}, pinFormatVersion(formatId, formatVersion), {purposeColumn: null})` で読む（`spec_purchase_only.md` §3.3）。`sectionBreakRule` は版を固定した定義のものがそのまま使われる。
- 用途は `resolvePurposes` が全行 `仕入れ` にする（同 §4）。
- 処理ログの形式 ID は土台の形式（`aeon_x9`）。

---

## 6. Claude の判断の記録（利用者の決定ではないもの）

1. **`aeon_x8` はゆるめない。**本番で無効。利用者の決定は 3 つの形式だけ。
2. **「5 つ中 4 つ」は `minMatch` を 4 にする形で作る**（欠けた語だけを一覧から外す形にしない）。どの見出しのセルが欠けても同じに読める。別の形式とは幅（ちょうど 9・10・11）と列の型（日付・文字・数）で分かれる。
3. **本番の定義が見込みの 5 語でないときは触らない（`UNEXPECTED_RULE`）。**誰かが語を直していたら、その意図を上書きしない。
4. **残る危うさ（記録して進める）：**イオン系の 5 語のうち 3 語（`ご利用日`・`ご利用先`・`ご利用金額`）は、コメリ・JCB など別の発行元の見出しにも部分一致で現れる。先頭 8 行にあと 1 語（`ご利用明細` か `ご利用カード`）があり、幅がちょうど 9 か 10 で、A が日付・C が文字・G が数の明細は、イオン系として読まれる。今の登録済みの形式（コメリ 11 列・JCB 13 列・オリコ 14〜15 列・dカード 9〜10 列で D が日付）とは幅か列の型で分かれる。実サンプルの固定データ（main で流す。S7）と、反映後の診断（§12.1 の 5）で確かめる。
5. **コジマの 8 列に `aeon_x8` を有効に戻す案は採らない。**`aeon_x8` は H を用途として読む形式で、8 列の「仕入れ専用」の H はカード会社の列。用途は全行 `仕入れ` で上書きされるので結果は同じだが、無効にした経緯が分からない形式を戻さない。

---

## 7. 安全の条件（テストで確かめる）

- S1：語が 5 つ中 3 つ以下の表は、`ucs_family`・`aeon_x9`・`aeon_x10` のどれにも当たらない。
- S2：語が 4 つ以上でも、幅が違う（上限より 1 つ多い・下限より 1 つ少ない）表、必須の列の型が合わない表は当たらない。
- S3：ほかの形式の表（コメリ・楽天 11 列・au PAY・JCB の形）は、コードの定義の全部の中で、今までどおり自分の形式 1 つだけに当たる（`AMBIGUOUS` にならない）。
- S4：`aeon_x8` の判定は変わらない（語が 4 つの 8 列・用途 H の表は当たらない）。
- S5：`installKeywordRelaxation()`（引数なし・`false`・`'true'`・`1`）は 1 セルも書かない。
- S6：`installKeywordRelaxation(true)` を 2 回続けて呼ぶと、2 回目は 1 セルも書かない。
- S7：新しい版は、元の版の `keywordRule` の語と `maxRow`・`columnProfile`・`exclusionRule`・`cardNameRule`・`billingRule`・`sectionBreakRule`・`amountFallbackColumn`・`answers`・`purposeColumn`・列の指定をそのまま持つ。違うのは `minMatch`・版・改訂理由だけ。
- S8：本番の定義が見込みの形でないとき・無効な版しか無いときは書かない。無効な形式を有効にしない。
- S9：予備の形で読んでも、区切りの見出しより下の行は 1 行も取引にならない。
- S10：ファイル名に「仕入れ専用」が無いファイルは、§4 の変更の前後で判定の結果が同じ。
- S11：実サンプルの固定データのテスト（`phase6-real-samples.test.js` ほか）は worktree では ENOENT で落ちる（直さない）。main で流したときに、今ある期待値が 1 つも変わらないこと（変わったら止めて報告）。

---

## 8. テスト（新しいファイル `test/formats-leftovers.test.js`。名前は `fl N: …`）

作り物の表だけで書く。作り方は `test/formats-phase3.test.js`（イオン系の作り物・`installPhase3Formats` の確かめ方）と `test/purchase-only.test.js`（`defFromSpec`・`detect`・取込の通し pso 5）にならう。`test/gas-stubs.js` は変えない（足りなければ止めて報告）。

「全部の定義」＝`ANNOTATED_FORMAT_SPECS_` の全要素を `cardFormatRowValues_` → `formatRowFromValues_` で定義にした集まり。「本番と同じ集まり」＝そこから `aeon_x8` を除いたもの。

**§2 判定の語**
- fl 1：UCS の形（11 列・1 行目が見出し・C が数の日付・D 文字・E 数）で、A1（`支払方法コード` のセル）を空にした表が、全部の定義の中で `ucs_family` だけに当たる。見出しが全部そろった表も `ucs_family` だけ。
- fl 2：UCS の形で、5 語のセルを 1 つずつ空にした 5 通りがどれも `ucs_family` に当たる。2 つ空（A1 と C1。残る語は `支払方法`・`加盟店名称`・`利用金額` の 3 つ）は当たらない（S1）。
- fl 3：イオン系の形（1〜7 行目が前置き・8 行目が見出し・A が数 YYMMDD・C 文字・G 数）で、`ご利用カード` のセルを空にした 10 列が `aeon_x10` だけ、9 列が `aeon_x9` だけに当たる。
- fl 4：イオン系の形で語が 3 つ（`ご利用カード` と `ご利用明細` のセルが空）の表は、10 列でも 9 列でも当たらない（S1）。
- fl 5：語が 4 つのイオン系の形で、11 列は当たらない／10 列で G が文字なら当たらない（S2）。語が 4 つの UCS の形で 12 列・10 列（「仕入れ専用」でない名前）は当たらない。
- fl 6：語が 4 つの 8 列・用途 H の表は、全部の定義の中でどの形式にも当たらない（`aeon_x8` は 5 語のまま。S4）。語が 5 つなら `aeon_x8` だけ。
- fl 7：ほかの形式の作り物（`komeri_family`・`rakuten_x11`〔見出しに `支払方法` を含める〕・`aupay_family`・`jcb_family`）が、全部の定義の中で自分の形式 1 つだけに当たる（S3）。あわせて `matchesKeywords(楽天 11 列の表, ucs_family の定義)` が偽（当たる語は `支払方法`・`利用日`・`利用金額` の 3 つ）。

**§3 `installKeywordRelaxation`**（マスターの作り物に、`minMatch` 5 の 3 形式を入れてから）
- fl 8：見るだけ（引数なし・`false`・`'true'`・`1`）は書込 0、3 つとも `WOULD_RELAX`（S5）。
- fl 9：`true` で 3 つとも新しい版が入り `minMatch` が 4、古い版は無効で残る。新しい版のほかの項目が元の版と同じ（S7。`aeon_x9` と `ucs_family` の両方で確かめる）。改訂理由は `ENHANCEMENT`。
- fl 10：2 回目の `true` は書込 0、全部 `ALREADY_SET`（S6）。
- fl 11：`UNEXPECTED_RULE` で書かない：語が 1 つ違う／語が 6 つ／`allOf` が 2 条件／`anyOf` に条件がある／`minMatch` が 3。1 つが `UNEXPECTED_RULE` でも、ほかの 2 つは処理される（S8）。
- fl 12：有効な版が無い（1 つも無い・無効な版だけ）形式は `NOT_INSTALLED`、例外を出さず、無効な版は無効のまま。マスターに無効の `aeon_x8` を置いておき、`true` の後も行が 1 つも増えず有効にならない（S8）。
- fl 13：本番の今の定義がコードと違う項目（例：`cardNameRule` が `sheetName` だけ、`exclusionRule.rules` にコードに無い規則）を持っていても、ゆるめた版にそのまま残る。

**§4 予備**
- fl 14：`purposeAbsentVariant_(aeon_x9 の定義)` が、幅 8（min・max とも）・`purposeColumn: null`・`purposeAbsentOf: 'aeon_x9'`・`sectionBreakRule` が元と同じ中身・判定の語と `minMatch` が元と同じ・日付と店名と金額の列が同じ。元の定義は変わらない。`docomo_family` は `null`。
- fl 15：8 列・用途の列なし・見出しに `使用用途` なしのイオン系の作り物で：
  - (a) 本番と同じ集まり・名前が「仕入れ専用」→ `detectFileFormat_` が `RESOLVED`・`formatId: 'aeon_x9'`・`purposeColumnAbsent: true`。
  - (b) 同じ集まり・名前に「仕入れ専用」なし → `UNKNOWN_CARD_FORMAT`、`purposeColumnAbsent` なし（S10）。
  - (c) 全部の定義・名前が「仕入れ専用」→ 普通の判定で `RESOLVED`・`aeon_x8`、`purposeColumnAbsent` なし。
  - (d) 本番と同じ集まり・「仕入れ専用」・8 行目に `使用用途` のセルがある → `UNKNOWN_CARD_FORMAT`。
  - (e) 本番と同じ集まり・「仕入れ専用」・7 列 → `UNKNOWN_CARD_FORMAT`。
  - (f) 本番と同じ集まり・「仕入れ専用」・8 列で `ご利用カード` のセルが空 → `RESOLVED`・`aeon_x9`・`purposeColumnAbsent: true`（§2 と §4 の組み）。
- fl 16：fl 15 (a) の表（**見出しより上の明細は 3 行にする。**標本は 5 行まで集めるので、区切りで止めなければ下の表の行が標本に入る）の下に `分割・ボーナス払い明細` の見出しの行と、列の並びが違う下の表（9 列以上のセルを持つ行・日付と金額が読める行を 2 行）を足す。`detectFileFormat_` は (a) と同じ結果（幅は上だけから。§4.3 の 2）。`Object.assign({}, aeon_x9 の定義, {purposeColumn: null})` で `parseFile` すると、取引は見出しより上の行だけ・`stopReason` が `SECTION_BREAK`・全取引の用途が空（S9）。`checkScanTruncation` は `ok: false`・`remainingCandidateRows: 2`。
- fl 17：取込の通し（`71`。pso 5 と同じ作り方）：本番と同じ集まりをマスターに入れ、「仕入れ専用」の名前の fl 16 の表を取り込む → 形式不明の要確認が立たない・転記した全行の用途が `仕入れ`・処理ログの形式 ID が `aeon_x9`・見出しより下の行は転記されない。同じ表で名前に「仕入れ専用」が無ければ今どおり形式不明。

**既存のテスト**
- `test/purchase-only.test.js` の `pso 3c` から `'区切りの規則あり'` の 1 行を外す（予備が作られるようになるため。fl 14 が代わりに確かめる）。**変えてよいのはこの 1 行だけ。**
- `ucs_family`・`aeon_x9`・`aeon_x10` の `minMatch` が 5 であることを固定しているテストがあれば、4 に直してよい。直したテストと理由を全部報告する。
- それ以外の既存テストが赤になったら、テストを直さず実装を見直す。見直しても赤なら止めて報告する。

---

## 9. 変異（入れて回し、赤になるテストを記録して戻す）

| 番号 | 変異 | 赤になるはず |
|---|---|---|
| R1 | `ucs_family` の `minMatch` を 5 に戻す | fl 1 |
| R2 | `ucs_family` の `minMatch` を 3 に | fl 2 |
| R3 | `aeon_x10` の `minMatch` を 5 に戻す | fl 3 |
| R4 | `aeon_x9` の `minMatch` を 3 に | fl 4 |
| R5 | `aeon_x10` の `maxColumns` を消す | fl 5 |
| R6 | `aeon_x8` の `minMatch` も 4 に | fl 6 |
| R7 | `installKeywordRelaxation` の `doApply` を `Boolean(apply)` に | fl 8 |
| R8 | 「あるべき値」をコードの定義（`ANNOTATED_FORMAT_SPECS_`）から作る | fl 13 |
| R9 | `relaxedKeywordCondition_` が語を比べない | fl 11 |
| R10 | `relaxedKeywordCondition_` が `anyOf` を見ない | fl 11 |
| R11 | `minMatch !== 5` の止めを消す | fl 11 |
| R12 | 存在の確かめを `enabled: true` なしにする（無効な版を拾う） | fl 12 |
| R13 | `purposeAbsentVariant_` に `if (def.sectionBreakRule) return null;` を戻す | fl 14・fl 15 (a) |
| R14 | 予備の形から `sectionBreakRule` を落とす（`sectionBreakRule: null` を足す） | fl 14・fl 16 |
| R15 | `detectFileFormat_` の「仕入れ専用」の名前の条件を消す | fl 15 (b) |
| R16 | `purposeAbsentHeaderClean_` の確かめを消す | fl 15 (d) |

---

## 10. 実装の歩（1 歩ごとにテストを足して全体を回す）

1. §2（`04` の定義 3 つと定数）＋ fl 1〜7 ＋ R1〜R6、`minMatch` を固定している既存テストの直し。
2. §3（`04`）＋ fl 8〜13 ＋ R7〜R12。
3. §4（`13` の 1 行）＋ `pso 3c` の 1 行 ＋ fl 14〜17 ＋ R13〜R16。

## 11. 変えてよいファイル

`src/04_Provisioning.gs`・`src/13_CardDetector.gs`（`purposeAbsentVariant_` とその注釈だけ）・`test/formats-leftovers.test.js`（新規）・`test/purchase-only.test.js`（`pso 3c` の 1 行だけ）・`minMatch` 5 を固定している既存テスト。ほかは変えない。

## 12. 本番での手順と受入

### 12.1 手順（Claude。どの書込も利用者の了解を得てから）

1. 監査（Opus xhigh）→ 了解 → main へ ff → main で全テスト（S11）→ 前の pull で本番と一致 → `clasp push`（`gas-push-165`）→ 後の pull → タグ → GitHub へ push。**コードを入れた時点で §4（コジマ）は効く。§2 は手順 3 まで効かない。**
2. **版が上がる前に確かめる：**`opsCountFileStates`・`opsCountReviewsByType` で、取込の途中（要確認待ち・FAILED・VALIDATING・WRITING）のファイルと開いた要確認が無いこと。あれば、UCS・イオン系（イオン・コジマ・コスモ）のファイルでないことを利用者に確かめる（版が上がった後に「取込待ちに戻す」と読み直しになる）。
3. `installKeywordRelaxation()`（見るだけ）の結果を利用者に見せる（見込み：3 つとも `WOULD_RELAX`）→ 了解 → `installKeywordRelaxation(true)`（見込み：`ucs_family` 版 3・`aeon_x9` 版 4・`aeon_x10` 版 2）→ もう一度見るだけで全部 `ALREADY_SET`。
4. `UNEXPECTED_RULE` が 1 つでも出たら、書かずに止めて利用者に知らせる。
5. 1 人目の顧客の診断をもう一度流し、前（2026-11-29 深夜：判定できた 68・形式不明 7）と比べる：
   - 形式不明 7 → 3（残りはリクルートだけ）。
   - 新しく読めた 4 本の形式：UCS 1＝`ucs_family`、イオン 1＝`aeon_x10`、コジマ 2＝`aeon_x9`・`purposeColumnAbsent: true`。
   - **`RESOLVED` だったファイルの形式 ID が 1 本も変わっていない・`AMBIGUOUS` が 0**（§6 の 4）。

### 12.2 受入（利用者）

1. UCS とイオンの、形式不明だった明細が［記帳を実行］で読める。
2. コジマの「仕入れ専用」2 本が読め、全行が仕入になる。

## 13. 実装と監査の記録

### 13.1 実装（2026-11-29〜30）

- worktree のブランチ `go/formats-leftovers`、go-job 2 回（OpenCode・Go の DeepSeek V4.1 Flash）。1 回目は歩 1 の途中で手を止めた（テストを待つあいだに終了）。2 回目で歩 3 まで。コミット `68ca56c`。
- 変わったファイル：`src/04_Provisioning.gs`・`src/13_CardDetector.gs`（1 行を消し注釈を足しただけ）・`test/formats-leftovers.test.js`（新規、fl 1〜17）・`test/purchase-only.test.js`（`pso 3c` の 1 行）。
- worktree の全テスト 2358/2455（落ちるのは固定データが無い ENOENT の 97 件だけ。作業前は 2341/2438）。変異 R1〜R16 は全部赤。`minMatch` 5 を固定している既存テストは無かった。
- 実装者の判断：
  - **fl 17 は §8 の書き方どおりにしていない。**fl 16 の表（区切りの下に日付と金額の読める行が 2 行）をそのまま取り込むと、取り残しの疑い（`checkScanTruncation` が `ok: false`）で要確認になり転記しない ── 今までどおりの正しい止まり方で、§8 の「転記した全行の用途が `仕入れ`」と両立しない。仕様の書き方の誤り（Claude）。転記まで見る表は下の行を取り残しに数えられない形にした。
  - fl 12 は無効な `ucs_family`（`minMatch` 4）も置く（R12 を見るため）／fl 13 は本番の定義の `maxRow` を 2 にする（R8 を見るため）／fl 16 は `checkScanTruncation` の引数を手で組む。

### 13.2 監査（Opus xhigh、2026-11-30）：Critical 0・High 0・Medium 0・Low 4（全部テスト）

- 本体：§2〜§4 のとおり。見るだけで書く道・二重に書く道・無効な形式を戻す道は無い。
- 判定の安全（§6 の 4）：コードの形式で、同じ幅のものを 1 つずつ確かめた。`ucs_family`（11 列）に対して楽天 11 列は 3 語で C が日付でない・コメリは 2 語。`aeon_x9`（9 列）に対して三井住友 9 列・AMEX 9 列・dカード・JAL は語か列の型で外れる。`aeon_x10`（10 列）は dカードだけが同じ幅で、外れる。`RESOLVED` が `AMBIGUOUS` に変わるコードの形式は無い。画面で登録した形式はコードからは確かめられない（ぶつかれば `AMBIGUOUS` で止まる側。§12.1 の 5 で確かめる）。
- 記録（数えない）：別の発行元の明細がイオン系に誤って当たると、列の読み違えに加えて、イオン系の除外（1〜8 行目）で先頭の 7 行が黙って落ちる。イオン系には件数・合計の照合が無いので、そこでは気づけない。§6 の 4 の危うさに含める。
- 記録（前からある動き）：`installCardFormat` の差し替えは古い版を無効にしてから新しい版を足す。その間で失敗すると有効な版が無くなり、もう一度流すと `NOT_INSTALLED` と出る。§12.1 の 3 の「もう一度見るだけ」で気づける。
- **L1：fl 17 の「下の行は転記しない」が空の確かめ。**下の 2 行の日付も金額も空にしたので、区切りが効かなくても取引にならない。→ 直す（金額だけ空にする／空にしない表は「転記 0・取り残しの要確認 1 件・形式不明なし」を確かめる）。
- **L2：fl 16 は `parseFile` が返す取り残しの結果を見ていない。**→ 直す。
- **L3：fl 9（S7）は `keywordRule` の一部しか比べていない。**→ 直す（全体を比べる・比べる項目を足す）。
- L1〜L3 の直し（go-job 1 回、テストだけ）：fl 9 は `keywordRule` 全体と 5 項目を比べる／fl 16 は `parsed.truncation` を見る／fl 17 は下の行の金額だけを空にする／fl 17b を足した（空にしない表は転記 0・`SCAN_TRUNCATED` の要確認 1 件・形式不明なし）。確かめの変異 3 つ（予備から区切りの規則を落とす・用途の列が無いとき区切りを探さない・`anyOf` を足す）は全部赤。worktree の全テスト 2359/2456（ENOENT 97 だけ）。
- main へ取り込み（2026-11-30、利用者の了解。`08427e2`）、main で全テスト 2456/2456（実サンプルの固定データの期待値は 1 つも変わらず＝S11）。
- **L4：fl 7（S3）は幅の違う形式だけ。**同じ幅の形式（JAL・AMEX 9 列・三井住友 9 列・dカード）は、実サンプルの固定データ（S11。main で流す）と §12.1 の 5 に頼る。記録して進める。

### 13.3 本番への反映（2026-11-30、利用者の了解）

- push の前：`opsCountFileStates` ＝ `COMPLETED=149 DISCOVERED=2 activeLeases=0 openReviews=0`、`opsCountReviewsByType` ＝ `(none)`。前の pull：本番 64 ファイルが `gas-push-164` と一致、手元との違いは `04`・`13` の 2 本だけ。
- `clasp push` → 後の pull で 64 ファイル一致 → タグ `gas-push-165` → GitHub へ main `4460049` とタグ。
- コードだけの時点の診断：形式不明 7 → 5。コジマの 2 本は `aeon_x9`・`purposeColumnAbsent: true`。ほかの形式ごとの本数は前と同じ。
- `installKeywordRelaxation()`（見るだけ）：3 つとも `WOULD_RELAX`（`ucs_family` 版 2・`aeon_x9` 版 3・`aeon_x10` 版 1）。
- `installKeywordRelaxation(true)`（利用者の了解）：`ucs_family` 版 3・`aeon_x9` 版 4・`aeon_x10` 版 2 で `RELAXED`。もう一度の見るだけは 3 つとも `ALREADY_SET`。
- 書込の前後の診断を 75 本ともファイルごとに比べた：変わったのは 2 本だけ ── UCS 1 本が `ucs_family`（版 3）、イオン 1 本が `aeon_x10`（版 2）。ほかの 73 本は形式も取引の数も同じ。`AMBIGUOUS` は 0。
- 残る形式不明 3 本はリクルートカード（利用者が画面で登録）。
- 受入（§12.2）は利用者の記帳待ち。
