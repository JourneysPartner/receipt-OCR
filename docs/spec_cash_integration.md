# 現金レシートの記帳をクレカの画面に統合する 第 1 段 仕様・設計

版 2.4（2.4 は第 4 歩の監査の直し＝§7.2）。2.3 は第 4 歩の依頼の前に、今のコードと照らして §7 の細部を足しただけ＝§7.1。§7 の 8 の数えの内訳のため `66_CashRun.gs` を第 4 歩で変えてよいファイルに足した）。2.2 まで: 2.1・2.2 は第 3 歩の監査の直し＝§6.9・§6.10。2.0 は第 3 歩の依頼の前に、今のコードと照らして §6 の細部を足しただけ＝§6.8。1.8・1.9 は第 2 歩の監査の直しと記録＝§5.8・§5.9・§13.3。1.4〜1.6 は第 1 歩の監査の直し＝§4.6〜§4.8。1.7 は第 2 歩の依頼の前に、今のコードと照らして §5 の細部を足しただけ＝§5.7）。もとは 1.3（2026-11-30。**利用者が 1.1 を了解した**＝11-30。1.2 は第 1 歩の依頼の前に、今のコードと照らして §4.1・§4.3 の細部を足しただけ＝§4.5。1.3 は §6.1 の残りを公式の文書で確かめて §6.7 に書いた。決定は変えていない）。

対象は 2 つ: 直下 `src/`（Python の Cloud Run Job＝レシート OCR）と `クレカ明細自動仕訳/src/`（GAS の Web アプリ）。

リスク: **高**（二重記帳の防止・ジョブの起動＝外への実行・顧客の Drive にファイルを作る・GAS の権限を足す・画面の入口）。監査は Opus 5.5 xhigh。

行番号でなく関数名で指す。実物の ID・顧客名・サービスアカウントの名前はこの文書にもテストにも書かない。

---

## 1. 目的と、変えないもの

### 1.1 利用者の依頼と決定（2026-11-30）

- 現金レシートの記帳（レシート OCR）を、クレカ明細の画面（Web アプリ）に統合する。**クレカ明細を記帳している間にも、現金レシートを同時に記帳できる**ようにする。
- レシートのフォルダは、クレカ明細と同じ仕組みでシステムが見つける。場所は「経費」→「現金(ポイント等)支払分」または「現金使用分レシート」→ 月ごとのフォルダ。
- 現金出納帳は、**登録のときに雛形から自動で作る**。現金用の雛形は、クレカ用の雛形と「取込用」タブの形が違う（同じ雛形を使い回さない）。
- 顧客の一覧は 1 つ（クレカと現金で同じ一覧）。
- 今の「現金自動記帳マスター」のメニューからの実行は**残す**。
- 画面は「先に顧客を選び、次にクレカ明細か現金レシートかを選ぶ」（Claude の案。利用者は 2 案を挙げて「ベストを考えて」）。

### 1.2 第 1 段がすること

1. ジョブに「マスターを読まず、渡されたフォルダと出納帳だけを記帳する」入口を足す（`TARGET_SCOPE=direct`）。
2. ジョブに「同じ出納帳を 2 つの実行が同時に記帳しない」止めを足す（出納帳の「実行状況」タブ）。メニューからの実行にも効く。
3. GAS のマスターに「現金レシート」タブを足し、顧客ごとのレシートのフォルダと出納帳を持つ。
4. 画面の「設定」から、登録済みの顧客に現金レシートを足す（フォルダを探す・出納帳を雛形から作る）。
5. 画面からジョブを起動し、進み具合と結果を見る。起動したら画面はすぐ返り、クレカの作業を続けられる。
6. 画面の上のメニューを「取込・記帳」に変え、顧客を選んだ後に［クレカ明細｜現金レシート］を切り替える。

### 1.3 変えないもの・しないこと

- 読み・判定・補正・書くマスと値・`【済】`／`【重複】`（レシート OCR の中身）。
- メニューからの実行の動き（`TARGET_SCOPE=all`／`selected`）。足すのは §4.3 の止めだけ。
- クレカの顧客マスターの 45 列・`validateCustomerValues_`・`registerCustomer_`・取込・要確認。**1 文字も変えない。**
- 第 1 段でしないこと（後の段）: 現金の要確認を画面で直す／画面からの検証（`validate`）／画面から全顧客をまとめて流す／現金だけの顧客（クレカの明細フォルダが無い顧客。利用者の決定で、後に別の仕様）／法人／年度の付け替え／freee への取込。今ある出納帳を引き継ぐ入口は作らない（利用者の決定）。

## 2. 全体の形

```
画面（GAS・開いている本人）                 Cloud Run Job（サービスアカウント）
  顧客を選ぶ → ［現金レシート］
  ［記帳を実行］ ──(Cloud Run Admin API: jobs.run＋環境変数)──▶ TARGET_SCOPE=direct
     すぐ返る                                                     出納帳の「実行状況」に名乗りを足す
  （この間クレカ明細の記帳を続けられる）                            読む → 書く →【済】
  15 秒ごとに状態を聞く ──(executions.get)──▶                      「実行状況」に結果を書く
  終わったら「実行状況」を 1 回読む
```

同時にできる理由: 動く場所（GAS／Cloud Run）・実行する者（本人／サービスアカウント）・書き込み先（転記シート／現金出納帳）・読むフォルダが別で、Sheets の回数の上限（利用者ごと）も別。

## 3. 安全の条件（すべてテストで確かめる）

| 番号 | 条件 |
|---|---|
| C1 | 同じ出納帳を、2 つの実行（画面とメニュー、画面と画面、メニューとメニュー）が同時に記帳しない。後から来た実行は、その顧客に 1 マスも書かず・1 本も rename せずに譲る |
| C2 | 止まったままの名乗り（落ちた実行）は、最後の合図から 20 分で無効になり、次の実行が記帳できる |
| C3 | `TARGET_SCOPE=direct` は `MASTER_SPREADSHEET_ID` を読まない・マスターに書かない。渡された 1 つのフォルダと 1 つの出納帳以外に触れない |
| C4 | `direct` の ID（フォルダ・出納帳）は形を確かめ、欠け・形の違いは起動時に終了コード 1（何も読まない・書かない） |
| C5 | `TARGET_SCOPE=all`／`selected` と `validate`／`compare` の外への呼び出しは、§4.3 の名乗りを除いて今と同じ |
| C6 | 画面の起動は、同じ顧客の現金が「起動中・記帳中」の間は拒む。状態が確かめられないときも拒む（fail-closed） |
| C7 | 起動・登録・出納帳の作成はオーナーだけ（`authorizeOwner`）。要求の中身（顧客 ID・フォルダ ID）はサーバーで全部確かめ直す。画面から来たフォルダ ID・出納帳 ID・ジョブ名をそのまま使わない |
| C8 | 監査を先に書く。書けなければ、起動もファイルの作成もマスターの書き込みもしない |
| C9 | 現金出納帳は現金用の雛形からだけ作る。現金用の雛形の ID が、クレカのプロファイルの雛形・顧客マスター F 列のどれかと同じなら止める。出納帳の置き場は、クレカの転記シートの置き場（クレカの雛形の親）と別のフォルダでなければ止める |
| C15 | 雛形の `処理管理`・`AI詳細ログ` にデータ行がある、または `入力用` のデータ行に記帳済みの行があるときは、出納帳を作らない（前の記録を新しい顧客の出納帳へ持ち込まない） |
| C10 | 1 人の顧客に出納帳は 1 冊。登録の押し直し・通信の切れた再送で 2 冊目を作らない |
| C11 | 状態を聞く処理（15 秒ごと）は Sheets API を呼ばない（クレカの取込の読取の上限 60 回/分を食わない） |
| C12 | クレカの取込・要確認・登録の関数の外への呼び出しは今と同じ（既存テストの期待値を変えない） |
| C13 | ログ・監査・例外の文に、鍵・トークン・レシートの中身を出さない。API の返事の本文は画面へ返さない（コードだけ） |
| C14 | 現金レシートのフォルダは「顧客の明細フォルダ（D 列）の親＝経費の段」の直下の子だけから選ぶ。それ以外の ID は拒む |

## 4. 第 1 歩: ジョブ（Python）

### 4.1 設定（`src/config.py`）

`RuntimeConfig` に足す:

```python
target_scope: str = "all"          # "all" | "selected" | "direct"
target_folder_id: str = ""         # direct のとき必須
target_cashbook_id: str = ""       # direct のとき必須
target_label: str = ""             # direct のとき任意。ログ用（顧客 ID。名前は入れない）
run_request_id: str = ""           # direct のとき必須。画面が作る UUID

@property
def is_direct(self) -> bool
```

`_load_runtime_config()`（今 `TARGET_SCOPE` を読んでいる関数）:

1. `TARGET_SCOPE` は `all`／`selected`／`direct`。ほかは今までどおり `ValueError`。
2. `direct` のとき `TARGET_FOLDER_ID`・`TARGET_CASHBOOK_ID`・`RUN_REQUEST_ID` は必須。ID は `^[A-Za-z0-9_-]{10,100}$`、`RUN_REQUEST_ID` は `^[0-9a-f-]{36}$`、`TARGET_LABEL` は `^[A-Za-z0-9_-]{0,40}$`。外れは `ValueError`（値そのものは文に入れない。名前だけ）。
3. `direct` のとき `TARGET_ROW` に値があれば `ValueError`（行番号と混ぜない）。
4. `direct` でないとき `TARGET_FOLDER_ID`／`TARGET_CASHBOOK_ID` に値があれば `ValueError`（渡し間違いで全顧客が動くのを防ぐ）。
5. `RUN_MODE=compare` は今までどおりこれらを見ない。

実行の名前: `CLOUD_RUN_EXECUTION`（Cloud Run が入れる）を `Config.execution_name` に。無ければ（手元の実行）起動時に作った UUID。

### 4.2 `direct` の入口（`src/sheets/direct.py`・新しいファイル、`src/main.py`）

```python
class DirectMasterClient:
    """マスターの代わり。direct のとき MasterSheetClient の場所に入る。API を呼ばない。"""
    def __init__(self, runtime: RuntimeConfig, target_entry_type: str): ...
    def read_customer_rows(self) -> list[CustomerRow]:
        # 1 行だけ返す: row_number=0, customer_name=target_label or "direct",
        # entry_type=target_entry_type,
        # folder_url="https://drive.google.com/drive/folders/<id>",
        # sheet_url="https://docs.google.com/spreadsheets/d/<id>"
    def update_customer_status(self, row_number: int, status: str, last_processed: str) -> None:
        # 何もしない（ログ 1 行: step="direct_status"、status の文だけ）
```

`main()`: `rt.is_direct` のとき `MASTER_SPREADSHEET_ID` の確かめを飛ばし、`MasterSheetClient` を作らず `DirectMasterClient` を渡す。`ProcessingManager.run()` は `is_selected` の絞り込みを通らない（1 行だけなのでそのまま回る）。開始のログに `target_scope=direct`・`target_label`・`run_request_id` を出す（フォルダと出納帳の ID は出さない）。

### 4.3 同時の記帳の止め（`src/sheets/run_lock.py`・新しいファイル）

出納帳に「実行状況」タブを持つ（無ければ作る。見出しが違えば何も書かずに止める＝処理管理と同じ考え方）。

| 列 | 中身 |
|---|---|
| A | `claimId`（UUID） |
| B | `execution`（`Config.execution_name`） |
| C | `requestId`（`run_request_id`。メニューからは空） |
| D | `startedAt`（ISO 8601・JST） |
| E | `heartbeatAt` |
| F | `state`（`running`／`done`／`error`／`yielded`） |
| G | `summary`（`CustomerResult.to_status_string()` か、エラーの型の名前） |
| H | `finishedAt` |

```python
RUN_LOCK_TTL_MINUTES = 20
RUN_LOCK_HEARTBEAT_SECONDS = 60

class CashbookBusyError(RuntimeError): ...

class RunLock:
    def __init__(self, cashbook: CashbookClient, execution: str, request_id: str, now=...): ...
    def acquire(self) -> None
    def heartbeat(self) -> None          # 前の合図から 60 秒たっていなければ何もしない
    def finish(self, state: str, summary: str) -> None
```

`acquire()` の順:

1. タブを読む（1 回）。`state=running` かつ `heartbeatAt` が 20 分以内の行を「生きている名乗り」とする。
2. 生きている名乗りに `execution` が自分と同じ行があれば（Cloud Run の再試行）、その行を自分の行として使い、合図を書いて終わり。
3. 自分の行を**追記**する（`values.append`。5xx・通信の例外で送り直さない。あいまいな失敗は読み直して `claimId` を探し、あればそれを使う・無ければ例外）。
4. 読み直す（1 回）。自分より**上**に、ほかの実行の生きている名乗りがあれば負け: 自分の行を `yielded` にして `CashbookBusyError`。無ければ勝ち。
5. 自分の行の行番号を覚える。以後の書き換えは `A 列が自分の claimId` と確かめた行だけ（ずれていたら読み直して探す）。

`finish()` は例外を外へ出さない（ログに型の名前だけ）。

`ProcessingManager._process_customer()` への組み込み（`dry_run` のときは全部しない＝`validate` は名乗らない）:

1. `cb.ensure_log_sheets_exist(...)` の直後、マスターの「処理中」・`cleanup_stale_reservations` より**前**に `acquire()`。
2. `CashbookBusyError` はそのまま上げる（`run()` の「顧客処理失敗」に入り、マスターの F 列は「エラー: 他の実行が記帳中」。`direct` は何も書かない）。
3. 合図: 並行の道は `_commit_group` の終わりごと、直列の道は 1 ファイルごとに `heartbeat()`。
4. `try/finally` で `finish("done", status_str)`、例外のときは `finish("error", type(e).__name__)`。

タブの追加で `ensure_log_sheets_exist` の読みを増やさない（今のタブ一覧の 1 回に「実行状況」を足す）。増える Sheets の呼び出しは、1 顧客につき 読み 2・追記 1・書き換え 2＋合図（1 分に 1 回まで）。

### 4.4 第 1 歩のテスト（pytest。ネットワークなし・API は偽物・実際の値を使わない）

- `di 1〜8`（設定）: `direct` の必須 3 つ・形の外れ・`TARGET_ROW` との混ぜ・`direct` でないのに ID がある・`compare` は見ない・文に値が出ない。
- `di 9〜13`（入口）: `direct` で `MasterSheetClient` を作らない／`MASTER_SPREADSHEET_ID` が空でも動く／渡した 2 つの ID 以外の Drive・Sheets の呼び出しが 0／`all`・`selected` の呼び出しの列は、名乗りを除いて今と同じ（C5）。
- `rl 1〜14`（止め）: 先の実行が生きていれば後は `yielded` で 0 書き込み・0 rename（C1）／20 分を過ぎた名乗りは無効（C2）／同じ `execution` は引き継ぐ／追記のあいまいな失敗は読み直しで拾う・二重に追記しない／同時に追記した 2 つは上の行が勝つ／`finish` は例外を出さない／見出しが違えば止まる／`validate` は名乗らない／合図は 60 秒に 1 回まで／顧客の処理が例外でも `error` が書かれる。
- 変異（入れて回し、赤になるテストを記録して戻す）: TTL の比較を逆に／「上の行」を「下の行」に／`yielded` の後も処理を続ける／`direct` で `MasterSheetClient` を作る／`dry_run` でも名乗る／追記を送り直す。

### 4.5 細部（1.2 で足した。今のコードに合わせた Claude の判断）

1. **置き場**: `execution_name` は `RuntimeConfig.execution_name`（`_build_runtime_config()` が `CLOUD_RUN_EXECUTION` を読む。空なら `local-<uuid4>`）。タブの名前は `SheetsConfig.run_lock_sheet_name`（既定 `実行状況`、環境変数 `RUN_LOCK_SHEET_NAME`。ほかのタブ名と同じ流儀）。見出しは `src/sheets/run_lock.py` の `RUN_LOCK_HEADERS`（§4.3 の表の 8 つ、この順）。
2. **見出しの確かめ**: 今の `_ensure_sheet` は見出しの違いを見ない。「実行状況」は `ensure_log_sheets_exist` の中で専用に確かめる: タブが無い → `write` のときだけ作って見出しを書く／1 行目が空 → `write` のときだけ見出しを書く／1 行目の A〜H が `RUN_LOCK_HEADERS` と違う → 何も書かずに `RunLockHeaderError`（`write=False` でも上げる）。処理管理の確かめより**後**、マスターの「処理中」より前。
3. **書き方**: 全部 `valueInputOption="RAW"`。追記は `values.append`（`insertDataOption="INSERT_ROWS"`・範囲 `A:H`・`idempotent=False`）。自分の行の書き換えは E〜H だけ（A〜D は書き換えない）。
4. **時刻の読み**: `heartbeatAt` が読めない・空なら `startedAt` で見る。どちらも読めない `running` の行は「生きている」と数える（fail-closed。止まり続けたら、利用者がその行を消す）。
5. **合図は書く単位の直前**（§4.3 の「終わりごと」をこう直す）: 直列の道は `_process_file` を呼ぶ直前、並行の道は 1 ファイルの判定・書きの直前、まとめの道は `_commit_group` の直前。`heartbeat()` は (a) 前に書けた合図から 60 秒たっていなければ何もしない (b) 書く前に自分の行を読み、A が自分の `claimId`・F が `running` でなければ `RunLockLostError` (c) 合図の書き込みが失敗したらログに型の名前だけ出して続ける (d) **最後に書けた合図（名乗りを含む）から 10 分（TTL の半分）を過ぎていたら、書かずに `RunLockLostError`**。止まっていた実行が、名乗りの切れた後に書き続けないため。
6. **`RunLockLostError`** は `CashbookBusyError` と同じく顧客の処理を止める（`run()` の「顧客処理失敗」）。`finish` は `error`・`RunLockLostError` を書こうとするが、自分の行でなくなっていたら書かない。
7. **例外の文**: `CashbookBusyError`・`RunLockLostError`・`RunLockHeaderError` の文に ID・顧客名を入れない（マスター F 列とログに出るため）。`CashbookBusyError` の文は「他の実行が記帳中」。
8. **`finish` の範囲**: `acquire()` が成功した後は、`_process_customer` のどの出口（レシートなしの早い return・例外）でも `finish` を 1 回だけ呼ぶ。`acquire()` が `CashbookBusyError` を上げたときは `finish` を呼ばない（行は `acquire` の中で `yielded` にしてある）。
9. **終了コード**: `direct` で顧客の処理が失敗しても、今までと同じく終了コードは 0（`run()` が受ける）。結果は「実行状況」タブで伝える（1 にすると `--max-retries=1` の再試行が走るため）。起動時の設定の誤りだけ 1。
10. **Cloud Run の再試行**（`--max-retries=1`）は `CLOUD_RUN_EXECUTION` が同じなので §4.3 の手順 2 で自分の行を引き継ぐ。
11. テストに足す（`rl 15〜20`）: 見出しが違うと `write=False` でも止まる／合図が 10 分書けていなければ `RunLockLostError` で次の書き込みをしない／自分の行の F が `running` でなければ止まる／合図の失敗 1 回では止まらない／読めない時刻の `running` は生きている／レシートなしの早い return でも `done` が書かれる。変異に足す: 10 分の比較を外す／自分の行の確かめを外す。

### 4.6 監査（Opus 5.5 xhigh、11-30、`65c19a8`）の直し（1.4 で足した）

監査は Critical 0・High 1・Medium 4・Low 6。名乗りの勝ち負け（追記して読み直す）は正しいと確かめられた。弱いのは「名乗りが切れた後に書かない」の守りで、次のとおり直す。

1. **書く直前の確かめ（High）**: `RunLock.ensure_valid()` を足す。API を呼ばず、最後に書けた合図の時刻（下の 2 の `signal_mono`）から 10 分を過ぎていたら `RunLockLostError`。`CashbookClient.set_write_guard(fn)` を足し、入力用・処理管理・AI詳細ログへ書くすべての入口（行の予約・書き込み・状態の更新・追記・片付け）の最初で `fn()` を呼ぶ（「実行状況」タブの読み書きと `ensure_log_sheets_exist` は除く）。`ProcessingManager` は名乗りの後に `cb.set_write_guard(lock.ensure_valid)` を入れ、Drive の rename・説明の書き換えの直前にも同じ確かめを呼ぶ。読み（OCR・AI）が 10 分を超えて止まった後に、古い `processed_keys` のまま書くのを防ぐ。
2. **合図の時刻の取り方（Medium）**: `signal_mono` は、シートに書く `now` を取ったのと同じ瞬間の値（書き終わった時刻ではない）。`acquire()` の `now` は追記の直前に取る。`heartbeat()` は、読みの後・書きの失敗の後・書きの成功の後のどこでも、前の `signal_mono` から 10 分を過ぎていたら `RunLockLostError`（遅れて届いた合図で、取られた名乗りを生き返らせない）。
3. **同じ実行の行の引き継ぎ（Medium）**: 引き継ぐのは、その行の最後の合図が 10 分以内のときだけ。それより古ければ、その行を `error`（summary `superseded`）にして、ふつうの追記の道へ。引き継ぎの最初の合図が書けなければ `RunLockLostError`（続けない）。
4. **合図のたびに上を見る（Medium）**: `heartbeat()` は読んだ行で「自分より上に、ほかの実行の生きている名乗り」があれば、合図を書かずに `RunLockLostError`（手で行を消した・並べ替えたときに、後から来た実行が上に入ることがある）。
5. **実行の名前**: `CLOUD_RUN_TASK_INDEX` があれば `<実行>:<番号>` にする。`RunLock` は空の `execution` を `ValueError` で断る。
6. **タブの名前は固定**: `RUN_LOCK_SHEET_NAME` の環境変数はやめる（1 回の実行だけ名前を変えると、止めが黙って外れる）。§4.5 の 1 のその部分を取り消す。
7. **テスト**: 直列の道で AI が 10 分を超えて止まった後は 0 書き込み・0 rename／並行の道（まとめ 1 と 2 以上）で、名乗りの合図と出納帳の書き込みの順を 1 本の記録で確かめる（合図を 1 か所でも外すと赤）／並行の道の 10 分の止め／引き継ぎの 2 つ（古い行・最初の合図の失敗）／上に入られたら止まる／`di12` はマスターの呼び出しの列も比べる／`di11` は `prod` で実際に書く道を通し、渡した 2 つの ID 以外に触れないことと、「実行状況」のマスに ID が入らないことを見る／`rl06` の名前を中身（上の行が勝つ）に合わせる。変異: `ensure_valid` を何もしないにする／書く入口の確かめを 1 つ外す／3 の「10 分以内」を外す／4 の確かめを外す／並行の道の合図を 1 つ外す。
8. **直さず記録する（Low）**: 行番号で書くまでの間に手で行を消されると、別の行へ書くことがある（書かれた実行は止まる＝安全側。ごくまれ）。
9. **第 2 歩・第 3 歩へ持ち越す**: 止めは出納帳ごとで、レシートのフォルダごとではない。同じフォルダが今のメニューのマスターにもあり、画面でも登録されると、2 冊へ二重に記帳される → 第 2 歩の準備の関数は「今のメニューのマスターに同じフォルダが無いか」を利用者に確かめさせる（§5.5 に足す）。GAS の締め（§6.4）は「自分の `requestId` の行が無い」を失敗にする（今の仕様どおり）。

### 4.7 再監査（Opus 5.5 xhigh、11-30、`a56c544`）の直し（1.5 で足した）

再監査は Critical 0・High 0・Medium 2・Low 3。前の 5 つのうち 4 つは閉じ、テストの 1 つは一部。直しの副作用が 2 つ見つかった。

1. **書く入口の確かめが合図も兼ねる（Medium）**: 今は合図が「ファイルの直前」だけなので、読みの時間が 10 分の持ち時間を食い、行を書いた後・予約の状態を書く前に 10 分をまたぐと「行は埋まっているのに予約は `reserved`」が残り、次の実行が同じ明細をもう一度記帳する。元気な実行でも 1 ファイルが 10 分を超えると起こる。直し: `RunLock.guard()` を足す＝`heartbeat()`（60 秒に 1 回まで。§4.6 の止めは全部そのまま）→ `ensure_valid()`。`cb.set_write_guard(lock.guard)` にし、Drive の書き換えの直前も `guard()`。これで、読みの後・予約の前・明細ごとの書きの前に、進んでいる限り持ち時間が新しくなる。読みが 10 分を超えて止まった後の最初の書きは、今までどおり止まる。ファイルの直前・まとめの直前の `heartbeat()` はそのまま残す。
2. **名乗りが切れたら「done」にしない（Medium）**: `RunLockLostError` を広い `except Exception` が飲み込み、最後のファイルだと `finish("done")` とマスターの完了が書かれる。直し: (a) `RunLock` は `RunLockLostError` を上げたら覚える（`lost` プロパティ）。`finish("done", …)` は `lost` なら `error`・`RunLockLostError` を書く (b) `ProcessingManager` の、書き込みを包む広い `except Exception`（`_manual_entry`・`_write_dual_review`・`_append_duplicate_records`・`_commit_group` ほか、確かめつきの呼び出しを包むもの全部）の前に `except RunLockLostError: raise` (c) `_process_customer` は、最後のマスターの状態を書く前と、レシートなしの早い return の前に `lost` を見て、切れていたら `RunLockLostError` を上げる。
3. **テスト**: 時計が `write_cashbook_row` の中で 10 分をまたいでも「埋まった行に `reserved` の予約」が残らない（直列の道。合図が書ける限り止まらない）／1 ファイルが 10 分を超える元気な実行は止まらず最後まで書く／最後のファイルで名乗りが切れたら `done` でなく `error`、マスターに完了を書かない／`rl21` を、`CashbookClient` の中で書く要求（`values().update`・`append`・`batchUpdate`・`_sheets.batchUpdate`）を出す関数を AST で全部拾い、許した名前（名乗りのタブ・`ensure_*` とその下請け・確かめつきの公開メソッドからだけ呼ばれる下請け）以外は最初の文が `self._guard_write()` であることを見る形に／並行の道の skip・text_first の直前の合図／合図の書きの後で 10 分を過ぎた 2 つ（失敗の後・遅れた成功）／`_supersede` が書けないとき。変異: `guard()` から `heartbeat()` を外す／`except RunLockLostError: raise` を 1 つ外す／`finish` の `lost` の見方を外す／並行の skip の合図を外す。
4. **直さず記録する（Low）**: 確かめは入口ごとで、1 つの入口の中の読みの後の書きは見直さない（60 秒ほどの幅で、10 分・20 分の余裕の内）。合図が 10 分書けないまま 1 つの明細の「行→状態」の間をまたぐと、落ちたときと同じ形が残る（今ある片付けの対象）。

### 4.8 §4.7 の確かめ（Opus 5.5 xhigh、11-30、`8948d3e`）の直し（1.6 で足した）

確かめは Critical 0・High 0・Medium 1・Low 4。§4.7 の 2 つは閉じた（元気な実行は書き込みの途中で切れない／広い `except` 19 か所は全部通す・漏れなし／合図と確かめは主スレッドだけ）。

1. **合図の読みの失敗も見逃す（Medium）**: `heartbeat()` の `_read()` が失敗したら、型の名前だけログに出し、10 分を過ぎていれば `_lose`、そうでなければ書かず・時刻を新しくせずに戻る（書きの失敗と同じ扱い。10 分は 20 分の内なので安全）。確かめの中の読みが 1 回失敗しただけで、行を書いた直後の状態の更新が落ちるのを防ぐ。`RunLockLostError` にはしない（片付けの上書きを飛ばしてしまう）。
2. **切れたら書かせない（Low）**: `ensure_valid()` と `heartbeat()` の最初で `lost` なら `_lose`。
3. **最後の完了の前（Low）**: マスターの最後の状態と早い return の前は `lost` の代わりに `lock.ensure_valid()`（10 分を過ぎて書くものが無かった最後のファイルでも、完了を書かない）。
4. **テスト**: 行を書いた後の状態の更新の確かめで読みが 1 回失敗 → 結果は成功・`reserved` も `error` も残らない／読みの失敗が 10 分を超えて続く → `RunLockLostError`／最後のファイルの `_write_dual_review` の中で切れる（行を書いた後に自分の行の F を変え、61 秒進める）→ `error`・マスターは「処理中」だけ／`_commit_group` の AI ログの追記で切れる／`rl39` は時計を 61 秒進めて合図が 1 つ増えることを見る／`rl21` に「名乗りのタブの 3 つと `ensure_log_sheets_exist` は確かめを呼ばない」を戻す。変異: 1 の見逃しを外す／2 を外す／3 を `lost` に戻す。
5. **直さず記録する（前からある弱さ・この仕様の外）**: 行を書いた後に状態の更新が落ちると、片付けが `error` を付け、次の実行が同じ明細をもう 1 行に記帳することがある（`_write_item` ほか）。名乗りとは別の話で、`spec_review_amount.md` §11.3 の種と同じ。

## 5. 第 2 歩: GAS のマスターと登録（`クレカ明細自動仕訳/src/65_CashReceipts.gs`・新しいファイル）

### 5.1 マスターの「現金レシート」タブ（顧客マスターの列は足さない）

| 列 | 中身 |
|---|---|
| A | 顧客 ID（顧客マスター A 列と同じ） |
| B | 有効（true／false） |
| C | 現金レシートのフォルダ ID |
| D | 現金出納帳の ID |
| E | 年度（顧客マスター AK と同じ） |
| F | 登録者 |
| G | 登録日時 |
| H | 最後の起動の `requestId` |
| I | 最後の実行の名前（Cloud Run の execution） |
| J | 最後の起動の日時 |
| K | 状態（空／`STARTING`／`RUNNING`／`DONE`／`FAILED`／`START_FAILED`） |
| L | 結果の文（「要確認 / 成功54 / 手入力11」など） |
| M | 終わった日時 |

タブは準備の関数（§5.5）が作る。見出しが違えば、登録も起動も `CASH_TAB_INVALID` で止める。

### 5.2 スクリプトプロパティ（値はリポジトリに書かない）

| 名前 | 中身 |
|---|---|
| `CASH_TEMPLATE_INDIVIDUAL_ID` | 現金出納帳の雛形（個人） |
| `CASH_CASHBOOK_FOLDER_ID` | 作った出納帳の置き場 |
| `CASH_JOB_RESOURCE` | `projects/<P>/locations/<R>/jobs/<名前>` |
| `CASH_SERVICE_ACCOUNT_EMAIL` | ジョブを動かすサービスアカウント（準備の確かめ用） |
| `CASH_INPUT_SHEET_NAME` | 記帳するタブの名前（既定 `入力用`） |

### 5.3 関数

```
cashReadiness_()                      -> {ready, missing[]}
cashRows_()                           -> [{rowNumber, values}]（SpreadsheetApp で読む）
cashRowFor_(customerId)               -> 行 or null（2 行以上は CASH_TAB_INVALID）
cashAccountingFolder_(customer)       -> 顧客マスター D の親（親がちょうど 1 つでなければ FOLDER_STRUCTURE）
cashResolveFolder_(customer, pick)    -> READY {cashFolderId, name, monthFolders[]} / NEED_CHOICE / STOPPED
cashVerifyRequest_(request)           -> {ok, ...} 画面の要求を確かめ直す
registerCashReceipts_(request)        -> 登録（§5.4）
```

`cashResolveFolder_`: 経費の段の直下の子のうち、NFKC の名前が `/現金/` に当たるもの。1 つならそれ、0 なら `STOPPED CASH_FOLDER_NOT_FOUND`（子の名前の一覧を返す）、2 つ以上なら `NEED_CHOICE`。`pick` があるときは、直下の子に限り、型に当たらない名前でも受ける（利用者が選んだ）。顧客の D と同じフォルダ・ほかの顧客の C 列にあるフォルダは `CASH_FOLDER_IN_USE`。

### 5.4 登録の順 `registerCashReceipts_({customerId, cashFolderId})`

1. `authorizeOwner('WEBAPP:現金レシートの登録')`・`loadSettingsFromProperties()`・`cashReadiness_()`。
2. `getCustomerById`（有効な顧客だけ。個人だけ）→ `cashVerifyRequest_`（C14）。
3. 雛形の確かめ（C9）: 現金の雛形 ≠ クレカのプロファイルの雛形・顧客マスター F 列のどれとも違う／置き場 ≠ クレカの雛形の親／雛形に `CASH_INPUT_SHEET_NAME` のタブがある。
4. `withScriptLock_` の中で:
   1. タブを読み直す。その顧客の行があり、C が同じ・D が入っていて・B が true なら `{ok:true, alreadyRegistered:true}`。C が違えば `CASH_ALREADY_REGISTERED`。
   2. **監査を先に**（`CASH_REGISTER`。書けなければ何もしない＝C8）。
   3. 行が無ければ、B=false・D 空で 1 行書いて読み返す（RAW）。
   4. 出納帳の名前は `<顧客名>_現金出納帳_<年度>`。置き場に同じ名前のファイルが 0 なら雛形を写す（`Drive.Files.copy`、親＝置き場）、1 つならそれを使う（押し直し・再送）、2 つ以上は `CASHBOOK_AMBIGUOUS` で止める（C10）。
   5. 写しを開き、記帳するタブがあることを確かめる。
   6. D を書いて読み返し、最後に B だけ true にして読み返す。
5. 失敗は `{ok:false, code}`（例外にしない）。失敗の監査を 1 行足す。

**出納帳の共有**: 置き場（利用者が 11-30 に指定）の今ある出納帳は 1 冊ずつ共有されている（フォルダの共有を受け継いでいるとは限らない）。そこで手順 5 の後に、作った出納帳の編集者にサービスアカウント（`CASH_SERVICE_ACCOUNT_EMAIL`）が居るかを見て、居なければ足す（`file.addEditor`）。足したことは監査に残す。足せなければ `CASHBOOK_SHARE_FAILED` で止め、B は false のまま（押し直しで続きから）。**共有を足すのはこの 1 冊だけ**で、置き場のフォルダ・レシートのフォルダ・ほかのファイルの共有には触らない。

レシートのフォルダの共有は変えない。サービスアカウントが編集できるかは下調べが見て知らせるだけ（§12 の問い 2）。

### 5.5 準備の関数 `opsPrepareCashReceipts(options, apply)`

既定は見るだけ。`apply === true` で書く。引数で ID を受け、プロパティへ入れる（`opsPrepareCustomerRegistration` と同じ流儀）。報告するもの: タブの有無／雛形の名前・タブの一覧・「取込用」の見出しの列数（中身は読まない）／置き場の中の本数／置き場と雛形にサービスアカウントの共有があるか／クレカの雛形・置き場とぶつからないか（C9）／`CASH_JOB_RESOURCE` の形。

### 5.6 第 2 歩のテスト（`test/cash-receipts.test.js`、`cash N`）

`cash 1〜24`: 準備の不足／オーナー以外は拒む／経費の段の外の ID を拒む（C14）／型に当たる子が 0・1・2／ほかの顧客が使うフォルダ／雛形がクレカと同じなら止める・置き場が同じなら止める（C9）／監査が書けなければ写さない・書かない（C8）／押し直しで 2 冊目を作らない・同じ名前が 2 つなら止める（C10）／B は読み返しの後にだけ true／RAW／顧客マスターの行に 1 マスも書かない（C12）／見出しの違うタブで止まる。変異 `K1〜K10`（確かめの条件を 1 つずつ外す）。

### 5.7 細部（1.7 で足した。今のコードに合わせた Claude の判断。決定は変えていない）

1. **第 2 歩で変えるファイル**: 新しい `src/65_CashReceipts.gs`・`src/06_ErrorCatalog.gs`（コードを足すだけ）・新しい `test/cash-receipts.test.js`・`test/gas-stubs.js`（足すだけ。今ある偽物の動きを変えない）・テストの一覧に 1 行。`80_WebApp.gs`・`81_WebAppUi.html`・`appsscript.json`・`00_Config.gs` は第 2 歩では触らない。
2. **定数**（`65_CashReceipts.gs` の中。`CONFIG` には足さない）: `CASH_SHEET_NAME_ = '現金レシート'`／`CASH_HEADERS_`＝§5.1 の 13 列の見出し（`顧客ID`・`有効`・`現金フォルダID`・`出納帳ID`・`年度`・`登録者`・`登録日時`・`requestId`・`execution`・`起動日時`・`状態`・`結果`・`終了日時`）／`CASH_PROPERTIES_`＝§5.2 の 5 つの名前／`CASH_DATA_START_ROW_ = 5`（ジョブの `cashbook_data_start_row` の既定と同じ）／`CASH_LOG_TABS_ = ['処理管理', 'AI詳細ログ']`／`CASH_ID_PATTERN_ = /^[A-Za-z0-9_-]{10,100}$/`。プロパティは `cashProperty_(name)`（前後の空白を落とした文字列。無ければ空）で読む。
3. **`59_CustomerRegistration.gs` の関数は呼ぶだけ**（`registrationNfkc_`・`registrationTrim_`・`registrationChildren_`・`registrationFileParent_`・`registrationProfile_` など。中身は変えない）。クレカの雛形の ID は、プロファイル 2 つ（個人・法人。`REGISTRATION_KEY_PROPERTIES_` の `PROFILE`・`PROFILE_CORPORATE`）の `templateId` と、顧客マスター F 列の全部。プロファイルが読めないときは `CASH_TEMPLATE_CONFLICT`（fail-closed）。
4. **読みと書き**: タブの読み（`cashRows_`）は `SpreadsheetApp`（`getDataRange().getValues()` 1 回。C11）。書きは `Sheets.Spreadsheets.Values.update`・`valueInputOption: 'RAW'`。書いた後の読み返しは Sheets API（`UNFORMATTED_VALUE`。`registerCustomer_` と同じ流儀。同じ実行の中で `SpreadsheetApp` の読みが古いことがあるため）。登録はまれなので読取の上限には効かない。
5. **雛形が空かの確かめ（C15）** `cashTemplateClean_(spreadsheet, inputSheetName) -> {clean, logRows: {処理管理: n, AI詳細ログ: n}, inputRows: n}`: `CASH_LOG_TABS_` のタブは `getLastRow() - 1`（タブが無ければ 0）、記帳するタブは `CASH_DATA_START_ROW_` から下の A〜C に値のある行の数。どれかが 0 より大きければ `clean=false` → 登録は `CASH_TEMPLATE_NOT_CLEAN`。セルの中身は返さない（数だけ）。§5.4 の手順 3 に入る。押し直しで今ある出納帳を使う道（手順 4.4 の「1 つ」）では確かめない。
6. **個人だけ**: 顧客の種別が個人でなければ `CASH_CORPORATE_UNSUPPORTED`。E 列と出納帳の名前の年度は、顧客マスター AK の値。
7. **途中で止まった登録の続き**（§5.4 の 4.1 を細かく）: その顧客の行があり C が要求と同じで B が true でない → 行は書き足さず、D が空なら手順 4.4 から、D が入っていれば、そのファイルが置き場の直下にあり名前が合うことを確かめて手順 5（共有）から続ける。合わなければ `CASHBOOK_AMBIGUOUS`。
8. **監査**: 型は `CASH_REGISTER`（`targetType: 'CUSTOMER'`・`reason: 'WEBAPP'`、失敗は `'WEBAPP_FAILED'`、共有を足す前に `reason: 'SHARE_ADD'` の 1 行）。`appendAuditRowsUnlocked_` を `withScriptLock_` の中で呼び、例外は `REQUIRED_LOG_WRITE_FAILED`（`registerCustomer_` と同じ）。監査が書けなければ、行も・写しも・共有も・プロパティも書かない（C8）。
9. **コード**（`06_ErrorCatalog.gs` に今ある形で足す）: `CASH_NOT_READY`・`CASH_TAB_INVALID`・`CASH_FOLDER_NOT_FOUND`・`CASH_FOLDER_OUTSIDE`（C14）・`CASH_FOLDER_IN_USE`・`CASH_ALREADY_REGISTERED`・`CASH_TEMPLATE_CONFLICT`（C9）・`CASH_TEMPLATE_NOT_CLEAN`（C15）・`CASH_TEMPLATE_TAB_MISSING`・`CASH_CORPORATE_UNSUPPORTED`・`CASHBOOK_AMBIGUOUS`・`CASHBOOK_SHARE_FAILED`。今あるコード（`WRITE_VERIFY_FAILED`・`REQUIRED_LOG_WRITE_FAILED`・`FOLDER_STRUCTURE`）はそのまま使う。
10. **`cashVerifyRequest_`**: `customerId` は文字列、`cashFolderId` は `CASH_ID_PATTERN_`。フォルダは、要求の ID を開くのでなく、経費の段の直下の子を列挙して ID が同じものを探す（無ければ `CASH_FOLDER_OUTSIDE`）。顧客の D と同じ・「現金レシート」タブのほかの顧客の C にある → `CASH_FOLDER_IN_USE`。
11. **準備の関数の細部**（§5.5）: `options` は `{templateId, cashbookFolderId, jobResource, serviceAccountEmail, inputSheetName}`。項目ごとの `plan` は `ALREADY_SET`（同じ値が入っている）・`SET`（空なので入れる）・`CONFLICT`（別の値が入っている・形が違う・開けない）、タブは `EXISTS`・`CREATE`・`INVALID`。`jobResource` の形は `^projects/[^/]+/locations/[^/]+/jobs/[^/]+$`。`apply === true` でも、`CONFLICT`・`INVALID` が 1 つでもある・C9 に当たる・雛形が空でない（C15）なら何も書かず `stoppedBy` に理由。書く前に監査 1 行（型 `CASH_PREPARE`）。報告に ID とメールアドレスは入れない（名前・数・真偽だけ）。`report.manualChecks` に `SAME_FOLDER_IN_MENU_MASTER`（§4.6 の 9。今のメニューのマスターに同じレシートのフォルダが残っていないかは、システムは見ない＝利用者が確かめる）を必ず入れる。
12. **`clasp run-function` からの入口**（画面は第 4 歩なので、第 2 歩の確かめ用。どちらも中で `authorizeOwner` を通る）: `opsCashResolveFolder(customerId)`（見るだけ。`cashResolveFolder_` の結果から ID を除いた報告）・`opsRegisterCashReceipts(customerId, cashFolderId)`（`cashFolderId` が空なら `cashResolveFolder_` が `READY` のときだけその 1 つを使う）。
13. **テストに足す**（`cash 25〜34`）: 雛形に記録が残っていれば写さない（C15。処理管理・AI詳細ログ・入力用の 3 通り）／法人は拒む／途中で止まった登録の続き 2 通り（D 空・D あり）で 2 冊目を作らない／共有: サービスアカウントが居れば足さない・居なければ監査の後に足す・足せなければ `CASHBOOK_SHARE_FAILED` で B は false／準備の `apply` は `CONFLICT` があれば 0 書き込み／報告に ID・メールアドレスが出ない／`manualChecks` がある。変異に足す `K11`（C15 を外す）・`K12`（共有の前の監査を外す）。

### 5.8 監査（Opus 5.5 xhigh、11-30、`b606668`）の直し（1.8 で足した）

監査は Critical 0・High 1・Medium 3・Low 7。C7・C8・C12・C13・C14・「B は最後」・RAW は満たしている。弱いのは、登録が重なったときと、同じ名前のファイルの引き継ぎ。

1. **ロックの中は Sheets API で読み直す（High）**: `SpreadsheetApp` の読みは、ほかの実行が書いた行を見せないことがある（K-W24）。後から来た登録が古い表を見て同じ行番号を選び、別の顧客の行を上書きする。直し: `cashRowsFresh_()` を足す＝`'現金レシート'!A:M` を `registrationValuesGet_`（`UNFORMATTED_VALUE`）で 1 回読み、見出しを確かめ、`{rows, rowCount}` を返す（`rowCount` は返ってきた行の数）。`cashRegisterLocked_` はこれで (a) その顧客の行を探す (b) 新しい行の番号を `rowCount + 1` にする (c) **ほかの顧客の C に同じフォルダが無いかをもう一度見る**（あれば `CASH_FOLDER_IN_USE`。何も書かない）。行を書いた後は A:A を読み、その顧客の ID がちょうど 1 つで、それが書いた行であることを確かめる（違えば `WRITE_VERIFY_FAILED`）。`cashRows_`（`SpreadsheetApp`）は、ロックの外の下調べと第 3 歩の状態（C11）にだけ使う。§5.7 の 4 はこう読み替える。
2. **引き継ぐのは、この登録が作った出納帳だけ（Medium）**: 写すとき `Drive.Files.copy` の resource に `appProperties: {cashCustomerId: <顧客 ID>}` を付ける。置き場の同じ名前のファイルは、ごみ箱のもの（`trashed`）と Google スプレッドシートでないものを数えず、残りのうち **印がこの顧客 ID と同じもの**だけを引き継ぐ。印の無い（または別の顧客の）同じ名前のファイルが 1 つでもあれば `CASHBOOK_AMBIGUOUS` で止める（手で作った出納帳を黙って使わない＝§12.1 の「引き継ぐ入口は作らない」）。D が入っている続き（§5.7 の 7）でも、同じ確かめ（ごみ箱でない・印が合う）をする。一覧は `Drive.Files.list`（`q` に親・名前・`trashed = false`、`fields` に `id, name, mimeType, appProperties`。今ある呼び方に合わせる）。
3. **タブを作った後に flush（Medium）**: `opsPrepareCashReceipts` は `insertSheet`・`ensureSheetWidth_` の後、見出しを書く前に `SpreadsheetApp.flush()`（`47_FreeeCardNames.gs`・`48_TaxCategory.gs` と同じ）。順は 監査 → タブ（作って見出しを書き、読み返して確かめる）→ プロパティ。
4. **コードは隠さない（Medium）**: `ERROR_CATALOG` の 12 個はふつうの項目として足す（列挙しない形はやめる。`work/spec_partner_master.md` で前に退けた形）。`test/phase0.test.js` のコードの一覧に足し、数を変える（下の 5 の 1 個と合わせて 13 個・61 → 74）。`design_document.md` のエラーの表にも足す（前例: `spec_txlog_destination` 1.2・`spec_partner_master` 1.1）。§5.7 の 1 の「テストは足すだけ」は、この 1 か所だけ外す（Claude の判断。利用者に報告する）。
5. **Low のうち直すもの**: ロックの中の雛形の確かめ（C9・C15）は行を書く**前**に（止まったとき B=false の行を残さない）／ロックの前の雛形の確かめは外し、C9 だけ残す（引き継ぐ道で、汚れた雛形に止められない）／失敗のコードを合わせる＝写しの失敗・置き場が読めないは `CASHBOOK_COPY_FAILED`（新しいコード。合わせて 13 個・数は 74）、出納帳が開けないは `CASHBOOK_AMBIGUOUS` のまま、`opsRegisterCashReceipts` の `NEED_CHOICE` は `{ok:false, code:'CASH_FOLDER_CHOICE', choices}`（コードは返す値だけ・カタログには足さない）。
6. **テスト**（`cash 38〜`）: ロックの前の `SpreadsheetApp` の読みが古い（ほかの顧客の行が見えない）ときでも、その行を上書きせず次の行に書く（偽物に「`SpreadsheetApp` の読みだけ古い」仕掛けを足す）／同じ顧客の行が古い読みで見えなくても 2 行目を作らず・2 冊目を作らない／ロックの中でほかの顧客が同じフォルダを取っていたら 0 書き込み／ごみ箱の同じ名前は数えない／印の無い同じ名前は `CASHBOOK_AMBIGUOUS`／別の顧客の印も同じ／写しに印が付く／`cash 12` は `addEditor` の相手が D のファイルであることも見る／監査の後の失敗で `WEBAPP_FAILED` の 1 行／`alreadyRegistered` は監査も書き込みも 0／`Drive.Files.copy` が失敗 → 押し直しで 1 冊／雛形で止まったとき行が残らない。変異 `K13`（ロックの中を `cashRows_` に戻す）・`K14`（印の確かめを外す）・`K15`（ごみ箱を数える）・`K16`（A:A の確かめを外す）。
7. **直さず記録する（Low）**: C9 の確かめは顧客マスター F の数だけ Drive を呼ぶ（ロックの中でも 1 回。登録はまれ）。読めない F が 1 つあると全部の現金の登録が止まる（fail-closed）／準備の監査は入れたプロパティの名前までは残さない・準備はロックを取らない／ロックと監査の前の失敗は監査に残らない（`registerCustomer_` と同じ）／`opsPrepareCashReceipts` は `authorizeOwner` を通らない（今の準備の関数と同じ流儀。K-W1 でスタッフに開くときに見直す）／`flush` の漏れと Drive の一覧の遅れは偽物では確かめられない＝本番の準備と登録の試しで見る。

### 5.9 §5.8 の確かめ（Opus 5.5 xhigh、11-30、`cb39f83`）と、直さず記録するもの

確かめは Critical 0・High 0・Medium 0・Low 4。前の 9 つ（H1・M1〜M3・L1〜L3・テスト 2 つ）は全部閉じた。新しい偽物の仕掛けは使うと決めたテストだけに効き、`cash 38〜51` は空振りなし。Low は直さず記録し、第 3 歩の依頼に入れる。

1. ロックの中の読み（`cashRowsFresh_`）に `sheetsReadWithRetry_` が無く、API の一時の失敗が `CASH_TAB_INVALID` と出る（何も書かない＝安全側。原因の見え方だけ違う）。
2. `cashNamedSheetFiles_` に `corpora: 'allDrives'` と送り直しが無い（マイドライブでは効かない。置き場が共有ドライブなら見直す）。
3. 準備でタブを作った後に見出しの書き込みが落ちると、見出しの無いタブが残り、手で消すまで `CASH_TAB_INVALID`（flush を入れたので起こりにくい。プロパティは書かれない）。読み返しが合わないとき `applied:false`・`changes:1` と出る。
4. 印（`appProperties`）は書いたアプリにしか見えない。`clasp run-function` で作った写しの印が Web アプリから見えるかは未確認（見えなければ `CASHBOOK_AMBIGUOUS` で止まる＝安全側）。**§9 の 3 の試しでは、登録の押し直しを同じ入口から 1 回して確かめる。**
5. テストの抜け 2 つ: 行があり D が空のとき、汚れた雛形でも印のある出納帳を引き継げる（コードは正しい）／準備の見出しの読み返しが合わないときの早い戻り。

## 6. 第 3 歩: 起動と状態（GAS、`65_CashReceipts.gs`・`80_WebApp.gs`・`appsscript.json`）

### 6.1 権限

`appsscript.json` の `oauthScopes` に 2 つ足す: `https://www.googleapis.com/auth/script.external_request`・`https://www.googleapis.com/auth/cloud-platform`。

- 反映の後、オーナーは Web アプリを開いたときに**もう一度許可**が要る。`clasp run-function` の runner も**ログインし直し**。
- オーナーのアカウントに、ジョブを環境変数つきで実行する権限（`run.jobs.runWithOverrides`）が要る。GAS に結び付いた GCP プロジェクトで Cloud Run Admin API が有効であること。
- **起動の形は、今のメニューの Apps Script（リポジトリの外。11-30 に Claude が読んだ）と同じにする**: `POST https://run.googleapis.com/v2/projects/<P>/locations/<R>/jobs/<名前>:run`、本文 `{overrides: {containerOverrides: [{env: [{name, value}, …]}]}}`、`Authorization: Bearer` に `ScriptApp.getOAuthToken()`、`UrlFetchApp.fetch`（`muteHttpExceptions: true`）。今のメニューはこの形で本番の起動ができている（渡しているのは `RUN_MODE`・`TARGET_SCOPE`・`TARGET_ROW`）。
- **公式の文書で確かめたもの（2026-11-30。Web 版 ChatGPT の調べを、Claude が Google の公式ページを開いて照らした。細部は §6.7）**: `jobs.run` の返事は `Operation`／`overrides` を付けるには `run.jobs.runWithOverrides` が要る／スコープは `cloud-platform` だけ／`env` は今ある環境変数に混ぜられる／終わりの見分けは `conditions` の `Completed` と `completionTime`。
- **公式の文書では決まらないもの（第 3 歩の本番の試しで確かめる。§6.7 の 5）**: 返事の `metadata.name` に execution の名前が最初から入っているか／Web アプリの GAS に結び付いた GCP プロジェクトのままで呼べるか（今のメニューは別の Apps Script で、そちらは呼べている）／コンテナ名を省いたときの相手。

### 6.2 関数

```
cashRunApi_(method, path, body)       -> {status, json}（UrlFetchApp・muteHttpExceptions。本文はログにも画面にも出さない）
cashExecutionState_(executionName)    -> 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'UNKNOWN'
cashOverview_(customer, row)          -> {未記帳の本数, 対象外の本数, 月フォルダごとの本数, 出納帳の URL, 最後の結果}
startCashRun_(customerId)             -> 起動（§6.3）
cashStatus_(customerId)               -> 状態（§6.4）
```

`cashOverview_`: 現金レシートのフォルダを下へたどる（フォルダ 100・ファイル 3000 まで。超えたら「多すぎて数えられません」）。数えるのは画像（JPG・PNG）と PDF で、名前の頭が `[済]`・`【済】`・`【重複】` でないもの。ショートカットはたどらない（ジョブと同じ）。HEIC などは「対象外」に数える。ファイルは開かない・書かない。

### 6.3 起動の順 `startCashRun_(customerId)`

1. `authorizeOwner('WEBAPP:現金レシートの記帳')`・設定の読み込み・`cashReadiness_()`。
2. `withScriptLock_` の中で:
   1. 行を読み直す（B が true・C・D あり）。
   2. K が `RUNNING`: I の実行を `cashExecutionState_` で聞く。`RUNNING`・`UNKNOWN` なら `CASH_ALREADY_RUNNING` で拒む（C6）。終わっていれば §6.4 の締めをしてから進む。
   3. K が `STARTING`: J から 10 分以内なら拒む。過ぎていれば `START_FAILED` 扱いで進む（ジョブの側の止め C1 が最後の守り）。
   4. `requestId`＝`Utilities.getUuid()`。**監査を先に**（`CASH_RUN_START`。顧客 ID・`requestId` だけ）。
   5. H・J・K=`STARTING` を書いて読み返す。
   6. `jobs.run` を呼ぶ。環境変数は `RUN_MODE=prod`・`TARGET_SCOPE=direct`・`TARGET_FOLDER_ID`（C 列）・`TARGET_CASHBOOK_ID`（D 列）・`TARGET_LABEL`（顧客 ID）・`RUN_REQUEST_ID`。ジョブ名はプロパティから（C7）。
   7. 200 番台で execution の名前が取れたら I・K=`RUNNING`。そうでなければ K=`START_FAILED`・L にコード（HTTP の番号だけ）。
3. `CacheService` に `{customerId → execution, requestId}` を 1 時間（状態を聞くとき Sheets を読まないため）。

### 6.4 状態 `cashStatus_(customerId)`

1. `authorize`（今の一覧と同じ権限）。`CacheService` から execution を引く。無ければ行を 1 回読む（SpreadsheetApp）。
2. `cashExecutionState_`。`RUNNING` なら `{state:'RUNNING', startedAt}` を返すだけ（**Sheets API を呼ばない**＝C11）。
3. 終わっていたら締め（`withScriptLock_`）: 出納帳の「実行状況」タブを 1 回読み、C 列が自分の `requestId` の行を探す。
   - `done` → K=`DONE`・L=`summary`
   - `yielded` → K=`FAILED`・L=「他の実行が記帳中でした」
   - `error`・行が無い・実行が `FAILED` → K=`FAILED`・L=「記帳できませんでした」
4. 締めは 1 回だけ（K が `RUNNING` の行にだけ書く）。キャッシュを消す。

### 6.5 Web アプリの入口（`80_WebApp.gs`）

`webAppCashRegistrationInspect(customerId, pick)`・`webAppRegisterCashReceipts(request)`・`webAppCashOverview(customerId)`・`webAppStartCashRun(customerId)`・`webAppCashStatus(customerId)`。どれも `webAppInvoke_` の中。`webAppBootstrap` の顧客に `cash: {registered, state}` を足す（「現金レシート」タブを 1 回読む。タブが無ければ全員 `registered:false`＝今の画面のまま動く）。

### 6.6 第 3 歩のテスト（`cashrun N`）

`cashrun 1〜22`: 記帳中は拒む・状態が聞けないときも拒む（C6）／`STARTING` の 10 分／監査が書けなければ `jobs.run` を呼ばない（C8）／送る環境変数は 6 つちょうどで、値は行から（画面の値を使わない＝C7）／200 以外は `START_FAILED`・本文を返さない（C13）／`RUNNING` の間 Sheets API の呼び出し 0（C11）／締めは 1 回・`requestId` の違う行を拾わない／`yielded`・行なし・`FAILED` の文／オーナー以外は起動できない／タブが無いときの bootstrap は今と同じ形に `cash` が足されるだけ（C12）／数え方（頭の印・型・上限・ショートカット）。変異 `S1〜S10`。

### 6.7 Cloud Run Admin API の形（1.3 で足した。公式の文書で確かめたもの）

出どころ（どれも `docs.cloud.google.com/run/docs/reference/…`、2026-11-30 に読んだ）: `rest/v2/projects.locations.jobs/run`（最終更新 2025-07-09）・`rest/v2/projects.locations.jobs.executions`（2026-02-10）・`rest/v2/Condition`（2026-08-25）・`rpc/google.cloud.run.v2`・`iam/roles`。

1. **`jobs.run` の返事**: 「If successful, the response body contains an instance of Operation.」。一番上の `name` は Operation の名前で、execution の名前ではない。`metadata` の型と、最初の返事に `metadata.name` が入るかは**文書に書かれていない**。
   - `cashRunApi_` の返事から execution の名前を取る順: `metadata.name` → `response.name`。どちらも `^projects/[^/]+/locations/[^/]+/jobs/[^/]+/executions/[^/]+$` に当たり、かつ `CASH_JOB_RESOURCE + '/executions/'` で始まるものだけを使う。
   - 取れなかったが 200 番台で Operation の `name` があるとき: I 列に Operation の名前を入れ、K=`RUNNING`（ジョブは動き出している）。`cashExecutionState_` は I が `/operations/` を含むとき、先に `GET v2/<operation>` を 1 回呼んで同じ順で名前を探し、取れたら I を書き換える。取れない間は `UNKNOWN`（＝§6.3 で起動を拒む）。
   - 通信の例外・返事が読めないときに `jobs.run` を**送り直さない**（届いていれば 2 つ目の実行になる）。K=`START_FAILED` にはせず `STARTING` のまま残し、10 分の止め（§6.3 の 3）とジョブの側の止め（C1）に任せる。L に「起動の返事が受け取れませんでした」。
2. **終わりの見分け `cashExecutionState_`**（`executions.get` の返事）:
   - `conditions` のうち `type === 'Completed'` のものを見る。`state === 'CONDITION_SUCCEEDED'` → `SUCCEEDED`。`state === 'CONDITION_FAILED'` → `FAILED`（`executionReason` が `CANCELLED` でも `FAILED` に入れる。画面からは取り消さない）。
   - `Completed` が無い・終わりの状態でないとき: `completionTime` があれば、`succeededCount === taskCount`（1 以上）なら `SUCCEEDED`、そうでなければ `FAILED`。`completionTime` が無ければ `RUNNING`。
   - `runningCount === 0` や `reconciling === false` だけでは終わりにしない（始まる前・再試行の待ちでも 0 になる）。
   - 200 番台以外・返事が読めない → `UNKNOWN`。
   - `retriedCount`・`failedCount` は「試した回数」でなく「その状態になったタスクの数」。再試行で成功した実行は `succeededCount` 1・`failedCount` 0 になるはず（文書の定義からの推し量り。実測ではない）。
3. **権限**: 環境変数つきの起動は `run.jobs.runWithOverrides`（「Authorization requires the following IAM permission on the specified resource overrides」）。状態は `run.executions.get`、Operation を聞くなら `run.operations.get`。`roles/run.jobsExecutorWithOverrides` は `run.executions.cancel`・`run.jobs.run`・`run.jobs.runWithOverrides` だけで、**状態を読む権限が入っていない**。オーナーのアカウントがプロジェクトのオーナーや編集者なら足りる。足りないときは 403 で分かる（`opsPrepareCashReceipts` の見るだけの報告に、`GET v2/<ジョブ>` が 200 かを足す）。
4. **スコープ**: `jobs.run`・`executions.get` とも `https://www.googleapis.com/auth/cloud-platform` だけが載っている。`UrlFetchApp` は `script.external_request`。`appsscript.json` に `oauthScopes` を書いているプロジェクトでは、書いたものだけが使われるので、今ある並びに 2 つを**足す**（置き換えない）。
5. **本番の試しで確かめるもの**（第 3 歩の `clasp push` の後、画面を作る前に `clasp run-function` で）: (a) 最初の返事の `metadata.name` (b) Web アプリの GAS のプロジェクトのままで 200 が返るか。API が有効でないという 403 なら、その文に出るプロジェクトで Cloud Run Admin API を有効にする（利用者の操作） (c) 今のメニューと同じくコンテナ名を省いて通るか。通らなければ、準備の関数がジョブの `template.template.containers[0].name` を読んでプロパティに持つ。
6. **`env` の混ぜ方**: 「Will be merged with existing env for override.」＝送った 6 つだけが変わり、ほか（`READ_WORKERS` など）はジョブの設定のまま。ジョブそのものの設定は変わらない。

### 6.8 細部（2.0 で足した。今のコードに合わせた Claude の判断。決定は変えていない）

§6.1〜§6.7 と食い違うところは、この節を正とする。

1. **第 3 歩で変えるファイル**: 新しい `src/66_CashRun.gs`（起動・状態・数え。`65_CashReceipts.gs` は 1100 行を超えたので分ける）／`src/65_CashReceipts.gs`（下の 14 だけ）／`src/80_WebApp.gs`（入口 5 つと bootstrap の `cash`。足すだけ）／`src/appsscript.json`（`oauthScopes` の最後に §6.1 の 2 つを足す。今ある 5 つは順も文字も変えない）／`src/06_ErrorCatalog.gs`（コード 4 つ）／`design_document.md` のエラーの表／新しい `test/cash-run.test.js`／`test/gas-stubs.js`・`test/gas-harness.js`（足すだけ）／`test/phase0.test.js`（コードの数 74 → 78 と一覧だけ）。`81_WebAppUi.html` は第 4 歩なので触らない。
2. **定数**（`66_CashRun.gs`）: `CASH_RUN_API_BASE_ = 'https://run.googleapis.com/v2/'`／`CASH_RUN_STATUS_TAB_ = '実行状況'`／`CASH_RUN_STATUS_HEADERS_`＝`claimId`・`execution`・`requestId`・`startedAt`・`heartbeatAt`・`state`・`summary`・`finishedAt`（ジョブの `RUN_LOCK_HEADERS` と同じ）／`CASH_RUN_STARTING_TTL_MS_ = 600000`／`CASH_RUN_CACHE_PREFIX_ = 'CASH_RUN_V1_'`・`CASH_RUN_CACHE_SECONDS_ = 3600`／`CASH_RUN_REQUEST_ID_PATTERN_ = /^[0-9a-f-]{36}$/`・`CASH_RUN_LABEL_PATTERN_ = /^[A-Za-z0-9_-]{0,40}$/`（ジョブの `config.py` と同じ）／`CASH_RUN_EXECUTION_PATTERN_ = /^projects\/[^\/]+\/locations\/[^\/]+\/jobs\/[^\/]+\/executions\/[^\/]+$/`／`CASH_RUN_OPERATION_PATTERN_ = /^projects\/[^\/]+\/locations\/[^\/]+\/operations\/[^\/]+$/`／`CASH_RUN_SHORT_NAME_PATTERN_ = /^[a-z0-9][a-z0-9-]{0,62}$/`／数えの上限 `CASH_OVERVIEW_MAX_FOLDERS_ = 100`・`CASH_OVERVIEW_MAX_FILES_ = 3000`／`CASH_OVERVIEW_MIMES_`＝`image/jpeg`・`image/png`・`application/pdf`／`CASH_OVERVIEW_DONE_PREFIXES_`＝`[済]`・`【済】`・`【重複】`／`CASH_RUN_OPERATION_`＝`START: 'WEBAPP:現金レシートの記帳'`・`STATUS: 'WEBAPP:現金レシートの状態'`・`OVERVIEW: 'WEBAPP:現金レシートの一覧'`・`START_OPS: 'OPS:現金レシートの記帳'`。今の時刻は `apiClockNow_()`（テストで差し替えられる）、書く時刻は `nowIso_()`。
3. **コード**（`ERROR_CATALOG` にふつうの項目として足す。`phase0.test.js` は 74 → 78）: `CASH_NOT_REGISTERED`（現金レシートが登録されていない・無効）／`CASH_ALREADY_RUNNING`（起動中・記帳中、または状態が確かめられない＝C6）／`CASH_START_FAILED`（起動が拒まれた。HTTP の番号だけ持つ）／`CASH_START_UNCONFIRMED`（起動の返事が受け取れなかった・読めなかった）。
4. **`cashRunApi_(method, path, body) -> {status, json}`**: `UrlFetchApp.fetch(CASH_RUN_API_BASE_ + path, {method, contentType: 'application/json', headers: {Authorization: 'Bearer ' + ScriptApp.getOAuthToken()}, payload: body があるときだけ JSON, muteHttpExceptions: true})`。`status` は `getResponseCode()`、`json` は本文を `JSON.parse` したもの（空・読めないときは `null`）。`fetch` が投げたら `{status: 0, json: null}`（例外にしない）。**トークン・本文・URL を `Logger`・`console`・例外・返す値（`json` を除く）・監査に出さない**。`path` は呼ぶ側が `CASH_JOB_RESOURCE`（プロパティ）か、型と頭を確かめた execution／operation の名前からだけ作る。
5. **`cashExecutionNameFrom_(json, jobResource) -> string`**: §6.7 の 1 の順（`metadata.name` → `response.name`）。`CASH_RUN_EXECUTION_PATTERN_` に当たり、かつ `jobResource + '/executions/'` で始まるものだけ。無ければ空。
6. **`cashExecutionState_(name, jobResource) -> {state, executionName}`**（§6.2 の形を広げた）:
   - `name` が execution の型で `jobResource + '/executions/'` で始まる → `GET <name>` → §6.7 の 2 で `RUNNING`／`SUCCEEDED`／`FAILED`／`UNKNOWN`。
   - `name` が operation の型で、`jobResource` の `projects/<P>/locations/<R>/` で始まる → `GET <name>` を 1 回 → `cashExecutionNameFrom_` で取れたら、続けて上の `GET` を 1 回して、その状態と `executionName`（書き換え用）を返す。取れなければ `UNKNOWN`。
   - どちらでもない（空・別のジョブ・別のプロジェクト）→ **API を呼ばずに** `UNKNOWN`。
7. **起動 `startCashRun_(customerId, operation) -> {ok, ...}`**（§6.3 を細かく。失敗は `{ok:false, code}` で返し例外にしない。監査が書けないときだけ `REQUIRED_LOG_WRITE_FAILED` を投げる）:
   1. `auth = authorizeOwner(operation || CASH_RUN_OPERATION_.START)`・`loadSettingsFromProperties()`・`cashReadiness_()`（足りなければ `CASH_NOT_READY`）。`jobResource = cashProperty_(CASH_PROPERTIES_.JOB_RESOURCE)`。
   2. `getCustomerById`（投げたら `CASH_NOT_REGISTERED`）。有効でない → `CASH_NOT_REGISTERED`。個人でない → `CASH_CORPORATE_UNSUPPORTED`。
   3. `withScriptLock_` の中（関数 `cashStartLocked_(auth, customer, jobResource)`）:
      1. `cashRowsFresh_()`（Sheets API。投げたら `CASH_TAB_INVALID`）。その顧客の行が 0 → `CASH_NOT_REGISTERED`、2 以上 → `CASH_TAB_INVALID`。B が true でない・C か D が `CASH_ID_PATTERN_` に当たらない → `CASH_NOT_REGISTERED`。
      2. **C と D を確かめ直す（C7・C14）**: `cashVerifyRequest_({customerId, cashFolderId: C})` が `ok` でなければそのコード。D は `cashFileParent_(D)` が `CASH_CASHBOOK_FOLDER_ID` と同じでなければ `CASHBOOK_AMBIGUOUS`（開けないときも）。
      3. K が `RUNNING`: `cashExecutionState_(I, jobResource)`。`RUNNING`・`UNKNOWN` → `CASH_ALREADY_RUNNING`（何も書かない）。`SUCCEEDED`・`FAILED` → 下の 9 の締め（`cashFinalizeLocked_`）をしてから進む。締めが書けなければ `CASH_ALREADY_RUNNING`。
      4. K が `STARTING`: J を `new Date(J).getTime()` で読み、`apiClockNow_() - J < CASH_RUN_STARTING_TTL_MS_` なら `CASH_ALREADY_RUNNING`。過ぎている・J が読めない → 進む（ジョブの側の止め C1 が最後の守り）。
      5. `requestId = Utilities.getUuid()`（小文字にし、`CASH_RUN_REQUEST_ID_PATTERN_` に当たらなければ `CASH_START_FAILED`・何も書かない）。
      6. **監査を先に**（`appendAuditRowsUnlocked_`、型 `CASH_RUN_START`・`targetType: 'CUSTOMER'`・`after: {requestId}`・`reason: 'WEBAPP'`、続けて `SpreadsheetApp.flush()`。書けなければ `REQUIRED_LOG_WRITE_FAILED` を投げ、行も書かず `fetch` も呼ばない＝C8）。
      7. `cashWriteValues_` で H〜M を 1 回で書く: `[requestId, '', nowIso_(), 'STARTING', '', '']`。`cashReadValues_` で H・K を読み返し、合わなければ `WRITE_VERIFY_FAILED`（`fetch` を呼ばない）。
      8. `cashRunApi_('post', jobResource + ':run', {overrides: {containerOverrides: [{env: [...]}]}})`。`env` は**この 6 つちょうど・この順**: `RUN_MODE=prod`・`TARGET_SCOPE=direct`・`TARGET_FOLDER_ID`（C）・`TARGET_CASHBOOK_ID`（D）・`TARGET_LABEL`（顧客 ID が `CASH_RUN_LABEL_PATTERN_` に当たればそれ、当たらなければ空文字）・`RUN_REQUEST_ID`。**`fetch` は 1 回だけ。どの結果でも送り直さない。**
      9. 結果:
         - 200 番台で execution の名前が取れた → I=名前・K=`RUNNING` を書く → `{ok:true, state:'RUNNING', startedAt}`。
         - 200 番台で execution は取れないが、`json.name` が operation の型（下の 6 の頭の確かめも通る）→ I=その名前・K=`RUNNING` → 同じく `ok:true`。
         - 200 番台だがどちらも取れない、または `status === 0`（通信の例外）→ K は `STARTING` のまま、L=「起動の返事が受け取れませんでした」→ `{ok:false, code:'CASH_START_UNCONFIRMED'}`。
         - それ以外（400・403・404・409・429・500 番台など）→ K=`START_FAILED`・L=`HTTP <番号>`・M=`nowIso_()` → 失敗の監査 1 行（`reason: 'WEBAPP_FAILED'`・`after: {failed: 'CASH_START_FAILED', status}`。書けなくても元の失敗を返す）→ `{ok:false, code:'CASH_START_FAILED', status}`。
         - I・K の書き込みが投げた（ジョブは動いている）→ 例外にせず `{ok:true, state:'RUNNING', startedAt}` を返し、行は `STARTING` のまま（下の 10 の道で後から直る）。
   4. ロックを出た後、`ok:true` のときだけ `CacheService.getScriptCache().put(CASH_RUN_CACHE_PREFIX_ + 顧客 ID, JSON({name, requestId, startedAt}), 3600)`。キャッシュの失敗は握りつぶす。
   5. **画面へ返す値に execution・operation の名前・フォルダと出納帳の ID・API の本文を入れない**（C13）。
8. **状態 `cashStatus_(customerId) -> {state, startedAt, finishedAt, summary}`**（`state` は `NONE`・`STARTING`・`RUNNING`・`DONE`・`FAILED`・`START_FAILED`・`UNKNOWN`）:
   1. 認可は入口（`webAppAuthorizeCustomer_(customerId, CASH_RUN_OPERATION_.STATUS)`）。`jobResource` が形に当たらなければ `UNKNOWN`。
   2. キャッシュに `{name, requestId}` があれば、行を読まずに `cashExecutionState_`。`RUNNING` → `{state:'RUNNING', startedAt}`。`UNKNOWN` → `{state:'UNKNOWN', startedAt}`。**この 2 つの道は Sheets API も `SpreadsheetApp` も呼ばない**（C11）。operation から execution の名前が分かったら、キャッシュを新しい名前で入れ直す（行の I は締めのとき一緒に直る）。
   3. キャッシュが無ければ `cashRowFor_`（`SpreadsheetApp` 1 回。投げたら `UNKNOWN`）。行が無い・B が true でない → `NONE`。K が空・`DONE`・`FAILED`・`START_FAILED` → 行の値をそのまま返す（API を呼ばない）。K が `RUNNING` → `cashExecutionState_(I)`、`RUNNING`・`UNKNOWN` は 2 と同じ（`RUNNING` ならキャッシュに入れる）。K が `STARTING` で 10 分以内 → `{state:'STARTING', startedAt}`（API も Sheets API も呼ばない）。
   4. 実行が `SUCCEEDED`・`FAILED`、または K が `STARTING` で 10 分を過ぎた → `withScriptLock_` の中で 9 の締め。キャッシュを消す。締めの後の行の値を返す。締めが投げたら `{state:'UNKNOWN'}`（次の問い合わせでやり直す）。
9. **締め `cashFinalizeLocked_(customerId, expectedRequestId, executionState, executionName) -> 行の値`**（ロックの中でだけ呼ぶ。締めは監査を書かない＝記帳でなく状態の記録。Claude の判断）:
   1. `cashRowsFresh_()` でその顧客の行を読み直す。K が `RUNNING` でも `STARTING` でもない、または H が `expectedRequestId` と違う（空でないとき）→ **何も書かず**今の行を返す（締めは 1 回・ほかの起動を潰さない）。
   2. 出納帳（D）の `'実行状況'!A:H` を Sheets API で **1 回**読む（`sheetsReadWithRetry_`＋`registrationValuesGet_`）。見出しが `CASH_RUN_STATUS_HEADERS_` と違う・タブが無い・読めない → 「行が無い」と同じ扱い。C 列が H と同じ行のうち**いちばん下の行**を使う（引き継ぎで同じ `requestId` の行が 2 つになることがある）。
   3. K が `RUNNING`（実行は終わっている）:
      - 実行が `FAILED` → K=`FAILED`・L=「記帳が途中で止まりました。出納帳を確かめてください」。
      - 実行が `SUCCEEDED` で行の F が `done` → K=`DONE`・L=行の G（`summary`。空なら「完了」。200 字で切る）。
      - `yielded` → K=`FAILED`・L=「他の実行が記帳中でした」。
      - `error`・`running` のまま・行が無い → K=`FAILED`・L=「記帳できませんでした」。
   4. K が `STARTING`（10 分を過ぎた）:
      - 行があり F が `done`／`yielded`／`error` → 3 と同じ文で締める（`done` は `DONE`）。
      - 行があり F が `running` → 行の B（`<実行の短い名前>:<番号>`）の `:` より前が `CASH_RUN_SHORT_NAME_PATTERN_` に当たれば、I=`jobResource + '/executions/' + 短い名前`・K=`RUNNING`（M は空のまま）。当たらなければ `START_FAILED`。
      - 行が無い → K=`START_FAILED`・L=「起動を確かめられませんでした」。
   5. 書くのは I〜M のうち要るマスだけを 1 回（`cashWriteValues_`）。`DONE`・`FAILED`・`START_FAILED` のとき M=`nowIso_()`。書いた後 `cashReadValues_` で K を読み返す（合わなければ投げる）。
10. **数え `cashOverview_(customerId) -> {ok, folderName, pending, excluded, months: [{name, pending, excluded}], tooMany, cashbookUrl, last: {state, summary, startedAt, finishedAt}}`**: 認可は入口（`OVERVIEW`）。`cashRowFor_`（`SpreadsheetApp`）で行を読み、登録が無ければ `{ok:false, code:'CASH_NOT_REGISTERED'}`。C のフォルダを `DriveApp` で下へたどる（幅優先。フォルダ 100・ファイル 3000 を超えたら `tooMany: true` で打ち切り、数は返さない）。`pending`＝型が `CASH_OVERVIEW_MIMES_` で、NFKC する前の名前の頭が `CASH_OVERVIEW_DONE_PREFIXES_` のどれでもないもの。頭に印のあるものはどちらにも数えない。ショートカット（`application/vnd.google-apps.shortcut`）はたどらず数えない。それ以外の型は `excluded`。`months` は C の直下の子フォルダごと（その下の全部を足す。名前の順）、C の直下のファイルは `name: ''` の 1 件。`cashbookUrl` は `https://docs.google.com/spreadsheets/d/<D>/edit`（D が `CASH_ID_PATTERN_` のときだけ）。**ファイルを開かない・名前を変えない・Sheets API を呼ばない。ファイルの名前は返さない**（数だけ）。
11. **Web アプリの入口**（`80_WebApp.gs`。どれも `webAppInvoke_` の中）:
    - `webAppCashRegistrationInspect(customerId, pick)`: `authorizeOwner('WEBAPP:現金レシートの下調べ')` → 準備の不足は `{status:'STOPPED', code:'CASH_NOT_READY', missing}` → 顧客（有効・個人）→ `cashResolveFolder_(customer, pick || null)`。返す値: `READY` は `{status, cashFolderId, name, monthFolders, cashbookName, alreadyRegistered}`（`cashFolderId` は次の登録の要求に要る。登録はサーバーで確かめ直す）、`NEED_CHOICE` は `{status, choices: [{id, name}]}`、`STOPPED` は `{status, code, childNames}`。
    - `webAppRegisterCashReceipts(request)`: `registerCashReceipts_(request)` を呼ぶだけ（中で `authorizeOwner`）。
    - `webAppCashOverview(customerId)`・`webAppCashStatus(customerId)`: `webAppAuthorizeCustomer_` → 本体。
    - `webAppStartCashRun(customerId)`: `startCashRun_(String(customerId))`（中で `authorizeOwner`）。**引数は顧客 ID だけ**（フォルダ・出納帳・ジョブ名を受け取らない＝C7）。
    - `webAppBootstrap`: 顧客ごとに `cash: {registered, state}` を足す。`cashRows_()` を `try` の中で 1 回（タブが無い・見出しが違う・投げた → 全員 `{registered:false, state:''}`）。`registered`＝B が true で C・D がある。ID・execution・結果の文は入れない。今ある項目（`customerId`・`customerName`・`customerCategory`・`canImport`・並び）は変えない（C12）。
12. **`clasp run-function` の入口**（§9 の 4 の試し用。`66_CashRun.gs`）: `opsCashJobProbe()`（`authorizeOwner` → `GET <ジョブ>` → `{status, containers: 数}` だけ。§6.7 の 3・5 の確かめ。準備の関数には足さない）／`opsStartCashRun(customerId)`（`startCashRun_(customerId, CASH_RUN_OPERATION_.START_OPS)`）／`opsCashStatus(customerId)`・`opsCashOverview(customerId)`（どちらも `authorizeOwner` の後に本体）／`opsCashLastRunShape(customerId)`（`authorizeOwner`。行の I が execution か operation かと、K だけを返す＝§6.7 の 5 の (a) の確かめ。名前そのものは返さない）。
13. **テストの偽物**（`test/gas-stubs.js`・`gas-harness.js` に足すだけ。今ある偽物の動きを変えない）: `UrlFetchApp.fetch(url, params)`（呼び出しを全部記録する・URL と method ごとに返事を仕込める・投げさせられる・`reset()` で空）／`ScriptApp.getOAuthToken()`（決まった偽の文字列）。Sheets API と `SpreadsheetApp` の呼び出しの数は、今ある数え方（`apiReadCount_` など）か、足した記録で数える。
14. **§5.9 の残り（`65_CashReceipts.gs`）**: (a) `cashRowsFresh_` の読みを `sheetsReadWithRetry_` で包む（§5.9 の 1）。(b) `opsPrepareCashReceipts`: タブがあり、1 行目が全部空で、ほかの行にも値が無いときは `INVALID` でなく `CREATE` として扱い、`apply` で見出しを書く（§5.9 の 3）。(c) テスト 2 本（§5.9 の 5）。§5.9 の 2（`corpora`）は直さない（今の呼び方で足りている。置き場が共有ドライブになるとき見直す）。
15. **テスト `test/cash-run.test.js`**（`cashrun N`。値はすべて架空）: §6.6 の 22 本に足す——C・D の確かめ直し（D が置き場の外・C が経費の段の外なら `fetch` 0）／`fetch` は 1 回だけ（200 以外・例外・読めない返事のどれでも 2 回目なし）／`status 0` と「200 だが名前なし」は `STARTING` のまま・`CASH_START_UNCONFIRMED`／operation の名前だけ返る → `RUNNING`、状態の問い合わせで execution に書き換わる／別のジョブ・別のプロジェクトの名前は API を呼ばず `UNKNOWN`／`Completed` が無く `completionTime` だけのときの 2 通り／`runningCount 0` だけでは終わりにしない／締め: 同じ `requestId` の行が 2 つならいちばん下・見出しの違う「実行状況」は行なし扱い・H が違えば 0 書き込み・2 回目の締めは 0 書き込み／`STARTING` 10 分過ぎの 4 通り（`done`・`running` で名前を組み立て・短い名前が型に当たらない・行なし）／キャッシュが投げても起動と状態は動く／トークン・API の本文・ID が、返す値・`Logger`・監査のどこにも出ない（C13）／顧客 ID が型に当たらないとき `TARGET_LABEL` は空／bootstrap の `cash`（登録済み・未登録・タブなし・見出し違い）と、今ある項目が変わらないこと／入口 5 つの認可（オーナー以外は登録・起動できない・担当外の顧客の状態と数えは拒む）／`appsscript.json` のスコープは今の 5 つ＋2 つ。変異 `S1〜S14`（§6.6 の 10 個＋C・D の確かめ直しを外す／送り直しを入れる／H の確かめを外す／いちばん下でなく最初の行を使う）。**変異は確かめた後に必ず元へ戻す**（`false &&` などを本体に残さない）。

### 6.9 監査（Opus 5.5 xhigh、12-01、`6bdc5b5`）の直し（2.1 で足した）

監査は Critical 0・High 1・Medium 3・Low 6。`jobs.run` は 1 回だけ・C7・C8・C13・名前の確かめ・bootstrap・終わりの見分けは満たしている。弱いのは、締めが「まだ動いている実行」を失敗と書きうること。High は Claude の読みでも同じ点を見つけていた。

1. **締めは、終わったと分かった実行にだけ書く（High）**: `cashFinalizeLocked_` の、読み直した K が `RUNNING` の枝の頭で、`executionState` が `SUCCEEDED` でも `FAILED` でもなければ**何も書かず**今の行を返す。2 つの問い合わせが重なり、先のものが `STARTING` → `RUNNING` に立て直した後で、後のもの（`UNKNOWN` を持って来る）が `FAILED` と書いて起動を開けてしまう穴をふさぐ。
2. **`STARTING` が 10 分を過ぎた起動は、先に締めを通す（Medium）**: `cashStartLocked_` の `STARTING` の枝で、10 分を過ぎている・J が読めないときは、進む前に `cashFinalizeLocked_(顧客 ID, H, 'UNKNOWN', '')` を呼ぶ（「実行状況」を 1 回読む）。投げた・`null`・締めの後の K が `RUNNING` か `STARTING` → `CASH_ALREADY_RUNNING`（何も書かない・`fetch` 0）。それ以外（`DONE`・`FAILED`・`START_FAILED`）なら進む。§6.3 の 3・§6.8 の 7.3.4 はこう読み替える。
3. **状態の問い合わせの入口は Sheets API を呼ばない（Medium・C11）**: `webAppCashStatus` の認可を `webAppAuthorizeCustomer_`（顧客マスターを Sheets API で読む）から `authorizeOwner(CASH_RUN_OPERATION_.STATUS)` に変える（今使うのはオーナーだけ。K-W1 でスタッフに開くとき見直す＝Claude の判断）。テストは**入口を通して**数える（キャッシュがあり実行が `RUNNING` のとき Sheets API の読み 0）。`webAppInvoke_` の中の処理で 0 にならないときは、`webAppInvoke_` を変えずに数を報告する。`webAppCashOverview` は 1 回だけ呼ぶものなので今のまま。
4. **準備: 読めないタブを空と見なさない（Medium）**: `opsPrepareCashReceipts` の `getDataRange().getValues()` が投げたら `INVALID`（今までどおり止まる）。`CREATE` にするのは、読めて・全部のマスが空のときだけ。
5. **K が知らない値なら起動を拒む（Low・C6）**: `cashStartLocked_` は K が 空・`DONE`・`FAILED`・`START_FAILED`・`RUNNING`・`STARTING` のどれでもないとき `CASH_ALREADY_RUNNING`。
6. **名前の型を狭める（Low）**: `CASH_RUN_EXECUTION_PATTERN_` の最後の段を `[a-z0-9][a-z0-9-]{0,62}`、`CASH_RUN_OPERATION_PATTERN_` の最後の段を `[A-Za-z0-9_-]+` に。`cashStartLocked_` の operation の頭の確かめに「頭が空でない」を足す。
7. **キャッシュを消すのは自分の実行のときだけ（Low）**: 締めの後の行の H が、期待した `requestId` と同じときだけ消す。
8. **bootstrap の鍵（Low）**: 顧客 ID は `cashRowFor_` と同じ `registrationTrim_(registrationNfkc_())` の小文字。同じ顧客の行が 2 つ以上あれば、その顧客は `{registered:false, state:''}`。
9. **期待値が変わる今あるテスト 2 本**（仕様どおりの変化。Claude の判断で直す・利用者に報告済み）: `test/phase8-webapp.test.js` の `webapp 02`（顧客の項目の一覧に `cash` を足すだけ）／`test/webapp-settings-load.test.js` の `wsl 5`（入口の数 27 → 32・直に `webAppInvoke_` を呼ぶ数 25 → 30 と、テストの名前の数字だけ）。
10. **テストを足す**（`cashrun 33〜`・`cash 54〜`）: (a) K=`RUNNING` の行に `UNKNOWN`・`RUNNING` で締めを呼ぶ → 0 書き込み／`STARTING`＋「実行状況」が `running` の行に `UNKNOWN` で締めを 2 回 → 2 回目の後も `RUNNING` (b) 知らない K（小文字の `running`・別の文字）で起動 → 拒む・`fetch` 0 (c) 入口 `webAppCashStatus` を通した C11 と、キャッシュありで `UNKNOWN` の道 (d) `STARTING` を書いた後の読み返しが合わない → `fetch` 0 (e) `jobs.run` が通った後に I・K の書き込みが投げる → `ok:true`・行は `STARTING`・キャッシュあり (f) `requestId` が型に当たらない → 書き込み 0・`fetch` 0 (g) 担当のレビュー担当者（オーナーでない）は起動できない (h) 準備: 今ある全部空のタブ → `CREATE` → 見出しが書かれる／読みが投げる → `INVALID`・0 書き込み (i) 10 分過ぎの `STARTING` からの起動 3 通り（「実行状況」が `running` → 拒む・`fetch` 0／`done` → `DONE` に締めてから起動／行なし → `START_FAILED` に締めてから起動） (j) `..`・`?` を含む名前は API を呼ばず `UNKNOWN`。変異 `S15`（1 を外す）・`S16`（2 を外す）・`S17`（5 を外す）。
11. **直さず記録する（Low）**: 「実行状況」の読みが一時的に落ちると、行なし扱いで締まり、文が違って残る（タブが無い場合と見分けられず、投げる形にすると新しい出納帳で永久に止まるおそれがあるため今のまま。記帳と C6 には効かない）／D の確かめは置き場の直下かどうかだけで、顧客との結び付き（印）は見ない（印が Web アプリから見えるかが未確認＝§5.9 の 4。第 4 歩で確かめた後に足すか決める。D は画面から渡せない）／`STARTING` を書いた後の失敗は監査に残らない／日付の型に手で直された J は 10 分過ぎと見なされる（2 の締めを通るので、動いていれば拒む）。

### 6.10 §6.9 の確かめ（Opus 5.5 xhigh、12-01、`0b9fe98`）の直し（2.2 で足した）

確かめは Critical 0・High 0・Medium 1・Low 2。§6.9 の High と Medium 3 つは閉じた。足したテストに空振りはなく、今あるテストで変えたのは決めた 2 本の期待値だけ。

1. **起動は前の実行のキャッシュを消す（Medium）**: `cashStartLocked_` は、`STARTING` を書く直前（監査の後）に `cashRunCacheRemove_(顧客 ID)` を呼ぶ。§6.9 の 7 で「自分の実行のときだけ消す」にしたため、前の実行のキャッシュが残ったまま次の起動が失敗する（`START_FAILED`・`CASH_START_UNCONFIRMED`）と、最長 1 時間、問い合わせのたびにロックと Sheets API の読みが走り（C11）、`STARTING` の 10 分の締めも状態の道から走らなくなる。
2. **「実行状況」が読めないときは締めない（Low。§6.9 の 11 の 1 つ目をやめて直す）**: `cashReadRunStatus_(cashbookId)` を 3 通りに分ける——出納帳が開けない・Sheets API の読みが投げた → `null`／`SpreadsheetApp.openById(D).getSheetByName('実行状況')` が無い・見出しが違う → `[]`（行なし扱い。今までどおり）／読めた → 行。`cashFinalizeLocked_` は `null` のとき**何も書かず**今の行を返す（次の問い合わせ・次の起動でやり直す。起動は K が `RUNNING`／`STARTING` のままなので拒む）。ただし K が `RUNNING` で実行が `FAILED` のときは「実行状況」が要らないので、今までどおり `FAILED` と書く。タブの有無は Sheets API でなく `SpreadsheetApp` で先に見る（タブの無い新しい出納帳で永久に止まらないため）。
3. **テスト**（`cashrun 44〜`）: キャッシュに前の実行 `{EXEC, REQUEST}`・行は別の `requestId` で起動が `START_FAILED` → その後の `cashStatus_` は Sheets API 0・ロックを取らない／起動の成功でもキャッシュは新しい実行に入れ替わる／「実行状況」の読みが投げる: 10 分過ぎの `STARTING` からの起動は拒む（書き込み 0・`fetch` 0）、K=`RUNNING`＋実行 `SUCCEEDED` の締めは 0 書き込みで次の回に締まる、K=`RUNNING`＋実行 `FAILED` は読めなくても `FAILED`／タブが無い出納帳の 10 分過ぎの `STARTING` は `START_FAILED` に締まり起動できる／起動の中の締めが投げる・`null` を返す → 拒む。変異 `S18`（1 を外す）・`S19`（2 の `null` の守りを外す）。
4. **直さず記録する**: 名前の型を狭めたので、本物の execution の名前が型に当たらないと行が `UNKNOWN` のまま出口が無い（fail-closed・手で直す）。**§9 の 4 の試しで、起動の後に `opsCashLastRunShape` が `kind: 'EXECUTION'` を返すことを確かめる**／「実行状況」の行が `running` なのに短い名前が型に当たらないときは `START_FAILED` に締まり起動が進む（本物の名前では起きない。ジョブの側の止め C1 が守る）／実行の GET がずっと 404・403 の `RUNNING` の行も出口が無い（手で直す）。

## 7. 第 4 歩: 画面（`81_WebAppUi.html`）

1. 上のメニューの「クレカ取込・記帳」を「取込・記帳」に。
2. 左の「顧客一覧」はそのまま。現金を登録した顧客に小さな印「現金」、記帳中は「現金 記帳中」。
3. 顧客を選ぶと、真ん中の欄の上に切り替え **［クレカ明細｜現金レシート］**（既定はクレカ明細＝今の動き）。現金を登録していない顧客では「現金レシート」は押せず、「設定で登録できます」と出す。
4. 「現金レシート」を選ぶと、進み具合の帯（1〜5）と「ファイル一覧」「要確認」の欄を隠し、真ん中に: フォルダの名前・未記帳の本数（月ごと）・対象外の本数・出納帳へのリンク・最後の結果・**［記帳を実行］**。押すと確認の窓（本数と「途中で止められません」）→ 起動。
5. 起動の後は画面を塞がない。画面の上に帯「現金レシート：<顧客名> 記帳中（開始 hh:mm）」を出し、15 秒ごとに `webAppCashStatus`。クレカ明細に切り替えても、ほかの顧客を選んでも帯は残る。終わったら帯が結果の文と出納帳へのリンクに変わる（× で消す）。
6. 「設定」に「現金レシートの登録」の欄: 登録済みの顧客を選ぶ → 下調べ（見つかったフォルダ・月フォルダの数・作る出納帳の名前）→ ［登録する］。「調べています…」の表示・古い返事を捨てる世代・全部 `textContent` は顧客登録の欄と同じ。
7. F5 で開き直しても、bootstrap の `cash.state` が `RUNNING`／`STARTING` の顧客は帯と問い合わせを再開する。
8. **（12-02 利用者の決定）「未記帳」を 2 つに分けて見せる**: まだ読んでいないレシート（手つかず）と、読んだが要確認の行が残って【済】が付かないレシート（要確認が残る）。今の `cashOverview_` はファイル名と型だけで数えるので両方が「未記帳」に入る（§13.4 の 12-02 の記録）。分けるには、出納帳の「処理管理」で `manual_entry` を持つ `fileId` と照らす必要がある＝`cashOverview_` の変更が要る。読みの回数と形は第 4 歩の細部を書くときに決める（Claude）。

テスト（`cashui N`、1 件ずつ子プロセス）: 切り替えの既定／未登録は押せない／現金の間は帯と 2 欄が隠れる（`hidden` の値でなく表示で見る）／起動の後に画面が塞がらない・クレカの操作ができる／帯が顧客の切り替えで消えない／問い合わせの間隔と停止／古い返事を捨てる／F5 の再開／文言は全部 `textContent`。既存の画面テストの期待値は「取込・記帳」の 1 語だけ変わる。変異 `U1〜U8`。

### 7.1 細部（2.3 で足した。今のコードに合わせた Claude の判断。決定は変えていない）

§7 の 1〜8 と食い違うところは、この節を正とする。画面は 1 枚の `81_WebAppUi.html`（約 6,400 行。関数は即時関数の中の素の `function`）。今の流儀（`el` の表・`state` の 1 つの箱・`gasCall` の振り分け・世代の数・`textContent` だけ）に合わせる。

1. **変えるファイル**: `src/81_WebAppUi.html`（足すのが主。今の関数で変えるのは、この節で名前を挙げたものだけ）／`src/66_CashRun.gs`（下の 12 の数えの内訳だけ）／新しい `test/cash-ui.test.js`（`cashui N`）／`test/cash-run.test.js`（`cashrun 51〜` を足すだけ）／`test/kw26-ui-helpers.js`（足すだけ。下の 13）。`80_WebApp.gs`・`65_CashReceipts.gs`・`06_ErrorCatalog.gs`・`appsscript.json`・`design_document.md` は触らない（入口 5 つは第 3 歩で入った。コードは足さない＝`phase0` の数は 78 のまま）。**今あるテストの期待値は変えない**（今のテストは「クレカ取込・記帳」の文字を見ていない。変わるものが出たら止めて報告）。

2. **HTML（足す場所と id）**:
   - `nav-import` の文字を「取込・記帳」に、`settings-back` の文字を「取込・記帳へ戻る」に。
   - `</nav>` の直後（`.steps` の前）に帯 `<section id="cash-banner" class="cash-banner" role="status" aria-live="polite" hidden></section>`。設定を開いても、クレカ明細の表示でも見える場所。
   - `#notice` の直後（`<main class="workspace">` の前）に切り替え `<div id="mode-switch" class="mode-switch" role="group" aria-label="記帳するもの" hidden>`。中は `<span id="mode-customer-name" class="mode-customer"></span>`・`<button id="mode-card" type="button" class="button" aria-pressed="true">クレカ明細</button>`・`<button id="mode-cash" type="button" class="button" aria-pressed="false">現金レシート</button>`・`<span id="mode-cash-note" class="muted"></span>`。**§7 の 3 の「真ん中の欄の上」は、作業欄（`.workspace`）の上の帯に読み替える**（`.workspace` の格子の行と列は `files-panel-layout.test.js` の `lay 1・4` が固めているので、行を足さない）。
   - `<main class="workspace">` の中、`<section class="panel reviews" …>…</section>` の**後ろ**（`</main>` の前）に現金の欄:
     ```html
     <section class="panel cash" id="cash-panel" aria-labelledby="cash-heading" hidden>
       <div class="panel-header"><h2 id="cash-heading">現金レシート</h2><span id="cash-customer-name" class="muted"></span></div>
       <div class="panel-body">
         <div id="cash-overview" aria-live="polite"></div>
         <div id="cash-last" class="muted"></div>
         <div id="cash-start-reason" class="muted"></div>
         <div class="action-row">
           <button id="cash-refresh" type="button" class="button">数え直す</button>
           <button id="cash-start" type="button" class="button primary" disabled>記帳を実行</button>
         </div>
       </div>
     </section>
     ```
     `drive`・`files`・`reviews` の 3 つの枠の中身・属性・順は変えない（`lay 1〜3`）。
   - `<div class="final-wrap">` に `id="final-wrap"` を足す。
   - 「設定」の切り替えに 3 つ目: `settings-view-freee-card` の後ろに `<button id="settings-view-cash" type="button" class="button" aria-pressed="false">現金レシートの登録</button>`。`freee-card-view` の後ろ（`settings-panel` の中）に:
     ```html
     <div id="cash-registration-view" hidden>
       <section class="settings-step" aria-labelledby="cash-reg-customer-heading">
         <h3 id="cash-reg-customer-heading" class="subheading">1. 顧客</h3>
         <select id="cash-reg-customer"></select>
       </section>
       <section id="cash-reg-folder-section" class="settings-step" aria-labelledby="cash-reg-folder-heading" hidden>
         <h3 id="cash-reg-folder-heading" class="subheading">2. 現金レシートのフォルダと出納帳</h3>
         <div id="cash-reg-status"></div>
         <div id="cash-reg-choices" class="settings-list"></div>
       </section>
       <div class="action-row"><button id="cash-reg-submit" type="button" class="button primary" disabled>登録する</button></div>
       <div class="muted">登録すると、出納帳を雛形から作り、記帳のサービスアカウントと共有します。レシートのフォルダの共有（編集者）は手で足してください。共有が無いと、記帳しても「対象なし」になります。</div>
     </div>
     ```
   - `registration-next` の中、`registration-next-freee-card` の後ろに `<button id="registration-next-cash" type="button" class="button">続けて現金レシートを登録</button>`（§11 の 6）。
   - 足した id は全部 `el` の表に足す。

3. **CSS**（`<style>` の中、今の `.panel.reviews { … }` の後ろ・`@media (max-width: 1120px)` より前。`lay 4` は最初の一致を読むので、`.panel.drive {`・`.panel.files {`・`.panel.reviews {` の形になる新しい規則は書かない）:
   ```css
   .workspace.cash-mode > .panel:not(.customers):not(.cash) { display: none; }
   .panel.cash { grid-column: 2 / -1; grid-row: 1 / span 2; }
   .panel.cash[hidden] { display: none; }
   .mode-switch { display: flex; align-items: center; gap: 8px; margin: 12px 22px 0; }
   .mode-switch[hidden] { display: none; }
   .mode-switch button[aria-pressed="true"] { color: var(--brand); background: var(--brand-soft); font-weight: 700; }
   .cash-banner { display: flex; flex-direction: column; gap: 6px; margin: 8px 22px 0; }
   .cash-banner[hidden] { display: none; }
   .cash-banner-item { display: flex; align-items: center; gap: 10px; padding: 8px 12px; border-radius: 8px; background: var(--brand-soft); }
   .cash-banner-item.done { background: #e8f5ee; }
   .cash-banner-item.failed { background: #fdecea; }
   .cash-banner-close { margin-left: auto; }
   ```
   狭い画面（`@media` の中の最後）に `.panel.cash { grid-column: 2; grid-row: 1 / span 3; }`。**`hidden` で隠す要素のうち CSS が `display` を決めているものは、必ず `[hidden] { display: none; }` を持つ**（`.mode-switch`・`.cash-banner`・`.panel.cash`）。`.panel`・`.final-wrap` は `display` を決めていないので `hidden` で隠れる。`.steps` は今ある `.steps[hidden]` で隠れる。

4. **状態**（`state` に足す。今の項目は変えない）: `cashMode: 'card'`（`'card'`／`'cash'`）・`cashGeneration: 0`（数えの返事の世代）・`cashOverview: null`・`cashOverviewLoading: false`・`cashOverviewProblem: ''`（画面に出す文）・`cashStartBusy: false`・`cashRuns: {}`（顧客 ID → 見張り。下の 7）・`cashRunToken: 0`・`cashPollTimer: null`・`cashbookUrls: {}`（顧客 ID → 出納帳の URL。数えから覚える）・`cashRegCustomerId: ''`・`cashRegGeneration: 0`・`cashRegInspecting: null`・`cashRegResult: null`・`cashRegRegistering: false`。定数（即時関数の中）: `CASH_POLL_MS = 15000`・`CASH_POLL_LIMIT_MS = 7200000`（2 時間）・`CASH_BOOK_URL_PREFIX = 'https://docs.google.com/spreadsheets/d/'`。

5. **`gasCall` に 5 つ**: `webAppCashOverview(args[0])`・`webAppCashStatus(args[0])`・`webAppStartCashRun(args[0])`・`webAppCashRegistrationInspect(args[0], args[1])`・`webAppRegisterCashReceipts(args[0])`。

6. **表示の切り替え**:
   - `cashInfo(customer) -> {registered, state}`: `customer.cash` が無い・形が違えば `{registered: false, state: ''}`。
   - `cashModeAvailable(customer) -> boolean`: `state.isOwner === true` かつ `cashInfo(customer).registered === true`。
   - `applyViewMode()`: `cash = state.cashMode === 'cash' && Boolean(selectedCustomer())`。`.steps` の `hidden = state.settingsOpen || cash`／`.workspace` の `hidden = state.settingsOpen`・`className = cash ? 'workspace cash-mode' : 'workspace'`／`el['final-wrap'].hidden = cash`／`el['cash-panel'].hidden = !cash`／`el['mode-switch'].hidden = state.settingsOpen || !selectedCustomer()`。
   - `renderModeSwitch()`: `mode-customer-name` に顧客名。`mode-card`・`mode-cash` の `aria-pressed`。`mode-cash.disabled = !cashModeAvailable(customer)`、`mode-card` は押せる。`mode-cash-note`: 未登録 →「設定で登録できます」、オーナーでない →「現金レシートはオーナーだけが使えます」、ほかは空。**クレカの記帳・確定の最中（`isMutationBusy()`）でも切り替えられる**（クレカの記帳中に現金を始められるように＝§1.1。顧客一覧は今までどおり押せない）。
   - `chooseCashMode(mode)`: 顧客が無い・`'cash'` なのに `cashModeAvailable` でない・今と同じ → 何もしない。`state.cashMode = mode`・`cashGeneration += 1`・`cashOverview = null`・`cashOverviewProblem = ''` → `applyViewMode()`・`renderModeSwitch()`・`renderCashPanel()` → `'cash'` なら `loadCashOverview(顧客 ID)`。**クレカの状態（選んだカードフォルダ・ファイル・要確認と入力・最終確認）には触らない**（戻すと元どおり）。
   - `chooseCustomer`（今の関数）: `state.selectedCustomerId` を変える前に `state.cashMode = 'card'`・`cashGeneration += 1`・`cashOverview = null`・`cashOverviewProblem = ''`（顧客を選び直すと既定のクレカ明細）。**`state.cashRuns` と帯には触らない**（§7 の 5）。
   - `renderSelection`（今の関数）の最後に `applyViewMode()`・`renderModeSwitch()`・`renderCashPanel()`。`setSettingsVisible`（今の関数）の最後に `applyViewMode()`（設定を閉じたとき現金の表示に戻る）。
   - `renderCustomers`（今の関数）: 「記帳不可」の札の後ろに、`cashInfo(customer).registered` なら札（`tag cash`）。その顧客の見張りが動いている（`cashRunActive`）か、見張りが無く `cashInfo(customer).state` が `RUNNING`／`STARTING` なら文は「現金 記帳中」、そうでなければ「現金」。

7. **見張り（記帳の状態）**:
   - 形: `{customerId, state, startedAt, finishedAt, summary, token, inFlight, since, failed, stalled}`。`state` は動いている 3 つ（`STARTING`・`RUNNING`・`UNKNOWN`）と終わった 3 つ（`DONE`・`FAILED`・`START_FAILED`）。
   - `cashRunActive(run) -> boolean`: run があり、`state` が動いている 3 つのどれかで、`stalled` でない。
   - `cashTrackRun(customerId, runState, startedAt)`: 見張りを新しく入れる（前のものは置き換える）。`token = ++state.cashRunToken`・`since = Date.now()`・`inFlight = false`・`failed = false`・`stalled = false`。顧客の `cash.state` も `runState`（`UNKNOWN` は `RUNNING`）にする。→ `ensureCashPolling()` → `renderCashBanner()`・`renderCustomers()`・`renderCashPanel()`。
   - `ensureCashPolling()`: 動いている見張りがあり `cashPollTimer === null` → `state.cashPollTimer = setInterval(cashPollTick, CASH_POLL_MS)`。無く `cashPollTimer !== null` → `clearInterval`・`null`。
   - `cashPollTick()`: 動いている見張りのうち `inFlight` でないものに `pollCashStatus(顧客 ID)`。
   - `pollCashStatus(customerId)`: 見張りが無い・動いていない → 何もしない。`Date.now() - since > CASH_POLL_LIMIT_MS` → `stalled = true` → `ensureCashPolling()`・`renderCashBanner()` で終わる（呼ばない）。ほかは `token` を控え `inFlight = true` → `gasCall('webAppCashStatus', [customerId])`。返事・失敗のどちらでも、**今の見張りが無い、または `token` が控えと違えば捨てる**。同じなら `inFlight = false`、返事は `applyCashStatus`、失敗は `failed = true` → `renderCashBanner()`（見張りは続ける）。
   - `applyCashStatus(customerId, result)`: `result.state` が文字列でなければ `UNKNOWN`。
     - `NONE` → 見張りを消す・顧客の `cash.state = ''`。
     - `STARTING`・`RUNNING`・`UNKNOWN` → `state` を入れ、`startedAt` が空でない文字列ならそれも。`failed = false`。
     - `DONE`・`FAILED`・`START_FAILED` → `state`・`startedAt`・`finishedAt`・`summary` を入れる。顧客の `cash.state` も同じ値に（× で帯を消した後に札が「記帳中」に戻らないため）。今の画面がその顧客の現金の表示なら `loadCashOverview(customerId)`（数えと最後の結果を新しくする）。
     - それ以外の文字 → `UNKNOWN` と同じ。
     → `ensureCashPolling()`・`renderCashBanner()`・`renderCustomers()`・`renderCashPanel()`。
   - `dismissCashRun(customerId)`: 終わった・`stalled` の見張りだけ消す（動いているものは消さない）→ `ensureCashPolling()`・`renderCashBanner()`・`renderCustomers()`。
   - `cashResumeFromBootstrap()`: `bootstrap()` の `renderSelection();` の後ろで呼ぶ。`state.isOwner` でなければ何もしない。顧客のうち `cashInfo().registered` で `state` が `RUNNING`・`STARTING` で、見張りが動いていないものに `cashTrackRun(id, state, '')` → **すぐ** `pollCashStatus(id)`（開始の時刻を早く出すため 15 秒待たない）。**足す行を「空白 4 つ以上＋`bootstrap();`」の形で書かない**（テストの道具が最後の `    bootstrap();` を目印に置き換えるため。呼ぶときは `await bootstrap();`）。
   - 数えの返事の `last.state` が `RUNNING`・`STARTING` で、その顧客の見張りが動いていなければ `cashTrackRun(id, last.state, last.startedAt)`（F5 の後や、起動の返事が届かなかったときの立て直し）。

8. **帯 `renderCashBanner()`**: `#cash-banner` を空にし、見張りを顧客名の順に 1 つずつ `div.cash-banner-item`（終わったものは `done`、`FAILED`・`START_FAILED` は `failed` を足す）で並べる。見張りが 0 なら `hidden = true`。文（全部 `textContent`。顧客名は `state.customers` から、無ければ顧客 ID）:
   - `STARTING`: `現金レシート：<名> 起動しています（開始 hh:mm）`／`RUNNING`: `現金レシート：<名> 記帳中（開始 hh:mm）`／`UNKNOWN`: `現金レシート：<名> 状態を確かめています（開始 hh:mm）`。`failed` なら後ろに「・状態を聞けませんでした。続けて確かめます」。開始の時刻が空・読めないときは「（開始 hh:mm）」を付けない。`hh:mm` は `cashClock(value)`＝`new Intl.DateTimeFormat('ja-JP', {hour: '2-digit', minute: '2-digit', hour12: false}).format(new Date(value))`。
   - `stalled`: `現金レシート：<名> 2 時間たっても終わりを確かめられません。画面を開き直してください`
   - `DONE`: `現金レシート：<名> 完了：<summary、空なら「完了」>`／`FAILED`: `現金レシート：<名> 記帳できませんでした：<summary>`／`START_FAILED`: `現金レシート：<名> 起動できませんでした：<summary>`
   - 終わったものには、`state.cashbookUrls[id]` が `CASH_BOOK_URL_PREFIX` で始まるときだけリンク（`<a>`・`href`・`target="_blank"`・`rel="noopener"`・文「出納帳を開く」）。終わった・`stalled` のものに `<button type="button" class="button cash-banner-close" aria-label="閉じる">×</button>`（`dismissCashRun`）。

9. **現金の欄 `renderCashPanel()`**（全部 `textContent`。現金の表示でなければ `cash-start.disabled = true` にして戻る）:
   - `cash-customer-name` に顧客名。`cash-overview`: 数えの最中 →「数えています…（フォルダの数によって数十秒かかります）」／`cashOverviewProblem` があればその文／数えがあれば:
     - 「フォルダ：<folderName>」
     - `tooMany`: 「レシートが多すぎて数えられません（フォルダ 100・ファイル 3,000 まで）。記帳はできます。」
     - `review.available`: 「まだ読んでいないレシート：X 本」「要確認が残るレシート：Y 本（読んだが、出納帳に要確認の行があるため【済】が付いていません。記帳を実行すると読み直しますが、行は増えません）」。`available` でない: 「未記帳：N 本（内訳は出せませんでした）」
     - 「対象外：Z 本（HEIC など。記帳されません）」
     - 月の表（`table`）: `available` なら列「フォルダ・まだ読んでいない・要確認が残る・対象外」（`months` と `review.months` を同じ順で組む）、でなければ「フォルダ・未記帳・対象外」。名前が空の行は「（直下）」。
     - 出納帳: `cashbookUrl` が `CASH_BOOK_URL_PREFIX` で始まるときだけリンク（上と同じ形）。`state.cashbookUrls[id]` に覚える。
   - `cash-last`: 「最後の記帳：」＋状態の言葉（`NONE` まだ記帳していません／`STARTING` 起動中／`RUNNING` 記帳中／`DONE` 完了／`FAILED` 記帳できませんでした／`START_FAILED` 起動できませんでした／ほか 状態が分かりません）＋開始・終了（`formatDate(value, true)`、空なら出さない）＋`summary`。その顧客の見張りがあれば見張りの値を、無ければ数えの `last` を使う。
   - `cash-start.disabled`: 顧客が無い・オーナーでない・未登録・`cashStartBusy`・数えの最中・その顧客の見張りが動いている。`cash-start-reason`: オーナーでない →「記帳はオーナーだけができます」／見張りが動いている →「記帳中です。終わると上の帯に結果が出ます」／`cashStartBusy` →「起動しています…」／ほかは空。**未記帳が 0 本でも押せる**（数えは目安。ジョブが探す）。
   - `cash-refresh.disabled = cashOverviewLoading`。押すと `loadCashOverview(顧客 ID)`。

10. **数え `loadCashOverview(customerId)`**: `generation = ++state.cashGeneration`・`cashOverviewLoading = true`・`cashOverview = null`・`cashOverviewProblem = ''` → `renderCashPanel()` → `gasCall('webAppCashOverview', [customerId])`。**返事・失敗とも、`generation !== state.cashGeneration`・`state.cashMode !== 'cash'`・顧客が変わった、のどれかなら捨てる**。`ok: true` → `cashOverview = result`（URL を覚える・7 の最後の立て直し）。`ok` でない → `cashOverviewProblem = cashCodeText(result.code, result)`。失敗 → `failureMessage(error)`。最後に（世代が同じときだけ）`cashOverviewLoading = false`・`renderCashPanel()`。

11. **起動 `startCashRunFromPanel()`**（`cash-start` の `click`）:
    1. 顧客が無い・現金の表示でない・オーナーでない・`cashStartBusy`・その顧客の見張りが動いている・`state.formatConfirmResolve` がある（ほかの確かめの窓が開いている）→ 何もしない。顧客 ID と名前をここで控える。
    2. `formatConfirm(TEXT.cash.confirmTitle, TEXT.cash.confirmText(名前, state.cashOverview))`。文:「<名> の現金レシートを記帳します。」＋（数えが無い →「本数はまだ数えていません。」／`tooMany` →「本数は多すぎて数えられません。」／`review.available` →「まだ読んでいない X 本・要確認が残る Y 本（読み直しますが、行は増えません）。」／ほか →「未記帳 N 本。」）＋「記帳は Cloud Run で動き、途中で止められません。記帳の間もクレカ明細の作業を続けられます。」。いいえ → 何もしない。
    3. 窓の後に `cashStartBusy` と見張りをもう一度見る（2 回押しの守り）。`cashStartBusy = true` → `renderCashPanel()`。
    4. `gasCall('webAppStartCashRun', [控えた顧客 ID])`（**引数は顧客 ID だけ**＝C7）。返事の間に顧客や表示を変えても、控えた顧客の見張りにする。
    5. 返事: `ok: true` → `cashTrackRun(id, result.state === 'STARTING' ? 'STARTING' : 'RUNNING', result.startedAt || '')`・お知らせ（成功）「現金レシートの記帳を始めました（<名>）。終わると上の帯に結果が出ます。クレカ明細の作業を続けられます。」／`CASH_ALREADY_RUNNING` → `cashTrackRun(id, 'UNKNOWN', '')`・お知らせ（注意）／`CASH_START_UNCONFIRMED` → `cashTrackRun(id, 'STARTING', '')`・お知らせ（注意）／ほかの `ok: false` → お知らせ（エラー）`cashCodeText(code, result)`・その顧客の現金の表示なら `loadCashOverview(id)`／投げた → お知らせ（エラー）`failureMessage(error)`・その顧客の現金の表示なら `loadCashOverview(id)`（数えの `last` が `RUNNING` なら 7 の立て直しで見張りが付く）。
    6. 最後に `cashStartBusy = false`・`renderCashPanel()`。
    - **起動・見張りは `isMutationBusy()` を変えない**（`importBusy` などに触らない）。顧客一覧・クレカの操作・設定はそのまま使える（§7 の 5）。

12. **数えの内訳（§7 の 8。`66_CashRun.gs`）**:
    - 定数: `CASH_OVERVIEW_LOG_TAB_ = '処理管理'`・`CASH_OVERVIEW_LOG_MAX_ROWS_ = 20000`・`CASH_OVERVIEW_REVIEW_STATUS_ = 'manual_entry'`。
    - `cashOverviewReviewIds_(cashbookId) -> {available, ids}`（`ids` は ファイル ID → `true`）: `CASH_ID_PATTERN_` に当たらない → `{available: false, ids: {}}`。`SpreadsheetApp.openById(cashbookId).getSheetByName(CASH_OVERVIEW_LOG_TAB_)`（**Sheets API は使わない**）。タブが無い → `available: false`（雛形にあるタブなので、無いのはおかしい）。`getLastRow()` が 1 以下 → `{available: true, ids: {}}`。`getLastRow() - 1 > CASH_OVERVIEW_LOG_MAX_ROWS_` → `available: false`。`getRange(2, 1, getLastRow() - 1, 6).getValues()` を **1 回**。各行の A（fileId）と F（status）を `String(…).trim()` し、F が `CASH_OVERVIEW_REVIEW_STATUS_` と同じで A が空でなければ `ids[A] = true`。見出しの文字は見ない（ジョブも位置で読む＝`src/sheets/client.py` の `_PL_FILE_ID`・`_PL_STATUS`）。どこかで投げたら `available: false`。出納帳には書かない。
    - `cashOverview_`: 出納帳の ID（D）を読んだ後、フォルダをたどる前に `reviewIds = cashOverviewReviewIds_(D)`。`pending` と判じたファイルは `file.getId()`（投げたら空）で `reviewIds.ids` を引き、あれば `remaining`、無ければ `untouched` にも数える（`pending` は今までどおり両方の和）。`cashOverviewWalk_(root, budget, reviewIds)` の返す値に `untouched`・`remaining` を足す（`reviewIds` が無いときは内訳なし）。直下のファイルも同じ。
    - 返す値に `review: {available, untouched, remaining, months: [{name, untouched, remaining}]}` を足す（`available` は処理管理が読めて `tooMany` でないとき。`months` は今の `months` と同じ順・同じ数。`available` でないとき `untouched`・`remaining` は `null`、`months` は `[]`）。**今の項目（`pending`・`excluded`・`months` とその中の形・`tooMany`・`cashbookUrl`・`last`）は変えない**（`cashrun 13` の `deepEqual` はそのまま通る）。
    - 数えは今までどおり `webAppCashOverview` からだけ（15 秒ごとの問い合わせでは呼ばない＝C11）。§6.8 の 10 の「ファイルを開かない」は、レシートのファイルのこと（出納帳は読むだけ開く）。

13. **テストの道具（`test/kw26-ui-helpers.js`。足すだけ・今の動きを変えない）**: 偽の `google.script.run` の名前の一覧に 5 つ（`webAppCashOverview`・`webAppCashStatus`・`webAppStartCashRun`・`webAppCashRegistrationInspect`・`webAppRegisterCashReceipts`）。`globalThis.__ui` に足す関数: `chooseCashMode`・`applyViewMode`・`renderModeSwitch`・`loadCashOverview`・`renderCashPanel`・`startCashRunFromPanel`・`cashTrackRun`・`cashPollTick`・`pollCashStatus`・`applyCashStatus`・`renderCashBanner`・`dismissCashRun`・`cashResumeFromBootstrap`・`cashCodeText`・`cashClock`・`isMutationBusy`・`openCashRegistration`・`onCashRegCustomerChanged`・`inspectCashRegistration`・`chooseCashRegistrationFolder`・`submitCashRegistration`・`renderCashRegistration`・`openCashRegistrationForRegisteredCustomer`。偽の `setInterval(fn, ms)` は `ms` も覚え、返す値に `intervalDelays`（id → ms）を足す。

14. **設定の「現金レシートの登録」**（§7 の 6）:
    - `switchSettingsView(view)`（今の関数）: `'freee-card'`・`'cash'`・ほかは `'registration'`。最後に `renderCashRegistration()` も呼ぶ。`renderSettingsChrome`（今の関数）: 見出し（`'cash'` →「現金レシートの登録」）・3 つのボタンの `aria-pressed`・3 つの欄の `hidden`。`locked` に `state.cashRegRegistering` を足す。`closeSettings`・`switchSettingsView` の頭の止めにも `state.cashRegRegistering`。`openSettings` で `resetCashRegistrationState()`。
    - `resetCashRegistrationState()`: `cashRegGeneration += 1`・`cashRegCustomerId = ''`・`cashRegInspecting = null`・`cashRegResult = null`。
    - `openCashRegistration(customerId)`: `switchSettingsView('cash')` → `customerId` が `state.customers` に居れば `cashRegCustomerId = String(customerId)` → `inspectCashRegistration(null)`。
    - `onCashRegCustomerChanged()`（`cash-reg-customer` の `change`）: 登録の最中は何もしない。値を `cashRegCustomerId` に・`cashRegGeneration += 1`・`cashRegResult = null`。値があれば `inspectCashRegistration(null)`、無ければ `renderCashRegistration()`。
    - `inspectCashRegistration(pick)`: `generation = ++state.cashRegGeneration`・`cashRegInspecting = generation`・`cashRegResult = null` → 描く → `gasCall('webAppCashRegistrationInspect', [cashRegCustomerId, pick || null])`。**世代が違えば捨てる**。返事は `cashRegResult`、失敗は `{status: 'ERROR', message: failureMessage(error)}`。最後に `cashRegInspecting === generation` のときだけ `null` に戻して描く。
    - `chooseCashRegistrationFolder(choiceId)`: 登録の最中は何もしない → `inspectCashRegistration(choiceId)`。
    - `renderCashRegistration()`: `renderSettingsChrome()` → 顧客の選択肢（先頭に「（選んでください）」。`state.customers` 全員。文「<名>（<ID>）」、`cashInfo().registered` なら「・登録済み」、`customerCategory === 'CORPORATE'` なら「・法人は登録できません」で `disabled`）。登録の最中は選択肢を `disabled`。`cash-reg-folder-section` は顧客を選んだときだけ見せる。`cash-reg-status`: 調べている →「調べています…」／`READY` →「フォルダ：<name>」「月のフォルダ：N 個（<名前を「・」で>）」または「月のフォルダはまだありません」「作る出納帳：<cashbookName>」、`alreadyRegistered` なら「この顧客は登録済みです。」／`NEED_CHOICE` →「経費のフォルダの中に「現金」を含むフォルダが N 個あります。使うフォルダを選んでください。」と `cash-reg-choices` にボタン（文は `name`、押すと `chooseCashRegistrationFolder(id)`）／`STOPPED` → `cashCodeText(code, result)`、`childNames` があれば「経費のフォルダの中：<名前を「・」で>」（子を選ぶボタンは出さない）／`ERROR` → `message`。
    - `cash-reg-submit.disabled`: `cashRegResult` が `READY` でない・`alreadyRegistered`・調べている・登録の最中。
    - `submitCashRegistration()`: 押せる条件を満たさなければ何もしない → 顧客 ID・`cashFolderId`・名前を控える → `formatConfirm('現金レシートの登録', '<名> に現金レシートを登録します。フォルダ「<name>」を使い、出納帳「<cashbookName>」を雛形から作ります。')` → いいえなら何もしない → `cashRegRegistering = true` → 描く → `gasCall('webAppRegisterCashReceipts', [{customerId, cashFolderId}])`（**この 2 つだけ**。`cashFolderId` は `READY` の返事の値。サーバーが確かめ直す）→ `ok: true` → お知らせ（成功）「現金レシートを登録しました（<名>）。」＋（`alreadyRegistered` なら「前に登録済みでした。」）→ `await bootstrap()` → `inspectCashRegistration(null)`（「登録済み」と出る）／`ok: false` → お知らせ（エラー）`cashCodeText(code, result)`／投げた → `failureMessage(error)`。最後に `cashRegRegistering = false`・描く。
    - `openCashRegistrationForRegisteredCustomer()`（`registration-next-cash` の `click`）: `state.registrationNextCustomerId` が `state.customers` に居れば `openCashRegistration(id)`。ボタンは `registration-next` の中なので、今の［続けて freee のカード名を設定］と一緒に出る。

15. **文 `TEXT.cash`**（`TEXT` の中に足す。`cashCodeText(code, detail)` はコードから文を返す。知らないコードは「できませんでした（コード: <code>）」）:

    | コード | 文 |
    |---|---|
    | `CASH_NOT_READY` | 現金レシートの準備が済んでいません（システム管理者が準備の関数を流します）。`detail.missing` が配列なら「足りないもの: <「・」で>」を足す |
    | `CASH_TAB_INVALID` | マスターの「現金レシート」タブが仕様と違います。 |
    | `CASH_FOLDER_NOT_FOUND` | 経費のフォルダの中に「現金」を含むフォルダが見つかりません。 |
    | `CASH_FOLDER_OUTSIDE` | 選んだフォルダが、経費のフォルダの直下にありません。 |
    | `CASH_FOLDER_IN_USE` | このフォルダは、ほかの顧客かクレカの明細で使われています。 |
    | `CASH_ALREADY_REGISTERED` | この顧客は別のフォルダで登録済みです。 |
    | `CASH_TEMPLATE_CONFLICT` | 現金の雛形・置き場の設定がクレカの雛形と重なっています（システム管理者へ）。 |
    | `CASH_TEMPLATE_NOT_CLEAN` | 現金の雛形に前の記録が残っています。雛形の「処理管理」「AI詳細ログ」「入力用」を空にしてください。 |
    | `CASH_TEMPLATE_TAB_MISSING` | 現金の雛形に記帳するタブがありません。 |
    | `CASH_CORPORATE_UNSUPPORTED` | 法人の顧客には、まだ現金レシートを登録できません。 |
    | `CASHBOOK_AMBIGUOUS` | 出納帳の置き場に同じ名前のファイルがあり、どれを使うか決められません。 |
    | `CASHBOOK_SHARE_FAILED` | 出納帳をサービスアカウントと共有できませんでした。もう一度［登録する］を押すと続きから進みます。 |
    | `CASHBOOK_COPY_FAILED` | 出納帳を雛形から作れませんでした。もう一度［登録する］を押してください。 |
    | `CASH_FOLDER_CHOICE` | フォルダを選んでください。 |
    | `CASH_NOT_REGISTERED` | この顧客には現金レシートが登録されていません（「設定」で登録できます）。 |
    | `CASH_ALREADY_RUNNING` | 現金レシートの記帳が起動中・記帳中です（または状態を確かめられません）。終わると上の帯に出ます。 |
    | `CASH_START_FAILED` | 記帳を起動できませんでした（HTTP <detail.status>）。 |
    | `CASH_START_UNCONFIRMED` | 起動の返事が受け取れませんでした。記帳が動いているかもしれないので、状態を確かめています。 |
    | `WRITE_VERIFY_FAILED` | 書き込みを確かめられませんでした。もう一度押してください。 |
    | `FOLDER_STRUCTURE` | 顧客のフォルダの形が想定と違います。 |

    ほかに `TEXT.cash` に置く文: 確かめの窓の見出し（「現金レシートの記帳」）と文（11 の 2）・起動の成功の文（11 の 5）・帯の文（8）・欄の文（9）・登録の文（14）。

16. **安全**: 足す関数は `innerHTML`・`insertAdjacentHTML`・`outerHTML`・`document.write` を使わない（今のファイルの流儀）。リンクは `CASH_BOOK_URL_PREFIX` で始まる URL だけ。画面からサーバーへ送るのは顧客 ID と、登録の `cashFolderId`（下調べの返事の値）だけ（C7。サーバーが確かめ直す）。

17. **テスト `test/cash-ui.test.js`**（`cashui N`。`browserWorld` を使い、1 件ずつ子プロセス＝`freee-card-names-ui.test.js` の `asyncTest` と同じ形。値はすべて架空。`.steps`・`.workspace` の節は `freee-card-names-ui` のように自分で足す）:
    1. 上のメニューは「取込・記帳」、設定の戻るは「取込・記帳へ戻る」（HTML の文字）。
    2. 顧客を選ぶと切り替えが見え、既定はクレカ明細（`aria-pressed`・`workspace` の class に `cash-mode` が無い・`cash-panel` は隠れる）。顧客が無い・設定を開いた → 切り替えは隠れる。
    3. 未登録の顧客: `mode-cash` は押せず「設定で登録できます」。オーナーでない: 押せず「オーナーだけ」の文。`chooseCashMode('cash')` を直に呼んでも変わらない。
    4. 現金の表示: `workspace` の class が `workspace cash-mode`・`.steps` と `final-wrap` が隠れる・`cash-panel` が見える。HTML の CSS に 3 の規則が全部ある（`.workspace.cash-mode > .panel:not(.customers):not(.cash) { display: none; }`・`[hidden]` の 3 つ・`.panel.cash` の位置 2 つ）。クレカ明細に戻すと元どおり（`files-content`・`review-content`・`import-button` の状態も切り替えの前と同じ）。
    5. 現金の表示に入ると `webAppCashOverview` が 1 回・引数は `[顧客 ID]`。返事の本数（まだ読んでいない・要確認が残る・対象外）・月の表・フォルダ名・出納帳のリンク（`href` がそのまま）が出る。`tooMany`・`review.available: false`・`ok: false`（コードの文）の 3 通り。
    6. 古い数えを捨てる（返事を `defer` にし、返る前に顧客を変える／クレカ明細に戻す → 返事は描かれない）。
    7. 起動: 確かめの窓に本数と「途中で止められません」。いいえ → 呼ばない。はい → `webAppStartCashRun` が 1 回・引数は `[顧客 ID]` だけ。返事の後 `isMutationBusy()` は false・顧客一覧のボタンが押せる・`chooseCustomer` で別の顧客へ移れる・`import-button` はクレカの条件どおり。
    8. 起動の後の帯「現金レシート：<名> 記帳中（開始 hh:mm）」（`hh:mm` はテストの中で同じ `Intl` で作る）。`setInterval` は 1 つ・間隔 15000。
    9. 問い合わせ: `advance` で `webAppCashStatus([顧客 ID])`。`RUNNING` の間、ほかのサーバー呼び出しは 0。`DONE` で帯が「完了：<summary>」・リンク・× に変わり、`intervals` が空になる。× で帯が消える（`hidden`）。
    10. 帯は残る: クレカ明細へ戻す・別の顧客を選ぶ・設定を開く、のどれでも帯の文が同じ。
    11. 古い状態の返事を捨てる（`defer` の間に × で消した・起動し直した → 前の返事で帯が変わらない）。問い合わせ中は次の `advance` で 2 本目を出さない。
    12. F5: bootstrap の `cash.state` が `RUNNING`・`STARTING` の顧客は、すぐ `webAppCashStatus` が 1 回・`setInterval` がある。`DONE`・空は呼ばない。オーナーでなければ呼ばない。
    13. 起動の返事のコード: `CASH_ALREADY_RUNNING` → 見張りが付く・注意のお知らせ／`CASH_START_UNCONFIRMED` →「起動しています」の帯／`CASH_START_FAILED`（`status: 403`）→「HTTP 403」の文・見張りなし・数えを 1 回呼び直す／投げた → エラーのお知らせ・数えを呼び直す。
    14. 2 回押し: 起動の返事が `defer` の間にもう一度押しても 1 回だけ。確かめの窓が開いている間にもう一度押しても窓の約束は 1 つ（`formatConfirmResolve` が置き換わらない）。
    15. 2 時間: `options.clock` で時計を進め、`RUNNING` が続いても 2 時間を過ぎたら問い合わせが止まり、帯が「2 時間たっても…」・× が出る。
    16. `UNKNOWN` の返事・呼び出しの失敗: 帯に出て、問い合わせは続く。`NONE` → 見張りが消える。
    17. 顧客一覧の札: 登録済みに「現金」、記帳中に「現金 記帳中」、終わって × で消した後は「現金」。
    18. クレカの記帳の最中（`state.importBusy = true`）でも現金へ切り替えられ、`cash-start` が押せる。顧客一覧は押せないまま。
    19. 数えの返事の `last.state` が `RUNNING` → 見張りが付く。
    20. 設定の「現金レシートの登録」: 切り替え（見出し・`aria-pressed`・3 つの欄の `hidden`）／顧客を選ぶ → 下調べの引数 `[ID, null]`・`defer` の間は「調べています…」／`READY` の中身／`alreadyRegistered` は押せない／`NEED_CHOICE` → ボタン → 下調べ `[ID, 選んだ ID]`／`STOPPED` の文と子の名前（ボタンは無い）／古い下調べを捨てる／法人は選べない。
    21. 登録: 確かめ → `webAppRegisterCashReceipts` の引数は `{customerId, cashFolderId}` のちょうど 2 つ → 成功で `webAppBootstrap` がもう 1 回・下調べがもう 1 回・その顧客の `mode-cash` が押せる。`ok: false` の文。登録の最中は設定の切り替え・戻る・`nav-import` が押せない。
    22. 顧客登録の後の［続けて現金レシートを登録］→ 現金の登録の欄にその顧客で下調べ。
    23. 文は全部 `textContent`: 顧客名・フォルダ名・summary に `<img src=x onerror=alert(1)>` を入れても、そのままの文字で出て `img` の要素ができない。`<script>` の中で足した関数に `innerHTML`・`insertAdjacentHTML`・`outerHTML`・`document.write` が無い。
    24. リンクの守り: `cashbookUrl` が `javascript:` などで始まるときはリンクを出さない（欄と帯の両方）。
    25. 現金の表示にしてからクレカに戻すと、選んだカードフォルダ・ファイル・要確認の入力（`partnerInputs`）がそのまま。
    変異 `U1〜U11`（確かめたら必ず元へ戻す。`false &&` などを本体に残さない）: U1 数えの世代の確かめを外す（6）／U2 状態の `token` の確かめを外す（11）／U3 `clearInterval` を外す（9）／U4 `cash-mode` の class を付けない（4）／U5 `chooseCustomer` で見張りを消す（10）／U6 起動の 2 回押しの守りを外す（14）／U7 bootstrap の立て直しを外す（12）／U8 summary を `innerHTML` で出す（23）／U9 2 時間の止めを外す（15）／U10 下調べの世代の確かめを外す（20）／U11 `manual_entry` の確かめを外す（`cashrun 51`）。

18. **テスト `test/cash-run.test.js` に足す**（`cashrun 51〜`。今のテストは変えない）:
    51. 処理管理に `manual_entry`（ファイル A に 2 行）・`success`（B）・`error`（C）→ 名前に印が無く型が合う A は「要確認が残る」、B・C は「まだ読んでいない」。`months` は今の形のまま、`review.months` は同じ順・同じ数。直下のファイルも分かれる。
    52. 処理管理のタブが無い・`openById` が投げる・行が上限を超える → `review.available: false`・`untouched`／`remaining` は `null`・`review.months` は `[]`。`pending`・`excluded`・`months` は今と同じ値。
    53. `tooMany` → `review.available: false`。
    54. 数えは Sheets API を 1 回も呼ばない（今ある数え方で 0）。処理管理の範囲の読みは 1 回だけ。
    55. 返す値に、ファイルの名前と処理管理の中身（ファイル ID・状態の文字）が入らない。

19. **決めたこと（Claude の判断。2026-12-02 利用者に報告し、了解をもらった＝「よい」）**:
    1. 切り替えは作業欄の上の帯に置く（格子に行を足すと今の並びのテストが崩れる）。
    2. クレカの記帳の最中でも現金へ切り替えて起動できる（§1.1 の「記帳中にも同時に」）。顧客を変えるのは、今までどおりクレカの記帳が終わってから。
    3. 顧客を選び直すとクレカ明細に戻る（既定）。
    4. 現金の表示と状態の問い合わせはオーナーだけ（入口の認可に合わせた。K-W1 で見直す）。
    5. 未記帳が 0 本でも［記帳を実行］は押せる。要確認が残るレシートは読み直すだけで行は増えない（確かめの窓に書く）。
    6. 問い合わせは 2 時間で止める（ジョブの上限は 3600 秒）。
    7. 帯の出納帳のリンクは、その顧客の数えを見たときに覚えた URL だけ（状態の返事に ID を足さない＝C13）。F5 の後、数えを見ていない顧客の帯にはリンクが出ない。
    8. 「要確認が残る」の数えは、出納帳の「処理管理」を `SpreadsheetApp` で 1 回読む（数えるときだけ。問い合わせでは読まない）。
    9. 下調べで「現金」のフォルダが見つからないとき、経費の中の子を画面から選ばせない（選び間違いを避ける。名前の一覧だけ出す。要るなら後で）。

### 7.2 監査（Opus 5.5 xhigh、12-02、`375996b`）の直し（2.4 で足した）

監査は Critical 0・High 0・Medium 0・Low 5。C6・C7・C11・C12・C13・見張りの状態の動き・クレカの流れが変わらないこと・数えの内訳は満たしている。Low は小さいので直す（直しの差分は Claude が読んで閉じる）。

1. **遅れて届いた bootstrap の返事で、終わった見張りを「記帳中」に戻さない（Low）**: `state` に `cashSeq: 0` と `cashTouched: {}`（顧客 ID → `{seq, state}`）を足す。`cashTrackRun`・`applyCashStatus`・`dismissCashRun` は、その顧客について `state.cashTouched[id] = {seq: ++state.cashSeq, state: <その後の顧客の cash.state>}` を入れる（消したときは `dismissCashRun` の前の顧客の `cash.state`）。`bootstrap()` は `gasCall('webAppBootstrap')` の**前**に `var cashSeqAtStart = state.cashSeq;` を控え、`state.customers` を入れた後（`renderSelection()` の前）に、`cashTouched[id].seq > cashSeqAtStart` の顧客の `cash.state` を `cashTouched[id].state` で上書きする（返事より画面の知っていることが新しい）。`cashResumeFromBootstrap(cashSeqAtStart)` は、`cashTouched[id].seq > cashSeqAtStart` の顧客を飛ばす（引数が無いときは今までどおり）。シナリオ: 登録の後の bootstrap の返事が、見張りが `DONE` を受け取り × で消した後に届き、`RUNNING` を持っていても、見張りは付かず、札は「現金」のまま、`webAppCashStatus` は呼ばない。
2. **問い合わせの返事が返らなくても 2 時間で止める（Low）**: `cashPollTick` は、`inFlight` で飛ばす**前**に `Date.now() - run.since > CASH_POLL_LIMIT_MS` を見て、過ぎていれば `stalled = true`（`inFlight` のままでも）→ 最後に `ensureCashPolling()`・`renderCashBanner()`・`renderCustomers()`・`renderCashPanel()`。`stalled` にした後に遅れて届いた返事は `pollCashStatus` の `token` の確かめで捨てない（同じ見張り）が、`applyCashStatus` は `stalled` の見張りには `DONE`・`FAILED`・`START_FAILED`・`NONE` だけを入れ（入れたら `stalled = false`）、動いている状態は入れない。
3. **テストの穴（Low）**: `cashui 14` に足す——`state.cashStartBusy = true` で `startCashRunFromPanel()` を直に呼ぶ → 窓も呼び出しも 0／窓が開いている間に `cashTrackRun(顧客, 'RUNNING', …)` で見張りを付けてから［実行する］→ 起動の呼び出し 0（窓の後の確かめ直し）。
4. **登録の確かめの窓の重なり（Low）**: `submitCashRegistration` の頭に `if (state.formatConfirmResolve) return;`。
5. **見た目（Low）**: 帯の出納帳のリンクは**終わった見張りだけ**（`stalled` には出さない。× は出す＝§7.1 の 8 のとおり）。`TEXT.cash.confirmText` の `'\n'` を外す（`textContent` では改行にならない）。名前を「」で囲むのはそのまま（読みやすい）。
6. **テストを足す**（`cashui 26〜`）: 1 のシナリオ（bootstrap の返事を `defer` → 見張りが `DONE` → × → 返事 `RUNNING` → 見張りなし・`webAppCashStatus` 0・札「現金」）と、同じ形で返事が `DONE`・見張りが動いている間に返事が古い `RUNNING` でも見張りが 2 つにならない／2 の返事が返らない（`defer` のまま時計を 2 時間進めて `advance`）→ `stalled`・`intervals` が空・帯に「2 時間たっても…」・後から `DONE` が届けば帯が「完了」になる／5 の帯のリンクが `stalled` に出ない。変異 `U12`（1 の `seq` の確かめを外す）・`U13`（2 の `inFlight` の前の確かめを外す）。今あるテストの期待値は変えない（`cashui 15` は `stalled` に×があることだけ見ていれば通る。リンクを見ていたら止めて報告）。

## 8. 変えてよいファイル

- 第 1 歩: `src/config.py`・`src/main.py`・`src/processing/manager.py`・`src/sheets/client.py`（タブの確かめだけ）・新しい `src/sheets/direct.py`・`src/sheets/run_lock.py`・`tests/`・`README.md`・`.env.example`
- 第 2〜4 歩: 新しい `65_CashReceipts.gs`・`80_WebApp.gs`（入口と bootstrap）・`81_WebAppUi.html`・`appsscript.json`・`06_ErrorCatalog.gs`（コード）・`test/`
- 第 4 歩で変えるのは §7.1 の 1 のとおり（`81_WebAppUi.html`・`66_CashRun.gs` の数えの内訳・テスト）
- 触らない: `02_CustomerMaster.gs`・`59_CustomerRegistration.gs`・`70`・`71`・`10`〜`58`

## 9. 実装の順と、入れるまでの手順

1. 利用者の了解 → この仕様をコミット。§6.1 の公式文書の確かめ（Web 版 ChatGPT の調べ＋Claude が一次の文書で確かめる）→ 仕様 1.1。
2. 第 1 歩（worktree・go-job）→ Claude が差分を全部読む・pytest・ruff → Opus xhigh 監査 → 了解で main へ ff・push（＝本番ジョブ。メニューの実行に名乗りが足される）→ テスト顧客で試し: メニューから 1 回（今までどおり・「実行状況」に 1 行）／Cloud Console から `direct` で 1 回／2 つを続けて起動して後が `yielded`。
3. 第 2 歩（go-job）→ 監査 → 了解で `clasp push` → `opsPrepareCashReceipts()` 見るだけ → 了解 → `true` → テスト顧客で登録。
4. 第 3 歩 → 監査 → 了解で `clasp push`（**権限の許可し直し**）→ `clasp run-function` から起動して確かめ。
5. 第 4 歩 → 監査 → 了解で `clasp push` → 受入。

## 10. 受入（利用者）

1. 上のメニューが「取込・記帳」。顧客を選ぶと［クレカ明細｜現金レシート］。
2. 「設定」でテスト顧客に現金レシートを登録 → 置き場に出納帳ができる・「取込用」タブが現金の形。
3. ［記帳を実行］→ すぐ画面が返る → そのままクレカ明細を 1 本記帳できる → 帯が結果に変わる → 出納帳に行・レシートに【済】。
4. 記帳中にもう一度押せない。記帳中にメニューから同じ顧客を流すと、後のほうは何も書かない。
5. メニューからの実行は今までどおり。
6. （第 4 歩）テスト顧客で「現金レシート」を選ぶと、まだ読んでいない・要確認が残る・対象外の本数と、出納帳へのリンクが出る（12-02 の数えでは、要確認が残る 16 本）。
7. （第 4 歩）記帳中に F5 → 帯と顧客一覧の「現金 記帳中」が戻り、終わると帯が結果に変わる。
8. （第 4 歩）「設定」→「現金レシートの登録」でテスト顧客を選ぶと「登録済み」と出て、［登録する］は押せない。

## 11. Claude の判断（利用者の決定ではないもの）

1. 読み取りは Cloud Run に残す（GAS に作り直さない）。
2. 現金の情報は顧客マスターの列でなく別のタブ（クレカの核に触らないため）。
3. ジョブには「何行目」でなく ID を渡す。サービスアカウントにクレカのマスターを読ませない。
4. 同時の止めは出納帳の中に置く（画面とメニューの両方に効く）。メニューの実行にも足す。
5. 進み具合は「記帳中・開始時刻」だけで、何枚目かは出さない（C11。出すなら後で）。
6. 登録は「顧客登録」と別の操作（`registerCustomer_` を変えない）。新しい顧客は、顧客登録の後に続けて現金を登録する。
7. 画面からは本番の記帳だけ（検証はメニューに残る）。
8. 出納帳の名前は `<顧客名>_現金出納帳_<年度>`。

## 12. 利用者に確かめること

### 12.1 答えをもらったもの（2026-11-30）

- 現金だけの顧客: これから出てくるかもしれない。**第 1 段の後に別の仕様で足す。**
- 今メニューで記帳している顧客の出納帳: 記帳しているものは無いと考えてよい。**新しい出納帳ができてよい**（今ある出納帳を引き継ぐ入口は作らない）。
- 作った出納帳の置き場: 利用者がフォルダを指定した（ID はリポジトリに書かない。プロパティ `CASH_CASHBOOK_FOLDER_ID`）。クレカの転記シートの置き場とは別のフォルダ＝C9 を満たす。中には今ある出納帳と「現金自動記帳マスター」がある。
- 今のメニューの Apps Script: Claude が読んだ（§6.1）。
- 年度の付け替え: 第 1 段に入れない。**よい。**

### 12.2 まだ確かめること

（残りなし。雛形は下のとおり決まった）

答えをもらったもの（11-30 続き）:

- **現金出納帳の雛形（個人）**: 利用者がスプレッドシートを指定した（ID はリポジトリに書かない。プロパティ `CASH_TEMPLATE_INDIVIDUAL_ID`）。Claude が開いて確かめた: 名前は「【原本】…」で始まり、タブは `入力用`・`取込用`・`処理管理`・`AI詳細ログ` の 4 つ。今のメニューの Apps Script にもジョブにも雛形の ID は無かった（手で写す運用だった）。
- **雛形に `処理管理`・`AI詳細ログ` のタブがある** → 写しに前の記録が付いてくると、処理済みの印や重複の元として効いてしまう。準備の関数（§5.5）は、雛形のこの 2 つのタブのデータ行の数と、`入力用` のデータ行（`CASHBOOK_DATA_START_ROW` から下）の A〜C 列に値のある行の数を報告し、**どれかが 0 でなければ登録を `CASH_TEMPLATE_NOT_CLEAN` で止める**（登録のたびにも同じ確かめをする。雛形は直さない＝利用者が空にする）。
- レシートのフォルダをサービスアカウントが編集できない顧客: **共有は利用者が手で足す**（システムは下調べで知らせるだけ）。
- 作った出納帳にサービスアカウントを編集者として足す（§5.4）: **よい。**

## 13. 記録

### 13.1 第 1 歩（ジョブ）の実装と監査（2026-11-30）

- 実装: go-job（OpenCode・`opencode-go/deepseek-v4.1-flash`）4 回（最初の実装 28 分・直し 20 分・直し 2 回目・直し 3 回目）。worktree のブランチ `go/cash-direct`、最後は `dcdfd20`。
- テスト: 始める前 1450 passed・1 xfailed → 最後 1516 passed・1 xfailed。`ruff check`・`ruff format --check` 通過（どれも Claude が sbx で流し直した）。足したのは `tests/test_run_lock.py`（rl01〜rl46）と `tests/test_direct_mode.py`（di01〜di16）。既存のテストは期待値を変えていない（偽物の出納帳に名乗りの読み書きを足しただけ＝監査が確かめた）。変異の確かめは go-job の報告（Claude は流し直していない）。
- 監査（Opus 5.5 xhigh）3 回: `65c19a8` C0・H1・M4・L6 → `a56c544` C0・H0・M2・L3 → `8948d3e` C0・H0・M1・L4。High と Medium は全部直した（§4.6〜§4.8）。最後の Medium の直し（`dcdfd20`）は小さく、中身は監査が指定した形なので、Claude が差分とテストを読んで閉じた。
- 直さず記録したもの: §4.6 の 8・§4.7 の 4・§4.8 の 5。
- 2026-11-30 利用者の了解で main へ ff。`.env.example` は go-job の権限で触れなかったので Claude が足した。

### 13.3 第 2 歩（GAS のマスターと登録）の実装と監査（2026-11-30）

- 実装: go-job（OpenCode・`opencode-go/deepseek-v4.1-flash`）3 回（最初は 60 分の上限で止まり報告なし → 仕上げ 15 分 → 監査の直し）。worktree のブランチ `go/cash-gas`、最後は `cb39f83`。最初の回の後に落ちていた `cash 10` は、変異の消し忘れ（`if (false && …)`）が本体に残っていたため。
- テスト（worktree。固定データが無いので 97 件は前から落ちる）: 始める前 2359/2456 → 2396/2493 → 最後 **2410/2507**（落ちる 97 件は 3 回とも同じ。Claude が sbx で流し直した）。足したのは `test/cash-receipts.test.js`（`cash 1〜51`）。変異 K1〜K16 は go-job の報告（Claude は流し直していない）。今あるテストで変えたのは `phase0.test.js` のコードの数（61 → 74）だけ。
- 監査（Opus 5.5 xhigh）2 回: `b606668` C0・H1・M3・L7 → `cb39f83` C0・H0・M0・L4。High と Medium は全部直した（§5.8）。直さず記録したものは §5.8 の 7 と §5.9。
- 2026-11-30 夜 利用者の了解で main へ ff（`ff16f0e`）。main で全テスト **2507/2507**（固定データあり）。push の前の pull は gas-push-165 と一致（違いは `06_ErrorCatalog` だけ・`65_CashReceipts` は無し）。**23:02 `clasp push`（65 ファイル）＝gas-push-166**、push の後の pull は手元と 65/65 一致。入ったのは新しい `65_CashReceipts.gs` とエラーコード 13 個だけで、画面からはまだ呼べない。GitHub へは未 push。
- §9 の 3 の残り（2026-12-01、Claude が `clasp -u runner run-function` で流した。ID はここに書かない）:
  1. `opsPrepareCashReceipts(options)` 見るだけ: `stoppedBy` 無し・`changes` 0。雛形は開けて空（処理管理 0・AI詳細ログ 0・入力用 0）・タブ 4 つ・「取込用」13 列／置き場は開けて 7 本／置き場と雛形の編集者にサービスアカウントが居る／C9 のぶつかり無し／ジョブの名前の形は正しい／計画はタブ `CREATE`・プロパティ 5 つ `SET`。ジョブのプロジェクトは Cloud Console で確かめ、サービスアカウントは `deploy.yml` の形（共有に居たので実在）。
  2. 利用者の了解（「準備を書いてよい」）→ `true`: `applied: true`・`changes` 6。見るだけで確かめ直し: プロパティ 5 つ `ALREADY_SET`・タブ `EXISTS`（見出し一致）。§5.9 の 3（見出しの無いタブが残る）は起きなかった。
  3. `opsCashResolveFolder('TEST01')`: 経費の段の直下に「現金」を含む名前が 10 個あり `NEED_CHOICE`（仕様どおり）。利用者がテスト用の 1 つを指定。
  4. `opsRegisterCashReceipts('TEST01', <指定のフォルダ>)`: `{ok: true, alreadyRegistered: false}`。置き場は 7 → 8 本、`テスト顧客_現金出納帳_2026` が 1 冊（共有あり）。
  5. 押し直し（同じ入口）: `{ok: true, alreadyRegistered: true}`。置き場は 8 本のまま＝2 冊目なし。
  - **確かめていないもの**: 押し直しは B が true の行で早く戻る道（§5.4 の 4.1）を通ったので、印（`appProperties`）で引き継ぐ道は本番では通っていない。Web アプリから印が見えるか（§5.9 の 4）は第 4 歩で確かめる。「現金レシート」タブの行と出納帳の中のタブは、返り値と置き場の一覧で確かめただけで、開いては見ていない。
  - 利用者の判断（12-01）: 今のメニューのマスターに同じテスト顧客のフォルダが残っていてよい（`SAME_FOLDER_IN_MENU_MASTER`）。

### 13.4 第 3 歩（起動と状態）の実装と監査（2026-12-01）

- 実装: go-job（OpenCode・`opencode-go/deepseek-v4.1-flash`）3 回（最初の実装 → 監査の直し → 小さい直し）。worktree のブランチ `go/cash-run`、コミットは `6bdc5b5` → `0b9fe98` → 最後の直し（§6.10）。
- テスト（worktree。固定データが無いので 97 件は前から落ちる）: 始める前 2410/2507 → 2442/2541 → 2458/2555 → 最後 **2465/2562**（落ちる 97 件は毎回同じ。3 回とも Claude が sbx で流し直した）。足したのは `test/cash-run.test.js`（`cashrun 1〜50`）と `cash 52〜56`。変異 S1〜S19 は go-job の報告（Claude は流し直していない）。今あるテストで変えたのは、`phase0.test.js` のコードの数（74 → 78）・`webapp 02`（顧客の項目に `cash`）・`wsl 5`（入口 27 → 32）だけ。
- 監査（Opus 5.5 xhigh）2 回: `6bdc5b5` C0・H1・M3・L6 → `0b9fe98` C0・H0・M1・L2。High と Medium は全部直した（§6.9・§6.10）。監査役は最初に 1 回止まり（600 秒進まず）、続きを頼んで完了した。最後の直し（§6.10 の Medium 1・Low 1）は小さく、形は監査が指定したものなので、Claude が本体の差分とテスト（`cashrun 44〜50`）を読んで閉じた。直さず記録したものは §6.9 の 11 の残りと §6.10 の 4。
- Claude の判断（利用者に報告済み）: 状態の問い合わせの認可はオーナーだけ（Sheets API を呼ばないため。K-W1 で見直す）／出納帳と顧客の結び付き（印）の確かめは第 4 歩の後に決める／今あるテスト 2 本の期待値を変えた。
- 2026-12-01 21:10 利用者の了解で main へ ff（`f339a03`）。main で全テスト **2562/2562**（固定データあり）。push の前の pull は gas-push-166 と一致（違いは変えた 4 ファイルだけ・`66_CashRun` は無し）。`clasp push` は manifest（スコープ）の確認に答えられず「Skipping push.」（何も送られない）→ `clasp push --force` で **21:14 に 66 ファイル＝gas-push-167**、push の後の pull は手元と 66/66 一致。GitHub へは未 push。
- §9 の 4 の試し（2026-12-01、Claude が `clasp -u runner run-function` で流した。ID はここに書かない）:
  1. runner のログインし直しの前: `opsCashJobProbe` は `status: 0`（トークンに新しいスコープが無く `fetch` が投げた）。ログインし直し（利用者がブラウザで許可）の後: **`status: 200`・コンテナ 1**＝§6.7 の 5 の (b) は通った（Web アプリの GAS のプロジェクトのままで呼べる）。
  2. `opsCashOverview('TEST01')`: 未記帳 166・対象外 17（中のフォルダ 3 つ: 122・34・10）、`opsCashStatus` は `NONE`。本数が多く、比較用のレシートの束と見えたので、利用者に聞いた → 利用者「166 本を流す」。
  3. `opsStartCashRun('TEST01')`（21:21:11）: `{ok: true, state: 'RUNNING'}`。直後の `opsCashLastRunShape` は **`kind: 'EXECUTION'`**・`RUNNING`＝§6.7 の 5 の (a)（最初の返事に execution の名前が入る）と (c)（コンテナ名を省いて通る）、§6.10 の 4（名前の型）は通った。
  4. `opsCashStatus`: `DONE`・**「完了（対象なし）」**・終了 21:21:45（約 30 秒）＝状態の締め（「実行状況」の `done` と `summary` を読む）は動いた。**ただしレシートは 1 本も読まれていない**（数えは 166 本と出るのに、ジョブには 0 本に見えた）。
  5. **意図しない 2 回目の起動**: 「記帳中はもう一度起動できない」を確かめるつもりで続けて `opsStartCashRun` を流したが、1 回目がもう終わっていたので、拒まれずに 2 回目が起動した（21:22:01）。結果は同じ `DONE`・「完了（対象なし）」（21:22:41）。何も書かれていない・名前も変わっていない。Claude の手順の誤り（状態を見てから流すべきだった）。
  - **分かったこと**: 起動・状態の聞き取り・締め・名前の形は本番で動く。
  - **確かめられていないもの**: レシートのある記帳（途中の合図・【済】・結果の文）／記帳中の起動の拒み（C6）／`yielded`。**「対象なし」の原因は未確認**。見立ては、レシートのフォルダがサービスアカウントに共有されていない（ジョブの一覧は、見えないフォルダを空として返す。出納帳は登録のとき共有を足したので「実行状況」は書けている）。§12.2 のとおり、レシートのフォルダの共有は利用者が手で足す。足した後にもう一度流して確かめる。
  - **12-01 21:39 共有の後の流し直し（利用者が共有を足した）**: 起動前は `DONE`・未記帳 166。`opsStartCashRun('TEST01')` 21:39:58 `RUNNING`・`opsCashLastRunShape` は `EXECUTION`。記帳中（`opsCashStatus` が `RUNNING` と見てから）の 2 回目の `opsStartCashRun` は `CASH_ALREADY_RUNNING`＝**記帳中の起動の拒み（C6）は合格**。21:49:44 `DONE`・結果の文「要確認 / 成功159 / 手入力17」（約 10 分）。後の `opsCashOverview` は未記帳 16（2・5・9）・対象外 17。**「対象なし」の原因は共有だった**。まだ見ていないもの: 出納帳の行の中身・【済】の名前（未記帳が 166 → 16 に減ったことだけ見た）／`yielded`。
  - **12-02 残った 16 本の理由（Claude が出納帳の「処理管理」「入力用」を読んだ）**: 処理管理は 177 行（`success` 159・`manual_entry` 17・`duplicate` 1、ファイル 166）。`manual_entry` を持つファイルがちょうど 16（1 本は 2 行）＝残った 16 本と同じ。ジョブは「全明細が成功で `manual_entry` が 0」のときだけ【済】を付ける（`manager.py`）ので、要確認の行が 1 つでもあるファイルは名前が変わらず、`opsCashOverview` は未記帳に数える。**仕様どおり**。17 行は全部、両読みの要確認（K 列は ※金額要確認 9・※日付要確認 5・※読み取り要確認 3。O 列の理由は 金額が食い違う 12・文字からの読みが無い 3・日付が食い違う 1・先頭の桁の読み違いの疑い 1）。次に流すと 16 本は読み直されるが、`manual_entry` は処理済みの印に入るので行は書き足されない（読みの費用と時間だけ）。前からある「要確認の行が残るファイルは毎回読み直される」と同じ。画面（第 4 歩）で「未記帳」と「要確認が残る」を分けて見せるか利用者に聞いた → 12-02 利用者「はい」（§7 の 8）。

### 13.5 第 4 歩（画面）の実装と監査（2026-12-02）

- 実装: go-job（OpenCode・`opencode-go/deepseek-v4.1-flash`）2 回（最初の実装 41 分 → 監査の Low の直し 25 分）。worktree のブランチ `go/cash-ui`、コミットは `375996b` → `b8fdfc2`（間に main の仕様 2.4 を merge＝`c2a44ae`）。最初の回の終了コード 1 は、許されていない読み方を 4 回拒まれたため（作業は済んでいた）。
- テスト（worktree。固定データが無いので 97 件は前から落ちる）: 始める前 2465/2562 → 2495/2592 → 最後 **2499/2596**（落ちる 97 件は 3 回とも同じ集合。Claude が sbx で流し直した）。足したのは `test/cash-ui.test.js`（`cashui 1〜29`）と `cashrun 51〜55`。変異 U1〜U13 は go-job の報告（Claude は流し直していない）。今あるテストの期待値は変えていない（`lay 1〜5` を含む）。
- 監査（Opus 5.5 xhigh）1 回: `375996b` C0・H0・M0・L5。Low は全部直した（§7.2）。直しの差分は小さく、Claude が読んで閉じた（再監査はしない）。監査役は前のセッションの終わりで 1 回止まり、続きを頼んで完了した。
- 直しで go-job が選んだ安全側の読み（Claude が読んで良しとした）: §7.2 の 2 の「最後に 4 つを描き直す」は、2 時間で止めた見張りが出たときだけにした（毎回描き直すと `cashui 24` が赤になった）。
- 直さず記録する: bootstrap の返事に `cash` の項目が無い顧客を上書きするとき `{registered: true}` と置く（本番のサーバーは必ず `cash` を返すので通らない道。テストの偽物だけ）。
- 利用者の了解（12-02）: §7.1 の 19 の 9 つ。
- 2026-12-02 利用者の了解（「よい」）で main へ ff（`a9d9a1c`。CRLF の手順: 4 ファイルの hash-object が索引と同じ → unix2dos → refresh → ff → 5 ファイルを dos2unix して blob と一致）。main で全テスト **2596/2596**（固定データあり）。push の前の pull は gas-push-167 と 66/66 一致（送る違いは `66_CashRun`・`81_WebAppUi` だけ）。**23:01 `clasp push`（66 ファイル）＝gas-push-168**（スコープは変わらないので `--force` は要らなかった）。push の後の pull は手元と HEAD に 66/66 一致。タグは手元だけ。GitHub へは未 push。
- **受入（§10 の 1〜8）は利用者の F5 の後**。§5.9 の 4（印が Web アプリから見えるか）は、Web アプリから登録の続きの道を通ったときに確かめる（今は登録済みで早く戻る道しか通らない）。
- **2026-12-04 受入合格**（利用者「全て OK」、スクリーンショット 3 枚）。画面で見えたもの: 上のメニュー「取込・記帳」／テスト顧客で［クレカ明細｜現金レシート］・顧客一覧の札「現金」／数え＝まだ読んでいない 0・要確認が残る 16（月のフォルダ 3 つで 2・5・9）・対象外 17・出納帳のリンク・最後の記帳（12-01 21:39〜21:49 の「要確認 / 成功159 / 手入力17」）／［記帳を実行］の後、帯「記帳中（開始 20:07）」・お知らせ・札「現金 記帳中」・ボタンは押せず理由の文／終わると帯が「完了：完了（対象なし）」・リンク・×（設定の画面でも帯が残る）／「設定」→「現金レシートの登録」でテスト顧客は「登録済み」・［登録する］は押せない・戻るは「取込・記帳へ戻る」。
  - 「完了（対象なし）」の訳: 要確認が残る 16 本はジョブが読み直したが、中のレシートが全部処理済みの印（`manual_entry`）を持つので行を書かずに飛ばし（`skipped`）、書いた明細が 0 のときの文になる（`models.py`）。画面の「読み直しますが、行は増えません」と合っている。
  - **第 1 段（§1.2 の 1〜6）はこれで全部済んだ＝区切り。** 残り（後の段）: §1.3 の「第 1 段でしないこと」・§5.9 の 4・§6.9 の 11 の D の結び付き（印）を足すか・GitHub への push（main は origin より先。push すると本番ジョブも作り直される）。

### 13.2 本番への反映と試し

- 2026-11-30 19:59 main `d8ce04e` を push。CI・Deploy to Cloud Run とも成功＝本番ジョブに入った。main でも pytest 1516 passed・1 xfailed、ruff 2 つ通過。
- §9 の 2 の試し（2026-11-30 夜、テスト顧客＝マスター 2 行目、どれも `RUN_MODE=prod`。Claude が Cloud Console の「オーバーライドを使用して実行」から起動し、出納帳の「実行状況」タブとマスター F 列を読んで確かめた。ジョブの YAML の最終更新は 20:01＝この版）:
  1. メニューと同じ形（`TARGET_SCOPE=selected`・`TARGET_ROW=2`）: `receipt-ocr-job-rpqn4`。出納帳に「実行状況」タブができ（前は無かった）、見出し 8 つと 1 行: B `receipt-ocr-job-rpqn4:0`・C 空・F `done`・G `完了（対象なし）`。マスター F 列も `完了（対象なし）`＝今までどおり。**合格**。メニューそのものは押していない（メニューが送るのと同じ環境変数を Console から渡した）。
  2. `direct`（`TARGET_FOLDER_ID`・`TARGET_CASHBOOK_ID`・`RUN_REQUEST_ID`・`TARGET_LABEL=TEST`）: `receipt-ocr-job-2vp6k`。2 行目: C に渡した UUID・F `done`・G `完了（対象なし）`。**合格**。
  3. 続けて 2 つ（`direct` の `receipt-ocr-job-44wdb` → 約 20 秒後に `selected` の `receipt-ocr-job-vh7t9`）: 先は `done`（20:30:39〜20:31:18）、後は 20:30:58 に `yielded`（G 空）。マスター F 列は `エラー: 他の実行が記帳中`（§4.3 の 2 のとおり）。先の `direct` が後から終わっても F 列はそのまま＝`direct` はマスターに書いていない（C3）。**合格**。
  - 間の `receipt-ocr-job-d6znc` は、2 つ目のボタンが押せておらず 1 本だけ動いた回（`selected`・`done`）。試しには数えない。
  - **確かめていないもの**: テスト顧客に未処理のレシートが無く、4 回とも「対象なし」だった。記帳の途中の合図（`heartbeat`）と、レシートのある実行どうしの譲り（0 書き込み・0 rename）は、本番ではまだ動かしていない（pytest の `rl` で確かめたもの）。名乗りの間は約 40 秒（月のフォルダを見て回る時間）。第 3 歩の受入（§10 の 3・4）でレシートを置いて確かめる。
