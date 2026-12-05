# 現金レシート 第 2 段（現金だけの顧客・登録でクレカと現金を両方見つける・出納帳の印） 仕様・設計

版 1.3（2026-12-05。§5.6＝第 2 歩の細部を足した。利用者の決定は 1.2 のまま変えていない）。版 1.2（2026-12-04。**利用者が了解した**＝§11 の 5。1.2 は顧客一覧の札を「あるものを出す」にした）。1.1 の 1.0 からの変更: 利用者の答え（§11）で、現金だけの顧客の登録の入口を「現金レシートの登録」から「顧客一覧への登録」に移し、登録のときにクレカの明細フォルダと現金のフォルダを両方見つけて、見つかったものを登録する形にした。

第 1 段は `docs/spec_cash_integration.md`（2.4、12-04 受入合格で区切り）。この文書は第 1 段の仕様を前提にし、第 1 段の番号（C1〜C15・§5〜§7）をそのまま引く。顧客登録は `work/spec_customer_registration.md` の形（`59_CustomerRegistration.gs`）。

対象は `クレカ明細自動仕訳/src/`（GAS）だけ。**ジョブ（直下の `src/`、Python）は変えない。**

リスク: **高**（顧客の一覧に新しい種類の顧客を足す・顧客登録の画面の流れを変える・登録で顧客の Drive にファイルを作る・起動のときに出納帳の Drive の印を書く・認可の入口を変える）。監査は Opus 5.5 xhigh。

行番号でなく関数名で指す。実物の ID・顧客名・サービスアカウントの名前は、この文書にもテストにも書かない。

---

## 1. 目的と、変えないもの

### 1.1 利用者の依頼と答え（2026-12-04）

- 依頼: 「現金レシートの統合を進めて（現金だけの顧客を扱うこと、出納帳と顧客の結び付きを確かめる印など）」。第 1 段が後の段に回したもののうち、**現金だけの顧客**（クレカの明細フォルダが無い顧客。第 1 段 §1.3・§12.1）と、**出納帳と顧客の結び付きの印**（第 1 段 §6.9 の 11・§5.9 の 4）をこの段でする。
- 答え 1・2（1.0 の案への答え）: 「設定 → 顧客一覧への登録で、自動でクレカ明細も、現金フォルダも検出できるようにはならない？」→ **顧客一覧への登録で両方を見つける**形にする（§1.2）。後でクレカを使い始めた現金だけの顧客も、同じ顧客一覧への登録でクレカを見つけて足す。
- 答え 3: 印の無い出納帳は、起動のときに自動で印を付ける（Claude の案のとおり）。
- 答え 4: 現金だけの顧客の受入は、**本物の現金だけの顧客が出るまで待つ**（テスト用のフォルダ・別表の行は作らない）。印の受入は先にする。

### 1.2 この段がすること

1. 「設定」→「顧客一覧への登録」で顧客フォルダを選ぶと、資料共有 → 年 → 経費までたどった後、経費のフォルダの直下で**クレカの明細フォルダと現金のフォルダを両方探す**。
   - 両方ある → クレカの顧客として登録し（今の登録そのもの）、**続けて現金レシートも登録する**（第 1 段の登録そのもの。出納帳を雛形から作る）。現金の登録は外せる（チェックを外す）。
   - クレカだけ → 今と同じ（クレカの顧客として登録）。
   - 現金だけ → **現金だけの顧客**として登録する（顧客マスターに行を作らない。出納帳を作る）。クレカの明細フォルダが変わった名前で見つからなかったときのため、経費の直下のほかのフォルダから選んでクレカの顧客にもできる。
   - どちらも無い → 今と同じ（明細フォルダを選ばせる）。
2. 現金だけの顧客を、左の顧客一覧に**ほかの顧客と同じ一覧で**出す（利用者の決定「顧客の一覧は 1 つ」）。顧客一覧の札は**あるものを出す**（利用者の決定 12-04）: クレカの顧客は「クレカ」、現金レシートを登録した顧客は「現金」、両方なら「クレカ」「現金」。現金だけの顧客を選ぶと「現金レシート」の画面になり、「クレカ明細」は押せない。
3. 現金だけの顧客が後でクレカを使い始めたら、同じ「顧客一覧への登録」でその顧客フォルダを選ぶ。クレカの明細フォルダが見つかればクレカの顧客として登録し、現金はそのまま続く（顧客 ID と経費のフォルダが同じなら何も直さない）。
4. 記帳を起動するとき、出納帳（「現金レシート」タブ D 列）に**この顧客の印**があるかを確かめる。印が別の顧客のもの・名前が合わない・2 人の顧客が同じ出納帳を指す、のどれかなら起動しない。印が無い出納帳は、名前・置き場が合えば最初の起動のときに印を付ける（監査を先に）。
5. 「現金レシート」の画面に、出納帳の結び付きの状態を 1 行出す（印が無い・合わないとき）。
6. 「設定」→「現金レシートの登録」（第 1 段。登録済みのクレカの顧客に現金を足す）は今のまま残す。

### 1.3 変えないもの・しないこと

- **ジョブ（Python）は 1 文字も変えない。** 現金だけの顧客も、ジョブには第 1 段と同じ `TARGET_SCOPE=direct` の 6 つの環境変数で渡す。
- **顧客マスター（45 列）・`validateCustomerValues_`・`registerCustomer_`・`59_CustomerRegistration.gs` の中身・クレカの取込・要確認・freee は 1 文字も変えない**（第 1 段 C12 と同じ）。59 の関数は呼ぶだけ。現金だけの顧客は顧客マスターに行を作らない。
- 第 1 段の安全の条件 C1〜C15 は全部そのまま。登録済みのクレカの顧客の現金の動き（登録・起動・状態・数え・締め）は、§4.8 の印の確かめを除いて変えない。
- 顧客一覧への登録で、**現金のフォルダが無い・現金の準備ができていない顧客の流れは今と全く同じ**（画面に出るのは、返事に `cash` があるときだけの 1 行）。
- この段でしないこと（後の段）: 現金の要確認を画面で直す／画面からの検証（`validate`）／画面から全顧客をまとめて流す／法人／年度の付け替え／freee への取込／スタッフ（K-W1）。

## 2. 全体の形

```
顧客一覧への登録（設定）
  顧客フォルダ → 資料共有 → 年 → 経費（ここまで今と同じ規則）
                                   ├─ クレカの明細フォルダ（クレジット・クレカ・カード）
                                   └─ 現金のフォルダ（現金）
  ［登録する］
    クレカあり → webAppRegisterCustomer（今のまま）→ 現金もあり・チェックあり → webAppRegisterCashReceipts（第 1 段のまま）
    クレカなし・現金あり → webAppRegisterCashOnly（新しい）

顧客の一覧（画面の左）＝ 顧客マスター（クレカの顧客）＋「現金レシート」タブの「現金だけ」の行
                                   ↑ 同じ顧客 ID が両方にあれば顧客マスターが勝つ

「現金レシート」タブ（第 1 段 §5.1 の A〜M）に 4 列を足す:
  N 区分（空＝クレカの顧客／CASH_ONLY＝現金だけ）
  O 顧客名（現金だけのとき。出納帳の名前に使った名前）
  P 経費フォルダ ID（現金だけのとき。C はこの直下の子）
  Q 顧客フォルダ ID（現金だけのとき。「個人」の直下）

顧客を引く: cashCustomerFor_(顧客 ID)
  顧客マスターに ID がある → 今までどおり getCustomerById（クレカの顧客）
  無い → 「現金レシート」タブの N=CASH_ONLY の行から組み立てる（現金だけ）
```

**Claude の判断（§8）**: 現金だけの顧客を顧客マスターに入れない。顧客マスターの行は D（明細フォルダ）・F（雛形）など 45 列が全部要り、有効な行が 1 つでも不正だと全顧客の画面と取込が止まる（`getActiveCustomers`）。空の D の行や、クレカの取込から外す印を足すと、クレカの核を変えることになる。登録の画面は 1 つにまとめるが、サーバーの登録の処理はクレカ・現金・現金だけの 3 つを別のまま順に呼ぶ（それぞれ監査・押し直し・確かめ済みのものを変えないため）。

## 3. 安全の条件（すべてテストで確かめる）

第 1 段の C1〜C15 に足す。

| 番号 | 条件 |
|---|---|
| D1 | 現金だけの顧客の登録は、顧客マスターに 1 マスも書かない。クレカの取込・要確認・登録・freee の関数を呼ばない |
| D2 | 顧客マスターに同じ顧客 ID がある顧客（有効・無効を問わない）は、現金だけとして登録しない（`CASH_ONLY_IN_MASTER`）。経費のフォルダの直下に顧客マスターのどれかの D がある・経費のフォルダか顧客フォルダかその上の段が顧客マスターの D と同じ、なら登録しない（`CASH_ONLY_HAS_CARD_FOLDER`） |
| D3 | 現金だけの顧客のフォルダは、画面から来た ID を信じない。顧客フォルダは「個人」の直下の子を列挙して探し、経費のフォルダは親をたどって「経費 → 年 →（資料共有）→ 顧客フォルダ → 個人 → 共通」の形を確かめ、現金のフォルダは経費のフォルダの直下の子を列挙して探す（C14 を現金だけの顧客にも当てる）。起動のたびにも確かめ直す |
| D4 | 1 つの顧客フォルダ・1 つの経費のフォルダは、現金だけの顧客 1 人にだけ使う（`CASH_ONLY_ALREADY_REGISTERED`）。現金のフォルダはほかの顧客の C と重ならない（今の `CASH_FOLDER_IN_USE`） |
| D5 | 現金だけの顧客の顧客 ID は別表の行から（画面の値は「別表のどの行か」を選ぶのにだけ使い、別表にあり使えるものだけ受ける）。名前は画面の値を受けるが、顧客登録と同じ確かめ（空・長すぎ・制御文字・`_yyyyMMdd-HHmm` の終わり・顧客マスターの B と同じ）と、ほかの現金だけの顧客の O と同じでないこと、を通ったものだけ |
| D6 | 同じ顧客 ID が顧客マスターと「現金だけ」の行の両方にあるときは、顧客マスターの顧客として扱う。そのとき「現金だけ」の行の P が、顧客マスター D の親と違えば、登録・起動・数えを止める（`CASH_CUSTOMER_CONFLICT`） |
| D7 | 起動は、出納帳 D に**この顧客の印**があるときだけ進む。印が別の顧客のもの・ほかの行が同じ D を指す・印が無く名前が合わない → `CASHBOOK_LINK_MISMATCH` で起動しない（監査・行・`fetch` 0） |
| D8 | 印が無いときに印を付けるのは、起動の中で、置き場の直下・ほかの行と D が重ならない・名前が合う、を全部通った後だけ。**監査を先に**書き、書けなければ付けない・起動しない（C8 と同じ）。付けた後に読み直して印が合わなければ `CASHBOOK_LINK_UNVERIFIED` で起動しない |
| D9 | 印（`appProperties.cashCustomerId`）以外の出納帳のプロパティ・中身・名前・共有を変えない |
| D10 | 現金だけの顧客は、オーナーにだけ見える・使える（今の現金の入口と同じ）。オーナーでない人の顧客一覧には出ない |
| D11 | `webAppBootstrap` の今ある顧客の項目（クレカの顧客の 5 つの鍵）は変えない。現金だけの顧客の項目にだけ `cashOnly: true` を足す |
| D12 | 4 列を足す前（N1〜Q1 の見出しが無い）は、N〜Q を読まない＝全部の行をクレカの顧客の行として扱い、現金だけの登録は `CASH_NOT_READY`（足りないもの `CASH_ONLY_COLUMNS`）。今ある現金の動きは見出しを足す前も後も同じ |
| D13 | 状態の問い合わせ（15 秒ごと）は今までどおり Sheets API を呼ばない（C11）。印の確かめは起動と数えのときだけ |
| D14 | 顧客一覧への登録の下調べ（`webAppRegistrationInspect`）は、**現金の探しが失敗しても、クレカの結果を今と同じに返す**（現金の部分は `cash` の中の状態とコードにするだけ。例外を外へ出さない）。クレカの明細フォルダが見つかる顧客では、`cash` の項目が足される以外、返す値は今と同じ |
| D15 | 下調べは何も書かない（Sheets・Drive の書き込み 0、監査 0。今の下調べと同じ） |
| D16 | 「クレカ＋現金」の登録で、クレカの登録が失敗したら現金の登録を呼ばない。クレカの登録が通って現金の登録が失敗しても、クレカの登録は取り消さない（押し直し・「現金レシートの登録」から続けられる） |

## 4. 第 1 歩: サーバー（GAS）

### 4.1 変えるファイル

- **新しい** `src/67_CashCustomers.gs`: 現金だけの顧客（引く・経費のたどり・下調べの部品・登録）・登録の下調べの現金の部分・出納帳の印・列の準備・`clasp run-function` の入口。
- `src/65_CashReceipts.gs`: §4.3 の 5 つだけ。
- `src/66_CashRun.gs`: §4.4 の 3 つだけ。
- `src/80_WebApp.gs`: §4.5 の 5 つだけ。
- `src/06_ErrorCatalog.gs`: §4.7 のコード 6 つ（ふつうの項目として足す）。
- `design_document.md` のエラーの表（6 つ足す）。
- テスト: 新しい `test/cash-only.test.js`（`cashonly N`）・`test/cash-link.test.js`（`cashlink N`）／`test/gas-stubs.js`・`test/gas-harness.js`（足すだけ。今ある偽物の動きを変えない）／`test/phase0.test.js`（コードの数 78 → 84 と一覧だけ）／`test/webapp-settings-load.test.js` の `wsl 5`（入口の数 32 → 33・直に `webAppInvoke_` を呼ぶ数 30 → 31 とテストの名前の数字だけ）／テストの一覧に 2 行。
- **触らない**: `81_WebAppUi.html`（第 2 歩）・`02`・`03`・`59`・`10`〜`58`・`70`・`71`・`appsscript.json`（スコープは足さない。`Drive.Files.update` は今ある `drive` のスコープで足りる）・ジョブ。

### 4.2 定数（`67_CashCustomers.gs`）

```
CASH_ONLY_HEADERS_ = ['区分', '顧客名', '経費フォルダID', '顧客フォルダID']   // N〜Q
CASH_ROW_WIDTH_    = 17                                                       // A〜Q
CASH_ONLY_KIND_    = 'CASH_ONLY'
CASH_ONLY_CONTRACT_ID_PATTERN_ = /^[0-9A-Za-z][0-9A-Za-z_-]{0,31}$/          // 別表の ID の形（59 と同じ）
CASH_ONLY_STAGE_PATTERN_ = /現金/                                             // 第 1 段 cashResolveFolder_ と同じ
CASH_ONLY_OPERATION_ = {
  REGISTER:     'WEBAPP:現金だけの顧客の登録',
  INSPECT_OPS:  'OPS:顧客登録の下調べ（現金）',
  REGISTER_OPS: 'OPS:現金だけの顧客の登録',
  LINK_OPS:     'OPS:出納帳の印の確かめ',
  PREPARE_OPS:  'OPS:現金だけの列の準備'
}
CASH_LINK_STATE_ = {OK:'OK', UNMARKED:'UNMARKED', MISMATCH:'MISMATCH', NAME_MISMATCH:'NAME_MISMATCH',
                    SHARED:'SHARED', UNREADABLE:'UNREADABLE'}
```

### 4.3 `65_CashReceipts.gs` の変更（この 5 つだけ）

1. **行の幅と読む範囲**: `cashRows_()` と `cashRowsFresh_()` は、行を `padRowValues_(…, CASH_ROW_WIDTH_)` で 17 に揃える（今は 13）。`cashRowsFresh_` の範囲は `!A:Q`（今は `!A:M`）。見出しの確かめ `cashHeaderMatches_` は今のまま A〜M の 13 だけを見る。**行の物に `cashOnly` を足す**: `cashOnly = cashOnlyColumnsReady_(見出しの行) && NFKC・trim した N === 'CASH_ONLY'`（`cashOnlyColumnsReady_(header)` は §4.6.2）。`rowCount` の意味は今のまま。
2. **経費のフォルダの分かれ道**: `cashAccountingFolder_(customer)` の頭に `if (customer && customer.cashOnly === true) return cashOnlyAccountingFolder_(customer);`（§4.6.3）。それ以外は今のまま。
3. **`cashResolveFolder_` の使っているフォルダ**: `usedIds` の頭は今 `[String(customer.sourceFolderId)]`。空の文字列を入れない（`customer.sourceFolderId` が空なら `[]` から始める）。ほかは今のまま。
4. **`cashVerifyRequest_` の顧客の引き方**: `getCustomerById(request.customerId)` の代わりに `cashCustomerFor_(request.customerId)`（§4.6.1）。`ok` でなければ `{ok:false, code: その code}`。そのあとの `isActive`・個人・経費のフォルダ・直下の子・`sourceFolderId` と同じなら `CASH_FOLDER_IN_USE`・ほかの顧客の C、は今のまま（`sourceFolderId` が空の現金だけの顧客では、`sourceFolderId` と同じかの確かめは飛ばす）。
5. **`cashRegisterLocked_` の 7 番目の引数 `cashOnly`**（省けば今と全く同じ）: `{name, accountingFolderId, customerFolderId}`。渡されたとき:
   - その顧客の行があり、`row.cashOnly` が true でない、または O・P・Q が渡した値と違う → `CASH_ALREADY_REGISTERED`（何も書かない）。**この確かめは、今の既存の行の確かめ（`existingC` の比べと `alreadyRegistered` の早い戻り）より前に置く**（クレカの顧客の行を「現金だけ」の登録で登録済みと返さないため）。
   - 新しい行は A〜Q の 17 個を書く（N=`CASH_ONLY`・O=name・P・Q。ほかは今と同じ）。書いた後の確かめに N・O・P・Q を足す（今の A:A と A・C の確かめはそのまま。範囲は `A{行}:Q{行}`）。
   - 監査の `after` に `{kind: 'CASH_ONLY', customerName, accountingFolderId, customerFolderId}` を足す（`cashFolderId`・`fiscalYear` は今のまま）。
   - 出納帳の名前は `cashbookName_({customerName: name, fiscalYear})`（今の関数をそのまま使う）。

### 4.4 `66_CashRun.gs` の変更（この 3 つだけ）

1. **`startCashRun_`**: `getCustomerById(String(customerId))` の代わりに `cashCustomerFor_(String(customerId))`。`ok` でなければ、コードが `CASH_NOT_READY` なら `CASH_NOT_REGISTERED`（今 `getCustomerById` が投げたときと同じ見え方）、それ以外はそのコード。`isActive`・個人の確かめは今のまま。
2. **`cashStartLocked_` の印の確かめ（D7・D8）**: 今の「K の状態」の確かめ（`RUNNING`・`STARTING`・知らない K）が全部通った**後**、`requestId` を作る**前**に:
   ```
   var link = cashCashbookLink_(customer, fresh.rows, values, cashbookId);   // §4.8.1
   if (link.state === 'OK') → 進む
   else if (link.state === 'UNMARKED') {
     var marked = cashMarkCashbook_(auth, customer, cashbookId, reason);     // §4.8.2。監査が書けなければ投げる（C8）
     if (!marked.ok) return {ok:false, code: marked.code};                   // CASHBOOK_LINK_UNVERIFIED
   }
   else if (link.state === 'UNREADABLE') return {ok:false, code:'CASHBOOK_AMBIGUOUS'};
   else return {ok:false, code:'CASHBOOK_LINK_MISMATCH'};                     // MISMATCH・NAME_MISMATCH・SHARED
   ```
   `reason` は、`startCashRun_` の `operation` が `CASH_RUN_OPERATION_.START_OPS`（`opsStartCashRun`）なら `'OPS'`、それ以外は `'WEBAPP'`（`cashStartLocked_` に引数を 1 つ足して渡す）。印の確かめで止まったときは、行・`requestId`・キャッシュ・`fetch` に何もしない（K は止まる前の値のまま）。
3. **`cashOverview_` の `link`**: 返す値に `link` を足す（`'OK'`・`'UNMARKED'`・`'MISMATCH'`・`'UNREADABLE'` のどれか）。今読んでいる行（`cashRowFor_`）と `cashRows_()` の 1 回の読み、`cashCustomerFor_(customerId)`（`ok` でなければ `'UNREADABLE'`）、`cashCashbookLink_(customer, rows, その行の values, D)`。`NAME_MISMATCH`・`SHARED` は `'MISMATCH'` に丸める。**印は付けない**（数えは何も書かない）。`link` を求める途中で投げたら `'UNREADABLE'`。`link` 以外の項目は今と全く同じ。

### 4.5 `80_WebApp.gs` の変更（この 5 つだけ）

1. **`webAppBootstrap`**: 今の顧客の並び（クレカの顧客）は 1 つも変えない（D11）。`scope.isOwner === true` のときだけ、`cashRows_()` の行のうち `row.cashOnly === true` かつ B が true かつ C・D がある行を、**顧客マスターに同じ ID が無いとき**（`cashMasterIdKeys_()`。§4.6.2）に限り、次の形で足す:
   ```
   {customerId: A, customerName: O, customerCategory: 'INDIVIDUAL', canImport: false,
    cashOnly: true, cash: {registered: true, state: K}}
   ```
   `cashRows_()` は今もう 1 回読んでいるので、その結果を使う（2 回読まない）。同じ ID の行が 2 つ以上なら、その ID の現金だけの顧客は出さない（今の `cashDuplicateById` と同じ考え）。`cashMasterIdKeys_()` が投げたら現金だけの顧客は 1 人も足さない（今の画面のまま）。並べ替えは今の規則（名前 → ID）で全部まとめて。
2. **`webAppCashOverview(customerId)`**: 認可を `webAppAuthorizeCustomer_(…)` から `authorizeOwner(CASH_RUN_OPERATION_.OVERVIEW)` に変える（現金だけの顧客は顧客マスターに無いので、今の認可では必ず拒まれる。現金の入口はどれもオーナーだけ＝第 1 段 §6.9 の 3 と同じ。K-W1 でスタッフに開くとき見直す）。
3. **`webAppCashRegistrationInspect(customerId, pick)`**（「現金レシートの登録」の下調べ）: `getCustomerById(String(customerId))` の代わりに `cashCustomerFor_(String(customerId))`。`ok` でなければ `{status:'STOPPED', code}`（今 `getCustomerById` が投げたときの `CASH_NOT_READY` はそのまま）。現金だけの顧客の `cashbookName` は O と E から（§4.6.1 の組み立てで O・E を入れるので、今の `cashbookName_(customer)` の呼び方のまま）。
4. **`webAppRegistrationStart()`**（顧客一覧への登録の一覧）: 今の返す値はそのまま。`customerFolders` の各項目に `cashOnlyRegistered`（その顧客フォルダが、B が true の「現金だけ」の行の Q にある）を足す。`cashRows_()` の 1 回の読み。投げた・4 列の前 → 全部 `false`。
5. **`webAppRegistrationInspect(customerFolderId, picks)`**（顧客一覧への登録の下調べ。D14・D15）: 今の処理の流れ（認可・準備・顧客フォルダ・`registrationResolveStatementFolder_`・`READY` のときの確かめ）は 1 行も変えずに、次の 2 つを足す。
   - **(a) クレカの `READY` に `cash` を足す**: 今の `READY` の返す値を作り終えた後、`resolved.cash = cashRegistrationCash_(customerFolder, {statementFolderId: resolved.statementFolderId}, picks || {})`（§4.6.6）。
   - **(b) 明細の段で止まったとき、現金だけの顧客か見る**: `resolved.status === 'NEED_CHOICE' && resolved.stage === 'statement'` で、`picks.statement` が空のとき、`var cashOnly = cashOnlyRegistrationInspect_(customerFolder, picks || {})`（§4.6.7）。`cashOnly` が `null` でなければそれを返す。`null` なら今の `resolved` をそのまま返す。
   - (a)・(b) のどちらも、中で投げたものは外へ出さない（(a) は `cash: {status:'STOPPED', code}`、(b) は `null` 扱い＝今の返す値）。
6. **入口を 1 つ足す**: `webAppRegisterCashOnly(request)` → `webAppInvoke_` の中で `registerCashOnlyCustomer_(request, CASH_ONLY_OPERATION_.REGISTER)`（§4.6.8）。

### 4.6 現金だけの顧客（`67_CashCustomers.gs`）

#### 4.6.1 `cashCustomerFor_(customerId) -> {ok:true, customer} | {ok:false, code}`

```
1. wanted = registrationTrim_(registrationNfkc_(customerId)).toLowerCase()。空 → {ok:false, code:'CASH_NOT_REGISTERED'}
2. keys = cashMasterIdKeys_()（投げたら {ok:false, code:'CASH_NOT_READY'}）
3. keys に wanted がある（クレカの顧客）:
     customer = getCustomerById(String(customerId))   // 今と同じ。投げたら {ok:false, code:'CASH_NOT_READY'}
     row = cashRowFor_(customerId)                     // 投げたら {ok:false, code:'CASH_TAB_INVALID'}
     row && row.cashOnly === true のとき（D6）:
        P = row の P。P が空、または cashAccountingFolder_(customer)（D の親）の ID と違う
        → {ok:false, code:'CASH_CUSTOMER_CONFLICT'}（D の親が読めないときも同じ）
     return {ok:true, customer}                         // customer は getCustomerById のまま。cashOnly を足さない
4. keys に無い（現金だけの顧客の候補）:
     row = cashRowFor_(customerId)                     // 投げたら CASH_TAB_INVALID
     row が無い・row.cashOnly !== true → {ok:false, code:'CASH_NOT_REGISTERED'}
     O = trim(NFKC(O))、P・Q = trim(NFKC(…))、E = Number(E)
     O が空・50 字を超える・P か Q が CASH_ID_PATTERN_ に当たらない・
       E が 2000〜2999 の整数でない → {ok:false, code:'CASH_TAB_INVALID'}
     return {ok:true, customer: {
       customerId: trim(NFKC(A)), customerName: O, customerCategory: CUSTOMER_CATEGORY.INDIVIDUAL,
       fiscalYear: E, isActive: true, sourceFolderId: '',
       cashOnly: true, accountingFolderId: P, customerFolderId: Q }}
```

- クレカの顧客の道（3）は、`getCustomerById` の呼び方・返す物を変えない（D6 の確かめが足されるだけ。`row.cashOnly` でない行では Drive を呼ばない）。
- `isActive: true` は「現金だけの顧客として在る」の意味。登録が済んだか（B）は、今までどおり起動・数え・bootstrap が B を見る。

#### 4.6.2 小さい部品

- `cashOnlyColumnsReady_(header)`: 見出しの行を 17 に揃え、N〜Q を NFKC・trim したものが `CASH_ONLY_HEADERS_` と同じなら true。
- `cashMasterIdKeys_() -> Object（鍵 → true）`: `customerMasterRows_()` を 1 回読み、各行の A を `registrationTrim_(registrationNfkc_(…)).toLowerCase()` にして集める（空は入れない）。行の検証はしない（無効な行・壊れた行も ID として数える＝D2 は有効・無効を問わない）。
- `cashOnlyRowsByFolder_(rows)`: `row.cashOnly` の行を Q ごとに（同じ Q が 2 つ以上なら、その Q は「2 つ以上」と分かる形で）。
- `cashOnlyNameProblem_(name, masterRows, cashRows, customerFolderId)`: `registrationNameProblem_(name, masterRows)`（59 を呼ぶだけ）が null でなければそれ。そうでなければ、現金だけの行のうち Q が `customerFolderId` と違うものの O と `registrationNameKey_` が同じ → `NAME_DUPLICATE`。
- `cashOnlyCardFolderProblem_(accountingFolder, customerFolderId, pathIds, masterRows)`（D2）: 顧客マスターの全行の D（trim・空は飛ばす）のうち、(a) 経費のフォルダの直下の子の ID のどれか (b) 経費のフォルダ・`customerFolderId`・`pathIds` のどれか、と同じものがあれば `CASH_ONLY_HAS_CARD_FOLDER`。直下の子は `registrationChildren_(accountingFolder)` の 1 回（読めなければ `FOLDER_STRUCTURE`）。

#### 4.6.3 経費のフォルダ

`cashOnlyTraverseAccounting_(accountingFolderId) -> {ok, code, customerFolderId, fiscalYear, reiwaYear, pathIds}`（`registrationTraverseStatementFolder_` と同じ考え方。59 の関数は呼ぶだけで変えない）:

```
1. rootId = registrationProperty_(REGISTRATION_KEY_PROPERTIES_.ROOT_FOLDER) の trim。空 → {ok:false, code:'CASH_NOT_READY'}
2. folder = DriveApp.getFolderById(accountingFolderId)。投げたら FOLDER_STRUCTURE
3. 親をたどる（各段で親がちょうど 1 つでなければ FOLDER_STRUCTURE。12 段まで。root に着かなければ FOLDER_STRUCTURE）。
   chain = [経費の親, …, root]
4. chain.length === 5: year=chain[0], shared=chain[1], customer=chain[2], individual=chain[3]
   chain.length === 4: year=chain[0], customer=chain[1], individual=chain[2]
   それ以外 → FOLDER_STRUCTURE
5. individual の名前の鍵（registrationNameKey_）が「個人」でない → FOLDER_STRUCTURE
   shared があり REGISTRATION_STAGE_PATTERNS_.shared に当たらない → FOLDER_STRUCTURE
   year が REGISTRATION_STAGE_PATTERNS_.year に当たらない → FOLDER_STRUCTURE
6. **深さの取り違えを止める**: 経費のフォルダ自身の名前の鍵が REGISTRATION_STAGE_PATTERNS_.statement（クレジット・クレカ・カード）か
   CASH_ONLY_STAGE_PATTERN_ に当たる → FOLDER_STRUCTURE
7. return {ok:true, customerFolderId: customer の ID, fiscalYear: 令和 + 2018, reiwaYear, pathIds: [経費, …chain] の ID}
```

`cashOnlyAccountingFolder_(customer) -> Folder`（§4.3 の 2 から呼ばれる）: `cashOnlyTraverseAccounting_(customer.accountingFolderId)` が `ok` で、`customerFolderId === customer.customerFolderId` のときだけ `DriveApp.getFolderById(customer.accountingFolderId)` を返す。それ以外は `cashError_('FOLDER_STRUCTURE')` を投げる（今の `cashAccountingFolder_` と同じ投げ方）。**起動のたびに通る**（D3）。

`cashOnlyResolveAccounting_(customerFolder, picks) -> READY {path, pathIds, accountingFolder, reiwaYear, fiscalYear} | NEED_CHOICE | STOPPED`: `registrationResolveStatementFolder_` の「資料共有」「年」「経費」の 3 段と**同じ規則・同じコード**で 1 段ずつ選び（`registrationStageChoice_`・`registrationNeedChoice_` を呼ぶ）、経費の段を選んだところで `READY` を返す（明細の段は見ない）。`picks` の鍵は `shared`・`year`・`accounting`。

#### 4.6.4 現金のフォルダ

`cashOnlyPseudoCustomer_(customerId, accountingFolderId, customerFolderId)` = `{customerId, customerName: '', customerCategory: 'INDIVIDUAL', fiscalYear: 0, isActive: true, sourceFolderId: '', cashOnly: true, accountingFolderId, customerFolderId}`。`cashResolveFolder_(cashOnlyPseudoCustomer_(…), pick)` を呼ぶと、経費のフォルダの確かめ（§4.6.3）・`/現金/` の型・ほかの顧客の C・`NEED_CHOICE` が第 1 段と同じに働く。`customerId` は、「現金だけ」の行のうち Q が `customerFolderId` と同じものがちょうど 1 つならその行の A（登録済み・登録の途中の顧客を下調べし直したとき、自分の C を「使っている」に数えないため）、それ以外は空の文字列（ほかの全部の行の C が「使っている」に入る）。

#### 4.6.5 現金の準備

`cashOnlyReadiness_() -> {ready, missing[]}`: `cashReadiness_().missing` に、次の足りないものを足す — `CUSTOMER_ROOT_FOLDER_ID`（プロパティが空）・`CATEGORY_FOLDER`（`registrationCategoryFolder_()` の `folder` が null）・`CUSTOMER_ID_SOURCE_SPREADSHEET_ID`（プロパティが空）・`CASH_TAB_INVALID`（タブが無い・見出しが違う・読めない）・`CASH_ONLY_COLUMNS`（N1〜Q1 が `CASH_ONLY_HEADERS_` と違う）。`registrationReadiness_` は呼ばない。

「クレカ＋現金」の現金の部分には `cashReadiness_()`（第 1 段の 5 つ）とタブの読めることだけが要る（N〜Q は要らない）。

#### 4.6.6 登録の下調べの現金の部分 `cashRegistrationCash_(customerFolder, card, picks) -> cash`

クレカの `READY`（§4.5 の 5 (a)）から呼ぶ。何も書かない。投げない（中の失敗は全部 `status` にする）。

```
1. cashReadiness_() が ready でない → {status:'NOT_READY', missing}
   cashRows_() が投げる → {status:'STOPPED', code:'CASH_TAB_INVALID'}
2. 顧客フォルダが「現金だけ」の行の Q にある（B が true・C・D あり）→
     {status:'REGISTERED', registeredCustomerId: その行の A, cashFolderName: C のフォルダの名前（読めなければ空）}
     （後でクレカを使い始めた顧客。現金はそのまま続く。§1.2 の 3）
   その Q の行が B=false（登録の途中）→ {status:'STOPPED', code:'CASH_ONLY_ALREADY_REGISTERED'}（先に現金だけの登録を済ませる）
3. pseudo = {customerId: '', sourceFolderId: card.statementFolderId, customerCategory: 'INDIVIDUAL', isActive: true}（cashOnly なし＝D の親が経費）
   r = cashResolveFolder_(pseudo, picks.cash || null)
   READY → {status:'FOUND', cashFolderId, name, monthFolders}
   NEED_CHOICE → {status:'NEED_CHOICE', choices}
   STOPPED で code が CASH_FOLDER_NOT_FOUND → {status:'NONE'}
   STOPPED ほか → {status:'STOPPED', code}
```

- 出納帳の名前は画面が、名前の欄と `fiscalYear` から `<名前>_現金出納帳_<年>` を組み立てて見せる（登録の時の名前で作られるため。サーバーは返さない）。
- 登録は画面が、クレカの登録（`webAppRegisterCustomer`）が通った後に `webAppRegisterCashReceipts({customerId, cashFolderId})`（第 1 段のまま）を呼ぶ。サーバーはそこで全部確かめ直す（C14）。

#### 4.6.7 現金だけの顧客の下調べ `cashOnlyRegistrationInspect_(customerFolder, picks) -> READY | NEED_CHOICE | STOPPED | null`

§4.5 の 5 (b) から呼ぶ（明細の段で止まり、`picks.statement` が空のとき）。何も書かない。`null` は「現金だけの顧客ではない＝今の返す値のまま」。

```
1. acc = cashOnlyResolveAccounting_(customerFolder, picks)。READY でなければ null
2. children = registrationSortedFolders_(registrationChildren_(acc.accountingFolder))（投げたら null）
   statementMatched = children のうち名前の鍵が REGISTRATION_STAGE_PATTERNS_.statement に当たるもの
   cashMatched      = children のうち NFKC の名前が CASH_ONLY_STAGE_PATTERN_ に当たるもの
   statementMatched.length > 0 → null（明細フォルダが 2 つ以上＝今の NEED_CHOICE のまま）
   cashMatched.length === 0     → null（どちらも無い＝今の NEED_CHOICE のまま）
3. cashOnlyReadiness_() が ready でない → {status:'STOPPED', code:'CASH_NOT_READY', missing, cashOnly:true, path: acc.path}
4. traverse = cashOnlyTraverseAccounting_(acc.accountingFolder の ID)。ok でない・customerFolderId が違う → STOPPED FOLDER_STRUCTURE
5. rows = cashRows_()、masterRows = registrationMasterRows_()
   byFolder = cashOnlyRowsByFolder_(rows) の customerFolder の分
   ownId = byFolder がちょうど 1 行ならその行の A、そうでなければ ''
6. cash = cashResolveFolder_(cashOnlyPseudoCustomer_(ownId, 経費の ID, 顧客フォルダの ID), picks.cash || null)
   NEED_CHOICE → {status:'NEED_CHOICE', stage:'cash', stageLabel:'現金', cashOnly:true, path, choices}
   STOPPED → {status:'STOPPED', code, cashOnly:true, path, childNames}
7. folderProblem（登録できない理由。無ければ null）を次の順で 1 つ:
   a. cashOnlyCardFolderProblem_(経費のフォルダ, 顧客フォルダの ID, traverse.pathIds, masterRows)（D2）
   b. byFolder が 2 行以上 → CASH_ONLY_ALREADY_REGISTERED
      byFolder が 1 行で P か C が今の結果と違う → CASH_ONLY_ALREADY_REGISTERED
      ほかの現金だけの行で P が経費の ID と同じ（Q が違う）→ CASH_ONLY_ALREADY_REGISTERED（D4）
   alreadyRegistered = byFolder が 1 行で P・C が同じで、B が true・D あり
8. proposedName = registrationDisplayName_(customerFolder.getName())
   nameProblem = alreadyRegistered ? null : cashOnlyNameProblem_(proposedName, masterRows, rows, 顧客フォルダの ID)
9. contract = registrationContractEntries_(traverse.reiwaYear, registrationNameKey_(customerFolder.getName()))（59 を呼ぶだけ）
   entries の後処理（返す値だけ。59 の物は変えない）:
     problem が ID_DUPLICATE → 'CASH_ONLY_IN_MASTER' に読み替え（usable は false のまま）
     usable で、ID が「現金レシート」タブのどれかの行の A（NFKC・trim・小文字）と同じ → usable=false・problem='CASH_ALREADY_REGISTERED'
       （ただし ownId と同じなら usable のまま、registeredHere=true を付ける）
     matchedCustomerId は、後処理の後も usable なときだけ残す（そうでなければ status を 'NONE' に）
10. return {status:'READY', cashOnly:true, path: acc.path, pathIds: acc.pathIds,
      accountingFolderId, statementFolderId: '', reiwaYear: traverse.reiwaYear, fiscalYear: traverse.fiscalYear,
      statementChoices: children のうち cashMatched に入らないもの（{id, name}。名前の順）,
      proposedName, nameProblem, folderProblem, alreadyRegistered, contract,
      cash: {status:'FOUND', cashFolderId: cash.cashFolderId, name: cash.name, monthFolders: cash.monthFolders}}
```

- `statementChoices` は「クレカの明細フォルダが変わった名前で見つからなかった」ときに画面で選ぶためのもの。選ぶと画面は `picks.statement = id` で下調べし直し、今の `registrationResolveStatementFolder_` の道（クレカの `READY`）になる。
- `picks.statement` があるときは (b) を通らない（今の道）。

#### 4.6.8 登録 `registerCashOnlyCustomer_(request, operation)`

失敗は `{ok:false, code}` で返し、例外にしない。監査が書けないときだけ `REQUIRED_LOG_WRITE_FAILED` を投げる（C8）。

```
1. auth = authorizeOwner(operation)・loadSettingsFromProperties()
2. readiness = cashOnlyReadiness_()。ready でなければ {ok:false, code:'CASH_NOT_READY', missing}
3. 要求の形: request が物で、customerFolderId・accountingFolderId・cashFolderId が文字列で CASH_ID_PATTERN_、
   customerName が文字列 → 外れは {ok:false, code:'FOLDER_STRUCTURE'}。
   customerId が文字列で、NFKC・trim の後 CASH_ONLY_CONTRACT_ID_PATTERN_ → 外れは {ok:false, code:'ID_FORMAT'}
4. 下調べと同じ確かめを全部やり直す（画面の値は信じない＝D3・D5）:
   customerFolder = registrationFindCustomerFolder_（個人の直下を列挙）。null → FOLDER_STRUCTURE
   traverse = cashOnlyTraverseAccounting_(accountingFolderId)。ok でない → そのコード、customerFolderId が違う → FOLDER_STRUCTURE
   経費の直下の子に、クレカの明細フォルダの型に当たるものがある → FOLDER_STRUCTURE（クレカの顧客は顧客一覧への登録で）
   現金のフォルダ: 経費の直下の子を列挙し cashFolderId があること（無ければ CASH_FOLDER_OUTSIDE）・
     A が要求と違う全部の行の C と違うこと（CASH_FOLDER_IN_USE）
   name = registrationTrim_(request.customerName)・cashOnlyNameProblem_（あればそのコード）
   cashOnlyCardFolderProblem_（あればそのコード）
   contract: 読めない 3 つ（CONTRACT_UNREADABLE・CONTRACT_TAB_NOT_FOUND・CONTRACT_HEADER_NOT_FOUND）はそのコード。
     entries に customerId（NFKC・trim、大文字小文字も同じ）が無い → ID_NOT_IN_CONTRACT
     その entry の problem が ID_DUPLICATE → CASH_ONLY_IN_MASTER、ほかの problem → そのコード
5. 雛形の C9（cashTemplateGuard_）。当たればそのコード
6. withScriptLock_ の中:
   a. masterFresh = registrationMasterRowsFresh_()（Sheets API）。顧客 ID が顧客マスターにある → CASH_ONLY_IN_MASTER。
      cashOnlyCardFolderProblem_ を masterFresh.rows でもう一度 → あればそのコード（ロックの外の読みが古いことがある＝第 1 段 §5.8 の 1）
   b. fresh = cashRowsFresh_()（投げたら CASH_TAB_INVALID）。
      A が要求と違う行で cashOnly かつ（Q === customerFolderId または P === accountingFolderId）→ CASH_ONLY_ALREADY_REGISTERED
      A が要求と違う行で cashOnly かつ O の名前の鍵が name と同じ → NAME_DUPLICATE
   c. 続きは cashRegisterLocked_(auth, customer, cashFolderId, templateId, folderId, inputSheetName,
        {name, accountingFolderId, customerFolderId}) をそのまま呼ぶ。
      customer = {customerId（別表の entry の書き方の ID）, customerName: name, customerCategory: 'INDIVIDUAL',
                  fiscalYear: traverse.fiscalYear, isActive: true, sourceFolderId: '', cashOnly: true,
                  accountingFolderId, customerFolderId}
      ※ cashRegisterLocked_ は中で cashRowsFresh_ をもう一度読む（今のまま）。b の読みはそれとは別の早い止め。
7. 返す値は cashRegisterLocked_ のまま（{ok:true, alreadyRegistered} / {ok:false, code}）に customerId を足す。
```

#### 4.6.9 列の準備 `opsPrepareCashOnlyColumns(apply)`

既定は見るだけ。`apply === true` だけ書く（第 1 段の準備の関数と同じ流儀。`authorizeOwner(CASH_ONLY_OPERATION_.PREPARE_OPS)` を通る）。2〜5 は `withScriptLock_` の中（登録と重ならないため）。

```
1. sheet = 「現金レシート」タブ。無い → {plan:'TAB_MISSING', applied:false}
2. values = sheet.getDataRange().getValues()（投げたら {plan:'INVALID'}）。A〜M の見出しが違う → {plan:'INVALID'}
3. N1〜Q1 が CASH_ONLY_HEADERS_ と同じ → {plan:'EXISTS', applied:false}
   N〜Q の全部のマス（見出しの行を含む）が空 → plan 'ADD'
   それ以外 → {plan:'INVALID', applied:false}（何か入っている。手で確かめる）
4. apply !== true → {plan, applied:false}
5. plan 'ADD' のときだけ: 監査 1 行（型 CASH_PREPARE・after {columns: 'N:Q'}）→ flush →
   ensureSheetWidth_(sheet, CASH_ROW_WIDTH_) → SpreadsheetApp.flush() →
   Sheets.Spreadsheets.Values.update（'現金レシート'!N1:Q1、RAW）→ 読み返して同じなら {plan:'ADD', applied:true}、
   違えば {plan:'ADD', applied:false, code:'WRITE_VERIFY_FAILED'}
```

報告に ID・メールアドレスを入れない。

#### 4.6.10 `clasp run-function` の入口（確かめ用）

- `opsCashOnlyInspect(customerFolderId, picks)` → `authorizeOwner(CASH_ONLY_OPERATION_.INSPECT_OPS)`・設定の読み込み → `registrationFindCustomerFolder_` → `cashOnlyRegistrationInspect_` の結果（`null` なら `{status:'NOT_CASH_ONLY'}`）。何も書かない。本物の現金だけの顧客が出たとき、画面の前に確かめるため。
- `opsRegisterCashOnly(request)` → `registerCashOnlyCustomer_(request, CASH_ONLY_OPERATION_.REGISTER_OPS)`。
- `opsCashLinkCheck(customerId)` → `authorizeOwner(CASH_ONLY_OPERATION_.LINK_OPS)` → `cashOverview_` と同じ道で `link` だけを返す（印は付けない）。

### 4.7 コード（`06_ErrorCatalog.gs`、ふつうの項目。`phase0.test.js` は 78 → 84）

| コード | 意味 |
|---|---|
| `CASH_ONLY_IN_MASTER` | この顧客 ID はクレカの顧客として顧客一覧にある |
| `CASH_ONLY_HAS_CARD_FOLDER` | この経費のフォルダ（または顧客フォルダ）は、クレカの顧客の明細フォルダと重なる |
| `CASH_ONLY_ALREADY_REGISTERED` | この顧客フォルダ・経費のフォルダは、別の現金だけの顧客として登録済み（または登録の途中） |
| `CASH_CUSTOMER_CONFLICT` | 現金だけの顧客の行と、後から登録したクレカの顧客で、経費のフォルダが違う |
| `CASHBOOK_LINK_MISMATCH` | 出納帳がこの顧客のものと確かめられない（印が別の顧客・名前が違う・ほかの顧客と同じ出納帳） |
| `CASHBOOK_LINK_UNVERIFIED` | 出納帳に印を付けられなかった（付けた後に読み直して合わなかった） |

別表・名前・フォルダの段のコード（`ID_NOT_IN_CONTRACT`・`NAME_DUPLICATE`・`YEAR_FOLDER_NOT_FOUND` など）は、今の顧客登録と同じく返す値のコードだけ（カタログには足さない）。

### 4.8 出納帳の印（`67_CashCustomers.gs`）

#### 4.8.1 `cashCashbookLink_(customer, rows, rowValues, cashbookId) -> {state}`

何も書かない。Drive の呼び出しは `Drive.Files.get` の 1 回だけ。

```
1. id = trim(NFKC(customer.customerId)).toLowerCase()
2. rows のうち、A（NFKC・trim・小文字）が id と違い、D（trim）が cashbookId と同じ行がある → SHARED
3. file = Drive.Files.get(cashbookId, {fields: 'id,name,mimeType,trashed,appProperties', supportsAllDrives: true})
   投げた・file.trashed === true・mimeType が 'application/vnd.google-apps.spreadsheet' でない → UNREADABLE
4. marker = cashCustomerMarker_(file)（65 の関数を呼ぶだけ）
   marker !== '' → marker.toLowerCase() === id ? OK : MISMATCH
5. 印が無い: baseName = rowValues の O（trim）が空でなければ O、空なら customer.customerName
   expected = baseName + '_現金出納帳_' + String(rowValues の E)
   String(file.name) === expected ? UNMARKED : NAME_MISMATCH
```

- 名前の年度は行の E（登録のときの年度）を使う（顧客マスター AK でない。登録の後に AK が変わっても、今ある出納帳の名前は変わらないため）。
- 名前の比べは字のまま（NFKC しない）。登録が `cashbookName_` で付けた名前と同じかだけを見る。

#### 4.8.2 `cashMarkCashbook_(auth, customer, cashbookId, reason) -> {ok, code?}`

`cashStartLocked_` の中（ロックの中）からだけ呼ぶ。

```
1. 監査: appendAuditRowsUnlocked_([{type:'CASH_LINK_MARK', actor: auth.userEmail, targetType:'CUSTOMER',
     targetId: customerId, customerId, before:'', after:{cashbookId}, reason}]) → SpreadsheetApp.flush()
   投げたら makeCatalogError_('REQUIRED_LOG_WRITE_FAILED') を投げる（印を付けない・起動しない＝D8・C8）
2. Drive.Files.update({appProperties: {cashCustomerId: String(customer.customerId)}}, cashbookId, null,
     {supportsAllDrives: true, fields: 'id,appProperties'})
   投げたら → 失敗の監査 1 行（reason は reason + '_FAILED'・after {failed:'CASHBOOK_LINK_UNVERIFIED'}。
     書けなくても元の失敗を返す）→ {ok:false, code:'CASHBOOK_LINK_UNVERIFIED'}
3. Drive.Files.get で読み直し、cashMarkerMatches_(file, customerId) でなければ 2 と同じ失敗
4. {ok:true}
```

- 書くのは `appProperties.cashCustomerId` の 1 つだけ（D9）。`properties`・名前・中身・共有に触らない。
- `appProperties` は書いたアプリにだけ見える。第 1 段で `clasp run-function` から作った出納帳の印が Web アプリから見えないときも、この道で Web アプリから付け直されるので、止まらずに直る（第 1 段 §5.9 の 4 の答えは、受入のときの監査の行で分かる＝§7 の 1）。

### 4.9 第 1 歩のテスト（`test/cash-only.test.js`・`test/cash-link.test.js`。値はすべて架空）

**`cashonly N`（現金だけの顧客と、登録の下調べ）**

1. 4 列の前（N1〜Q1 が空）: 今ある現金の全部の入口（登録・起動・状態・数え・bootstrap）の結果が、4 列の後と同じ（D12）。現金だけの登録は `CASH_NOT_READY`・`missing` に `CASH_ONLY_COLUMNS`。N に `CASH_ONLY` と手で書いた行も、見出しが無ければクレカの顧客の行として扱われる。
2. 準備: 見るだけは何も書かない／`ADD` → `apply` で監査の後に N1:Q1 だけ書く・読み返す／`EXISTS` は何も書かない／N〜Q に何か入っていれば `INVALID`・0 書き込み／監査が書けなければ 0 書き込み。
3. `webAppRegistrationStart`: 今ある項目はそのまま・`cashOnlyRegistered` が付く（登録済みの現金だけの顧客の Q だけ true。B が false の行は false）。
4. 下調べ・クレカと現金の両方: クレカの `READY` の今ある項目は今と同じ値（`reg 4` と同じ形）で、`cash.status === 'FOUND'`・`cashFolderId`・`name`・`monthFolders`。
5. 下調べ・クレカだけ: `cash.status === 'NONE'`。現金の準備ができていない → `cash.status === 'NOT_READY'`、クレカの項目は今と同じ。`cashRows_` が投げる → `cash.status === 'STOPPED'`・クレカの項目は今と同じ（D14）。
6. 下調べ・現金だけ: `status 'READY'`・`cashOnly: true`・`statementFolderId: ''`・`statementChoices`（現金の型に当たらない子だけ）・`cash.status 'FOUND'`・`contract`。現金のフォルダが 2 つ → `NEED_CHOICE`（`stage 'cash'`）→ `picks.cash` で `READY`。
7. 下調べ・どちらも無い／明細の型に当たる子が 2 つ: 今と同じ `NEED_CHOICE`（`stage 'statement'`。`reg 5` と同じ choices）。`picks.statement` に `statementChoices` の 1 つを入れると、今のクレカの `READY` になる。
8. 下調べは何も書かない（Sheets・Drive の書き込み 0、監査 0。4〜7 の全部で）。
9. 経費のたどり（D3）: 経費のフォルダの名前がクレカの型・`/現金/` に当たると `FOLDER_STRUCTURE`／親が 2 つ・個人でない・年の型でない・深さが 3・6 は `FOLDER_STRUCTURE`／顧客フォルダが要求と違うと `FOLDER_STRUCTURE`。
10. D2: 顧客 ID が顧客マスターにある（有効・無効の両方）→ `CASH_ONLY_IN_MASTER`（下調べでは contract の problem、登録ではコード）／経費の直下に顧客マスターの D がある → `CASH_ONLY_HAS_CARD_FOLDER`／顧客マスターの D が経費のフォルダ・顧客フォルダ・年のフォルダと同じ → 同じコード。
11. D4: 別の現金だけの行と Q が同じ・P が同じ → `CASH_ONLY_ALREADY_REGISTERED`／現金のフォルダがほかの行の C → `CASH_FOLDER_IN_USE`。
12. D5: 別表に無い ID → `ID_NOT_IN_CONTRACT`／別表で `ID_REPEATED_IN_CONTRACT`・`ID_FORMAT` → そのコード／大文字小文字だけ違う ID は別表の書き方で行に入る／名前の確かめ（空・長すぎ・制御文字・予約の終わり・顧客マスターの B と同じ・ほかの現金だけの O と同じ）。
13. 登録の流れ: 監査 → 行（B=false・D 空・N〜Q 入り）→ 読み返し（A:A がちょうど 1 つ・N〜Q が同じ）→ 雛形から写す（`appProperties.cashCustomerId`＝顧客 ID）→ 共有 → D → B=true の順（記録の順で見る）。顧客マスターへの書き込み 0（D1）。
14. 監査が書けなければ 0 書き込み・写し 0・共有 0（C8）。
15. 押し直し（同じ要求）: `alreadyRegistered: true`・2 冊目なし・2 行目なし（C10）。途中で止まった登録の続き（D 空・D あり）で 2 冊目なし。
16. ロックの中の読み直し: ロックの外の顧客マスターの読みが古く、ロックの中で同じ ID が現れた → `CASH_ONLY_IN_MASTER`・0 書き込み／ロックの中で別の現金だけの行が同じ Q を取っていた → `CASH_ONLY_ALREADY_REGISTERED`・0 書き込み。
17. 経費の直下にクレカの明細フォルダの型の子があるのに `webAppRegisterCashOnly` を呼ぶ → `FOLDER_STRUCTURE`・0 書き込み。
18. `cashCustomerFor_`: クレカの顧客は `getCustomerById` と同じ物（`cashOnly` の鍵なし）／現金だけの顧客は §4.6.1 の形／O が空・P の形が違う・E が範囲の外 → `CASH_TAB_INVALID`／行が無い・N が空 → `CASH_NOT_REGISTERED`。
19. D6（後でクレカ）: 現金だけの顧客の顧客フォルダにクレカの明細フォルダを足す → 下調べはクレカの `READY`・`cash.status 'REGISTERED'`・`registeredCustomerId`。`registerCustomer_` で登録した後（同じ ID）→ 起動できる・bootstrap にはクレカの顧客として 1 人だけ（`cashOnly` なし・`cash.registered: true`）。P が D の親と違う → 登録・起動・数えが `CASH_CUSTOMER_CONFLICT`・`fetch` 0。
20. 起動（現金だけの顧客）: 環境変数 6 つは第 1 段と同じ形で、C・D は行から（C7）／起動のたびに経費のたどりを通る（経費のフォルダを動かしたら `FOLDER_STRUCTURE`・`fetch` 0）／状態の問い合わせは Sheets API 0（C11）。
21. bootstrap（D10・D11）: オーナーには現金だけの顧客が `cashOnly: true` 付きで出る／オーナーでない人には出ない／クレカの顧客の項目は 5 つの鍵のまま／B が false・C か D が空の行は出ない／顧客マスターに同じ ID があれば出さない（クレカの顧客の方だけ）／同じ ID の行が 2 つなら出さない／顧客マスターが読めなければ現金だけの顧客を 1 人も足さない／並びは名前 → ID。
22. `webAppCashOverview` はオーナーだけ（`cashrun 26` の期待は変わらない）・現金だけの顧客で `ok: true`。
23. `webAppRegisterCashOnly` の認可（オーナー以外は `AuthorizationError`・0 書き込み）。
24. ログ・返す値・例外に、トークン・メールアドレスを出さない（C13）。

**`cashlink N`（出納帳の印）**

1. 印が顧客 ID と同じ → 起動する（今までどおり）。
2. 印が別の顧客 → `CASHBOOK_LINK_MISMATCH`・監査 0・行の書き込み 0・`fetch` 0・キャッシュに入れない。
3. ほかの行が同じ D → `CASHBOOK_LINK_MISMATCH`（印が合っていても）。
4. 印が無く名前が合う → 監査 `CASH_LINK_MARK` → `Drive.Files.update`（`appProperties` だけ）→ 読み直し → 起動（記録の順で、監査が `update` の前、`update` が `CASH_RUN_START` の監査の前）。
5. 印が無く名前が違う → `CASHBOOK_LINK_MISMATCH`・`update` 0・`fetch` 0。名前の年度は E（AK を変えても E の名前なら通る）。
6. 印を付ける前の監査が書けない → `REQUIRED_LOG_WRITE_FAILED`・`update` 0・`fetch` 0。
7. `update` が投げる・読み直して印が無い → `CASHBOOK_LINK_UNVERIFIED`・`fetch` 0・失敗の監査 1 行。
8. 出納帳がごみ箱・スプレッドシートでない・`get` が投げる → `CASHBOOK_AMBIGUOUS`・`fetch` 0。
9. `K` が `RUNNING`（実行中）のときは、印の確かめより前に `CASH_ALREADY_RUNNING` で拒む（`Drive.Files.get` 0）。
10. 数え（`cashOverview_`）の `link`: 4 つの値・`NAME_MISMATCH` と `SHARED` は `MISMATCH`・**`update` 0**・ほかの項目は今と同じ。
11. `opsStartCashRun` から印を付けたときの監査の `reason` は `OPS`。
12. 現金だけの顧客の印の名前は O から（顧客マスターの B でない）。

**変異**（入れて回し、赤になるテストを記録して戻す。**戻した後に `false &&` などが本体に残っていないことを grep で確かめる**）: `V1` 印の比べを外す／`V2` SHARED の確かめを外す／`V3` 名前の確かめを外す（印が無ければ付ける）／`V4` 印を付ける前の監査を外す／`V5` 付けた後の読み直しを外す／`V6` D2 の顧客マスターの ID の確かめを外す／`V7` D2 の経費の直下の D の確かめを外す／`V8` 経費のたどりの深さの取り違えの確かめを外す／`V9` ロックの中の顧客マスターの読み直しを外す／`V10` bootstrap の `isOwner` の確かめを外す／`V11` bootstrap の「顧客マスターに同じ ID」の確かめを外す／`V12` D6 の P の比べを外す／`V13` 4 列の見出しの確かめを外す（N だけで現金だけと見る）／`V14` §4.5 の 5 (a) の `try` を外す（現金の失敗で下調べが落ちる）／`V15` 登録で「経費の直下にクレカの型の子がある」の確かめを外す。

### 4.10 今あるテストの期待値で変わるもの（Claude の判断。利用者に報告する）

- `test/phase0.test.js`: コードの数 78 → 84 と一覧。
- `test/webapp-settings-load.test.js` の `wsl 5`: 入口の数 32 → 33・直に `webAppInvoke_` を呼ぶ数 30 → 31 と、テストの名前の数字。
- **ほかの今あるテストの期待値は変えない。** 変えないと通らないものが出たら、変えずに止めて報告する（とくに `reg 1〜`（`phase10-customer-registration`）・`cash 1〜56`・`cashrun 1〜55`・`cashui 1〜29`・`webapp 02`・`lay 1〜5`）。

## 5. 第 2 歩: 画面（`81_WebAppUi.html`）

### 5.1 変えるファイル

`src/81_WebAppUi.html`・新しい `test/cash-only-ui.test.js`（`cashonlyui N`）・`test/kw26-ui-helpers.js`（新しい入口 `webAppRegisterCashOnly` を足すだけ。最後の `    bootstrap();` を目印に置き換える今の流儀）。サーバーは触らない。

### 5.2 顧客一覧と切り替え

1. `renderCustomers`（札は**あるものを出す**＝利用者の決定 12-04）: 札の並びは、種別（今の「個人」など）→「クレカ」→「記帳不可」→「現金」の順。
   - `customer.cashOnly !== true`（顧客マスターの顧客）: 札「クレカ」（`span`・`className = 'tag card'`・`textContent = 'クレカ'`）を種別の札のすぐ後に足す。「記帳不可」（`!customer.canImport`）は今の規則・今の `className` のまま、「クレカ」の後に出す。
   - `customer.cashOnly === true`: 「クレカ」も「記帳不可」も出さない。
   - 「現金」「現金 記帳中」（`tag cash`）は今の規則のまま（現金を登録した顧客だけ。現金だけの顧客にも出る）。
   - `tag card` の見た目は今の `tag` に揃える（新しい色を足すなら `tag cash` と見分けがつく程度。CSS は足すだけ）。
2. `chooseCustomer`: 現金だけの顧客を選んだら `state.cashMode = 'cash'` にし、**クレカの入口（`loadFolders`・`loadReviews` とその中の呼び出し）を呼ばない**（サーバーで必ず拒まれるため）。そのほかの片付けは今と同じ。クレカの顧客は今と全く同じ。
3. `renderModeSwitch`: 現金だけの顧客では［クレカ明細］を押せなくし、注に「クレカの登録がありません（顧客一覧への登録で足せます）」。［現金レシート］は今の規則。
4. `chooseCashMode('card')` は現金だけの顧客では何もしない。
5. 「設定」の「freee のカード名」の顧客の選択（`freee-card-customer`）に現金だけの顧客を出さない。「現金レシートの登録」の顧客の選択（`cash-reg-customer`）には今のまま出す（「登録済み」と出る）。

### 5.3 現金レシートの画面の 1 行（`renderCashPanel`）

`state.cashOverview.link` が `'UNMARKED'` → 「出納帳にこの顧客の印がまだありません。次の［記帳を実行］のときに付けます。」／`'MISMATCH'` → 「出納帳がこの顧客のものと確かめられません。記帳はできません。」（［記帳を実行］を押せなくし、理由の欄にも同じ文）／`'UNREADABLE'` → 「出納帳を開けませんでした。」（押せなくする）／`'OK'`・項目なし → 何も出さない（今の画面のまま）。`TEXT.cash.codes` に §4.7 の 6 つの文を足す。

### 5.4 「設定」→「顧客一覧への登録」

今の画面の流れ（顧客フォルダ → 明細フォルダ → 顧客 ID → 名前 → ［登録する］）は変えずに、次を足す。**下調べの返事に `cash` が無く `cashOnly` でもないときは、今と 1 文字も違わない画面にする**（今あるテストの返事には `cash` が無い）。

1. **顧客フォルダの一覧**: `cashOnlyRegistered` の顧客フォルダに札「現金で登録済み（クレカを足せます）」（押せる）。`registered` の扱いは今のまま。
2. **クレカの `READY` で `cash` があるとき**（明細フォルダの欄の下に「現金レシート」の行）:
   - `FOUND`: 「現金のフォルダ：<名前>（月のフォルダ N 個）」「作る出納帳：<名前の欄>_現金出納帳_<年>」（名前の欄を直すと一緒に変わる）と、チェック［現金レシートも登録する］（既定はチェックあり）。
   - `NEED_CHOICE`: 「現金のフォルダが N 個あります。使うフォルダを選んでください」と選ぶボタン（`picks.cash = id` で下調べし直す）。選ばずにチェックを外して登録してもよい。
   - `NONE`: 「現金のフォルダはありません（クレカだけ登録します）」。
   - `REGISTERED`: 「現金レシートは現金だけの顧客として登録済みです。このままクレカを足します」。**顧客 ID は `registeredCustomerId` と同じものしか選べない**（違う ID を選ぶと［登録する］を押せず「現金だけで登録した顧客 ID と違います」）。
   - `NOT_READY`・`STOPPED`: その文（`cashCodeText`）と「クレカだけ登録します」。
3. **`cashOnly` の `READY`**（現金だけの顧客）: 明細フォルダの欄に「クレカの明細フォルダはありません。現金だけの顧客として登録します」と現金の行（`FOUND` と同じ見せ方。チェックは無し＝必ず登録）。その下に「クレカの明細フォルダがあれば選んでください」と `statementChoices` のボタン（押すと `picks.statement = id` で下調べし直す＝今のクレカの道）。`folderProblem`・`nameProblem` は今の見せ方と同じ欄に出す。`alreadyRegistered` は「登録済みです」で［登録する］を押せない。
4. **`cashOnly` の `NEED_CHOICE`（`stage 'cash'`）**: 段の名前「現金」と選ぶボタン（`picks.cash`）。
5. **［登録する］**:
   - クレカの `READY`: 今と同じ確かめの窓と `webAppRegisterCustomer`。窓の文に、現金を登録するときは「続けて現金レシート（フォルダ「…」、出納帳「…」）も登録します」を足す。`ok` で、`cash.status === 'FOUND'` かつチェックありなら、続けて `webAppRegisterCashReceipts({customerId: 返事の customerId, cashFolderId: cash.cashFolderId})`。結果の知らせは「顧客を登録しました。現金レシートも登録しました」／「顧客を登録しました。現金レシートは登録できませんでした（<理由>）。［続けて現金レシートを登録］から続けられます」。クレカの登録が失敗したら現金は呼ばない（D16）。
   - `cashOnly` の `READY`: 確かめの窓「<名前> を現金だけの顧客として登録します。フォルダ「<現金のフォルダ>」を使い、出納帳「<出納帳の名前>」を雛形から作ります。」→ `webAppRegisterCashOnly({customerFolderId, accountingFolderId, cashFolderId, customerId, customerName})`（**この 5 つの鍵ちょうど**）。
   - どちらも `ok` の後は今と同じく `bootstrap()`・下調べし直し・「次へ」の欄。「次へ」の［続けて現金レシートを登録］は、この登録で現金が登録できたとき・現金だけの顧客のときは出さない。［freee のカード名］は現金だけの顧客では出さない。
6. 押せる条件は今の条件（顧客 ID・名前・`folderProblem` なし・下調べ中でない・登録中でない）に、`cashOnly` のとき「現金のフォルダが `FOUND`・現金の準備ができている」、`REGISTERED` のとき「顧客 ID が同じ」を足す。古い返事を捨てる世代の数・「調べています…」・全部 `textContent` は今の流儀のまま。

### 5.5 第 2 歩のテスト（`cashonlyui N`）

1. 札: クレカだけの顧客は「クレカ」だけ（「現金」なし）／クレカと現金の顧客は「クレカ」「現金」（記帳中は「現金 記帳中」）／現金だけの顧客は「現金」だけ（「クレカ」「記帳不可」なし）／担当でないクレカの顧客は「クレカ」「記帳不可」。並びは種別 → クレカ → 記帳不可 → 現金。今あるテストの札の見方（`className === 'tag cash'` で探す）はそのまま通る。
2. 現金だけの顧客を選ぶ → 現金の画面・クレカの入口（`webAppListFolder`・`webAppListReviews`・`webAppPartnerNames` ほか、クレカの顧客を選んだときに `chooseCustomer` から呼ばれるもの全部）の呼び出し 0・［クレカ明細］は押せない・注の文。
3. クレカの顧客を選ぶ → 今と同じ呼び出しの列。
4. `link` の 4 つの見え方と、`MISMATCH`・`UNREADABLE` で［記帳を実行］が押せない。
5. 「freee のカード名」の選択に現金だけの顧客が出ない。
6. 顧客一覧への登録・`cash` なしの返事 → 今と同じ画面（現金の行が無い）・今と同じ呼び出し。
7. クレカ＋現金: `FOUND`・チェックあり → `webAppRegisterCustomer` の後に `webAppRegisterCashReceipts`（引数は 2 つの鍵ちょうど）／チェックなし → 現金は呼ばない／クレカの登録が失敗 → 現金は呼ばない／現金が失敗 → 知らせの文と［続けて現金レシートを登録］。
8. 出納帳の名前の見せ方が名前の欄と一緒に変わる。
9. `REGISTERED`: 違う顧客 ID では押せない・同じ ID で押せる・現金は呼ばない。
10. 現金だけ: `READY` → 確かめ → `webAppRegisterCashOnly` の引数が 5 つの鍵ちょうど／`statementChoices` を押す → `picks.statement` 付きの下調べ／`NEED_CHOICE`（現金）→ `picks.cash` 付きの下調べ／`alreadyRegistered` で押せない。
11. 古い返事を捨てる（下調べを 2 回続けて、先の返事が後から来ても使わない）。
12. 悪い文字（`<img onerror>` など）の名前が `textContent` で出る。
13. 登録中はボタン・顧客フォルダ・段のボタン・チェックが押せない。

変異 `W1`〜`W9`（1 の「クレカ」の札を現金だけの顧客にも出す／2 の呼び出しの止めを外す／［クレカ明細］の止めを外す／`MISMATCH` で押せなくするのを外す／クレカの失敗でも現金を呼ぶ／チェックを見ない／`REGISTERED` の ID の確かめを外す／世代の確かめを外す／`cash` なしで現金の行を出す）。**今あるテストの期待値は変えない**（`cashui 1〜29`・`lay 1〜5`・`kw26`・顧客登録の画面のテストを含む）。

### 5.6 第 2 歩の細部（2026-12-05。関数と処理の順。§5.2〜§5.5 を具体にしたもの。食い違えば §12.1 → この節 → §5.2〜§5.5 の順に勝つ）

前提（§12.1 の 5）: 画面は、現金だけの道の `STOPPED` を受け取らない（サーバーは今の明細の段の `NEED_CHOICE` を返す）。現金だけの道で画面が受け取るのは `READY`（`cashOnly: true`）と `NEED_CHOICE`（`stage: 'cash'`）だけ。

#### 5.6.1 足す状態（`state`）

- `registrationCashChecked`（真偽。既定 `true`）: ［現金レシートも登録する］のチェック。`resetRegistrationSelection` と `chooseRegistrationFolder` で `true` に戻す。`chooseRegistrationStage` では戻さない。
- `registrationNextCashOffer`（真偽。既定 `true`）: 「次へ」の欄に［続けて現金レシートを登録］を出すか。
- `selectedCashOnly`（真偽。既定 `false`）: 今選んでいる顧客を、現金だけの顧客として開いたか。

#### 5.6.2 小さい関数（新しい）

- `customerIsCashOnly(customer)` = `Boolean(customer) && customer.cashOnly === true`。
- `registrationCash()`: `state.registrationStage` が `READY` で、その `cash` が物ならそれ。ほかは `null`。
- `registrationIsCashOnly()`: `state.registrationStage` があり `cashOnly === true`。
- `registrationCashbookName()`: 名前の欄（`state.registrationName`）の前後の空白を除いたもの＋`'_現金出納帳_'`＋`String(stage.fiscalYear)`。空白の除き方は、今の画面の名前の確かめ（`registrationNameProblem`）が使うものと同じにする。
- `registrationCashWillRegister()`: `registrationIsCashOnly()` でなく、`registrationCash()` の `status === 'FOUND'` で、`state.registrationCashChecked === true`。
- `registrationRegisteredIdMatches()`: `registrationCash()` の `status` が `REGISTERED` でなければ `true`。`REGISTERED` のときは、選んだ別表の行（`registrationContractEntry()`）の `customerId` と `cash.registeredCustomerId` を、どちらも `String(…).trim().toLowerCase()` にして同じなら `true`。
- `registrationMixedCodeText(code, context)`: `TEXT.cash.codes` が自分の鍵として `code` を持てば `cashCodeText(code, context)`、持たなければ `registrationCodeText(code, context)`。**現金だけの道（`registrationIsCashOnly()` が真）の `folderProblem`・別表の行の `problem`・`webAppRegisterCashOnly` の失敗のコード、にだけ使う。** クレカの道の文は今の `registrationCodeText` のまま。
- `cashLinkState()`: `state.cashOverview` があり `link` が文字列ならそれ、ほかは `''`。`cashLinkBlocks()` = `cashLinkState()` が `'MISMATCH'` か `'UNREADABLE'`。

#### 5.6.3 顧客一覧と切り替え（§5.2）

1. `renderCustomers`: 種別の札の後、`!customerIsCashOnly(customer)` なら札「クレカ」（`tag card`）。「記帳不可」は `!customerIsCashOnly(customer) && !customer.canImport` のとき（今の `tag warning`）。「現金」の札は今のまま。CSS は `.tag.card` を足すだけ。
2. `chooseCustomer`: 今の片付け（`clearNotice()`・`renderFormatPanel()` まで）は同じ。その後、選んだ顧客（`state.customers` から ID で引く）が現金だけなら:
   `state.selectedCashOnly = true` → `state.cashMode = 'cash'` → `renderSelection()` → `cashModeAvailable(customer)` なら `loadCashOverview(顧客 ID)` → **`return`（`loadFolders`・`loadReviews` を呼ばない）**。
   現金だけでなければ `state.selectedCashOnly = false` にして、今と全く同じ（`renderSelection()` → `loadFolders` → `loadReviews`）。
3. `renderSelection`: 現金だけの顧客では `import-disabled-reason` を空にする（「担当ではありません」を出さない）。ほかは今のまま。
4. `renderModeSwitch`: `el['mode-card'].disabled = customerIsCashOnly(customer)`。注（`mode-cash-note`）は、現金だけの顧客なら「クレカの登録がありません（顧客一覧への登録で足せます）」。ほかは今の規則。
5. `chooseCashMode`: `mode === 'card' && customerIsCashOnly(customer)` なら何もしない（今の確かめの並びに 1 行）。
6. `bootstrap`（後でクレカを足した顧客）: `state.customers` を入れ替えた後、`state.selectedCashOnly === true` で、今選んでいる顧客が一覧にいて現金だけで**なくなって**いたら、`state.selectedCashOnly = false` にして `loadFolders(state.selectedCustomerId, state.viewGeneration)` と `loadReviews(state.selectedCustomerId, 0, state.viewGeneration)` を呼ぶ（`renderSelection()` の後）。画面は現金のまま（［クレカ明細］が押せるようになる）。それ以外のときの `bootstrap` は今と同じ。
7. `renderFreeeCardCustomerSelect`: 現金だけの顧客を飛ばす。`renderCashRegistration` の選択は今のまま。**ほかに `state.customers` を並べてクレカの入口を呼ぶ所があれば、変えずに報告する。**

#### 5.6.4 出納帳の 1 行（§5.3）

- HTML: `cash-overview` のすぐ後に `<div id="cash-link" class="muted" hidden></div>` を足す（`el` の一覧にも足す）。
- `renderCashPanel`: `cash-link` の文は `cashLinkState()` が `'UNMARKED'`・`'MISMATCH'`・`'UNREADABLE'` のとき §5.3 の文、ほかは空で `hidden = true`。現金の画面でないとき・数えの最中・数えが失敗したとき（`state.cashOverview` が無い）も `hidden = true`。
- ［記帳を実行］の押せない条件に `cashLinkBlocks()` を足す。理由の欄は今の順（オーナーでない → 記帳中 → 起動中）の**後**に、`cashLinkBlocks()` なら `cash-link` と同じ文。
- `startCashRunFromPanel` の頭の確かめに `cashLinkBlocks()` を足す（押せないボタンを飛ばした呼び出しも止める）。
- `TEXT.cash.codes` に 6 つ: `CASH_ONLY_IN_MASTER`「この顧客 ID はクレカの顧客として顧客一覧にあります。」／`CASH_ONLY_HAS_CARD_FOLDER`「このフォルダはクレカの顧客の明細フォルダと重なっています。」／`CASH_ONLY_ALREADY_REGISTERED`「この顧客フォルダ（または経費のフォルダ）は、別の現金だけの顧客として登録済みか、登録の途中です。」／`CASH_CUSTOMER_CONFLICT`「現金だけで登録したときの経費のフォルダと、クレカの明細フォルダの場所が合いません。記帳はできません。」／`CASHBOOK_LINK_MISMATCH`「出納帳がこの顧客のものと確かめられません。記帳はできません。」／`CASHBOOK_LINK_UNVERIFIED`「出納帳に顧客の印を付けられませんでした。もう一度お試しください。」

#### 5.6.5 顧客一覧への登録の見せ方（§5.4 の 1〜4）

- HTML: `registration-statement-choices` のすぐ後に `<div id="registration-cash" class="settings-list" hidden></div>` を足す（`el` の一覧にも足す）。中身は毎回 `textContent = ''` で消して作り直す。全部 `textContent`。
- `renderRegistrationFolders`: `folder.cashOnlyRegistered === true` なら、右の字に「・現金で登録済み（クレカを足せます）」を足す。押せる・押せないは今の規則のまま（`registered` だけ）。
- `renderRegistrationStatement`:
  - 頭で `registration-cash` を空にして `hidden = true`。「調べています…」・`STOPPED`・`NEED_CHOICE` では出さない。
  - `NEED_CHOICE` で `stage.stage === 'statement'` のとき、候補の名前（NFKC）に「現金」を含むものが 1 つでもあれば、候補の後に注 1 行（`muted`）:「「現金」を含むフォルダは現金レシート用です。クレカの明細フォルダを選んでください。」（§12.1 の申し送り）。候補に無ければ今と同じ。
  - `NEED_CHOICE` で `stage.stage === 'cash'`（現金だけの道）は、今の `NEED_CHOICE` の描き方のまま通る（`stageLabel`・`chooseRegistrationStage(stage.stage, id)`）。直さない。
  - `READY` で `registrationIsCashOnly()`: カードの欄（`registration-statement-cards`）は空（「カードのフォルダがありません」を出さない）。`registration-statement-message` は、`folderProblem` があれば `registrationMixedCodeText(folderProblem)`、無ければ「クレカの明細フォルダはありません。現金だけの顧客として登録します」。`registration-cash` に上から: 「現金のフォルダ：<名前>（月のフォルダ N 個）」／「作る出納帳：<`registrationCashbookName()`>」／`alreadyRegistered === true` なら「登録済みです」／`statementChoices` が 1 つ以上あれば「クレカの明細フォルダがあれば選んでください」と、その数のボタン（`settings-row`。押すと `chooseRegistrationStage('statement', id)`。登録中は押せない）。
  - `READY` で現金だけでなく、`registrationCash()` があるとき、`registration-cash` に `status` ごと:
    - `FOUND`: フォルダの行・出納帳の行（上と同じ文）と、チェック（`input type="checkbox"`、`checked = state.registrationCashChecked`、登録中は `disabled`、変えたら状態に入れて `renderRegistration()`）＋字「現金レシートも登録する」。
    - `NEED_CHOICE`: 「現金のフォルダが N 個あります。使うフォルダを選んでください（選ばなければクレカだけ登録します）」と選ぶボタン（`chooseRegistrationStage('cash', id)`）。
    - `NONE`: 「現金のフォルダはありません（クレカだけ登録します）」。
    - `REGISTERED`: 「現金レシートは現金だけの顧客として登録済みです。このままクレカを足します」。別表の行を選んでいて `registrationRegisteredIdMatches()` が偽なら、続けて「現金だけで登録した顧客 ID と違います」（`settings-warning`）。
    - `NOT_READY`: `cashCodeText('CASH_NOT_READY', {missing: cash.missing})` と「クレカだけ登録します」。`STOPPED`: `cashCodeText(cash.code, cash)` と「クレカだけ登録します」。
    - 知らない `status` → 何も出さない。
  - `cash` が無く現金だけでもない → `registration-cash` は `hidden` のまま（今の画面と同じ）。
- `renderRegistrationContractList`: 現金だけの道では、使えない行の理由を `registrationMixedCodeText(entry.problem)` で出す。クレカの道は今のまま。
- `renderRegistrationName`: `stage.alreadyRegistered === true`（現金だけの登録済み）のときも今の描き方のまま（名前の欄は出る。［登録する］が押せないだけ）。
- `registrationCanSubmit`: 今の条件に足す — 現金だけの道では `registrationCash()` の `status === 'FOUND'` かつ `stage.alreadyRegistered !== true`／`registrationRegisteredIdMatches()` が真。

#### 5.6.6 ［登録する］（§5.4 の 5）

`submitRegistration` の頭（`registrationCanSubmit()` と `registrationSubmitPending` の確かめ）の後、`registrationIsCashOnly()` なら `submitCashOnlyRegistration()` へ（下）。そうでなければ今の流れに次を足す。

**クレカ（＋現金）:**

```
1. 確かめの窓の前に控える: willCash = registrationCashWillRegister()
   cashFolderId = String(cash.cashFolderId)、cashFolderName = String(cash.name)、cashbookName = registrationCashbookName()
2. 確かめの窓の文: 今の TEXT.registration.confirmText(…) の後ろに、willCash のときだけ
   「続けて現金レシート（フォルダ「<cashFolderName>」、出納帳「<cashbookName>」）も登録します。」を足す。willCash でなければ今と同じ文。
3. webAppRegisterCustomer（今のまま。要求の 5 つの鍵も今のまま）。ok でない・投げた → 今と同じ知らせ。現金は呼ばない（D16）。
4. ok のとき:
   registeredId = String(result.customerId === undefined ? entry.customerId : result.customerId)
   cashOutcome = 'SKIPPED'
   willCash なら:
     try { reply = await gasCall('webAppRegisterCashReceipts', [{customerId: registeredId, cashFolderId: cashFolderId}])
           reply.ok === true → cashOutcome = 'DONE'、それ以外 → 'FAILED'、理由 = cashCodeText(reply && reply.code, reply || {}) }
     catch → cashOutcome = 'FAILED'、理由 = failureMessage(error)
   知らせ:
     'SKIPPED' → 今と同じ文・'success'
     'DONE'    → 今の文 +「現金レシートも登録しました。」・'success'
     'FAILED'  → 今の文 +「現金レシートは登録できませんでした（<理由>）。［続けて現金レシートを登録］から続けられます。」・'warning'
   その後は今と同じ（bootstrap → resetRegistrationSelection → renderRegistration → loadRegistrationStart → registrationNextCustomerId）。
   state.registrationNextCashOffer = !(cashOutcome === 'DONE' || 下調べの cash.status が 'REGISTERED' だった)
5. 2 つの呼び出しの間ずっと registrationRegistering は true（1 つの try の中）。
```

- `renderRegistration`: `el['registration-next-cash'].hidden = !state.registrationNextCashOffer`（「次へ」の欄そのものの出し方は今のまま）。`resetRegistrationSelection` では `registrationNextCashOffer` を戻さない（`registrationNextCustomerId` を入れる所で決める）。`chooseRegistrationFolder` で `true` に戻す。
- `REGISTERED`（現金だけの顧客にクレカを足した）の後も［続けて現金レシートを登録］を出さない（もう登録済みのため。Claude の判断）。

**現金だけ `submitCashOnlyRegistration()`:**

```
1. request = {customerFolderId: String(state.registrationFolderId), accountingFolderId: String(stage.accountingFolderId),
              cashFolderId: String(cash.cashFolderId), customerId: String(entry.customerId),
              customerName: String(el['registration-name'].value)}        // この 5 つの鍵ちょうど
2. 確かめの窓（題は今の TEXT.registration.confirmTitle）:
   「<名前> を現金だけの顧客として登録します。フォルダ「<cash.name>」を使い、出納帳「<registrationCashbookName()>」を雛形から作ります。」
   registrationSubmitPending の扱い・取り消しは今の submitRegistration と同じ。
3. registrationRegistering = true・registrationSetBusy(1) → gasCall('webAppRegisterCashOnly', [request])
   ok → 知らせ「現金だけの顧客として登録しました（<名前>・<ID>）。」（alreadyRegistered なら今の TEXT.registration.alreadyRegistered を足す）・'success'
        → bootstrap → resetRegistrationSelection → renderRegistration → loadRegistrationStart。
        registrationNextCustomerId は入れない（「次へ」の欄は出ない）。
   ok でない → registrationMixedCodeText(result && result.code, result || {})・'error'
   投げた → failureMessage(error)・'error'。世代の確かめ・finally は今の submitRegistration と同じ。
```

#### 5.6.7 テストで足すもの（§5.5 の `cashonlyui 1〜13` に続けて）

14. 後でクレカを足した顧客: 現金だけの顧客を選んだまま、次の `bootstrap` でその顧客が `cashOnly` でなくなる → `webAppListFolder`・`webAppListReviews` がその顧客 ID で 1 回ずつ呼ばれ、［クレカ明細］が押せる。現金だけのままなら呼ばれない。
15. 明細の段の `NEED_CHOICE` の候補に「現金」を含む名前がある → 注が 1 行出る／無い → 出ない。
16. 現金だけの登録の失敗: `cashCodeText` にあるコード（`CASH_ONLY_ALREADY_REGISTERED`）と、無いコード（`ID_NOT_IN_CONTRACT`）の両方で文が出る（「コード: 」の生の形にならない）。
17. `REGISTERED` でクレカを登録した後、「次へ」の欄に［続けて現金レシートを登録］が出ない。`cash` なしの登録の後は今と同じく出る。
18. `link` が `MISMATCH` のとき、ボタンを飛ばして `startCashRunFromPanel` に当たる操作（`cash-start` の click を発火）をしても `webAppStartCashRun` は呼ばれない。

変異は §5.5 の `W1`〜`W9` に `W10`（5.6.3 の 6 の読み込みを外す）・`W11`（5.6.4 の `startCashRunFromPanel` の止めを外す）を足す。

## 6. 実装の順と、入れるまでの手順

1. 利用者の了解 → この仕様をコミット。
2. 第 1 歩（worktree・go-job）→ Claude が差分を全部読む・テスト → Opus xhigh 監査 → 了解で main へ ff → main で全テスト → 了解で `clasp push`（gas-push-169。スコープは変わらない）→ 次を `clasp run-function` で:
   1. `opsPrepareCashOnlyColumns()` 見るだけ → 了解 → `true`（「現金レシート」タブに N1:Q1 の見出しを書く）。
   2. `opsCashLinkCheck('TEST01')`（clasp から印が見えるか）。
3. 第 2 歩（worktree・go-job）→ 監査 → 了解で main へ ff → 全テスト → 了解で `clasp push`（gas-push-170）→ 受入（§7）。

## 7. 受入（利用者）

1. テスト顧客（TEST01）の「現金レシート」で、出納帳の 1 行が出ない（`OK`）か「印がまだありません」（`UNMARKED`）。［記帳を実行］→ 動く。後の数えで 1 行が消える。監査に `CASH_LINK_MARK` が 1 行あれば「Web アプリからは clasp で付けた印が見えなかった」、無ければ「見えた」（第 1 段 §5.9 の 4 の答え）。
2. クレカの顧客（TEST01）は今までどおり（クレカ明細・現金レシートとも）。
3. 「設定」→「顧客一覧への登録」で、登録済みでない顧客フォルダを選ぶと、クレカの明細フォルダの下に現金のフォルダの行が出る（無ければ「ありません」）。**登録はしない**（本物の顧客の登録のときに 4・5 を見る）。
4. （次の本物の顧客の登録のとき）クレカと現金の両方がある顧客: ［登録する］で顧客と現金レシートが両方登録される。
5. （本物の現金だけの顧客が出たとき・利用者の答え 4）現金だけの顧客: 顧客一覧への登録で「現金だけの顧客として登録します」→ 登録 → 顧客一覧に札「現金」だけ（「クレカ」なし）→ 選ぶと現金の画面・［クレカ明細］は押せない → ［記帳を実行］→ 結果。その前に Claude が `opsCashOnlyInspect` で下調べの結果を確かめてもよい（読むだけ）。

## 8. Claude の判断（利用者の決定ではないもの）

1. 現金だけの顧客は顧客マスターに入れず、「現金レシート」タブに 4 列を足して持つ（§2）。
2. 登録の画面は「顧客一覧への登録」1 つにまとめるが、サーバーの登録の処理は 3 つ（クレカ＝今のまま・現金＝第 1 段のまま・現金だけ＝新しい）を別のまま、画面が順に呼ぶ。クレカの登録の処理（59）と下調べの今の道は変えない。
3. 現金だけの顧客の名前は、クレカの顧客と同じく名前の欄で直せる（同じ確かめ）。顧客 ID は別表から（別表に無い顧客は登録できない）。
4. 明細の型に当たるフォルダが無く、現金の型に当たるフォルダがあるときだけ「現金だけ」と見なす。どちらも無いときは今と同じく全部の子から明細フォルダを選ばせる。現金だけと見なしたときも、ほかの子からクレカの明細フォルダを選べる。
5. 後でクレカを使い始めたら、顧客一覧への登録でクレカを足す。顧客マスターが勝ち、経費のフォルダが同じなら現金はそのまま続く（D6）。違えば止めて知らせる（自動で直さない）。
6. 印が無い出納帳は、名前と置き場とほかの行との重なりを確かめたうえで、起動のときに自動で印を付ける（監査を先に。利用者の答え 3）。
7. 印は `appProperties`（書いたアプリにだけ見える）のまま。`properties`（どのアプリにも見える）に変えない（第 1 段の登録の続きの確かめと揃えるため）。
8. `webAppCashOverview` の認可をオーナーだけに変える（現金の入口は全部オーナーだけ。K-W1 で見直す）。
9. 第 1 段の数え・状態・締めの動きは変えない。印の確かめは起動と数えだけ（C11）。
10. 「現金レシートの登録」（第 1 段の画面）は、登録済みのクレカの顧客に後から現金を足す入口として残す。

## 9. 直さず記録するもの（先に分かっている弱さ）

1. 顧客マスターに有効な顧客が 1 人もいないと、bootstrap の認可（`authorize(REVIEWER, null)`）が `NO_CUSTOMER_ACCESS` で止まり、現金だけの顧客も出ない（今は TEST01 がいる。顧客マスターの核を変えないため直さない）。
2. 顧客登録（59）は「現金だけ」の行の名前を見ないので、後で同じ名前の別の顧客をクレカで登録できる（顧客 ID は別表で 1 つなので、同じ人なら同じ ID になる）。
3. 現金だけの顧客にクレカを足すとき、別の顧客 ID を選ぶのを止めるのは画面だけ（§5.4 の 2 の `REGISTERED`）。サーバー（59）は止めない。そうなっても、新しいクレカの顧客には現金が付かず、現金だけの顧客はそのまま残る（2 重の記帳にはならない。見え方が分かりにくいだけ）。
4. 年度が変わると、現金だけの顧客も経費のフォルダが変わる（年度の付け替えは後の段。クレカの顧客と同じ）。
5. 今のメニューのマスター（「現金自動記帳マスター」）に同じレシートのフォルダが残っていないかは、システムは見ない（第 1 段 §4.6 の 9 と同じ。利用者が確かめる）。
6. 「クレカ＋現金」の登録の途中で画面を閉じると、クレカだけ登録されて現金が残る。「現金レシートの登録」から足せる。

## 10. 変えてよいファイル（まとめ）

- 第 1 歩: 新しい `src/67_CashCustomers.gs`・`src/65_CashReceipts.gs`（§4.3 だけ）・`src/66_CashRun.gs`（§4.4 だけ）・`src/80_WebApp.gs`（§4.5 だけ）・`src/06_ErrorCatalog.gs`（コード 6 つ）・`design_document.md`（エラーの表）・`test/`（§4.1・§4.10）
- 第 2 歩: `src/81_WebAppUi.html`・`test/`（§5.1）
- 触らない: `02`・`03`・`59`・`10`〜`58`・`70`・`71`・`appsscript.json`・直下の `src/`（ジョブ）

## 11. 利用者に確かめたこと（2026-12-04）

1. 現金だけの顧客の登録の入口（1.0 の案は「現金レシートの登録」の中）→ 利用者「設定 → 顧客一覧への登録で、自動でクレカ明細も、現金フォルダも検出できるようにはならない？」→ **顧客一覧への登録で両方を見つける**（1.1 で §1.2・§4.5・§4.6・§5.4 を書き直した）。
2. 後でクレカを使い始めた顧客 → 同じ答え → 顧客一覧への登録でクレカを見つけて足す・現金はそのまま続く（D6）。
3. 印の無い出納帳 → **起動のときに自動で印を付ける**。
4. 受入の試しの準備 → **本物の現金だけの顧客が出るまで待つ**（印の受入は先に）。

5. 1.1 への答え（12-04）: 「顧客一覧の札に、クレカがある場合は『クレカ』、現金がある場合は『現金』、両方ある場合は『クレカ』『現金』と表示するようにして。要は、あるものを表示する。あとはあなたの案でよい」→ §1.2 の 2・§5.2 の 1・§5.5 の 1 を直した（1.2）。**1.2 で全体の了解**。

## 12. 記録

### 12.1 第 1 歩（サーバー）の実装と監査（2026-12-04）

worktree `receipt-20261204-cash-stage2`・ブランチ `go/cash-stage2`（`8b740b6` から）。go-job 2 回（実装・直し）、Opus 5.5 xhigh 監査 2 回。最後 `25098b4` で C/H/M 0。worktree で 2545/2642（落ちる 97 は fixtures が無いための ENOENT。始める前 2499/2596）。新しいテストは `cashonly 1〜31`・`cashlink 1〜15`。変異 V1〜V18 は全部赤を確かめて戻した。今あるテストで変えたのは §4.10 の 2 本だけ。

**仕様と変えたもの（この節が §4 に勝つ。第 2 歩はこの形を前提にする）:**

1. `CASH_LINK_MARK` の監査の `after` は `{cashbook: 'MARKED'}`（§4.8.2 の `{cashbookId}` でない）。今ある `cashrun 24` が監査に出納帳の ID を出さないことを求めるため。
2. **現金だけの顧客の名前（O）は、打った字のまま前後の空白だけ除いて持ち、比べる（NFKC しない）**。§4.6.1 の `customerName = trim(NFKC(O))` は使わない。クレカの登録（59 は B を `registrationTrim_` だけで持つ）・`getCustomerById`・第 1 段の `cashbookName_` と揃えるため。NFKC のままだと、全角の空白（「山田　太郎」）・半角カナ・全角の英数字を含む名前の登録が、書いた後の読み返しで必ず `WRITE_VERIFY_FAILED` になり、押し直しも `CASH_ALREADY_REGISTERED` で止まっていた（監査 H1）。名前の重なりの確かめは今までどおり `registrationNameKey_`。
3. 数え（`cashOverview_`）の `link` は `cashCustomerFor_` でなく別の道（`cashOverviewLink_`・`cashLinkCustomer_`・`cashMasterRowForLink_`。顧客マスターを `SpreadsheetApp` で読む）。数えで Sheets API を使わないため（`cashrun 54`）。D6 で P が違えば数えは `{ok:false, code:'CASH_CUSTOMER_CONFLICT'}`。起動と数えは同じ名前の決まりで出納帳の名前を比べる（起動は O まで見える 17 幅の行を渡す。クレカの顧客の B は `getCustomerById` と同じ生の値）。
4. 現金だけの新しい行は A〜Q を 1 回で書く（クレカの顧客の行は今までどおり A〜M）。
5. **§4.5 の 5 (b): `webAppRegistrationInspect` は、現金だけの結果が `READY` か `NEED_CHOICE`（`stage 'cash'`）のときだけそれを返す。`STOPPED`（準備ができていない・フォルダの形・現金のフォルダが使われている など）のときは今の返す値（明細の段の `NEED_CHOICE`）のまま**（監査 M3）。第 1 歩だけを本番に入れた間に、今の画面が知らない形を返さないため。`cashOnlyRegistrationInspect_` と `opsCashOnlyInspect` は `STOPPED` とコードを返す（理由は `clasp run-function` で見られる）。→ **§5.4 の画面は、現金だけの `STOPPED` を受け取らない前提で作る**。
6. 登録の途中の行（B が false）を下調べし直すと、`proposedName` はその行の O（前に打った名前）。
7. `cashRegistrationCash_` は、明細フォルダの親が「現金だけ」の行の P と違う（読めない）とき、`REGISTERED` の前に `STOPPED` `CASH_CUSTOMER_CONFLICT` を返す。
8. bootstrap は、同じ ID の行が「現金レシート」タブに 2 つ以上あれば（種類・状態を問わず）その現金だけの顧客を出さない。

**テストの道具:** 偽の `Drive.Files.get` が表計算（`createSpreadsheet`）の情報も返すようになった（本物に近づく変更。前は 404）。`Drive.Files.update`・`setDriveUpdateFailures`・`setDriveGetHook` を足した。今あるテストは全部そのまま通る。

**本番の手順の変更（§6 の 2 を変える）:** `opsPrepareCashOnlyColumns(true)`（N1:Q1 を書く）は、第 1 歩の後でなく **第 2 歩（画面）を入れるとき**に回す。第 1 歩の本番での確かめは `opsPrepareCashOnlyColumns()`（見るだけ）と `opsCashLinkCheck('TEST01')` だけ。

**本番（2026-12-05）:** 利用者の了解で main へ取り込み（ブランチへ main を merge `1a8feca` → ff）、main で全テスト 2642/2642。利用者の了解で `clasp push`＝**gas-push-169**（反映の前の本番＝gas-push-168 で 66/66 一致、後の本番＝HEAD で 67/67 一致）。見るだけの確かめ: `opsPrepareCashOnlyColumns()` → `{plan:'ADD', applied:false}`（N〜Q は空。書くのは第 2 歩のとき）／`opsCashLinkCheck('TEST01')` → `{link:'OK'}`（clasp からは第 1 段の登録で付けた印が見える。Web アプリから見えるかは §7 の 1 の受入で監査の行から分かる）。

### 12.2 第 2 歩（画面）の実装と監査（2026-12-05）

worktree `receipt-20261205-cash-stage2-ui`・ブランチ `go/cash-stage2-ui`（`43593ee` から）。go-job 2 回（実装 `86bcd29`・テストの追加 `a1ad6c5`）、Opus 5.5 xhigh 監査 1 回（`86bcd29`）: **C 0・H 0・M 2・L 4**。本体（`81_WebAppUi.html`）の誤りは無し（D16・2 つの要求の鍵・出納帳の名前・顧客 ID の流れ・錠・世代・現金だけの顧客がクレカの入口を呼ばないこと・印の止め・`textContent`・`cash` なしの返事で今と同じ、をサーバーの本物の返す値と照らして確かめた）。worktree で 2574/2671（落ちる 97 は fixtures が無いための ENOENT。始める前 2545/2642）。新しいテストは `cashonlyui 1〜23`（29 本）。変異 W1〜W11・X1〜X3 は全部赤を確かめて戻した。今あるテストで変えたのは `kw26-ui-helpers.js` の 1 行（入口の名前）だけ。

**監査の指摘と扱い:**

- M1（現金の呼び出しが例外のとき・2 つの呼び出しを覆う錠のテストが無い）→ `cashonlyui 19・20` を足した（変異 X1 で赤）。
- M2（クレカの `READY` の現金が `NEED_CHOICE`・`NONE`・`NOT_READY`・`STOPPED` のテストが無い）→ `cashonlyui 21・22` を足した（変異 X2・X3 で赤）。
- L1（`cashonlyui 2` の呼び出しの列・クレカの呼び出しが例外のときの D16）→ `cashonlyui 2` を強め、`cashonlyui 23` を足した。
- M の直しはテストだけ（本体の差分 0）。Claude が差分を読み、全テストで確かめた。再監査はしていない（テストだけの追加のため）。

**直さず記録するもの（Low）:**

1. クレカの `READY` で現金のフォルダを選ぶ（`picks.cash`）と下調べし直しになり、選んだ顧客 ID と打ち直した名前が元に戻る。確かめの窓に名前と出納帳の名前が出る。直すなら、`picks.cash` だけが変わったときに名前（打ち直していれば）と顧客 ID の選択を持ち越す。
2. 数えが `CASH_CUSTOMER_CONFLICT` で失敗したとき、文は「記帳はできません」だが［記帳を実行］は押せる（数えの失敗は前から同じ扱い）。押してもサーバーが起動を拒む。
3. クレカの `READY` で現金の部分が `STOPPED`（`CASH_CUSTOMER_CONFLICT`・`CASH_ONLY_ALREADY_REGISTERED`）のときも「クレカだけ登録します」と出て、どの顧客 ID でも登録できる（§9 の 3 と同じ種類。2 重の記帳にはならない）。

**仕様と変えたもの・Claude の判断:**

1. テストの一覧への追記は無い（`run-tests.js` は `test/*.test.js` を自分で集める）。
2. `.settings-list[hidden] { display: none; }` を足した（`registration-cash` を `hidden` で隠すため。今ある `.settings-list` に `hidden` を使うものは無く、見た目は変わらない）。
3. 出納帳の 1 行の文は `TEXT.cash.link` に置いた（§5.3 の文のまま）。
4. `webAppPartnerNames` を呼ばないことは、偽のサーバーにその入口が無いので、呼び出しの列がちょうど `['webAppCashOverview']` であることで確かめた。
5. §5.6 の判断（`REGISTERED` の後は［続けて現金レシートを登録］を出さない／後でクレカを足した顧客は次の読み込みでクレカの一覧を読む／明細の候補に「現金」があれば注／印が合わないときは起動の頭でも止める）は 12-05 に利用者へ報告した。

**本番（2026-12-05 夜）:** 利用者の了解で main へ取り込み（ブランチへ main を merge `bee37e3` → ff）。main で全テスト 1 回目 2670/2671（`gt 8` が「12000 must not appear in audits」で落ちた＝不安定なテスト。画面の変更と無関係）、2 回目 2671/2671。利用者の了解で `clasp push`＝**gas-push-170**（19:06。反映の前の本番＝gas-push-169 で 67/67 一致、後の本番＝HEAD で 67/67 一致）。反映の後の見るだけ: `opsCashLinkCheck('TEST01')` → `{link:'OK'}`／`opsPrepareCashOnlyColumns()` → `{plan:'ADD', applied:false}`。

**列の準備（2026-12-05 夜）:** 利用者の「列を書いてよい」で `opsPrepareCashOnlyColumns(true)` → `{plan:'ADD', applied:true}`（マスターの「現金レシート」タブの N1:Q1 に見出し 4 つ）。後の見るだけ: `opsPrepareCashOnlyColumns()` → `{plan:'EXISTS', applied:false}`／`opsCashLinkCheck('TEST01')` → `{link:'OK'}`。

**まだ:** 受入（§7）。GitHub へは未 push（main とタグ gas-push-170）。

**第 1 歩の監査から第 2 歩への申し送り（§12.1 の続き。§5.6.5 の注で対応した）:** 経費の直下に「現金」の子だけがあり現金だけの道が `STOPPED` のとき、画面は理由の無い明細フォルダの選択（「現金」のフォルダも選べる）になる。第 1 段より前と同じで後退ではないが、第 2 歩で、選ぶ候補に `/現金/` の名前があれば 1 行の注を出すとよい。
