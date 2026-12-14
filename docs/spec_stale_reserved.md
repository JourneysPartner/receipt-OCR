# レシート OCR: 状態が書けなかった予約で、同じ明細をもう一度記帳しない 仕様 1.2

- 2026-12-13 起こした（種は `docs/spec_review_amount.md` §11.3 の中 2）。1.0 を利用者が了解（12-13）。1.1＝監査の直し（§10。§5.4 は §10.2 に置き換え、§5.5.2 に §10.1 の条件を足した）。1.2＝再監査の直し（§10.5）。
- リスク: 高（二重記帳・状態の移り変わり・金額）。監査は Opus 5.5 xhigh。
- 実装は worktree の go-job（OpenCode + Go）。Claude はコード・テストを書かない。

## 1. 目的

出納帳の行は書けたのに、処理管理の状態が `reserved` のまま残ることがある。`reserved` は処理済みに数えないので、次の実行でそのファイルが読み直され、同じ明細が別の行にもう一度書かれる（金額が二重になる）。これを 2 か所で止める。

1. **元で止める**: 状態 `written` が書けないと分かったら、出納帳の行を書かない。
2. **始めに拾う**: 実行の始めに、`reserved` のまま残った予約の出納帳の行を見て、その予約のファイルのリンクが入っていれば「書き済み」にする（記帳し直さない）。

## 2. 今の穴（コードで確かめた事実）

`src/sheets/client.py`:

- `update_reservation_status(rid, 状態)` は、予約の行番号を覚えていれば（`_reservation_rows`）その行へ直に書く。覚えていなければ `_read_process_log_all()` で処理管理を読んで探す。
- `_read_process_log_all()` は `HttpError` を呑んで `[]` を返す。だから読めなかったとき・予約 ID が見つからないとき、`update_reservation_status` は例外を出さずに `False` を返す。**戻り値を見ている呼び出し元は 1 つも無い。**
- 行番号を覚えないのは、(a) 予約が 3 回ぶつかった後の「確かめをしない最後の予約」、(b) 確かめの読みで自分の予約 ID が 1 行に決まらなかったとき。
- まとめの道（本番の既定。`write_rows_and_mark_written`）は、覚えの無い予約 ID の `written` を行の値より前に 1 件ずつ書く。ここが `False` でも止まらず、行の値を書く → 行はあるのに状態は `reserved`。後の `update_reservation_statuses` も同じ理由で `False` → `reserved` のまま。
- 1 明細ずつの道（`_write_item`・`_write_dual_review`・`_write_amount_invalid_as_manual`・`_manual_entry`）は、行を書いた後に `written` を書く。その後の状態の書き込みが全部失敗（例外でも `False` でも）すると、行はあるのに `reserved` のまま。
- `get_processed_keys()` が数えるのは `success`・`low_confidence`・`manual_entry`・`written`・`duplicate` だけ。**`reserved` は期限（30 分）の前でも処理済みでない** → 次の実行が 30 分以内でも、そのファイルは読み直される。
- `cleanup_stale_reservations` は、30 分より古い `reserved` を出納帳の行を見ずに `expired` にする。処理管理の読みは `_read_process_log_all()`（読めなければ黙って何もしない）。
- `recover_stale_written` は、30 分より古い `written` を、出納帳の行が埋まっていれば `success`・空なら `expired` にする（この仕様では変えない）。
- 出納帳の A 列（`cashbook_column_map["ファイルリンク"]`）には、どの行の書き方でも `DriveFile.drive_link`（`https://drive.google.com/file/d/<ファイル ID>/view`）がそのまま入る。処理管理の A 列はファイル ID、G 列は出納帳の行番号。

## 3. 作業範囲

- 変える: `src/sheets/client.py`（§5）・テスト（§7）・`README.md` の予約の状態の節（477〜489 行あたり。§5.6）。
- 変えない: `src/processing/manager.py`（呼び出しの順・数え方・ログ）・`recover_stale_written`・`_read_process_log_all`・`_read_process_log_strict`・`_read_occupied_and_log`・`reserve_rows`・`reserve_rows_group`・`update_reservation_statuses`・`get_processed_keys`・`_DONE_STATUSES`・状態の名前・処理管理の列・設定と環境変数・`クレカ明細自動仕訳/` の下。
- しないこと（記録だけ。§9）: 状態が `error` の行を出納帳から拾うこと・`text_first` の流れで行を書いた後の失敗を `error` にしない直し・`recover_stale_written` をリンクで確かめる形にすること。

## 4. 安全の条件（変えない。すべてテストで確かめる）

- S1 `reserved` を「書き済み」にするのは、出納帳のその行のリンクの欄が、その予約のファイルのリンクと**完全に同じ**ときだけ。空・別のファイル・読めない・決められないときは、今と同じ扱い（期限の後に `expired`）。
- S2 始めの読みが失敗したら、空として進めない（例外をそのまま上げる）。
- S3 `expired` にする条件は今と同じ（`reserved`・書き済みでない・`processed_at` が期限より古い）。期限の前の `reserved` を `expired` にしない。
- S4 まとめの道で、覚えの無い予約 ID の `written` が書けなければ（例外でも `False` でも）、行の値を 1 つも送らない。
- S5 この変更で増える書き込みは、処理管理の F 列（状態）だけ。出納帳（入力用）・AI 詳細ログ・マスターには 1 字も足さない。
- S6 `dry_run`・validate では今どおり呼ばれない（`manager.py` は変えない）。
- S7 ログと例外の文に、予約 ID・ファイル ID・リンク・表の値を出さない（件数と状態の名前だけ）。
- S8 書き込みの入口の名乗りの確かめ（`_guard_write()`）は今どおり最初に呼ぶ。

## 5. 実装（`src/sheets/client.py`）

### 5.1 例外の型を足す

`ProcessLogHeaderError` の近くに置く。

```python
class ReservationStatusError(RuntimeError):
    """予約の状態を書けなかった（処理管理に予約の行が見つからない）。"""

    def __init__(self) -> None:
        super().__init__("処理管理に予約の行が見つからず、状態を書けません")
```

### 5.2 `_read_process_log_for_update(self) -> list[list[str]]`（新しい）

処理管理 `A:Q` を `_execute(..., idempotent=True, sleep=self._sleep)` で読み、`r.get("values", [])` を返す。**`try` で囲まない**（`HttpError` はそのまま上げる）。タブの有無は確かめない。

### 5.3 `update_reservation_status(self, reservation_id, new_status) -> bool`

処理の順:

1. `self._guard_write()`。
2. 行番号を覚えていれば今どおり（その行の F へ 1 回書いて `True`）。**この道は 1 字も変えない。**
3. 覚えていなければ、最大 2 回くり返す: `_read_process_log_for_update()` で読む → 上から探して最初に予約 ID が合った行の F へ書いて `True`（今と同じ「最初の一致」）。見つからなければもう 1 回だけ読み直す（間に待ちは入れない）。
4. 2 回とも見つからなければ、`logger.error(f"予約の状態を書けません: 処理管理に予約の行がありません 状態={new_status}", extra={"step": "reservation_status_missing"})` を出して `False`。

変わる点は 2 つだけ: 読みの失敗が `False` でなく例外になる／見つからないとき 1 回読み直してからログを出す。見つかったときの要求（範囲・値・`valueInputOption="RAW"`）は今と同じ。探して見つけた行番号は覚えない（今どおり）。

### 5.4 `write_rows_and_mark_written`

覚えの無い予約 ID の所だけ変える:

```python
for _row, rid, _write in writes:
    if remembered.get(rid) is None:
        if not self.update_reservation_status(rid, ProcessStatus.WRITTEN.value):
            raise ReservationStatusError()
```

ほか（知らない `kind` を先に落とす・`written` を先頭に並べる・1 回の `batchUpdate`）は変えない。上がった例外は今の例外と同じ道を通る（`_commit_group` は W5 のとおり外へ出す。予約は `reserved`・行は空のまま残り、期限の後に `expired` → 次の実行で読み直す＝行が無いので正しい）。

### 5.5 始めの拾い直し

#### 5.5.1 `_read_links_and_log(self) -> tuple[dict[int, str] | None, list[list[str]]]`（新しい）

1. `link_col = self._config.cashbook_column_map.get("ファイルリンク")`。`int` でない（`bool` も不可）・負・`protected_columns` に入っている → リンクは確かめられない: `return None, self._read_process_log_for_update()`。
2. それ以外は 1 回の `values().batchGet` で 2 つの範囲を読む（`_read_occupied_and_log` と同じ作り・同じ `_execute(idempotent=True)`）:
   - `'<入力用>'!<列><開始行>:<列>`（列は `link_col` の 1 列だけ、開始行は `cashbook_data_start_row`）
   - `'<処理管理>'!A:Q`
3. 返事の `valueRanges` が並びでない・長さが 2 でない → `RuntimeError(_MALFORMED_BATCH_GET)`（`_read_occupied_and_log` と同じ）。`values` の鍵が無い範囲は空。
4. リンクは `{開始行 + i: str(セル).strip()}`（空の行・空のセル・空白だけのセルは入れない）。
5. 例外はそのまま上げる（S2）。

#### 5.5.2 `_written_reserved_rows(values, links) -> set[int]`（新しい。`@staticmethod`・読み書きをしない）

戻りは「書き済みにする処理管理の行番号（2 始まり）」。

1. `links is None` → 空の集合。
2. 処理管理の各行（見出しの次から）で、状態が `reserved` か `written`・G 列が整数に読める行を「有効な予約」として、出納帳の行ごとに数える（`_active_from_log` と同じ条件）。
3. 状態が `reserved` の行のうち、次を**全部**満たすものを戻りに入れる:
   - A 列（ファイル ID）が空でない（前後の空白を除く）。
   - G 列（出納帳の行）が整数に読める。
   - その出納帳の行を指す有効な予約が、この 1 行だけ（2 で数えた数が 1）。
   - `links.get(出納帳の行)` が、`DriveFile(file_id=<ファイル ID>, file_name="", mime_type="", folder_id="").drive_link` と完全に同じ（リンクの形を文字列で写さない）。
4. 列の足りない行・読めない値は飛ばす。例外を投げない。

`processed_at`（期限）は見ない。出納帳に自分のファイルのリンクがあることが証拠なので、期限の前でも書き済みにする（§2 のとおり、期限の前でも読み直されるため）。

#### 5.5.3 `cleanup_stale_reservations(self, ttl_minutes: int = 30) -> int`

処理の順:

1. `self._guard_write()`。
2. `links, values = self._read_links_and_log()`。
3. `promote = self._written_reserved_rows(values, links)`。
4. `expire`: 状態が `reserved`・`promote` に無い・`processed_at` が読めて期限より古い行（今の条件のまま。読めない `processed_at` は飛ばす）。
5. `promote` と `expire` が両方空なら何も送らず `0`。
6. 1 回の `values().batchUpdate`（`valueInputOption="RAW"`・`_execute(idempotent=True)`）で、行番号の小さい順に `'<処理管理>'!F<行>` へ、`promote` は `written`・`expire` は `expired`。
7. ログ（件数だけ）: `promote` があれば `logger.warning(f"書き済みの reserved {n} 件を written にしました", extra={"step": "cleanup_promoted"})`。`expire` があれば今の `stale reserved {n} 件回収`（`step: cleanup`）。
8. 戻りは `expire` の件数（今と同じ意味）。

`written` にした行は、今ある決まりで処理済みに数えられ、期限の後に `recover_stale_written` が `success` にする（`spec_review_amount.md` §11.3 の 2 つ目と同じ姿）。

### 5.6 README

予約の状態の節に 2 行足す: `reserved`（出納帳の行に同じファイルのリンクがある）→ 始めに `written`／状態 `written` が書けないときは行を書かない。

## 6. 入れる順（1 歩。小さいので分けない）

1. worktree `%LOCALAPPDATA%\go-job\worktrees\receipt-20261213-stale-reserved`・ブランチ `go/stale-reserved`（main から。push しない）。`--project` は worktree の根（Python は直下の `src/`）。
2. go-job の前に worktree で `pytest -q`・`ruff check src/ tests/`・`ruff format --check src/ tests/` を流し、始める前の数を控える。
3. go-job（§5・§7。依頼書は仕様の節を指す。変異の消し忘れの検索を入れる）。
4. Claude が差分を全部読む → worktree で pytest・ruff。
5. Opus 5.5 xhigh 監査（差分と、直に関わる所: `client.py` の予約まわり・`manager.py` の呼び出し元・§4 の条件・テスト）。C/H は直す、M は直すか記録。
6. 利用者の了解で main へ ff → main で pytest・ruff。
7. 利用者の了解で GitHub へ push（＝CI・本番ジョブの作り直し）→ §8 の確かめ。

## 7. テスト（pytest。ネットワークを使わない。値はすべて架空）

新しい `tests/test_sheets_stale_reserved.py`（偽の表は `tests/test_sheets_reservation_rows.py` の `FakeSheets` の作りにならう。そのファイルの今あるテストは消さない・弱めない）。

`update_reservation_status`（§5.3）:
- T1 覚えの無い予約 ID・読みが `HttpError`（500 が続く）→ 例外が上がる・書き込み 0。
- T2 1 回目の読みに無く 2 回目にある → 書いて `True`・読みはちょうど 2 回。
- T3 2 回とも無い → `False`・書き込み 0・読みはちょうど 2 回・`reservation_status_missing` のログが 1 つで、文に予約 ID が無い。
- T4 覚えている予約 ID → 読み 0・今と同じ 1 回の書き込み（今ある T17 が緑のまま）。
- T5 1 回目で見つかる → 読みは 1 回だけ。

`write_rows_and_mark_written`（§5.4。`tests/test_sheets_group.py` に足してもよい）:
- T6 覚えの無い予約 ID が処理管理に無い → `ReservationStatusError`・出納帳への値の要求 0（入力用は 1 字も変わらない）。
- T7 2 つのうち 2 つ目が無い → 1 つ目の `written` は書かれているが、行の値は 1 つも送られない。
- T8 例外の文に予約 ID が無い。

`_written_reserved_rows`（§5.5.2。Hypothesis の性質も 1 本: 戻りの行はどれも状態 `reserved`・リンクが完全一致・その出納帳の行の有効な予約が 1 つ／例外を投げない）:
- T9 リンクが同じ → 入る（`processed_at` が今でも・読めない文字でも入る）。
- T10 出納帳の行が空 → 入らない。
- T11 別のファイルのリンク・リンクの前後に余分な字・ファイル ID が別の ID の頭の一部 → 入らない。
- T12 同じ出納帳の行を指す有効な予約が 2 つ（`reserved` と `reserved`／`reserved` と `written`）→ どちらも入らない。同じ行を指す `expired`・`error` は数えない。
- T13 `links` が `None` → 空。
- T14 G 列が数字でない・A 列が空・列の足りない行 → 入らず、例外にならない。
- T15 状態が `written`・`error`・`expired`・`success` の行は、リンクが同じでも入らない。

`cleanup_stale_reservations`（§5.5.3）:
- T16 書き済み（若い）→ F が `written`。その後 `get_processed_keys()` に `<ファイル ID>:<番号>` が入る。
- T17 書き済み（古い）→ `written`。続けて `recover_stale_written` → `success`。
- T18 空の行・古い → `expired`（今どおり）／空の行・若い → `reserved` のまま。
- T19 別のファイルのリンクの行・古い → `expired`／若い → `reserved` のまま。
- T20 書き済みと期限切れが混ざる → 書き込みは `values.batchUpdate` 1 回・行番号の小さい順・戻りは期限切れの数だけ。
- T21 何も無い → 書き込み 0・戻り 0。
- T22 `batchGet` が `HttpError` → 例外・書き込み 0。返事の形が崩れている → `RuntimeError`。
- T23 `ファイルリンク` の列が対応に無い／守る列 → 読みは処理管理の `get` 1 回だけ・書き済みにしない・古い `reserved` は `expired`（今どおり）。
- T24 読みは `batchGet` ちょうど 1 回で、範囲はリンクの 1 列と処理管理 `A:Q` の 2 つ。
- T25 入力用のタブは 1 字も変わらない（S5）。`_guard_write` が最初に呼ばれる（名乗りが無ければ読みの前に例外）。
- T26 ログに ID・リンクが出ない（偽の ID の文字列がログのどこにも無い）。

通し（`CashbookClient` と偽の表で。`manager` は使わなくてよい）:
- T27 処理管理に `reserved`、出納帳のその行に同じファイルの行がある状態から始める → `cleanup_stale_reservations` → `recover_stale_written` → `get_processed_keys()` に印がある → `find_available_rows(1)` がその行を返さない。

変異の確かめ（1 つずつ入れて、名前を挙げたテストが赤になることを確かめ、必ず戻す。終わりに消し忘れを検索する）:
- V1 `_read_process_log_for_update` で `HttpError` を呑んで `[]`。
- V2 2 回目の読みをやめる／3 回読む。
- V3 `write_rows_and_mark_written` で `False` を見ない。
- V4 リンクの比べを「含む」にする。
- V5 リンクを見ず、行が埋まっていれば書き済み。
- V6 有効な予約が 2 つでも書き済みにする。
- V7 書き済みの行も `expired` にする（`promote` を除かない）。
- V8 若い空の `reserved` を `expired` にする（期限を見ない）。
- V9 `promote` を `success` で書く／`written` の行も戻りに入れる。
- V10 `_guard_write()` を外す。
- V11 ログに予約 ID を出す。

## 8. 入れた後の確かめ（Claude と利用者）

- CI（pytest・ruff）と Deploy to Cloud Run の成功。
- validate をテスト顧客で 1 回: エラー 0・今までどおりの数。
- 利用者の了解で、テスト顧客の記帳を 1 回: 今までどおり書ける・`reservation_status_missing`・`cleanup_promoted` のログが 0（普段は出ないのが正しい）。
- 読むだけの確かめ: テスト顧客の出納帳で、ジョブが書いた A 列の 1 セルを API の既定の読み方で読み、`DriveFile.drive_link` の形と完全に同じと確かめる（違えば拾い直しは本番で働かない＝止まる側だが気づけないため）。
- 本物の障害は起こさない（本番で障害注入はしない）。拾い直しそのものは §7 のテストで確かめる。

## 9. 記録だけ（この仕様では直さない）

- 状態が `error` の行（行を書いた後の失敗で `error` になった行・書き込みが相手側では済んだのに時間切れになった行）は拾わない。`error` の行は出納帳の行を押さえないので、同じファイルの別の明細が後からその行を使うことがあり、リンクだけでは「この明細の行」と決められないため。
- `text_first` の流れ（本番の既定ではない）で、行を書いた後の失敗を `error` にする所は今のまま。
- `recover_stale_written` は今どおり「行が埋まっていれば `success`」。リンクでは確かめない。
- 利用者が出納帳を並べ替える・行を挿し込むと、行番号とリンクがずれる。ずれが分かるファイルは拾わない（§10.1・§10.5）。状態 `error` で行は書けていた記録がある同じファイルでは、ずれを見分けられないことがある。書けた行を写して、予約だけ残った空の行へ貼った場合だけは見分けられない（その明細は記帳されずに残る。起きる条件: 実行が途中で止まる＋その直後に利用者がちょうどその行へ同じファイルの行を貼る）。

## 10. 監査の直し（1.1。2026-12-13）

1 回目の実装（§5 のとおり）への Opus 5.5 xhigh 監査: C0・H0・M2・L5。M は 2 つとも直す。

### 10.1 行がずれたファイルは拾わない（中 1。§5.5.2 に条件を足す）

**残っていた穴**: 明細が 2 つ以上のファイルで、1 つ目は書けて `success`、2 つ目は行を書く前に実行が止まって `reserved`・行は空。その後、利用者が出納帳に行を挿し込む・並べ替えると、1 つ目の行（同じファイルのリンク）が 2 つ目の予約の行に来ることがある。リンクが同じなので 2 つ目が「書き済み」になり、記帳されないまま漏れる（§9 の「悪くはならない」は誤りだった）。

`_written_reserved_rows` の 3 の条件に 1 つ足す:

- **そのファイルの「行を持つ済みの記録」が、どれも今も自分の行にそのファイルのリンクを持つ**。「行を持つ済みの記録」＝処理管理の A 列（前後の空白を除く）が同じファイル ID・状態が `success`・`low_confidence`・`manual_entry`・`written` のどれか・G 列が整数に読める行。そのうち 1 つでも `links.get(その行)` が期待のリンクと違えば（空も含む）、そのファイルの `reserved` は 1 つも書き済みにしない（行がずれた印。今と同じ扱い＝期限の後に `expired`）。

残る限り（記録だけ。§9）: 利用者が、書けた行を**写して**（元の行も残したまま）、ちょうど予約だけ残った空の行へ貼ったときは見分けられない。

### 10.2 覚えの無い予約 ID の `written` も、行の値と同じ 1 回で書く（中 2。§5.4 を置き換える）

**残っていた穴**: `write_rows_and_mark_written` は覚えの無い予約 ID の `written` を 1 件ずつ先に書く。1 つ目が書けて 2 つ目で止まると、1 つ目は `written`・行は空になる。`written` は処理済みに数えるので、期限の前の次の実行はその明細を飛ばし、ほかの明細が書けるとファイルに【済】が付く。期限の後に `expired` になっても、もう読まれない＝その明細は漏れる。

`write_rows_and_mark_written` の「覚えの無い予約 ID」の所を次に置き換える（`update_reservation_status` はここから呼ばない）:

1. 知らない `kind` を先に落とす（今どおり。どの要求よりも前）。
2. 覚えの無い予約 ID（`writes` の順・同じ ID は 1 回）があれば、`_find_reservation_rows(ids)` で処理管理の行番号を調べる。
3. 1 つでも見つからなければ、**何も書かずに** `ReservationStatusError`。
4. `data` の先頭に、**全部の**予約 ID の `'<処理管理>'!F<行>` ← `written` を `writes` の順で並べ（覚えのある ID は覚えた行、無い ID は調べた行）、その後ろに行の値（今どおり）。送るのは今と同じ 1 回の `values().batchUpdate`。

`_find_reservation_rows(self, reservation_ids: list[str]) -> dict[str, int] | None`（新しい）:

- `_read_process_log_for_update()` で読み、各 ID の「上から最初に合った行」を取る（今の探し方と同じ）。全部見つかればその対応を返す。
- 1 つでも無ければ、もう 1 回だけ読み直して同じことをする（待ちは入れない）。まだ無ければ `logger.error(f"予約の状態を書けません: 処理管理に予約の行がありません 状態=written 件数={無い数}", extra={"step": "reservation_status_missing"})` を出して `None`。
- 読みの例外はそのまま上げる。調べた行番号は覚えない。

これで読みは「覚えの無い ID が何個あっても 1〜2 回」になり、状態と行の値は同じ 1 回の要求（全部書けるか、何も書けないか）。`update_reservation_status` の §5.3 はそのまま。

期待が変わる今のテスト（`tests/test_sheets_group.py` の `TestU7WriteRowsAndMarkWritten`）: `test_unknown_ids_fall_back_to_the_reading_search_before_the_values`（1 件ずつの `update` でなく、読み 1 回＋同じ `batchUpdate` の先頭に F）・`test_an_unknown_id_failure_stops_before_the_value_batch`（読みの失敗で要求 0）。名前を中身に合わせて直し、期待の変わり方を報告に書く。ほかの今あるテストは変えない。

### 10.3 小さい直し

- `tests/test_sheets_group.py` の `test_a_missing_and_a_twice_found_id_go_to_the_one_by_one_path`: 処理管理の読みの回数の期待を 2 → 3（無い予約 ID を 1 回読み直すため。§5.3 のとおり）。あわせて `reservation_status_missing` のログがちょうど 1 つと確かめる。
- README の足した行を正しく: 「written が書けない → 行を書かない」は「まとめの道」に限ると書く（1 明細ずつの道は行が先で、次の実行の始めに拾う）。
- テストの直し: Hypothesis の性質は、状態を `sampled_from`（`reserved`・`written`・`success`・`expired`・`error`）・ファイル ID を少数の候補から・リンクを `_link(id)` か空か別物から作り、実装の写しでない確かめ（戻りの各行について §5.5.2 と §10.1 の条件を 1 つずつ）にする／T11 の「前後に余分な字」は読みを通した場面（`cleanup_stale_reservations`。読みは前後の空白を除くので空白だけの違いは同じと見る＝書き済み、空白でない余分な字は拾わない）に直す／T27 は拾い直しが無いと赤になる確かめにする（`get_processed_keys` の前後）／T23 に `ファイルリンク` が `True`・負の数の場面を足す／`cleanup_stale_reservations` で「リンクは同じだが有効な予約が 2 つ・古い」→ 2 つとも `expired`。
- 足すテスト（§10.1）: T28 済みの記録の行がリンクを持つ → 書き済み／T29 済みの記録の行が空・別のリンク → そのファイルの `reserved` は書き済みにしない（別のファイルの `reserved` は書き済みになる）／T30 `expired`・`error`・`duplicate`・G が読めない記録は数えない／T31 監査の場面そのまま（明細 2 つ・1 つ目 `success` の行は空になり、2 つ目の予約の行に同じファイルのリンク）→ 書き済みにしない・古ければ `expired`。
- 足すテスト（§10.2）: T32 覚えの無い ID 2 つ → 読み 1 回・`update` 0 回・`batchUpdate` 1 回で先頭 2 つが F の `written`・その後ろに行の値／T33 2 つ目が無い → `ReservationStatusError`・書き込み 0（1 つ目の `written` も書かれない）・読み 2 回／T34 覚えのある ID と無い ID が混ざる → F は `writes` の順／T35 読みが `HttpError` → 例外・書き込み 0／T36 2 回目の読みで見つかる → 書ける。今の T6・T7 は §10.2 の期待に直す（T7 は「1 つ目の `written` も書かれない」）。
- 変異を足す: V12 §10.1 の条件を外す／V13 済みの記録に `expired` も数える／V14 見つからない ID があっても見つかった分だけ書く／V15 F を行の値と別の要求で先に送る／V16 `_find_reservation_rows` の読み直しをやめる。V3 は「`None` を見ない」に読み替える。

### 10.4 記録だけ（低）

- 覚えの無い予約 ID で処理管理が読めないと、`manager.py` の 1 明細ずつの道の `except` の中の `update_reservation_status` が例外を出し、その顧客の残りのファイルはその回は処理されない（マスターはエラー表示・名乗りは `error` で終わる。前は `False` で続いていた）。記帳の害は無い（状態は `reserved` のまま、次の実行の始めに拾うか期限切れにする）。
- 始めの読みが失敗すると、レシートの無い顧客でも「完了（対象なし）」でなくエラーになる（止まる側。意図どおり）。
- 名乗りを失った実行と重なると、`success` などが `written` に戻ることがある（行はあるので期限の後に `success`。処理管理の状態の名前だけが違う）。

### 10.5 再監査の直し（1.2）

直しの差分の再監査: C0・H0・M1・L2。M2（§10.2）は閉じた。M1（§10.1）に変形が残った。

**残っていた穴**: 明細 2 つのファイルで、1 つ目は行が書けたが状態が `reserved` のまま、2 つ目は行を書く前に止まって `reserved`・行は空。済みの記録が無いので §10.1 の印が付かない。利用者が上に行を挿し込むと、1 つ目の行が 2 つ目の予約の行に来て、2 つ目が書き済みになる（2 つ目は漏れ、1 つ目は二重）。

`_written_reserved_rows` の条件にもう 1 つ足す（§10.1 の条件はそのまま）:

- **同じファイルの `reserved` の記録のうち、出納帳の行がそのファイルのリンクを持たない記録の最も小さい行番号を `u` とする。行番号が `u` より大きい `reserved` は書き済みにしない。**（同じファイル ID・状態 `reserved`・G 列が整数に読める行だけで数える。`u` が無ければこの条件は効かない。）
- 理由: どの書き方でも、1 つのファイルの行は行番号の小さい順に書く（1 明細ずつの道は予約の順に 1 つずつ、まとめの道は全部を 1 回で）。だから本当に書けた行は必ず「小さい側から続いた分」になる。リンクの無い行より後ろにリンクのある行があれば、行がずれた印。

テスト:
- T37 再監査の場面そのまま（`reserved` 2 つ・小さい行は空・大きい行に同じファイルのリンク・済みの記録なし）→ どちらも書き済みにしない。古ければ 2 つとも `expired`。
- T38 小さい行にリンク・大きい行は空 → 小さい行だけ書き済み（正しい途中止まり）。
- T39 3 つのうち 1・3 番目にリンク、2 番目が空 → 1 番目だけ書き済み。
- T40 別のファイルの空の `reserved` は、このファイルの判定に効かない。
- T41 済みの記録の状態が `manual_entry`・`low_confidence`・`written` のそれぞれで、行がリンクを持たなければ止める（§10.1 を `success` 以外でも確かめる。parametrize）。
- Hypothesis の性質: 済みの記録の G 列が読めないときは飛ばす（`assert done_row is not None` を `continue` に。正しい実装でも落ちうる誤りだった）。上の `u` の条件も 1 つずつ確かめる。
- 変異: V17 `u` の条件を外す／V18 `u` を全部のファイルで 1 つにする（ファイルを分けない）／V19 `>` を `>=` にする（**確かめられない変異と分かった**: 拾う候補はリンクを持ち、`u` の行は持たないので、候補が `u` と同じ行になることは無く、結果はどの入力でも同じ。実装は `>` のまま。再監査でも同じ判断）。

記録だけ（§9 に足す）: 状態 `error` で行は書けていた記録（§9 の 1 つ目）がある同じファイルでは、行のずれを見分けられないことがある。

記録だけ（2 回目の再監査の低）: `u` は実行をまたいで数える。前の実行が残した「行を書いていない `reserved`」（期限の前）が小さい行にあると、後の実行で書けた同じファイルの `reserved` も拾わない（その明細は今までどおり読み直されて二重になりうる＝この仕様の前と同じで、悪くはならない。まとめの道では行と状態を同じ 1 回で書くので起きにくい）。直すなら「同じ `processed_at` の `reserved` だけで `u` を数える」。

## 11. 監査と入れた記録

- 実装（go-job・OpenCode + Go DeepSeek、2026-12-13）: 1 回目（§5・§7）→ fix1（§10.1〜§10.3）→ fix2（§10.5）。計 約 0.16 ドル。
- 監査（Opus 5.5 xhigh、同じ監査役）: 1 回目 C0・H0・M2・L5 → §10.1〜§10.4 → fix1 の差分 C0・H0・M1・L2（M2 は閉じた・M1 に変形）→ §10.5 → fix2 の差分 **C0・H0・M0**（M1 も閉じた。残る限りは §9 と上の記録）＝監査の出口は満たした。
- Claude が 3 回とも差分（本体・テスト）を全部読んだ。worktree の sbx で **1573 passed・1 xfailed**（始める前 1516）・`ruff check`・`ruff format --check` とも問題なし。
- 期待が変わった今あるテスト（`tests/test_sheets_group.py` の 4 本。どれも §5.3・§10.2 の当然の変化で、弱めていない＝監査で確認）: `test_a_missing_and_a_twice_found_id_go_to_the_one_by_one_path`（読み 2 → 3 回＋ログ 1 つ）・`test_row_values_and_written_go_in_one_request`（先頭の F が 2 → 3 つ）・`test_unknown_ids_fall_back_to_the_reading_search_before_the_values` → `test_an_unknown_id_is_looked_up_and_written_in_the_same_batch`・`test_an_unknown_id_failure_stops_before_the_value_batch` → `test_an_unknown_id_read_failure_stops_before_the_value_batch`。
- 2026-12-14 利用者の了解（「よい」）で main へ取り込んだ: ブランチへ main を merge（`40f7f9e`）→ main を ff → main で **1573 passed・1 xfailed**・`ruff check`・`ruff format --check` とも問題なし。GitHub へは未 push。
- 2026-12-14 15:41 利用者の了解（「よい」）で GitHub へ main `b6e765c` を push・CI（pytest・ruff）と Deploy to Cloud Run とも成功（ジョブの最終更新 15:43）。
- §8 読むだけの確かめ（2026-12-14）: テスト顧客の出納帳「入力用」を表のタブで gviz の CSV（書式つきの値＝文字のセルでは API の既定の読み方と同じ）で読んだ。A 列のリンク 98 個はすべて `https://drive.google.com/file/d/<ID>/view` の形そのまま。処理管理の `success` 70 件のうち 69 件で、`DriveFile.drive_link` と完全に同じ文字列が A 列にあった（残り 1 件は 11-25 の行で、A 列にその ID のリンクが無い＝行が後から変わったもの。形の違いではない）。
- §8 validate（2026-12-14 15:55、実行 `receipt-ocr-job-w68lx`、`RUN_MODE=validate`・`TARGET_SCOPE=selected`・`TARGET_ROW=2`）: 正常終了（exit 0）。対象 9 ファイル（除外 52）・明細 10・success 予定 1・manual_entry 予定 9・error 予定 0・error_customers 0。ログ 133 件に ERROR・警告・`reservation_status_missing`・`cleanup_promoted` は無い。manual が多いのは残っている 9 本の読みの食い違い（両読みが合わない）で、この変更とは関係しない。
- §8 テスト顧客の記帳（prod、利用者の了解「よい」、2026-12-14 16:31、実行 `receipt-ocr-job-m5r9n`）: 正常終了（exit 0）・error_customers 0・ログ 124 件に ERROR・警告・`reservation_status_missing`・`cleanup_promoted`・拾い直しの行は無い。ただし書いた明細は 0（`planned_skipped` 10・「完了（対象なし）」）: 9 本は 2026-11-25 にすでに記帳済み（処理管理に `manual_entry` 9・`success` 1）で、前からの二重記帳防止（`get_processed_keys` の `_DONE_STATUSES`）が正しく飛ばした。validate は処理管理を見ないので 9 本を数えた（前からの動き）。処理管理は 101 行のまま。＝本番で行を書く道（`write_rows_and_mark_written` の予約の状態の更新）はこの実行では通っていない。
- §8 行を書く道の確かめ（利用者の選択「試し用タブで読み直す」、2026-12-14 16:53、実行 `receipt-ocr-job-ndpr9`）: `spec_speed_phase1.md` §12.5 と同じやり方で、コードは変えず実行の環境変数だけで、テスト顧客の【済】付きを試し用のタブへ記帳し直した（`RUN_MODE=prod`・`TARGET_SCOPE=selected`・`TARGET_ROW=2`・`EXCLUDED_FILE_NAME_PREFIXES=[済]`・`CASHBOOK_SHEET_NAME`／`PROCESS_LOG_SHEET_NAME`／`AI_LOG_SHEET_NAME`＝試し用の 3 タブ。「入力用」の写しは Claude が作り、元と照合値が同じと確かめた）。結果: 正常終了（exit 0）・60 本・66 明細（success 53・low_confidence 1・manual_entry 12・error 0）・全体 219.5 秒・書き合計 14.1 秒・まとめ 6 組（行の予約 6 回）・送り直し 0。ログ 450 件に ERROR・警告・`reservation_status_missing`・`cleanup_promoted`・拾い直しの行は無い。試し用の処理管理は 66 行で、状態は `success`・`low_confidence`・`manual_entry` だけ（`reserved`・`written` の残り 0）、出納帳の行番号は 66 個とも別。66 行とも、記録の行番号の「入力用」の写しの A 列が、そのファイルの `drive_link` と完全に同じ。前からあった 98 行は、書く 8 列の値がそのまま、新しい行が前からの行に書かれたものは 0。AI 詳細ログ（試し用）66 行。ファイル名の変更 0（【済】の付いていないファイルは全部 manual_entry）。元の「入力用」「処理管理」「AI詳細ログ」は前後で照合値が同じ。マスター 2 行目の状態の列はこの実行の結果（要確認 / 成功53 / 低信頼1 / 手入力12）になった。試し用の 3 タブ（`…_試し1214`）は残している（消すのは利用者の了解で）。＝§8 の確かめは全部済んだ。
- 片付け（2026-12-14 17 時、利用者の了解「よい」）: 記録のコミット（`3deae29`・`6f0eb3c`・`b2db6a5`）を GitHub へ push・CI と Deploy to Cloud Run とも成功。試し用の 3 タブを消した（消した後も元の 3 タブの照合値は同じ）。worktree `receipt-20261213-stale-reserved` を消し、ブランチ `go/stale-reserved` は片付けのスクリプトで消した（戻すときは `git branch go/stale-reserved 40f7f9ee4a19d0b4e9cc136490fe98ab7e3894ca`）。この仕様は区切り。
