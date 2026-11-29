# レシート OCR 速くする 第 1 段（読みの並行・Sheets の読み直しを減らす）仕様・設計

版 1.0（2026-11-25）。対象は直下 `src/`（Python の Cloud Run Job）。クレカ明細自動仕訳には触れない。

前提のコード: `go/review-amount`（`d343c38`）が main に入った後の main。行番号でなく関数名で指す。

リスク: **高**（二重記帳の防止・状態の移り変わり・行の予約に触る）。監査は Opus 5.5 xhigh。

---

## 1. 目的と、変えないもの

テスト顧客 61 本の実測は、検証（書かない）14 分 43 秒・本番 約 19 分。1 本あたり読み 約 14.5 秒・書き 約 4 秒。
読みを複数ファイル同時に進め、Sheets の無駄な読み直しを減らして、61 本を 6〜7 分にする。

**変えないもの（質）**: 型・指示文・考える量・temperature・送る画像と文字・`reconcile`／`merge_second_reader`／`needs_second_reader`／`review_amount`／重複の判断・補正・書く列と値・状態の名前と順。

この仕様に入れないもの（別の仕様）:

- 書き込みを数ファイル分まとめる（第 2 段）
- 1 ファイルの中で Vision と「画像から」を同時に呼ぶ
- `text_first` の流れの並行、顧客どうしの並行
- 出納帳にフィルターが掛かっているときの止め方、HEIC

## 2. 全体の形

```
今:   [ファイル1: DL→OCR→画像→文字→(もう1人)→判定→予約→書き] → [ファイル2: …] → …

後:   読みの係（スレッド N 本）: ファイル1,2,3,4… の DL→OCR→画像→文字→(もう1人) を同時に
      主スレッド（1 本）      : ファイルの順に、読みの結果を受け取り → 判定→予約→書き
```

- 読みの係は **Drive のダウンロード・Vision・Gemini だけ** を呼ぶ。Sheets と Drive の書き込み（rename・説明欄）は呼ばない。
- 判定から先は今と同じく主スレッドで、`files` の並び順に 1 本ずつ。

## 3. 安全の条件（変えない。すべてテストで確かめる）

| 番号 | 条件 |
|---|---|
| P1 | `READ_WORKERS=1`、または読みの資源の工場（§5.3）が渡されていないときは、並行の道を通らない。外への呼び出しの順・回数・引数は、この仕様の §7（Sheets）と §6（送り直し）で明記した差のほかは今と同じ |
| P2 | 読みの結果が同じなら、並行 N 本のときに Sheets・Drive（rename・説明欄）・マスターへ送る書き込みは、並行 1 本のときと**同じ順・同じ中身** |
| P3 | 読みの係は書き込みを一切しない。呼んでよいのは `drive.download_file`・`ocr.extract_text`・`ai.extract_from_file`・`ai.extract_receipt_data`・`second_ai.extract_from_file` だけ。`CashbookClient`・`MasterSheetClient` に触れない |
| P4 | 判定・重複の判断・行の予約・書き・`【済】`／`【重複】`・`known` への追加は、主スレッドで `files` の順に行う |
| P5 | 読みの係どうしで `DriveClient`・OCR・読み手（`AiExtractor`）の実体を共有しない（スレッドごとに作る）。主スレッドの実体も読みの係に渡さない |
| P6 | 読みの失敗の扱いは今と同じ（DL 失敗＝要手入力、OCR 失敗＝文字なしで続行、読み手の失敗＝その読みは空）。429・503 だけは §6 のとおり送り直し、それでも失敗なら今と同じ扱い |
| P7 | 先読みは「まだ受け取っていない読み」が `2 × N` 本まで。顧客の処理が例外で止まるときは、未着手の読みを取り消し、進行中の読みの終わりを待ってから、元の例外をそのまま上げ直す（スレッドを残さない・例外を握りつぶさない） |
| P8 | 1 ファイルにつき、主の画像から 1 回・文字から高々 1 回・もう 1 人 高々 1 回。成功した読みを読み直さない。送り直すのは 429・503 で失敗した呼び出しだけ |
| P9 | `{file_id}:-1` の印（ファイル単位の処理済み）があるファイルは、ダウンロードも読みもしない。画像からに使えない MIME のファイルは、今の `_process_file_text_first` を主スレッドでその順番のときに呼ぶ |
| P10 | `dry_run`（validate）では、並行でも何も書かない |
| P11 | 行の予約の確かめ（使用済みの行・ほかの予約とのぶつかり）は残す。確かめの読みが失敗したら、空として進めず例外にする |
| P12 | 状態（F 列）を書き換える行は、**自分の予約 ID で確かめた行だけ**。覚えが無い予約 ID は、今の「読み直して探す」へ回す |
| P13 | 追記（`values.append`）は 5xx・通信の例外で送り直さない（二重の追記を作らない）。送り直すのは 429 と、回数制限を表す 403 だけ |
| P14 | ログ・例外の文に鍵・ファイルの中身・OCR の文字を出さない。もう 1 人の例外は今と同じく型の名前だけ |
| P15 | 読みの係は、読みが終わったファイルの `content` を空（`b""`）に戻す（メモリを溜めない） |

## 4. 設定

### 4.1 環境変数 `READ_WORKERS`

- 整数 1〜8。無し・空は **1**（この仕様の実装コミットでは既定 1。既定を 4 にするのは §11 の別コミット）。
- 範囲外・整数でない値は `ValueError`（`main` が終了コード 1。今の `AI_REQUEST_TIMEOUT_SECONDS` と同じ流儀）。
- `RUN_MODE=compare` では読まない（値があっても無視。比較は `COMPARE_MAX_WORKERS` のまま）。
- 効くのは `AI_FLOW=dual` のときだけ。`text_first` では 1 と同じ。

### 4.2 `src/config.py`

```python
def _parse_read_workers(raw: str | None) -> int:
    """READ_WORKERS を 1〜8 の整数にする。無し・空は 1。"""

@dataclass(frozen=True)
class AppConfig:
    ...
    read_workers: int = 1          # 末尾に足す（既存の引数の順を変えない）
```

`load_config()` で `read_workers=1 if runtime.is_compare else _parse_read_workers(os.environ.get("READ_WORKERS"))`。

### 4.3 `src/main.py`

- `ai_config` のログの文の末尾に ` 並行={config.read_workers}` を足す。
- 読みの資源の工場を作って `ProcessingManager` に渡す（§5.3）。

## 5. 読みと書きを分ける（設計）

### 5.1 新しいファイル `src/processing/reading.py`

```python
@dataclass
class ReadResources:
    """1 本のスレッドが使う外部の口。スレッドをまたいで共有しない（P5）。"""
    drive: DriveClient
    ocr: OcrEngine
    ai: AiExtractor
    second_ai: AiExtractor | None = None


@dataclass
class FileReading:
    """1 ファイルの読みの結果（書き込み・判断はまだしていない）。"""
    file: DriveFile
    download_error: str | None = None      # None でなければ DL 失敗（下の欄は既定のまま）
    ocr: OcrResult | None = None
    ocr_ok: bool = False
    ocr_text: str = ""                     # ocr_ok でなければ ""
    image_items: list[ReceiptItem] = field(default_factory=list)
    image_error: str | None = None
    text_items: list[ReceiptItem] = field(default_factory=list)
    text_error: str | None = None
    d0: list[ItemDecision] | None = None   # image_items があるときだけ reconcile の結果
    second_called: bool = False
    second_items: list[ReceiptItem] = field(default_factory=list)
    second_error: str | None = None
    rate_retries: int = 0                  # 429・503 で送り直した回数の合計
    timings_ms: dict[str, int] = field(default_factory=dict)
    # timings_ms の鍵: "download" "ocr" "image" "text" "second" "total"


def read_file_dual(
    file: DriveFile,
    resources: ReadResources,
    *,
    has_marks: bool,
    sleep: Callable[[float], None] = time.sleep,
) -> FileReading:
    """両読みの「読み」だけを行う。Sheets には触れない（P3）。"""
```

`read_file_dual` の中身は、今の `_process_file_dual` の「ダウンロード」から「もう 1 人を呼ぶ」までを**同じ順で**移したもの:

1. `resources.drive.download_file(file)`。例外なら `download_error = str(e)` を入れて返す（ここでは `_manual_entry` を呼ばない）。
2. `resources.ocr.extract_text(file)` → `ocr_ok = not ocr.error and bool(ocr.raw_text.strip())`、`ocr_text`。
3. 画像から: `resources.ai.extract_from_file(file)`（§6 の送り直しつき）。例外のログは今と同じ文・同じ `step="dual_image_error"`。
4. 文字から: `ocr_ok` のときだけ `resources.ai.extract_receipt_data(ocr, file.file_name)`（§6 の送り直しつき）。`ocr_ok` でなければ `text_items=[]`・`text_error="ocr_failed"`。例外のログは今と同じ（`step="dual_text_error"`）。
5. `image_items` があれば `d0 = reconcile(image_items, text_items, ocr_text)`。無ければ `d0 = None`。
6. もう 1 人: `resources.second_ai is not None and d0 is not None and ocr_ok and not has_marks and needs_second_reader(image_items, d0)` のときだけ `second_called = True` にして `resources.second_ai.extract_from_file(file)`（§6 の送り直しつき）。例外のログは今と同じ（型の名前だけ・`step="second_reader_error"`）。
7. `finally` で `file.content = b""`（P15）。DL 失敗のときも行う。
8. 各段の所要を `time.monotonic()` で測って `timings_ms` に入れる（呼ばなかった段は鍵を入れない）。

`has_marks` は `_has_numbered_marks(file.file_id, processed_keys)`。`processed_keys` は顧客の始めに 1 回読んだきり変わらないので、読みの前に計算してよい（今は読みの後に計算しているが値は同じ）。

`read_file_dual` はここでは次のことを**しない**: `merge_second_reader`・カウンター（`_second_reader_called_files` など）の更新・「もう1人で読みました」のログ・`_manual_entry`。これらは主スレッド（§5.2）。

### 5.2 `ProcessingManager`（`src/processing/manager.py`）

```python
def __init__(self, config, drive, master, ocr, ai, corrector,
             second_ai: AiExtractor | None = None,
             read_resources_factory: Callable[[], ReadResources] | None = None):
```

`_process_file_dual` を 2 つに分ける。引数と戻り値は今のまま（既存のテストはそのまま通ること）:

```python
def _process_file_dual(self, file, cb, processed_keys, today, now, *, known_receipts=None):
    result = CustomerResult()
    known = known_receipts if known_receipts is not None else []
    if f"{file.file_id}:-1" in processed_keys:           # 今と同じ
        result.skipped = 1
        return result
    if file.mime_type not in RETRY_SUPPORTED_MIMES:       # 今と同じ
        return self._process_file_text_first(...)
    has_marks = _has_numbered_marks(file.file_id, processed_keys)
    started = time.monotonic()
    reading = read_file_dual(file, self._own_read_resources(), has_marks=has_marks)
    return self._book_file_dual(file, reading, cb, processed_keys, today, now,
                                known=known, has_marks=has_marks, wait_ms=0)

def _own_read_resources(self) -> ReadResources:
    return ReadResources(self._drive, self._ocr, self._ai, self._second_ai)

def _book_file_dual(self, file, reading, cb, processed_keys, today, now, *,
                    known, has_marks, wait_ms) -> CustomerResult:
    """読みの結果から、判定・重複・予約・書き・rename を行う（主スレッドだけ）。"""
```

`_book_file_dual` の中身は、今の `_process_file_dual` の残り全部。読みの値は `reading` から取る:

- `reading.download_error` があれば `self._manual_entry(file, cb, f"DL失敗: {reading.download_error}", today, now)`、`manual_entry = 1` で返す（今と同じ文）。
- 「どちらも空」の要確認、`items`／`decisions` の選び方、`pending` は今と同じ。
- `reading.second_called` のとき: `second_decisions = reconcile(image_items, second_items, ocr_text)`、`decisions, second_matched = merge_second_reader(d0, second_decisions)`、カウンター 2 つの加算、「もう1人で読みました」のログ（今と同じ文・`step="second_reader"`）。
- それ以降（補正・金額検証・`readings_text`・重複・`dry_run` の集計・予約・書き・`【済】`）は 1 文字も変えない。`ocr` を使う所は `reading.ocr`。
- 終わりに §8 の `file_timing` を 1 行出す。

### 5.3 並行の道

`_process_customer` のファイルのループを、条件で切り替える:

```python
workers = self._config.read_workers
parallel = (
    workers > 1
    and self._read_resources_factory is not None
    and getattr(self._config.ai, "flow", "text_first") == "dual"
)
if parallel:
    total = self._process_files_parallel(files, cb, processed_keys, today, now_str, known_sources, workers)
else:
    （今のループのまま）
```

```python
def _process_files_parallel(self, files, cb, processed_keys, today, now, known, workers) -> CustomerResult:
    total = CustomerResult()
    local = threading.local()

    def resources() -> ReadResources:
        res = getattr(local, "res", None)
        if res is None:
            res = self._read_resources_factory()
            local.res = res
        return res

    def kind_of(file) -> str:            # "skip" | "text_first" | "dual"（§5.2 の最初の 2 つの if と同じ判断）
        ...

    def task(file, has_marks):
        started = time.monotonic()
        reading = read_file_dual(file, resources(), has_marks=has_marks)
        return reading, time.monotonic()   # 読み終わりの時刻（待ち時間の計算用）

    window = workers * 2
    futures: dict[int, Future] = {}        # ファイルの番号 → まだ受け取っていない読み
    next_submit = 0
    executor = ThreadPoolExecutor(max_workers=workers, thread_name_prefix="read")
    try:
        for i, file in enumerate(files):
            # 先読み: 受け取っていない読みが window 本になるまで、順に出す
            while next_submit < len(files) and len(futures) < window:
                f = files[next_submit]
                if kind_of(f) == "dual":
                    marks = _has_numbered_marks(f.file_id, processed_keys)
                    futures[next_submit] = executor.submit(task, f, marks)
                next_submit += 1
            kind = kind_of(file)
            if kind == "dual":
                reading, finished = futures.pop(i).result()   # 読みの係の例外はここで上がる
                wait_ms = int((time.monotonic() - finished) * 1000)
                r = self._book_file_dual(file, reading, cb, processed_keys, today, now,
                                         known=known, has_marks=..., wait_ms=wait_ms)
            else:
                # skip も text_first も、今の入口をそのまま呼ぶ（主スレッド・主の実体）
                r = self._process_file(file, cb, processed_keys, today, now, known_receipts=known)
            total に r を足す（今のループと同じ 5 つ）
    finally:
        executor.shutdown(wait=True, cancel_futures=True)     # P7
    return total
```

守ること:

- `i` 番のファイルは、`result()` を呼ぶ前に必ず出してある（`while` は `next_submit <= i` のとき少なくとも `i` まで進む。`len(futures) < window` で止まるのは、受け取っていない読みが `i` 以降に window 本あるとき＝`i` は既に出ている）。この不変をテストで確かめる（§9 の T5）。
- `kind_of` は `processed_keys` と MIME だけで決まる。`processed_keys` を並行の道の中で書き換えない。
- `_book_file_dual` が例外を上げたら、`finally` で読みを片付けてから同じ例外を上げる（`_process_customer` の呼び出し元の扱いは今と同じ＝顧客のエラー）。

`src/main.py` の工場:

```python
def make_read_resources() -> ReadResources:
    return ReadResources(
        drive=DriveClient(config.drive, cp),
        ocr=create_ocr_engine(config.ocr),
        ai=create_ai_extractor(config.ai, api_key=config.gemini_api_key),
        second_ai=(create_ai_extractor(second_config, api_key=config.gemini_api_key)
                   if second_config is not None else None),
    )
```

`second_config` は今 `main.py` で作っているものと同じ（`replace(config.ai, model=…, thinking_level=…)`、`flow == "dual"` のときだけ）。主スレッド用の実体を作る順（Drive・マスター・OCR・主の読み手・もう 1 人）は変えない。

## 6. Gemini の 429・503 の送り直し（質を守るため）

並行にすると回数制限（429）や混雑（503）に当たりやすくなる。今は 1 回失敗するとその読みが空になり、要確認が増える。これを防ぐ。

`reading.py` に置く:

```python
RATE_RETRY_CODES = (429, 503)
RATE_RETRY_WAITS = (5.0, 15.0, 30.0)     # 秒。最大 3 回送り直す

def _last_error_code(extractor) -> int | None:
    info = getattr(extractor, "last_call_info", None)
    if not isinstance(info, dict):
        return None                       # MagicMock などは None（送り直さない）
    code = info.get("error_code")
    return code if isinstance(code, int) and not isinstance(code, bool) else None

def _extract_with_rate_retry(call, extractor, sleep, on_exception) -> tuple[list[ReceiptItem], str | None, int]:
    """戻り値: (明細, 失敗の種類, 送り直した回数)"""
    retries = 0
    while True:
        try:
            items = list(call() or [])
            error = extractor.last_extraction_error
        except Exception as e:
            on_exception(e)               # 今と同じログを出す
            items, error = [], "api_error"
        if error != "api_error" or retries >= len(RATE_RETRY_WAITS):
            return items, error, retries
        if _last_error_code(extractor) not in RATE_RETRY_CODES:
            return items, error, retries
        sleep(RATE_RETRY_WAITS[retries])
        retries += 1
```

- 送り直すのは「`api_error` で、かつ `last_call_info["error_code"]` が 429 か 503」のときだけ。`parse_error`・`zero_items`・ほかのコード・コードが分からない失敗は送り直さない（今と同じ）。
- 送り直すたびに `logger.warning`（`step="ai_rate_retry"`、文: `回数制限で送り直します: {file_name} {何の読みか} code={code} {n}回目`）。
- 並行 1 本でも同じ動き（P1 の明記した差）。`spec_second_reader.md` の「もう 1 人は 1 回だけ」は「**成功した読みは 1 回だけ**。429・503 で失敗した呼び出しだけ送り直す」と読み替える（P8）。

## 7. Sheets の読み直しを減らす（`src/sheets/client.py`）

今は 1 明細に Sheets の通信が 12 回（読み 6・書き 6）。読みを 2 回にする。書きの回数と中身は変えない。

### 7.1 回数制限の送り直し（モジュールの関数）

```python
_RATE_WAITS = (2.0, 4.0, 8.0, 16.0, 32.0)        # 秒。最大 5 回送り直す
_RETRY_5XX = (500, 502, 503, 504)

def _is_rate_limited(e: HttpError) -> bool:
    status = getattr(getattr(e, "resp", None), "status", None)
    if status == 429:
        return True
    return status == 403 and "ateLimitExceeded" in str(e)   # rateLimitExceeded / userRateLimitExceeded

def _execute(request, *, idempotent: bool, sleep=time.sleep, jitter=random.random):
    """request.execute() を呼ぶ。回数制限は待って送り直す。5xx は idempotent のときだけ。"""
    for wait in (*_RATE_WAITS, None):
        try:
            return request.execute()
        except HttpError as e:
            status = getattr(getattr(e, "resp", None), "status", None)
            retryable = _is_rate_limited(e) or (idempotent and status in _RETRY_5XX)
            if not retryable or wait is None:
                raise
            logger.warning(..., extra={"step": "sheets_retry"})   # 文に範囲・値・ID を入れない。status と何回目かだけ
            sleep(wait + jitter())
```

`CashbookClient`・`MasterSheetClient` は `self._sleep = time.sleep` を持ち、`_execute(req, idempotent=…, sleep=self._sleep)` で呼ぶ（テストは `client._sleep = MagicMock()`）。

呼び出しごとの `idempotent`:

| 呼び出し | idempotent |
|---|---|
| `values().get`・`values().batchGet`・`spreadsheets().get` | True |
| `values().update`（F 列の状態・見出し）・`values().batchUpdate`（出納帳の行・マスターの状態） | True（同じ範囲に同じ値） |
| `batchUpdate` の `copyPaste`（数式の写し） | True |
| `values().append`（処理管理・AI 詳細ログ） | **False**（P13） |
| `batchUpdate` の `addSheet` | False |

`HttpError` 以外の例外（通信の切断など）は送り直さない（今と同じ）。

### 7.2 2 つの読みを 1 回にまとめる

```python
def _read_occupied_and_log(self) -> tuple[set[int], list[list[str]]]:
    """「入力用」の使用済みの行と、処理管理 A:Q を 1 回の batchGet で読む。"""
```

- `occupied_check_columns` が空でなければ `values().batchGet(spreadsheetId=…, ranges=[使用済みの範囲, f"'{処理管理}'!A:Q"])`。`valueRanges[0]`・`[1]` の `values`（無ければ `[]`）。
- `occupied_check_columns` が空なら、今と同じく使用済みは `set()`、処理管理は `values().get` で読む。
- **読めなければ例外をそのまま上げる（P11）。** 今の `_read_process_log_all` は `HttpError` を握って空を返す（＝ほかの予約が見えないまま進む）が、予約の道ではそれをやめる。
- 行の読み解きは、今の `_get_occupied_rows`・`get_active_reservations` の中身を「値を受け取る」関数に切り出して共用する:

```python
def _occupied_from_values(self, values: list[list]) -> set[int]: ...
@staticmethod
def _active_from_log(values: list[list[str]]) -> dict[int, list[ActiveReservation]]: ...
```

  `_get_occupied_rows()`・`get_active_reservations()` は残し、この 2 つを呼ぶ形にする（戻り値は今と同じ。`cleanup_stale_reservations`・`recover_stale_written` は今のまま）。

使う所:

- `find_available_rows(count)`: `occupied, log = self._read_occupied_and_log()`、`blocked = occupied | set(_active_from_log(log).keys())`。あとは今と同じ。
- `reserve_rows` の確かめ（追記の後）: 同じく 1 回の `_read_occupied_and_log()`。ぶつかりの判断は今と同じ。

これで予約 1 回の読みは 4 回 → 2 回。

### 7.3 状態の書き換えで読み直さない

```python
self._reservation_rows: dict[str, int] = {}    # 予約 ID → 処理管理の行番号（__init__）
```

- `reserve_rows` の確かめでぶつかりが無かったとき、確かめに使った `active`（`_active_from_log` の結果）から、**自分の予約 ID**（`my_rids`）の `ActiveReservation.sheet_row` を `self._reservation_rows[rid] = sheet_row` に入れる。同じ予約 ID が 2 行以上に見つかったら、その予約 ID は覚えない（読み直しへ回す）。
- 3 回ぶつかった後の最後の予約（確かめをしない道）は覚えない。
- `update_reservation_status(rid, new_status)`:
  1. `row = self._reservation_rows.get(rid)` があれば、読まずに `F{row}` を `values().update`（今と同じ `RAW`・同じ値）して `True`。
  2. 無ければ今の動き（`_read_process_log_all()` で探して書く）。
- 覚えは消さない（1 つの予約に 2〜3 回書くため）。`CashbookClient` は顧客ごとに作り直すので溜まらない。

**分かっていて受け入れる差**: 今は「読んで行を探す → 直後に書く」（間は 1 秒未満）。後は「予約の確かめで見た行 → その明細を書き終えるまで」（数秒）その行番号を信じる。この間に人が処理管理タブの行を消す・並べ替えると、別の行の F 列を書き換えうる。処理管理は追記だけのタブで（ほかの実行の追記は末尾に足されるので行はずれない）、出納帳「入力用」の行番号は今も同じ長さの間信じているので、危うさは増えないと判断する。監査でこの判断を確かめる。

### 7.4 回数の見込み（1 明細のファイル）

| | 今 | 後 |
|---|---|---|
| 予約（空き行）| 読み 2 | 読み 1 |
| 予約（追記）| 書き 1 | 書き 1 |
| 予約（確かめ）| 読み 2 | 読み 1 |
| 数式の写し・行の値 | 書き 2 | 書き 2 |
| 状態 → 書込済 | 読み 1・書き 1 | 書き 1 |
| AI 詳細ログ | 書き 1 | 書き 1 |
| 状態 → 完了 | 読み 1・書き 1 | 書き 1 |
| 合計 | 12（読み 6・書き 6）| 8（読み 2・書き 6）|

Sheets の上限は読み・書きとも 1 分 60 回（利用者ごと）。書き 6 回のままなので 1 分に約 10 明細が天井になり、越えた分は §7.1 の送り直しで待つ。ここを破るのは第 2 段。

## 8. 所要時間のログ

- ファイルごと（`_book_file_dual` の終わり・`dry_run` でも出す）。`step="file_timing"`:
  `所要: {file_name} DL={}ms OCR={}ms 画像={}ms 文字={}ms もう1人={}ms 読み計={}ms 待ち={}ms 書き={}ms 送り直し={n}`
  - 呼ばなかった段は `-`。`待ち`＝読みが終わってから主スレッドが受け取るまで（並行 1 本では 0）。`書き`＝`_book_file_dual` の所要。
- 顧客ごと（`_process_customer` の終わり）。`step="customer_timing"`:
  `所要（顧客）: ファイル={n} 全体={秒}秒 読み合計={秒}秒 書き合計={秒}秒 並行={N}`
- 文に入れてよいのはファイル名と数字だけ（P14）。

## 9. テスト（pytest。ネットワークを使わない。API はすべて偽物。実際のレシートの値・店名を使わない）

新しいテストは `tests/test_reading.py`・`tests/test_manager_parallel.py`・`tests/test_sheets_retry.py`・`tests/test_sheets_reservation_rows.py`、設定は `tests/test_config.py` に足す。

既存のテスト: `tests/test_manager_*.py` は**変えずに通ること**（§5 は動きを変えない切り分け）。`tests/test_sheets.py` は、読みを `batchGet` に変えたことによる**準備（偽物の返り）だけ**書き換えてよい。期待（空き行・ぶつかりの判断・書く値・状態）は変えない。変えたテストは報告に 1 本ずつ挙げる。

| 番号 | 確かめること | 条件 |
|---|---|---|
| T1 | `read_file_dual` の呼び出しの順は DL → OCR → 画像 → 文字 →（条件が揃えば）もう 1 人。それぞれ 1 回 | P8 |
| T2 | `read_file_dual` に渡す資源に、書き込みの口（`rename_file_as_done`・`rename_file_as_duplicate`・`append_description_lines`）を呼んだら失敗する偽物を使い、どの分岐でも呼ばれない | P3 |
| T3 | DL 失敗・OCR 失敗・画像が空・文字が空・どちらも空・もう 1 人の例外。`FileReading` の欄が今の流れの値と同じ。どの場合も終わりに `file.content == b""` | P6・P15 |
| T4 | もう 1 人を呼ぶ 5 つの条件を 1 つずつ外すと呼ばれない（`second_ai` なし・画像が空・OCR 不可・`has_marks`・`needs_second_reader` が False） | P8 |
| T5 | **並行と直列で書き込みが同じ**: ファイル 12 本（自動・要確認・もう 1 人で合う・DL 失敗・`:-1` の印・使えない MIME・同じ証憑の 2 本＝別ファイルの重複 を混ぜる）。読みの偽物に、番号が若いほど長く待たせる遅れを入れる（終わる順が逆になる）。`READ_WORKERS=1` と `4` と `8` で、`cb`・`drive`（rename・説明欄）・`master` の偽物が受けた呼び出しの列（名前と引数）が完全に同じ。`CustomerResult` も同じ | P2・P4 |
| T6 | 重複の向き: 同じ証憑の 2 本で、後ろのファイルの読みが先に終わっても、重複になるのは後ろのファイル | P4 |
| T7 | 並行のとき、読みの偽物が見たスレッドごとの資源は別の実体。主スレッドの `drive`・`ocr`・`ai` は読みの係から呼ばれない | P5 |
| T8 | 同時に読んでいる本数の最大は N 以下、受け取っていない読みは `2N` 以下（`threading.Event` で止めて数える。`sleep` の長さに頼らない） | P7 |
| T9 | 5 本目の書きで例外 → 同じ例外が上がる・未着手の読みは始まらない・終了時に `read` で始まる名前のスレッドが残っていない・6 本目以降の書きは 0 回 | P7 |
| T10 | 読みの係が想定外の例外を上げたら、そのファイルの順番で同じ例外が上がる（それより前のファイルは書き終えている） | P7 |
| T11 | `:-1` の印のファイルは `download_file` が 0 回。使えない MIME は主スレッドで `_process_file_text_first` に入り、順番が保たれる | P9 |
| T12 | `dry_run` で並行: `cb` の書き込み系・`drive` の rename・`master.update_customer_status` が 0 回。予定の件数は直列と同じ | P10 |
| T13 | `read_resources_factory=None` で `READ_WORKERS=4`、工場ありで `READ_WORKERS=1`、工場ありで `flow="text_first"`: どれも `ThreadPoolExecutor` を作らない | P1 |
| T14 | 送り直し: `api_error`＋`error_code` 429 → 待って送り直し、2 回目の成功を採る／503 も同じ／3 回送り直しても失敗 → `api_error` のまま・呼び出しは 4 回／`error_code` が 400・None・`last_call_info` が辞書でない → 送り直さない／`parse_error`・`zero_items` → 送り直さない。`sleep` は偽物で、渡った秒が 5・15・30 | P6・P8 |
| T15 | Sheets の `_execute`: 429 → 待って送り直す（追記でも）／403＋`rateLimitExceeded` → 送り直す／ただの 403 → すぐ例外／503 で `idempotent=True` → 送り直す・`False`（追記）→ すぐ例外・`execute` は 1 回／6 回続けて 429 → 例外・`execute` は 6 回／`HttpError` でない例外 → すぐ上がる | P13 |
| T16 | `find_available_rows` と `reserve_rows` の確かめが `batchGet` 1 回ずつ。`batchGet` が `HttpError` なら `reserve_rows` は例外（空として進めない） | P11 |
| T17 | `reserve_rows` の後の `update_reservation_status` は `values().get`／`batchGet` を 0 回で、`F{確かめで見た行}` に書く。別の実行の予約が混ざった処理管理でも、自分の予約 ID の行だけ | P12 |
| T18 | 覚えの無い予約 ID・3 回ぶつかった後の予約・同じ予約 ID が 2 行ある場合は、読み直して探す（今の動き） | P12 |
| T19 | 1 明細のファイルを書き終えるまでの Sheets の通信が、読み 2・書き 6（シート ID と科目の表の初回の読みは別に数える） | §7.4 |
| T20 | `READ_WORKERS`: 無し・空 → 1／`4` → 4／`0`・`9`・`a`・`1.5` → `ValueError`／`RUN_MODE=compare` では値があっても 1 で、`main` の `COMPARE_` の検査に掛からない | §4 |
| T21 | `file_timing` が `dry_run` でも 1 ファイル 1 行、`customer_timing` が顧客ごと 1 行。文に OCR の文字・鍵が無い | P14 |

テストの決まり:

- 並行のテストは**既定の本数（4）と 8 の両方**で動かす。1 に固定したテストだけにしない。
- 時間の `sleep` で順を作るのは T5 の遅れだけ（各 0.05 秒以下）。数や順の確かめは `threading.Event`／`Barrier`／`Lock` で決める。
- 偽物の読み手は、スレッドごとに別の実体を返す工場で作る（`last_extraction_error` を実体ごとに持つ）。

## 10. 実装の順（go-job は 4 歩。1 歩ごとに全テストと ruff を通す）

| 歩 | すること | 通ること |
|---|---|---|
| 1 | §5.1・§5.2: `reading.py` を作り、`_process_file_dual` を `read_file_dual`＋`_book_file_dual` に分ける。§6 の送り直しはまだ入れない | 既存のテストが 1 本も変えずに全部通る。T1〜T4 |
| 2 | §6 の送り直し、§5.3 の並行の道、§4 の設定、`main.py` の工場とログ | T5〜T14・T20 |
| 3 | §7 の Sheets（`_execute`・`batchGet`・予約の行の覚え） | T15〜T19。`test_sheets.py` の準備の書き換え |
| 4 | §8 のログ、`README.md` の環境変数の表に `READ_WORKERS` | T21 |

`.env.example` への `READ_WORKERS` の行は司令役（Claude）が足す（OpenCode は読めない）。`deploy.yml` はこの実装では触らない（§11）。

触ってよいファイル: `src/processing/reading.py`（新）・`src/processing/manager.py`・`src/sheets/client.py`・`src/config.py`・`src/main.py`・`README.md`・`tests/`。
触らないファイル: `src/compare/`・`src/ai/`・`src/ocr/`・`src/drive/`・`src/rules/`・`src/processing/reconcile.py`・`src/processing/duplicates.py`・`.github/`・`クレカ明細自動仕訳/`。

依存は足さない（`concurrent.futures`・`threading`・`random`・`time` は標準）。

## 11. 入れるまでの手順（司令役と利用者）

1. `go/review-amount` が main に入り、CI・Deploy が成功してから始める。
2. worktree で go-job（§10 の 4 歩）→ 司令役が本体の差分を全部読む・sbx で pytest と ruff → ブランチにコミット。
3. Opus 5.5 xhigh の監査（§3 の P1〜P15、§7.3 の判断）。Critical／High は直して差分を確かめる。
4. 利用者の了解で main へ ff・push（既定は 1 本＝読みは今と同じ直列。効くのは §6・§7・§8）。
5. 試し（テスト顧客＝マスター 2 行目）:
   - 前に、Gemini の 1 分あたりの上限（今の課金の段）を公式の画面で確かめる。
   - 利用者がまだ記帳していないレシートを置く。
   - `RUN_MODE=validate`・`READ_WORKERS=4` → `file_timing`・`customer_timing`・`ai_rate_retry`・`sheets_retry` の行を読む → 了解で `RUN_MODE=prod`。
   - 見るもの: 所要時間、送り直しの回数、自動・要確認の件数と中身、出納帳の行・処理管理・AI 詳細ログ・`【済】`。
6. 利用者の了解で既定の切り替え（別のコミット）: `READ_WORKERS` の既定を 4、`deploy.yml` を `--memory=1Gi`（同時に 4 本の画像と送信用の写しを持つため。今は 512Mi）。
7. 記録（この仕様の §12）、worktree とブランチの片付け（了解を得て）。

## 12. 記録

### 12.1 実装（2026-11-29）

ブランチ `go/speed-phase1`（main `48a7296` から）。go-job（OpenCode・deepseek-v4.1-flash）4 回。司令役が毎回、本体の差分を全部読み、sbx で pytest と ruff を流した。

| コミット | 中身 | pytest |
|---|---|---|
| `c97f391` | 第 1 歩（§5.1・§5.2。読みと書きを分ける） | 1246 passed・1 xfailed |
| `259c8d4` | 第 2 歩（§4・§5.3・§6） | 1293 passed・1 xfailed |
| `5ef1532` | 第 3・4 歩（§7・§8・README・`.env.example`） | 1325 passed・1 xfailed |
| `5e3e04c` | 監査の低の直し（下の L1・L2・L5〜L8） | 1347 passed・1 xfailed |

作業前は 1201 passed・1 xfailed。ruff は 2 種とも問題なし。

その後、main が別の作業（クレカ側だけ）で `589b456` まで進んだので、ブランチを main の上へ載せ替えた。番号は順に `e3c7e3a`・`5904c95`・`ec38a56`・`323ed26` に変わった（中身は同じ。載せ替え後も 1347 passed・1 xfailed）。この節と §12.2 の番号は載せ替え前のもの。

仕様から足した・決めた点:

- 読みの段の例外のログは、今までと同じ宛先（`src.processing.manager` の `logger`）へ出す（`reading._stage_logger`）。既存のテストを変えないため。
- `_extract_with_rate_retry` に `on_retry(code, n)` を足した（送り直しの警告を出すため）。
- `_book_file_dual` は所要を測る外側と、中身 `_book_file_dual_body` に分けた。例外のときは `file_timing` を出さない。
- `file_timing` の呼ばなかった段は `DL=-ms` の形。秒は小数 1 桁。`customer_timing` はファイルのある顧客だけ。
- 変えた既存のテスト: `test_manager_second_reader.py` の `ai_config` の文 5 本（末尾に ` 並行=1`）、`test_duplicates.py` の準備（偽物に `batchGet`、確かめの差し替え先。期待は同じ）。`test_sheets.py` は変えていない。

### 12.2 監査（Opus 5.5 xhigh、`48a7296..5ef1532`、2026-11-29）

**Critical 0・High 0・Medium 0・Low 9。** P1〜P15 はどれも守られていると判定。切り分けは元の `_process_file_dual` と突き合わせて、違いは値の出どころだけ。§7.3 の判断は筋が通っている（下の L3 を足す）。

| 番号 | 中身 | 扱い |
|---|---|---|
| L1 | 前の呼び出しの 429 が `last_call_info` に残っていると、API の前で起きた別の失敗を送り直しうる | 直した（呼ぶ前に辞書なら消す。`5e3e04c`） |
| L2 | `batchGet` の返りが 2 つの範囲でないとき、空として進む | 直した（`RuntimeError` で止める。`5e3e04c`） |
| L3 | §7.3 の足し: 記帳の最中に、人が処理管理の行を**空にする**（行の削除でなく中身を消す）と、ほかの実行の追記がその隙間に入り、覚えた行が 1 つずれる。信じる時間は「数秒」でなく、明細の多いファイルと Sheets の待ち（1 回最大 約 62 秒）が重なると数分になりうる。起きると隣の行の F 列を書き換え、自分の行は予約のまま期限切れになる | 受け入れて記録。処理管理タブは人が触らない運用のまま。要るなら「確かめから約 60 秒を過ぎたら読み直して探す」を第 2 段で |
| L4 | Sheets の 429 が 30 分近く続き、同じ顧客で別の実行が重なると、生きている予約が期限切れとして回収されうる | 記録（実行は手動で 1 つずつ。要るなら 1 ファイルあたりの待ちの合計に上限） |
| L5 | P3 のテストが弱い（必ず通る確かめ・`except Exception` に飲まれる偽物） | 直した（呼び出しを記録して空を確かめる） |
| L6 | T6・T7 が待ち時間に頼る。T7・T10・T11 が 4 本だけ | 直した（Event・Barrier、4 本と 8 本） |
| L7 | T5 が、読みの終わる順が本当に入れ替わったことを確かめていない | 直した |
| L8 | `append_ai_log` の「503 は送り直さない」のテストが無い | 直した |
| L9 | 読みの係の `DriveClient` が書き込みの権限を持つ（読み取り専用にすれば P3 を権限でも守れる） | 記録（§5.3 の形のまま。後で検討） |

直しの差分（`5ef1532..5e3e04c`）は、本体が 2 か所（`_reset_last_call_info`・`_read_occupied_and_log` の 2 つの範囲の確かめ）だけで、司令役が変えた行と関係するテストを確かめた（低の直しなので監査のやり直しはしない）。

### 12.3 本番ジョブに入れた（2026-11-29 19:56）

利用者の了解で main を `e3b7c22` へ ff・push。その前に main がもう 1 つ進んだ（クレカ側の docs）ので 2 度目の載せ替えをした。番号は順に `b2ac17d`・`72bffb3`・`b15090b`・`f0a6bd9`（直し）。載せ替え後に sbx で、ff 後に main で、どちらも 1347 passed・1 xfailed、ruff 問題なし。CI と Deploy to Cloud Run は `e3b7c22` で成功。既定は `READ_WORKERS=1`（読みは直列のまま。効くのは §6・§7・§8）。ジョブの YAML のイメージは見ていない（この端末に gcloud が無い。次の実行の `ai_config` に ` 並行=1` が出れば新しいイメージ）。

### 12.4 残り

- §11 の 5（試し。`READ_WORKERS=4`、先に Gemini の 1 分あたりの上限を確かめる）→ 6（既定を 4・`--memory=1Gi`）→ worktree とブランチの片付け。
- 第 3・4 歩の go-job は、報告は完了だが終了コード 1 だった（原因は不明。変更ファイル・自動で動く設定の変化なしは確認済み）。

### 12.5 試し（§11 の 5、2026-11-29 20 時台）

未記帳のレシートを用意する代わりに、テスト顧客（マスター 2 行目）の `【済】` 付きのファイルを読み直させた。コードは変えず、実行のときの環境変数だけで行った。

| 環境変数 | 値 | 働き |
|---|---|---|
| `EXCLUDED_FILE_NAME_PREFIXES` | `[済]` | `【済】` 付きを除外しない（`【重複】` は常に除外のまま） |
| `PROCESS_LOG_SHEET_NAME` | 試し用のタブ名 | 処理済みの印と重複の相手が空から始まる |
| `AI_LOG_SHEET_NAME` | 試し用のタブ名 | 元の AI 詳細ログに足さない |
| `CASHBOOK_SHEET_NAME`（本番だけ） | 「入力用」の写しのタブ名 | 元の「入力用」に書かない |
| `TARGET_SCOPE`・`TARGET_ROW`・`READ_WORKERS` | `selected`・`2`・`4` | テスト顧客だけ・並行 4 |

Gemini の 1 分あたりの上限（AI Studio、Tier 1）: `gemini-3.5-flash-lite` 4,000 回、`gemini-3.8-flash` 1,000 回。並行 4 では十分な余裕。

| 実行 | モード | 結果 |
|---|---|---|
| `receipt-ocr-job-xjtcl` | validate | 60 本。全体 216.0 秒・読み合計 812.1 秒（1 本 約 13.5 秒）・並行 4。`ai_rate_retry` 0・`sheets_retry` 0。成功 52・手入力 13。JSON パース失敗の警告 1 本 |
| `receipt-ocr-job-rppwn` | prod | **失敗**。開始 約 50 秒後から Sheets の 429（`WriteRequestsPerMinutePerUser`、60 回/分）が続き、5 回の送り直しの後、処理管理への追記で例外 → 顧客処理失敗（開始から 約 6 分 30 秒）。47 本・50 明細（成功 43・手入力 7）まで書いた。`ai_rate_retry` 0 |

分かったこと:

- 読みは見込みどおり速くなった（検証で 14 分 43 秒 → 3 分 36 秒）。
- 読みが待たせなくなった分、書きが続けて走り、Sheets の**書き込み**の上限（60 回/分）に当たる。1 明細の書き込みは 約 7 回なので、上限の内では 1 分に 8 明細ほどしか書けない。§7 が減らしたのは読みの回数で、書き込みの回数は変えていない。
- 今の送り直し（5 回・合計 約 1 分）では足りず、顧客ごと止まる。止まり方は安全側（書いた分は処理管理に残り、次の実行は続きから）。
- 元の「入力用」「処理管理」「AI詳細ログ」は、実行の前後で中身が同じ（照合値が一致）。

**既定を 4 にする（§11 の 6）のは保留。** 先に、書き込みをまとめて回数を減らす（第 2 段）か、書き込みを 1 分 60 回の内に収める待ちを入れる。
