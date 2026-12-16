# クレカ明細: 2 桁年の日付（`260503` など）を、請求月が見つからなくても読む 仕様 1.0

- 2026-12-16 起こした。利用者の依頼: 「イオンカードの明細の日付 `260401`（2026 年 4 月 1 日）が読めず、要確認『利用日が読めないか、ありえない日付』になる。ちゃんと読めるように」。
- リスク: 高（帳簿へ書く利用日・日付の検査・同一性ハッシュの周り）。監査は Opus 5.5 xhigh。
- 実装は worktree の go-job（OpenCode + Go）。Claude はコード・テストを書かない。
- 対象のコードは `クレカ明細自動仕訳/`（GAS）。パスは以下すべて `クレカ明細自動仕訳/` から。

## 1. 原因（コードで確かめた事実）

1. 読み取りは済んでいる。`src/24_Parser_Generic.gs` の `interpretCompactNumericDate_`（数値セル）と `interpretDateExpression` の `/^(\d{2})(\d{2})(\d{2})$/`（文字）が、6 桁を `{yearDigits: 2, year: 26, month: 5, day: 3}` と読む。`parseFile` はこれを `tx.dateYearDigits = 2`・`tx.dateYear = 26`・`tx.dateMonthDay = {month, day}`・`tx.date = null`・`tx.dateHashKey = '--05-03'` にする。
2. 年を決めるのは `src/30_TransactionValidator.gs` の `inferYearsForFile(txs, base, cardFormat)`。2 桁年の行は、`base.status !== 'RESOLVED'`（請求月が見つからない `NOT_FOUND`、または矛盾 `CONFLICT`）のとき、**年を決めずに** `tx.date = null` とし、行の要確認 `BILLING_MONTH_NOT_FOUND`／`BILLING_MONTH_CONFLICT`（種類 `DATE`）を出す（127〜134 行）。
3. 請求月は `src/24_Parser_Generic.gs` の `extractBillingYearMonth` が形式の `billingRule.sources` から取る。イオン系 3 形式（`src/04_Provisioning.gs` の `aeon_x8`・`aeon_x9`・`aeon_x10`）の取得元は、ファイル名の `(20\d{2})[-_]?(0[1-9]|1[0-2])`（例 `202512`）**だけ**。
4. 今回のファイル名は「6月支払い分」で、4 桁の年が無い → `NOT_FOUND` → 2 桁年の行がすべて要確認になる。これまでの試し（ファイル名に `202512` などがある）では起きなかった。
5. 一方、**年が 4 桁の日付**は、`NOT_FOUND` でも `CONFLICT` でもそのまま使い、`applyDateTriageChecks` の 6b'（処理日の年月から 24 か月前〜2 か月後の窓）と 6c（処理日より後）だけで検査している（設計書 §5.1 規則 6b'・テストの vector 20）。2 桁年だけが、日付に年があるのに使われていない。

## 2. 直し方（決定）

`base.status !== 'RESOLVED'` のとき、2 桁年の行は **年 = 2000 + yy** と決める。決めた日付は、年が 4 桁の日付と同じ検査（6b'・6c）を受ける。

- 世紀を 2000 年代に決めてよい理由: このシステムが扱うのはクレジットカードの利用明細で、1900 年代・2100 年代の利用日は来ない。もし変な値（例 `990101`＝2099 年）が来ても、6b'（窓の外）と 6c（未来）で要確認に回り、帳簿の B 列は空になる（今の仕組みのまま）。
- 処理日で世紀を選ぶ形にはしない。INV-26（「導出した日付は処理日に依存しない」）を守るため。
- `base.status === 'RESOLVED'` のときの 2 桁年の扱い（候補 `{1900+yy, 2000+yy, 2100+yy}` を推定窓と実在で絞る）は**変えない**。
- 年の無い日付（`dateYearMissing === true`）の扱いは**変えない**（`NOT_FOUND`／`CONFLICT` なら今どおり要確認）。

## 3. 作業範囲

- 変える: `src/30_TransactionValidator.gs` の `inferYearsForFile` だけ（§5）。テスト（§7）。
- 変えない: ほかの `src/` のファイルすべて（特に `24_Parser_Generic.gs`・`04_Provisioning.gs`・`41_DuplicateChecker.gs`・`71_RunOrchestrator.gs`・`19_FormatRegistration.gs`・`06_ErrorCatalog.gs`・`00_Config.gs`）。`applyDateTriageChecks`・`blankedDateTransactionIds`・`filterDateCandidates_`・`makeDateIssue_`・`getYearInferenceWindow_`。形式の定義（請求月の取得元）。設定値。`design_document.md`（Claude が直す）。
- 既にあるテストの期待値を変えない（vector 1〜20 を含む）。

## 4. 安全の条件（すべてテストで確かめる）

- S1 `base.status !== 'RESOLVED'` で `dateYearDigits === 2` の行は、`2000 + dateYear` 年の `dateMonthDay` の日が**実在すれば** `tx.date = tokyoDate_(2000 + yy, month, day)` にする。行の要確認は出さない。
- S2 その日が実在しなければ（例 `250229`）、`tx.date = null` のまま、行の要確認 `DATE_NOT_EXISTENT`（状態 `DATE_INFERENCE_STATUS.NOT_EXISTENT`）を出す。B 列予定値は空（`blankedDateTransactionIds` に入る）。
- S3 S1 で決めた日付が処理日の窓（6b'）の外、または処理日より後（6c）なら、`applyDateTriageChecks` が今のまま `DATE_OUT_OF_EXPECTED_RANGE` を出し、B 列予定値は空になる（`applyDateTriageChecks` は変えない。2 桁年の行は `dateYearMissing !== true` なので、もともと 6b'・6c の対象）。
- S4 `tx.dateHashKey` を**書き換えない**（`'--MM-DD'` のまま）。これで、直す前に取り込んだファイルと、内容ハッシュ・取引同一性ハッシュが変わらない（重複の判定・INV-07 が今と同じに働く）。設計書 INV-26 の「4 桁へ確定した後も `dateHashKey` を書き換えない」とも合う。
- S5 2 桁年の行だけでは、ファイル単位のあいまいさ（`ambiguous`）を真にしない。年の無い行が `NOT_FOUND`／`CONFLICT` で要確認になるときは、今どおり `ambiguous: true`・`reason: base.status`。
- S6 `base.status === 'RESOLVED'` の結果は、2 桁年の行も年の無い行も 1 文字も変わらない（`dateInferenceSource`・`dateInferenceBase`・`dateHashKey` を含む）。
- S7 決めた日付は処理日に依存しない（`inferYearsForFile` は処理日を受け取らない。今と同じ）。
- S8 入力の取引オブジェクトを書き換えない（今どおり `Object.assign({}, original)` の写しに書く）。

## 5. 実装（`src/30_TransactionValidator.gs` の `inferYearsForFile`）

### 5.1 定数を足す

ファイルの上の方（`getYearInferenceWindow_` の前）に置く。

```js
/** 請求月が決まらないとき、2 桁年の世紀として使う年（§5.1 規則 7。2026-12-16）。 */
var TWO_DIGIT_YEAR_FALLBACK_CENTURY_ = 2000;
/** そのとき `dateInferenceSource` に残す印。 */
var TWO_DIGIT_YEAR_FALLBACK_SOURCE_ = 'TWO_DIGIT_YEAR';
```

（`var` にする。GAS はファイルの上から順に値を入れるので、使う関数より前に置く。ほかのファイルで同じ名前が無いことを `grep` で確かめる。）

### 5.2 `!resolved` の枝を 2 つに分ける

今の 127〜134 行:

```js
    if (!resolved) {
      tx.date = null;
      fileAmbiguous = true;
      ...BILLING_MONTH_NOT_FOUND / CONFLICT の要確認...
      return tx;
    }
```

を次の順にする（擬似コード。上の `needsYearInference` の判定はそのまま）:

```js
    if (!resolved && isTwoDigitYear) {
      var fallbackMonthDay = tx.dateMonthDay;
      if (!fallbackMonthDay || !Number.isInteger(fallbackMonthDay.month) ||
          !Number.isInteger(fallbackMonthDay.day) || !Number.isInteger(tx.dateYear)) {
        throw new TypeError('A two-digit-year date must contain dateYear and dateMonthDay');
      }
      var fallbackYear = TWO_DIGIT_YEAR_FALLBACK_CENTURY_ + tx.dateYear;
      if (!dateExists(fallbackYear, fallbackMonthDay.month, fallbackMonthDay.day)) {
        tx.date = null;
        rowIssues.push(makeDateIssue_(tx, 'DATE_NOT_EXISTENT',
          DATE_INFERENCE_STATUS.NOT_EXISTENT, base,
          [{year: fallbackYear, month: fallbackMonthDay.month, day: fallbackMonthDay.day,
            inWindow: null, exists: false}], window));
        return tx;
      }
      tx.date = tokyoDate_(fallbackYear, fallbackMonthDay.month, fallbackMonthDay.day);
      tx.dateTimezone = SYSTEM_TIMEZONE;
      tx.dateInferenceSource = TWO_DIGIT_YEAR_FALLBACK_SOURCE_;
      tx.dateInferenceBase = null;
      // dateHashKey は書き換えない（S4）。
      return tx;
    }

    if (!resolved) {
      // 今のまま（年の無い行）。
      tx.date = null;
      fileAmbiguous = true;
      ...今のコードのまま...
      return tx;
    }
```

- `fileAmbiguous` は新しい枝では立てない（S5）。
- `tx.dateYear` が数でない入力は今のコードでも想定外（`parseFile` は必ず数を入れる）。上の `TypeError` は、`RESOLVED` の枝が `dateMonthDay` 無しで投げるのと同じ扱い。
- `RESOLVED` の枝（136 行以降）は 1 文字も変えない（S6）。
- 関数の JSDoc の 1 行目「§5.1 規則1〜5・7だけを適用し…」の下に 1 行足す: `請求月が決まらないとき、2 桁年は 2000+yy と読む（規則 7。2026-12-16）。`

## 6. 実装の歩の順

1. 歩 1: §5.1・§5.2 を入れる。
2. 歩 2: §7 のテストを足す。
3. 歩 3: 全体のテストを流す（§8）。

## 7. テスト

### 7.1 `test/phase1a-date-inference.test.js` に vector を足す

`const vectors = [...]` の末尾（id 20 の後）に足す。今ある `twoDigit(id, yy, month, day)` は `dateHashKey: null` を入れるので、新しい vector では `dateHashKey` を `'--MM-DD'` に上書きした写しを使う（例: `Object.assign(twoDigit('tx1', 26, 4, 23), {dateHashKey: '--04-23'})`）。処理日の指定が無い vector は `2026-01-20` で動く（`evaluateVector` の既定）。

| id | name | base | txs | processingDate | expectedDerived | expectedPlanned | expectedIssueCodes | expectedAj | 確かめること（assertExtra） |
|---|---|---|---|---|---|---|---|---|---|
| 21 | 締め年月が取得できない・2桁年 | `NOT_FOUND` | 2桁年 26/04/23・26/05/03・26/05/06 | `2026-12-16` | `2026-04-23`・`2026-05-03`・`2026-05-06` | 同じ 3 つ | `null`×3 | `false` | 3 行とも `dateInferenceSource === 'TWO_DIGIT_YEAR'`・`dateInferenceBase === null`・`dateHashKey` が入力の `'--MM-DD'` のまま（S1・S4） |
| 22 | 締め年月が矛盾・2桁年 | `CONFLICT`（sources `['FILENAME','HEADER']`） | 2桁年 25/12/28 | 既定 | `2025-12-28` | `2025-12-28` | `null` | `false` | S1 |
| 23 | 締め年月が取得できない・2桁年が実在しない | `NOT_FOUND` | 2桁年 25/02/29 | 既定 | `null` | `''` | `DATE_NOT_EXISTENT` | `false` | 行の要確認の `detail.status === 'NOT_EXISTENT'`（`DATE_INFERENCE_STATUS.NOT_EXISTENT` の値で比べる）（S2） |
| 24 | 締め年月が取得できない・2桁年が数年前 | `NOT_FOUND` | 2桁年 19/01/05 | 既定 | `2019-01-05` | `''` | `DATE_OUT_OF_EXPECTED_RANGE` | `false` | S3（6b'） |
| 25 | 締め年月が取得できない・2桁年が処理日より後 | `NOT_FOUND` | 2桁年 26/01/25 | 既定（2026-01-20） | `2026-01-25` | `''` | `DATE_OUT_OF_EXPECTED_RANGE` | `false` | S3（6c） |
| 26 | 締め年月が取得できない・2桁年と年なしが混在 | `NOT_FOUND` | 2桁年 25/12/28・年なし 01/05 | 既定 | `2025-12-28`・`null` | `2025-12-28`・`''` | `null`・`BILLING_MONTH_NOT_FOUND` | `true` | `inferred.ambiguous === true`・`inferred.reason === 'NOT_FOUND'`（S5） |

`DATE_INFERENCE_STATUS` の値は `src/00_Config.gs` で確かめ、文字を直に書かずに `gas.call` か定数の値で比べてもよい。

### 7.2 同じファイルに単独のテストを足す

- t-a `2-digit fallback: RESOLVED results are unchanged`（S6）: `base('RESOLVED', 2026, 1, ['HEADER'])` で 2桁年 25/12/28（`dateHashKey: '--12-28'`）と年なし 12/30 を `inferYearsForFile` に通し、2 桁年の行は `date` が `2025-12-28`・`dateInferenceSource === 'HEADER'`・`dateInferenceBase === '2026-01'`・`dateHashKey === '2025-12-28'`（今のコードの挙動）であること。年なしの行も `2025-12-30`・`'HEADER'`・`'2026-01'`。
- t-b `2-digit fallback: the input objects are not modified`（S8）: `NOT_FOUND` で 2桁年 1 行を通した後、入力のオブジェクトの `date` が `null`・`dateInferenceSource` が `undefined`（入れていなければ）のままであること。
- t-c `2-digit fallback: the derived date does not depend on the processing date`（S7）: vector 21 の入力を `applyDateTriageChecks` へ処理日 `2026-12-16` と `2027-03-01` で通し、`inferYearsForFile` の結果の `date`（`toTokyoDateString_`）が同じであること（B 列予定値は違ってよい）。
- t-d `2-digit fallback: content and identity hashes match the pre-fix key`（S4）: `NOT_FOUND` で 2桁年 26/05/03（`customerId: 'C001'`・`amountBillingJpy: 5500`・`merchantOriginal: '架空ストア'`・`purpose: '仕入れ'`・`occurrenceIndex: 1`・`dateHashKey: '--05-03'`）を通した後の取引で、`generateIdentityHash` の値が、同じ取引に `dateHashKey: '--05-03'` を入れて直に計算した値と等しいこと。`generateContentHash([tx], 'シート')` も同じ。

### 7.3 読み取りから通すテスト（`test/phase6-detector-parser.test.js` の 5.3 の節の近く）

- t-e `two-digit year: an aeon-style sheet without a year in the file name still gets dates`: 既にある `aeonFormat` と `aeonSheet` を使い、`aeonSheet` の 1 件（数値 `251018`）に加えて数値の `260423`・`260503` の行（架空の店名 `架空ストアA`・`架空ストアB`、金額 `4620`・`5500`、用途 `仕入れ`）を足す。`parseFile(sheet, aeonFormat, {customerId: 'C001', fileId: 'f1', fileNameOriginal: '6月支払い分.xlsx'})` → `extractBillingYearMonth(sheet, '6月支払い分.xlsx', Object.assign({}, aeonFormat, {billingRule: {sources: [{id: 'fn_ym', kind: 'fileName', pattern: '(20\\d{2})[-_]?(0[1-9]|1[0-2])', groups: {year: 1, month: 2}, yearDigits: 4, means: 'payment', offsetMonths: 1}]}}))` の `status` が `NOT_FOUND` であること → `inferYearsForFile(txs, billing, aeonFormat)` の `rowIssues` が空で、`txs` の日付（`toTokyoDateString_`）が `2025-10-18`・`2026-04-23`・`2026-05-03` であること。`aeonFormat` は既存のテストが使うので書き換えない（写しを作る）。

### 7.4 テストに入れないもの

- 実明細の店名・金額・カード番号・顧客名。上の店名と金額は架空。

## 8. 全体のテスト

- worktree の `クレカ明細自動仕訳` で `"<go-launch>/bin/sbx" node test/run-tests.js`。出力をパイプで絞らない。
- `test/fixtures/` が無いために落ちるテスト（ENOENT）は直さない。件数は依頼書に書く。
- それ以外は全部通ること。既にあるテストの期待値は変えない。

## 9. 受入（利用者・本番）

1. 本番反映（`clasp push`）の後、F5。
2. 年の入っていない名前のイオンカードの明細（例「6月支払い分」）を記帳し、`260423` などの行の利用日が `2026-04-23` で出納帳に入り、「利用日が読めないか、ありえない日付」の要確認が出ないこと。
3. 直す前に取り込んで要確認が出ている明細の行は、画面で利用日を入れて確定する（取り込み直しは要らない）。

## 10. 記録

- 1.0 2026-12-16 起こした。
- 2026-12-16 go-job（`go/two-digit-year`、約 12 分・$0.02）で実装。main `51b3fb1` へ ff。worktree の全体テスト 2678/2775（落ちた 97 件はすべて fixtures が無いための ENOENT。変更前と同じ）。
- §3 の「既にあるテストの期待値を変えない」の例外: `5.1 rule 7: a two-digit year is not resolved without a billing month` は古い決まりそのものを確かめていたので、新しい決まり（2000+yy・要確認なし）に書き換えた（名前も `... falls back to 2000+yy ...`）。

### 10.1 監査（Opus 5.5 xhigh、2026-12-16）: Critical 0・High 0

- M1（記録・後で）: 同じ明細が「年のある名前（`202606`）」と「年の無い名前（`6月支払い分`）」で 2 回来ると、`dateHashKey` が `2026-05-03` と `--05-03` で違うので、内容の重複（`DUPLICATE_CONTENT`）として止まらない。前からある穴（`RESOLVED` の枝が `dateHashKey` を書き換えるのが設計書 INV-26 と食い違う）だが、前は年の無い方が全行要確認になっていたので目に付いた。直すなら `RESOLVED` の書き換えを止めて `VERSIONS.HASH` を上げるか、年を見ない重複の警告を足す（別の仕様で）。
- M2（記録・利用者に伝えた）: 請求月が決まらないとき、2 桁年の行の検査は処理日の窓（24 か月前〜2 か月後）と未来だけになり、請求月が決まるとき（請求月の 3 か月前〜1 か月後）より緩い。年の 4 桁の日付と同じ扱い（§2 の決定どおり）。明細に書いてある年をそのまま使うので日付は正しい。古い利用日（分割・リボの元の利用日など）が入る月は、その日付で記帳される。
- L（記録だけ）: t-c・t-d・t-e のテストが弱い（t-c は `inferYearsForFile` を 1 回しか呼ばない・t-d は同じキー同士の比較・t-e は `dateHashKey` と日付の検査を見ない）。K-F7（会員値引）の行が請求月なしの道を通るテストが無い。vector 24・25 が `detail.status` を見ない。`DATE_INFERENCE_SOURCE`（`00_Config.gs`）に `TWO_DIGIT_YEAR` が無い（何も照らしていないので害は無い）。コーパスの照合（`14_ActivationGates.gs`）に 2 桁年・請求月なしの見本があれば基準の取り直しが要る（本番の呼び出しは無い）。
