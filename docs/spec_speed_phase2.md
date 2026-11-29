# レシート OCR 速くする 第 2 段（書き込みを数ファイル分まとめる）仕様・設計

版 1.1（2026-11-29。監査の直し＝§5.6 の順・W14・§11 の D1・D2・D5・D7・D8〜D10、§12）。対象は直下 `src/`（Python の Cloud Run Job）。クレカ明細自動仕訳には触れない。

前提のコード: 第 1 段（`docs/spec_speed_phase1.md`）が入った main（`e3b7c22` より後）。行番号でなく関数名で指す。

リスク: **高**（二重記帳の防止・状態の移り変わり・行の予約・追記に触る）。監査は Opus 5.5 xhigh。

---

## 1. 目的と、変えないもの

第 1 段の試し（`spec_speed_phase1.md` §12.5）で、並行 4 本の読みは 60 本を 3 分 36 秒で終えたが、本番は Sheets の**書き込み**の上限（利用者ごとに 1 分 60 回）に当たって止まった。今は 1 明細につき書き込みが 6 回ある。

| 今の書き込み（1 明細） | 回数 |
|---|---|
| 予約の追記（処理管理） | 1 |
| 数式の写し（入力用） | 1 |
| 行の値（入力用） | 1 |
| 状態 → `written` | 1 |
| AI 詳細ログの追記 | 1 |
| 状態 → 完了（`success` など） | 1 |

これを、**数ファイル分をまとめて 1 組にし、1 組につき 5 回**にする。10 ファイルを 1 組にすると、60 本（約 65 明細）で 約 390 回 → 約 30 回。

**変えないもの**: 読み（第 1 段のまま）・判定（`reconcile`／`merge_second_reader`／`review_amount`／重複）・補正・**書くマスと値**・状態の名前と順（`reserved` → `written` → 完了）・処理管理と AI 詳細ログの行の並び・`【済】`／`【重複】`／説明欄を付ける条件。

この仕様に入れないもの:

- 並行でない道（`READ_WORKERS=1`）・`text_first` の流れ・`dry_run` の書き方（どれも今のコードをそのまま通す）
- 書き込みの回数を数えて待つ仕組み（まとめれば上限に遠いので作らない）
- `cleanup_stale_reservations`・`recover_stale_written` の動き
- 出納帳にフィルターが掛かっているときの止め方、HEIC

## 2. 全体の形

```
今（並行の道）:
  ファイルごとに  [判定 → 重複の記録 → 予約 → (写し → 行 → written → ログ → 完了)×明細 → rename]

後（まとめ G 本）:
  ファイルごとに  [判定だけ＝計画を作る（書かない）]   … G 本たまるまで
  1 組ごとに      [重複の記録＋予約を 1 回で追記 → 確かめ → 写しを 1 回 → 行＋written を 1 回
                   → ログを 1 回で追記 → 完了を 1 回]
  その後、ファイルの順に [説明欄・rename]
```

- 計画（判定）は主スレッドで `files` の順に 1 本ずつ作る。書き込みは主スレッドだけ（第 1 段の P3・P4 のまま）。
- 「まとめ 1 本」（`WRITE_GROUP_FILES=1`）は**今のコードの道をそのまま通る**。

## 3. 安全の条件（すべてテストで確かめる）

| 番号 | 条件 |
|---|---|
| W1 | `WRITE_GROUP_FILES=1`、並行の道でない、または `dry_run` のときは、まとめの道を通らない。外への呼び出しの順・回数・引数は今と同じ |
| W2 | 読みの結果が同じなら、まとめ N 本で最後に残る中身は、まとめ 1 本と同じ: 「入力用」の各マスの値、処理管理の行の並びと値（`processedAt`・`reservationId` を除く）、AI 詳細ログの行の並びと値、Drive の rename・説明欄の呼び出しの順と引数、`CustomerResult` |
| W3 | 1 つの予約の状態は `reserved` → `written` → 完了 の順。行の値は、予約の確かめ（ぶつかり無し）が済んでから書く。`written` は行の値と**同じ 1 回の要求**で書く。完了は行の値より後 |
| W4 | 追記（`values.append`）は 5xx・通信の例外で送り直さない（第 1 段 P13 のまま）。重複の記録（状態 `duplicate`）は、予約がぶつかってやり直すときも**1 回しか追記しない** |
| W5 | 組の「追記・確かめ・数式の写し・行＋`written`」のどれかが例外なら、そのまま上へ上げる（顧客の処理が止まる）。その組と後ろのファイルには、rename・説明欄・以後の書き込みを 1 つもしない |
| W6 | 組の「AI 詳細ログの追記」「完了の状態」が例外でも、例外を外へ出さない・行を書き直さない・要手入力に上書きしない。ログに型の名前だけ出して先へ進む（状態は `written` のまま残りうる＝処理済みの印として数えられる） |
| W7 | rename（`【済】`・`【重複】`）と説明欄は、その組の「完了の状態」を試みた後に、ファイルの順で行う。条件は今と同じ |
| W8 | 記帳の順は `files` の順。`:-1` の印のファイル・画像からに使えない MIME のファイルに来たら、**先にたまっている組を書き終えてから**今の入口を呼ぶ |
| W9 | 状態を書き換える行は、自分の予約 ID で確かめた行だけ（第 1 段 P12）。覚えの無い予約 ID は、今の「読み直して探す」（`update_reservation_status`）へ 1 件ずつ回す |
| W10 | 数式の写しは、行番号の小さい順に並べた 1 回の要求（上の行から写す連なりを保つ） |
| W11 | 同じ組の中でも、別ファイルの重複は今と同じ向きで見つかる（前のファイルが元、後ろのファイルが重複） |
| W12 | 顧客の処理が例外で終わるとき、まだ書いていない計画は捨てる（何も書かない）。読みのスレッドの片付けは第 1 段 P7 のまま |
| W14 | 重複の記録（状態 `duplicate`）を、その元の明細と**同じ組で書かない**。計画したファイルの重複の元が、まだ書いていない計画のファイルなら、先にたまっている組を書き終えてから、そのファイルを次の組に入れる（元が書かれていないのに重複の記録だけが残ることを防ぐ） |
| W13 | ログ・例外の文に鍵・ファイルの中身・OCR の文字を足さない（今ある文はそのまま）。新しい文はファイル名と数字と型の名前だけ |

## 4. 設定

### 4.1 環境変数 `WRITE_GROUP_FILES`

- 整数 1〜20。無し・空は **1**（この仕様の実装コミットでは既定 1。既定を 10 にするのは §10 の別コミット）。
- 範囲外・整数でない値は `ValueError`（`READ_WORKERS` と同じ流儀。`main` が終了コード 1）。
- `RUN_MODE=compare` では読まない（値があっても 1）。
- 効くのは並行の道（`AI_FLOW=dual`・`READ_WORKERS` が 2 以上・読みの資源の工場あり）で、`dry_run` でないときだけ。

### 4.2 `src/config.py`

```python
def _parse_write_group_files(raw: str | None) -> int:
    """WRITE_GROUP_FILES を 1〜20 の整数にする。無し・空は 1。"""

@dataclass(frozen=True)
class AppConfig:
    ...
    write_group_files: int = 1     # 末尾（read_workers の後ろ）に足す
```

`load_config()` で `write_group_files=1 if runtime.is_compare else _parse_write_group_files(os.environ.get("WRITE_GROUP_FILES"))`。

### 4.3 `src/main.py`

`ai_config` のログの文の末尾（` 並行={n}` の後ろ）に ` まとめ={config.write_group_files}` を足す。

## 5. `src/sheets/client.py`（足す関数。今ある関数の動きは変えない）

### 5.1 行を作る関数に切り出す

今の関数の中身を「値を作る」部分と「送る」部分に分ける。今の関数は、作る関数を呼んでから送る形にする（送る要求は今と 1 バイトも変えない）。

```python
def _process_record_row(self, record: ProcessRecord) -> tuple[list, bool]:
    """処理管理の 1 行（A..K の 11 個＋L..Q の 6 個）と、L..Q に値があるか。"""

def _ai_log_row(self, record: AiLogRecord) -> list:
    """AI 詳細ログの 1 行（17 個）。"""

def _cashbook_row_data(self, row: int, item: CorrectedItem, file_link: str,
                       *, error_detail: str | None = None) -> list[dict]:
    """write_cashbook_row が送る data（range と values の並び）。"""

def _manual_entry_row_data(self, row: int, file_link: str, date_hint: str, error_hint: str,
                           *, corrected: CorrectedItem | None = None,
                           short_label: str | None = None,
                           amount: int | None = None) -> list[dict]:
    """write_manual_entry_row が送る data。"""
```

- `append_process_record`・`append_ai_log`・`write_cashbook_row`・`write_manual_entry_row` は、上の関数を使う形に書き換える。`append_process_record` の「L..Q が全部空なら `A:K` へ 11 個」も今のまま。

### 5.2 型

```python
@dataclass(frozen=True)
class RowRequest:
    """予約したい 1 行。"""
    file_id: str
    file_name: str
    receipt_index: int
    details: ReceiptDetails = field(default_factory=ReceiptDetails)

@dataclass(frozen=True)
class RowWrite:
    """「入力用」の 1 行に書く中身。kind は "item"（通常の行）か "manual"（要手入力の行）。"""
    kind: str
    file_link: str
    item: CorrectedItem | None = None        # kind="item" のとき必須
    error_detail: str | None = None          # kind="item": O 列の注記
    date_hint: str = ""                      # 以下は kind="manual"
    error_hint: str = ""
    corrected: CorrectedItem | None = None
    short_label: str | None = None
    amount: int | None = None
```

### 5.3 `append_process_records(records: list[ProcessRecord]) -> None`

- 空なら何も送らない。
- 1 回の `values().append`（`range="'{処理管理}'!A:Q"`・`USER_ENTERED`・`INSERT_ROWS`・`idempotent=False`）。`values` は各 record の 17 個（L..Q が空の record は `""` を 6 個）を、渡された順に。

### 5.4 `reserve_rows_group(entries: list[RowRequest | ProcessRecord]) -> list[tuple[int, str]]`

`entries` は、処理管理に足す行を**足したい順**に並べたもの。`ProcessRecord` はそのまま足す行（重複の記録）、`RowRequest` は予約する行。戻り値は `RowRequest` の順の `(出納帳の行, 予約 ID)`。

処理の順（今の `reserve_rows` と同じ考え方。違いは追記が 1 回・複数ファイル分であること）:

1. `requests = [e for e in entries if isinstance(e, RowRequest)]`。
2. `requests` が空: `append_process_records([ProcessRecord だけ])` を呼んで `[]` を返す（`entries` も空なら何もしない）。
3. `now = datetime.now(JST).isoformat()`。`attempt` を 0・1・2 で:
   1. `rows = self.find_available_rows(len(requests))`。
   2. `requests` の順に `rid = str(uuid.uuid4())` を作り、予約の `ProcessRecord`（`status=reserved`・`cashbook_row=row`・`reservation_id=rid`・`processed_at=now`・`details`。ほかの欄は今の `reserve_rows` と同じ既定）を作る。
   3. 追記する並び: `attempt == 0` なら `entries` の順で、`RowRequest` の所を予約の record に置き換えたもの。**`attempt >= 1` なら予約の record だけ**（重複の記録は足さない。W4）。`append_process_records(...)` を 1 回。
   4. `occupied, log = self._read_occupied_and_log()`、`active = self._active_from_log(log)`。ぶつかりの判断は今と同じ（自分の行が `occupied` にある、またはその行に自分のでない有効な予約がある）。
   5. ぶつかり無し: `self._remember_reservation_rows(my_rids, active)`、`logger.info("行予約成功: {rows}", step="row_reserve")`、`[(row, rid), …]` を返す。
   6. ぶつかり: この回の自分の予約を `expired` にする。`active` から自分の予約 ID の `sheet_row` が 1 つだけ見つかったものは、1 回の `values().batchUpdate`（`RAW`・`'{処理管理}'!F{n}`・`idempotent=True`）にまとめる。見つからないものは `update_reservation_status(rid, "expired")` を 1 件ずつ。
4. 3 回ぶつかった後は、今と同じく確かめをしない最後の予約: `find_available_rows` → 予約の record だけを `append_process_records` で 1 回 → 返す（行は覚えない）。

読みが失敗したら例外をそのまま上げる（第 1 段 P11）。

### 5.5 `copy_formulas_to_rows(rows: list[int]) -> None`

- `formula_copy_columns` が空、または `rows` が空なら何も送らない。
- `rows` を小さい順に並べ、行ごとに今の `copy_formulas_to_row` と同じ `copyPaste` の要求（`src = max(row - 1, data_start_row)`、`src == row` の行は飛ばす）を作ってつなげる。要求が 1 つも無ければ送らない。
- 1 回の `spreadsheets().batchUpdate`（`idempotent=True`）。

### 5.6 `write_rows_and_mark_written(writes: list[tuple[int, str, RowWrite]]) -> None`

`writes` は `(出納帳の行, 予約 ID, 書く中身)`。空なら何も送らない。

1. 知らない `kind` があれば、どの要求より先に `ValueError`。
2. `self._reservation_rows` に行が無い予約 ID は、**行の値より先に** `update_reservation_status(rid, "written")` を 1 件ずつ（W9）。ここで例外なら行の値は書かない（1.1。行だけ書けて状態が `reserved` のまま残ると、次の実行で二重になるため）。
3. `data` を作る: **先頭に**、覚えのある予約 ID の `{"range": "'{処理管理}'!F{n}", "values": [["written"]]}` を `writes` の順に並べる。その後ろに、`writes` の順で `kind="item"` は `_cashbook_row_data(...)`、`kind="manual"` は `_manual_entry_row_data(...)`。
4. 1 回の `values().batchUpdate`（`USER_ENTERED`・`idempotent=True`）。`written` は文字なので `USER_ENTERED` でも値は変わらない。

状態を先に並べる理由（1.1）: この要求が途中まで書けて失敗したとき、「状態は `written`・行は空」なら期限の後に `recover_stale_written` が `expired` にして書き直す（二重にならない）。逆の「行はある・状態は `reserved`」は二重になる。

### 5.7 `append_ai_logs(records: list[AiLogRecord]) -> None`

空なら送らない。1 回の `values().append`（今の `append_ai_log` と同じ範囲・選び方・`idempotent=False`）で、渡された順に。

### 5.8 `update_reservation_statuses(updates: list[tuple[str, str]]) -> None`

`(予約 ID, 新しい状態)` の並び。覚えのある予約 ID は 1 回の `values().batchUpdate`（`RAW`・`F{n}`・`idempotent=True`）。覚えの無い物は `update_reservation_status` を 1 件ずつ。空なら送らない。

### 5.9 回数の見込み（1 組）

| | 書き | 読み |
|---|---|---|
| 予約（空き行・追記・確かめ） | 1 | 2 |
| 数式の写し | 1 | 0 |
| 行＋`written` | 1 | 0 |
| AI 詳細ログ | 1 | 0 |
| 完了の状態 | 1 | 0 |
| 合計 | **5** | 2 |

## 6. 計画（`src/processing/planning.py`・新しいファイル）

```python
@dataclass
class PlannedRow:
    """予約して書く 1 行。"""
    receipt_index: int                 # 明細の番号。ファイル単位の要手入力は -1
    write: RowWrite                    # 「入力用」に書く中身（行番号は予約の後に決まる）
    ai_log: AiLogRecord | None         # AI 詳細ログの 1 行。ファイル単位の要手入力は None
    final_status: str                  # success / low_confidence / manual_entry
    details: ReceiptDetails            # 予約の追記の L..P

@dataclass
class FilePlan:
    file: DriveFile                    # reading.file（ダウンロードした実体）
    reading: FileReading
    has_marks: bool
    wait_ms: int
    plan_ms: int = 0                   # 計画を作るのに掛かった時間
    rows: list[PlannedRow] = field(default_factory=list)
    duplicate_records: list[ProcessRecord] = field(default_factory=list)   # 状態 duplicate
    cross_file: dict[int, ReceiptSource] = field(default_factory=dict)     # 重複で外した明細 → 元
    item_count: int = 0                # 使う明細の数（len(items)）
    skipped: int = 0                   # 今の result.skipped と同じ値
```

このファイルには型だけを置く（判定のコードは `manager.py`）。

## 7. `ProcessingManager`（`src/processing/manager.py`）

### 7.1 `_plan_file_dual`

```python
def _plan_file_dual(self, file, reading, cb, processed_keys, today, now, *,
                    known: list[ReceiptSource], has_marks: bool, wait_ms: int) -> FilePlan:
    """読みの結果から、書く中身を全部決める。Sheets・Drive には 1 回も書かない。"""
```

今の `_book_file_dual_body` の `dry_run` でない道を、**書き込みの手前まで**同じ順で行う。値の作り方（文・ラベル・メモ）は今のコードの文字列と 1 文字も変えない。

1. `file = reading.file`。
2. ダウンロード失敗: 今の `_manual_entry` と同じ警告ログを出し、`PlannedRow(receipt_index=-1, write=RowWrite(kind="manual", file_link=file.drive_link, date_hint=today, error_hint=f"{file.file_name}: DL失敗: {…}", short_label=None), ai_log=None, final_status="manual_entry", details=ReceiptDetails())` の 1 行だけの計画を返す。
3. 画像からも文字からも空: 同じく、今の文（`AI抽出失敗（両読み）: …`）とラベル（`※OCR/抽出要確認`／`※AI抽出要確認`）で 1 行の計画。
4. それ以外: 今と同じ順で `items`・`decisions`・`pending`・もう 1 人（`reconcile`・`merge_second_reader`・数の足し込み・`second_reader` のログ）・`corrected`・`validations`・`summary`・`details_by_index`・`same_file_duplicates`・`has_marks` のときの読み直しの置き換え。
5. 別ファイルの重複: 今と同じ（`reread_cross`／`cross_file`／`bookable`／`skipped`／`_log_duplicate_decisions`）。
6. `cross_file` の明細ごとに、今の `_append_duplicate_records` が作るのと同じ `ProcessRecord`（状態 `duplicate`）を `duplicate_records` に入れる（**追記はしない**）。
7. `review_amounts` を今と同じ条件・引数で作る（行番号に依らないので、予約の前に作ってよい）。
8. `bookable` の順に `PlannedRow` を作る:
   - 合った明細（`decision.matched`）: `write=RowWrite(kind="item", item=corrected[idx], file_link=file.drive_link, error_detail=duplicate_note)`。`ai_log` は今の `_write_item` が作るのと同じ `AiLogRecord`（メモの組み立ても同じ）。`final_status` は `low_confidence`（`corrected[idx].needs_review`）か `success`。
   - 合わなかった明細: 今の `_write_dual_review` と同じ `error_msg`・警告ログ・`short_label`・`amount`・`AiLogRecord`（`needs_review=True`・`memo=error_msg`）。`write=RowWrite(kind="manual", file_link=…, date_hint=corrected.date or today, error_hint=error_msg, corrected=corrected, short_label=…, amount=…)`。`final_status="manual_entry"`。
   - `details=details_by_index[idx]`。
9. `self._remember_booked(known, file, details_by_index, bookable)`（**計画の時点で**覚える。W11。組が例外で止まれば顧客ごと止まるので、覚えが先に進んでいても書き込みには出ない）。
10. `FilePlan` を返す（`plan_ms` は 1〜9 の所要）。

`_book_file_dual_body`・`_write_item`・`_write_dual_review`・`_manual_entry` は**変えない**（まとめ 1 本と並行でない道が使う）。

### 7.2 `_commit_group`

```python
def _commit_group(self, plans: list[FilePlan], cb: CashbookClient) -> CustomerResult:
    """たまった計画を 1 組として書く。戻り値は組の合計。"""
```

1. `plans` が空なら空の `CustomerResult` を返す。
2. `entries` を作る: 計画の順に、`plan.duplicate_records` を全部、続けて `plan.rows` の順に `RowRequest(file.file_id, file.file_name, row.receipt_index, row.details)`。
3. `reservations = cb.reserve_rows_group(entries)`（`entries` が空なら呼ばない）。例外はそのまま上げる（W5）。
4. `cb.copy_formulas_to_rows([row for row, _ in reservations])`。例外はそのまま。
5. `cb.write_rows_and_mark_written([(row, rid, planned.write), …])`。例外はそのまま。
6. `cb.append_ai_logs([planned.ai_log for … if planned.ai_log is not None])`。例外は `logger.error("AI詳細ログの追記に失敗（まとめ）: 明細={n} {type(e).__name__}", step="group_ai_log_error")` を出して続ける（W6）。
7. `cb.update_reservation_statuses([(rid, planned.final_status), …])`。例外は `logger.error("完了の状態にできない（まとめ）: 明細={n} {type(e).__name__}", step="group_final_status_error")` を出して続ける（W6）。
8. 計画の順に、ファイルごとの後始末（今の `_book_file_dual_body` の終わりと同じ条件。`failed` は常に 0＝追記が失敗すれば 3 で止まっている）:
   - `result.skipped = plan.skipped`、行ごとに `final_status` で `success`／`low_confidence`／`manual_entry` を数える。
   - `self._write_duplicate_descriptions(plan.file, plan.cross_file)`。
   - `plan.cross_file` が全明細（`item_count > 0` で `len(cross_file) == item_count`）なら `self._rename_as_duplicate(plan.file)`。
   - そうでなく、`success + low_confidence > 0` かつ `manual_entry == 0` なら `self._drive.rename_file_as_done(plan.file)`（失敗は今と同じ `rename_failed` のログ）。
   - `file_timing` の行を出す（§8）。
9. `group_timing` の行を出し（§8）、合計を返す。

### 7.3 並行の道に組み込む（`_process_files_parallel`）

```python
group = self._config.write_group_files
grouped = group > 1 and not self._config.dry_run
plans: list[FilePlan] = []

def flush() -> None:
    if not plans:
        return
    batch = list(plans)
    plans.clear()
    total に self._commit_group(batch, cb) を足す
```

ファイルのループの中:

- `kind == "dual"` で `grouped`: `plan = self._plan_file_dual(...)`。`plan.cross_file` の元（`ReceiptSource.file_id`）に、`plans` にたまっているファイルの `file_id` が 1 つでもあれば、**先に `flush()`**（W14）。それから `plans.append(plan)`、`len(plans) >= group` なら `flush()`。
- `kind == "dual"` で `grouped` でない: 今のまま `_book_file_dual`。
- `kind` が `skip`・`text_first`: **先に `flush()`**（W8）、それから今のまま `_process_file`。
- ループを抜けたら `flush()`（`try` の中。`finally` の `executor.shutdown` は今のまま）。

例外で抜けるときは `flush()` を呼ばない（W12）。

## 8. 所要時間のログ

- `file_timing`（ファイルごと、今の文のまま）: まとめの道では `書き` に `plan_ms`（計画を作る時間）を入れる。
- 新しい行。`step="group_timing"`: `所要（まとめ）: ファイル={n} 明細={m} 書き={ms}ms`（`_commit_group` の 2〜7 の所要。`m` は予約した行の数）。
- `customer_timing` の `書き合計` は、`plan_ms` の合計に組の所要の合計を足したもの。文の末尾に ` まとめ={G}` を足す（まとめの道を通らないときは 1）。

## 9. テスト（pytest。ネットワークを使わない。API は偽物。実際のレシートの値・店名を使わない）

新しいテスト: `tests/test_sheets_group.py`・`tests/test_manager_group.py`、設定は `tests/test_config.py` に足す。既存のテストは**変えずに通ること**（変えてよいのは `ai_config` の文の末尾に ` まとめ=1` が付くことによる期待の文と、`customer_timing` の文だけ。変えたテストは報告に 1 本ずつ挙げる）。

| 番号 | 確かめること | 条件 |
|---|---|---|
| U1 | §5.1 の切り出しの後も、`append_process_record`・`append_ai_log`・`write_cashbook_row`・`write_manual_entry_row` が送る要求（範囲・選び方・値）が切り出す前と同じ（既存の `test_sheets.py` が変えずに通る） | W1 |
| U2 | `append_process_records`: 3 件で `append` は 1 回・17 個ずつ・渡した順。L..Q が空の record は `""` 6 個。空の並びは 0 回。503 → すぐ例外で `execute` は 1 回、429 → 待って送り直す | W4 |
| U3 | `reserve_rows_group`: 2 ファイル 3 行＋重複の記録 2 件で、`append` は 1 回・`entries` の順。戻り値は `RowRequest` の順で、行は空き行の小さい順。確かめの後、自分の予約 ID の行を覚えている | W2・W9 |
| U4 | `reserve_rows_group` がぶつかる（別の実行の有効な予約が同じ行）: 自分の予約は `expired`、2 回目の `append` には**重複の記録が入っていない**、3 回ぶつかれば確かめなしの予約で `append` は計 4 回・重複の記録は最初の 1 回だけ | W4 |
| U5 | `reserve_rows_group`: `RowRequest` が無く重複の記録だけ → `append` 1 回・戻り値 `[]`・`batchGet` 0 回。確かめの `batchGet` が `HttpError` → 例外 | W5 |
| U6 | `copy_formulas_to_rows([9, 7, 8])`: `batchUpdate` 1 回で、要求の並びは 7・8・9 の順、各行は今の 1 行版と同じ要求。開始行そのもの（`src == row`）は飛ばす。空・列なしは 0 回 | W10 |
| U7 | `write_rows_and_mark_written`: 通常 2 行＋要手入力 1 行で `values.batchUpdate` は 1 回。`data` の**先頭**は覚えた行の `F{n}=written`、その後ろは 1 行版 3 回分をつなげたものと同じ。覚えの無い予約 ID は**行の値より先に** `update_reservation_status` で 1 件ずつ、それが例外なら `values.batchUpdate` は 0 回。知らない `kind` は `ValueError` で 0 回。偽物の覚えは予約 ID ごとに別の行にする | W3・W9 |
| U7b | W14: 同じ証憑の 2 本が続くとき、後ろのファイルの計画の後・組に入れる前に前の組が書かれる。前の組の行＋`written` が例外なら、後ろのファイルの `duplicate` の記録は処理管理に 1 行も無い | W14 |
| U8 | `append_ai_logs`・`update_reservation_statuses`: それぞれ 1 回にまとまる。空は 0 回。覚えの無い予約 ID だけ読み直しへ | W9 |
| U9 | **まとめ 1 本と N 本で中身が同じ**: 第 1 段 T5 と同じ 12 本（自動・要確認・もう 1 人で合う・M 列に金額の入る要確認・DL 失敗・どちらも空・`:-1` の印・使えない MIME・別ファイルの重複 2 組・同じファイルの中の重複・前の回の印があるファイル）。Sheets は**マスの中身を持つ偽物**（追記・値の書き込み・数式の写しを表に反映する）にし、`WRITE_GROUP_FILES=1`・`3`・`10`（`READ_WORKERS=4`）で、終わった後の「入力用」・処理管理（`processedAt`・`reservationId` を除く）・AI 詳細ログの中身、`drive` の rename・説明欄の呼び出しの列、`CustomerResult` が同じ | W2・W7・W11 |
| U10 | U9 の `WRITE_GROUP_FILES=10` で、書き込みの要求の数が 1 組あたり 5 以下（`:-1`・使えない MIME の前で組が切れることも数える） | §5.9 |
| U11 | 状態の順: 偽物が受けた要求の列で、どの予約も `reserved` の追記 → 確かめの読み → 行の値と `written`（同じ 1 回）→ 完了。行の値より前に完了が無い | W3 |
| U12 | 止まる所: (a) 予約の追記が例外 (b) 確かめの読みが例外 (c) 数式の写しが例外 (d) 行＋`written` が例外。どれも同じ例外が上がり、その組と後ろのファイルの rename・説明欄は 0 回、その後の Sheets の書き込みは 0 回、読みのスレッドが残らない。前の組は書き終えている | W5・W12 |
| U13 | 続ける所: AI 詳細ログの追記が例外 → 例外は上がらず完了の状態は書かれ、`CustomerResult` と rename はまとめ 1 本の正常時と同じ・行の値を書く要求は増えない。完了の状態が例外 → 例外は上がらず、rename・説明欄は行われる | W6 |
| U14 | `:-1` の印・使えない MIME のファイルの直前で、たまっていた組が先に書かれる（要求の列の順で確かめる） | W8 |
| U15 | 同じ証憑の 2 本が続くとき（まとめ 10）、後ろのファイルが重複になり、処理管理には前のファイルの予約の行 → 後ろのファイルの `duplicate` の行の順で並ぶ。後ろだけ `【重複】`。2 本は別の組で書かれる（W14） | W11・W14 |
| U16 | `WRITE_GROUP_FILES=1`・`dry_run`・`READ_WORKERS=1`・`flow="text_first"` のどれでも `_plan_file_dual`・`_commit_group` が 0 回（差し替えて数える）。`dry_run` で `WRITE_GROUP_FILES=10` は書き込み 0 回・予定の件数は今と同じ | W1 |
| U17 | `WRITE_GROUP_FILES`: 無し・空 → 1／`10` → 10／`0`・`21`・`a`・`1.5` → `ValueError`／`RUN_MODE=compare` では値があっても 1 | §4 |
| U18 | `group_timing` が組ごとに 1 行、`file_timing` がファイルごとに 1 行。新しい文に OCR の文字・店名・金額が無い | W13 |

テストの決まり: U9〜U15 は `READ_WORKERS` 4 と 8 の両方で動かす。順の確かめは要求の列で行い、`sleep` の長さに頼らない。

## 10. 実装の順と、入れるまでの手順

go-job は 3 歩。1 歩ごとに全テストと ruff（`ruff check`・`ruff format --check`）を通す。

| 歩 | すること | 通ること |
|---|---|---|
| 1 | §5（`client.py` の切り出しと足す関数） | 既存のテストが変えずに全部通る。U1〜U8 |
| 2 | §4・§6・§7（設定・計画・組の書き込み・並行の道への組み込み）、`main.py` のログ | U9〜U17 |
| 3 | §8 のログ、`README.md` の環境変数の表に `WRITE_GROUP_FILES` | U18 |

触ってよいファイル: `src/sheets/client.py`・`src/processing/planning.py`（新）・`src/processing/manager.py`・`src/config.py`・`src/main.py`・`README.md`・`tests/`。
触らないファイル: `src/compare/`・`src/ai/`・`src/ocr/`・`src/drive/`・`src/rules/`・`src/processing/reading.py`・`reconcile.py`・`duplicates.py`・`.github/`・`クレカ明細自動仕訳/`。`.env.example` の行は司令役（Claude）が足す。

入れるまで:

1. worktree で go-job（3 歩）→ 司令役が本体の差分を全部読む・sbx で pytest と ruff → ブランチにコミット。
2. Opus 5.5 xhigh の監査（§3 の W1〜W13、§11 の判断）。Critical／High は直して差分を確かめる。
3. 利用者の了解で main へ ff・push（既定は 1＝動きは今と同じ）。
4. 試し（テスト顧客。`spec_speed_phase1.md` §12.5 と同じやり方で、新しい試し用のタブへ）: `READ_WORKERS=4`・`WRITE_GROUP_FILES=10`・`RUN_MODE=prod`。見るもの: 止まらずに終わること、`sheets_retry` の回数、`group_timing`・`customer_timing`、試し用のタブの中身（前の試しで書けた行と値が同じか）。
5. 利用者の了解で既定の切り替え（別のコミット）: `READ_WORKERS` 4・`WRITE_GROUP_FILES` 10・`deploy.yml` を `--memory=1Gi`。
6. 記録（§12）、worktree とブランチの片付け（了解を得て）。

## 11. 分かっていて決めたこと（監査で確かめる）

| 番号 | 中身 |
|---|---|
| D1 | （1.1: 要求の中の並びは状態が先・行が後。§5.6）行の値と `written` を同じ 1 回の要求にする。今は別々の 2 回で、その間に落ちると「行は書かれたが状態は `reserved`」になり、期限切れの後に同じ明細がもう一度書かれうる。1 回にするとこの隙間が無くなる。ただし、Google が 1 回の `values.batchUpdate` を「全部か無しか」で扱うかは公式の資料で確かめていない。確かめられるまで、この要求の失敗は「どこまで書けたか分からない」として顧客を止める（W5） |
| D2 | 組の途中（予約の後、行の前）で止まると、最大でその組の分の予約が `reserved` のまま残る。次の実行で期限（`RESERVATION_TTL_MINUTES`）の後に `expired` になり、明細は書き直される。行はまだ書かれていないので二重にはならない。期限の前にもう一度実行すると、残った予約の行は飛ばして下の行に書く（空きの行ができる）。今も 1 ファイルの分で同じことが起きる |
| D3 | AI 詳細ログの追記が失敗しても、行は正しく書けているので要手入力に上書きしない（今は、合った明細ではログの失敗で行を要手入力に書き直している）。まとめの道だけの違い |
| D4 | 完了の状態が書けないと `written` のまま残る。`written` は処理済みの印に数えるので二重にはならない。期限の後、`recover_stale_written` が行の有無で `success`／`expired` にする（要確認の行も `success` になるのは今と同じ） |
| D5 | 重複の記録の追記が失敗したら顧客を止める（今は 1 件ずつ数えて続ける）。まとめの道では予約と同じ 1 回の追記なので分けられない |
| D6 | まとめの大きさの上限は 20。1 組が大きいほど、止まったときに残る予約が増える（D2） |
| D7 | 別ファイルの重複の覚え（`known`）は計画の時点で足す。`known` はその実行の中だけの物。ただし、それを元に作る重複の記録は処理管理に残るので、元の明細と同じ組では書かない（W14。1.1）。元の組が止まれば顧客ごと止まり、後ろのファイルの重複の記録は書かれない |
| D8 | 予約の追記の後で組が止まると、次のものが残り、後の実行は自動では直さない（1.1。今も 1 ファイルの分では起きる。まとめでは最大 1 組の分）: (i) 全部が重複のファイルは、重複の記録はあるが `【重複】` と説明欄が付かず、毎回読み直される（書き込みは無い）。(ii) 重複と記帳が混ざるファイルは、重複の記録が「前の回の印」になり、残りの明細が `※再読取要確認` の要手入力になる。(iii) 行＋`written` が実は書けていて失敗が返ったときは、`【済】` が付かず、AI 詳細ログが無く、状態は `written` → 期限の後 `success`。止まった実行の後は、処理管理の `reserved`・`written` の行とファイル名を人が見る |
| D9 | 数式の写しを全部先に、行の値を後に書く。今の 1 行ずつと同じ結果になるのは、写す列（`CASHBOOK_FORMULA_COPY_COLUMNS`）が全部、守る列（`CASHBOOK_PROTECTED_COLUMNS`）に入っているとき（既定はそう）。設定でこれを崩さない |
| D10 | 要確認・要手入力・重複の判断のログは計画の時点で出る。組が止まると、ログにあっても書かれていない明細がある（止まった組は `顧客処理失敗` の行の直前の `group_timing` が無いことで分かる） |

## 12. 記録

### 12.1 実装（2026-11-29）

ブランチ `go/speed-phase2`（main `09df5bc` から）。go-job（OpenCode・deepseek-v4.1-flash）2 回。司令役が毎回、本体の差分を全部読み、sbx で pytest と ruff を流した。

| コミット | 中身 | pytest |
|---|---|---|
| `8abfadd` | 第 1 歩（§5） | 1377 passed・1 xfailed |
| `1b67774` | 第 2・3 歩（§4・§6〜§8・README） | 1424 passed・1 xfailed |

作業前は 1347 passed・1 xfailed。ruff は 2 種とも問題なし。今の道（まとめ 1 本）は、文とログの組み立てを関数に切り出しただけ（`_item_memo`・`_ai_log_record`・`_dual_review_error_msg`・`_log_dual_review`・`_log_manual_entry`、`client.py` の行を作る 4 つ）。変えた既存のテストは `ai_config` の文 5 本と `customer_timing` の正規表現。

### 12.2 監査（Opus 5.5 xhigh、`09df5bc..1b67774`、2026-11-29）

**Critical 0・High 1・Medium 4・Low 6。** 今の道の切り出しは送る中身・文・順が同じ、まとめの道は正常時に今の道と同じ結果、と判定。

| 番号 | 中身 | 扱い |
|---|---|---|
| H1 | 同じ組の中で、後ろのファイルの重複の記録が、前のファイル（元）の予約と同じ追記で残る。その後で組が止まると、元は書かれていないのに重複の記録だけが残り、元のファイルを人が消すと、その証憑は記帳されないままになる | 直す（W14・§7.3） |
| M1 | 予約の追記の後で止まったときに残るもの（`【重複】` の付かない全部重複のファイル・前の回の印・`【済】` の付かないファイル）が仕様に無い | 記録（D8） |
| M2 | 行の値が先・`written` が後の並びは、要求が途中まで書けて失敗したとき二重になりうる | 直す（§5.6。状態が先） |
| M3 | 確かめなしの予約（3 回ぶつかった後）では、行を全部書いた後に状態を 1 件ずつ書くので、その途中の失敗で二重になりうる | 直す（§5.6。覚えの無い予約 ID の `written` を行より先に） |
| M4 | U9 に「同じファイルの中の重複」と「前の回の印があるファイルの別ファイル重複の注記」が無い | 直す（テストを足す） |
| L1 | U10・U12〜U15 が並行 4 だけ／U11 が「行より前に完了が無い」を直接確かめていない／U12 が「失敗した要求の後に書き込みが無い」を直接確かめていない／U9 の金額の確かめが別の行でも通る | 直す |
| L2 | U7 の偽物で、2 つの予約 ID が同じ行を覚えている。ぶつかりの片付けで予約 ID が 0 個・2 個以上見つかる道のテストが無い | 直す |
| L3 | 計画がファイルの中身を持ち続ける疑い | 記録（第 1 段 P15 で読みの終わりに `content` は空にしている。直しの依頼で確かめのテストを足す） |
| L4 | 数式の写しを先にまとめるのは、写す列が守る列に入っているときだけ今と同じ | 記録（D9） |
| L5 | 計画の時点のログは、組が止まると書かれていない明細も載る | 記録（D10） |
| L6 | `WRITE_GROUP_FILES` は `+5`・前後の空白・全角の数字も受ける（`READ_WORKERS` と同じ） | 記録 |

確かめられなかった点（監査）: `values.batchUpdate` が全部か無しかで扱われるか（§5.6 の並びで、どちらでも二重にならない側にした）／処理管理に空の行があるときの追記の位置（第 1 段 L3 と同じ）／まとめ 20 のときのメモリ。

### 12.3 直しと、直しの確かめ（2026-11-29）

直しの go-job 1 回（H1・M2・M3・M4・L1・L2）。本体の変更は 3 か所だけ（`write_rows_and_mark_written` の並びと順、`_process_files_parallel` の W14 の `flush()`）。司令役が差分を全部読み、sbx で 1443 passed・1 xfailed、ruff 2 種とも問題なし。ブランチは main の上へ載せ替えてあり、番号は `9fb821d`（第 1 歩）・`f3b27c9`（第 2・3 歩）・`785c9d5`（直し）。§12.1 の番号は載せ替え前のもの。

直しの差分（`f3b27c9..785c9d5`）を Opus 5.5 xhigh で確かめた: **Critical 0・High 0・Medium 0・Low 5。** H1・M2・M3 はどれも閉じたと判定（H1 は、前の実行の記録が元のとき・書き終えた組が元のとき・重複の連なり・元が複数のとき・前の回の印があるファイル、のどれでも）。

| 番号 | 中身 | 扱い |
|---|---|---|
| La | 行を覚えていない予約 ID の `written` で、`update_reservation_status` が「見つからない」（`False`）を返しても行を書く。処理管理の行を実行中に人が消す・並べ替えるときだけ起き、今の 1 行ずつの道も同じ | 記録（次の小さな直しで「`False` なら行を書かずに止める」） |
| Lb | 覚えの無い予約 ID の `written` を、行の値を組み立てる前に書いている。組み立て（科目の表の最初の読み）が通信の例外で落ちると、`written` だけが残る（期限の後に書き直される。二重にはならない） | 記録（次の小さな直しで「組み立て → 状態 → 要求」の順に） |
| Lc | 「状態は `written`・行は数式だけ」という状態が新しく起こりうる。使用済みの判定の列（`CASHBOOK_OCCUPIED_CHECK_COLUMNS`）と数式の写しの列が重なる設定だと、期限の後に空の行が `success` になる。既定（0,1,2 と 3,13）は重ならない | 記録（D9 と同じく、設定でこれを崩さない） |
| Ld | U11 の「覚えの無い予約 ID」の枝は実際には通らない。3 回ぶつかった後の道を `ProcessingManager` から通すテストが無い（`client.py` の単体テストでは確かめている） | 記録 |
| Le | U10 が「1 組 5 回以下・3 組以上」だけになり、前の版の回数の内訳より弱い。覚えの無い予約 ID 2 つのうち 2 つ目が失敗するテストが無い | 記録 |

確かめられなかった点: `values.batchUpdate` が途中まで書けるとき、要求の並びの前から順に書かれるか（§5.6 の並びはそれを前提にしている。全部か無しかなら並びは関係ない）。

### 12.4 本番ジョブに入れた・試し（2026-11-29 23 時台）

利用者の了解で main を `2ab4438` へ ff・push（その前に main が docs で 2 回進んだので載せ替えた。番号は順に `45fe783`・`3d93ad2`・`2ab4438`）。ff 後に main で 1443 passed・1 xfailed、ruff 2 種とも問題なし。CI と Deploy to Cloud Run は `2ab4438` で成功。既定は `WRITE_GROUP_FILES=1`。

試し（§10 の 4。`spec_speed_phase1.md` §12.5 と同じやり方で、新しい試し用のタブへ。`READ_WORKERS=4`・`WRITE_GROUP_FILES=10`・`RUN_MODE=prod`・テスト顧客だけ）: 実行 `receipt-ocr-job-pnmqv`。

| 見たもの | 結果 |
|---|---|
| 終わり方 | 最後まで完了（`顧客処理完了`。成功 54・手入力 11。エラーの行 0） |
| 所要 | 60 本で全体 217.0 秒・読み合計 790.3 秒・**書き合計 13.5 秒**（`customer_timing`）。組は 6 つ（10 本ずつ・明細 10〜13）、1 組の書きは 1.9〜2.9 秒（`group_timing`） |
| 送り直し | `sheets_retry` 0・`ai_rate_retry` 0（第 1 段だけの試しは 429 が続いて 47 本で止まった） |
| 処理管理（試し用） | 65 行・60 ファイル。状態は `success` 54・`manual_entry` 11 だけ（`reserved`・`written` の残り 0）。出納帳の行番号は 65 個とも別 |
| AI 詳細ログ（試し用） | 65 行 |
| 「入力用」（試し用） | 元からあった 98 行は、書く 8 列（A・B・C・F・G・K・M・O）の値も並びもそのまま。足された行は 65 |
| 前の試しとの比べ | 前の試し（まとめなし）で書けた 50 明細は全部今回にもあり、日付と金額は 48 明細で同じ・2 明細で違う、状態は 1 明細で違う（読みは実行のたびに少し揺れる。書き方の違いではない） |
| 元のタブ | 「入力用」「処理管理」「AI詳細ログ」は前後で中身が同じ（照合値が一致） |

気づき: 元の「入力用」は途中に空き行があり、新しい行は上の空き行から順に入る（今の 1 行ずつの道と同じ動き）。

残り: §10 の 5（既定の切り替え＝`READ_WORKERS` 4・`WRITE_GROUP_FILES` 10・`--memory=1Gi`。利用者の了解で、別のコミット）→ 6（片付け）。§12.3 の La・Lb は小さな直しの候補。

### 12.5 既定の切り替え・片付け（2026-11-29 23:4x）

利用者の了解で、既定を `READ_WORKERS=4`・`WRITE_GROUP_FILES=10`（`src/config.py` の「無し・空」のときの値。go-job 1 回）、ジョブのメモリを `--memory=1Gi`（`deploy.yml`）にした。`AppConfig` を直接作るときの既定は 1・1 のまま。比較（`RUN_MODE=compare`）は 1・1 のまま。main `f45447d`（`deploy.yml`・`.env.example`）・`dbfd2d0`（既定とテスト・README）。main で 1450 passed・1 xfailed、ruff 2 種とも問題なし。CI と Deploy to Cloud Run は `dbfd2d0` で成功。

本番での確かめ: 環境変数を足さない検証（`receipt-ocr-job-nzv4m`、`RUN_MODE=validate`・テスト顧客）の `ai_config` が `並行=4 まとめ=10`、完了。ジョブのメモリの表示は見ていない。

片付け（利用者の了解）: 試し用の 6 タブ（`…_試し1129`・`…_試し1129b`）を消した（消した後も元の 3 タブの照合値は同じ）。worktree `receipt-20261129-speed-phase1`・`receipt-20261129-speed-phase2` とブランチ `go/speed-phase1`（`e3b7c22`）・`go/speed-phase2`（`dbfd2d0`）を消した（どちらも `origin/main` に入っている）。

残り: §12.3 の La・Lb（小さな直しの候補）。全顧客での最初の本番の実行で `customer_timing`・`group_timing`・`sheets_retry` を見る。戻すときは実行の環境変数で `READ_WORKERS=1`（まとめも効かなくなる）。
