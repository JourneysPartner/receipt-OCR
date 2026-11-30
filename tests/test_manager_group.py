"""U9〜U16・U18: まとめ書き（仕様 docs/spec_speed_phase2.md §7・§8・§9）。

Sheets はマスの中身を持つメモリ上の偽物で、`CashbookClient` の実物に差し込む。
Drive の書き込みは偽物。読みの偽物はスレッドごとに工場で作る。
値はすべて架空のもの。ネットワーク・実際の `time.sleep` は使わない。
"""

import logging
import re
import threading
from collections import Counter
from dataclasses import dataclass
from unittest.mock import MagicMock

import pytest

import src.processing.manager as manager_module
from src.config import (
    AiConfig,
    AppConfig,
    DriveConfig,
    MasterConfig,
    OcrConfig,
    RuntimeConfig,
    SheetsConfig,
    TemplateConfig,
)
from src.models import ProcessStatus
from src.processing.duplicates import SAME_FILE_DUPLICATE_NOTE
from src.processing.manager import ProcessingManager
from src.sheets.client import AI_LOG_HEADERS, PROCESS_LOG_HEADERS, CashbookClient
from src.sheets.run_lock import RUN_LOCK_HEADERS
from tests.test_manager_parallel import (
    OCR_TEXT,
    FixedDatetime,
    RecordingCashbook,
    RecordingMaster,
    Scenario,
    ScenarioAi,
    ScenarioDrive,
    ScenarioOcr,
    ScenarioSecond,
    Script,
    _corrector,
    _customer,
    _file,
    _item,
    _make_factory,
)

WORKER_COUNTS = (4, 8)

_CELL_RE = re.compile(r"^([A-Z]+)(\d+)?(?::([A-Z]+)(\d+)?)?$")
_F_STATUS_RE = re.compile(r"^'処理管理'!F\d+$")
_GROUP_TIMING_RE = re.compile(
    r"^所要（まとめ）: ファイル=(?P<files>\d+) 明細=(?P<items>\d+) 書き=(?P<write>\d+)ms$"
)
_FILE_TIMING_RE = re.compile(
    r"^所要: (?P<name>\S+) DL=\d+ms OCR=(?:\d+|-)ms 画像=(?:\d+|-)ms 文字=(?:\d+|-)ms "
    r"もう1人=(?:\d+|-)ms 読み計=\d+ms 待ち=\d+ms 書き=(?P<write>\d+)ms 送り直し=\d+$"
)
_CUSTOMER_TIMING_RE = re.compile(
    r"^所要（顧客）: ファイル=\d+ 全体=\d+\.\d秒 読み合計=\d+\.\d秒 "
    r"書き合計=\d+\.\d秒 並行=\d+ まとめ=(?P<group>\d+)$"
)

WRITE_KINDS = {"append", "update", "values.batchUpdate", "copy", "addSheet"}

# 実行状況（名乗り）タブ。このタブへの読み書きは lock_requests に分けて記録する
# （既存のテストは出納帳への呼び出しの列だけを見るため）。
LOCK_TITLE = "実行状況"


def _col_index(letters: str) -> int:
    value = 0
    for char in letters:
        value = value * 26 + (ord(char) - 64)
    return value - 1


def _split_range(range_text: str) -> tuple[str, str]:
    title, _, cells = range_text.partition("!")
    return title.strip("'"), cells


class _Request:
    """execute() のたびに、決めた失敗を順に起こす要求。"""

    def __init__(self, action, failures=None):
        self._action = action
        # 失敗の並びは呼び出し側の物をそのまま使う（次の要求に持ち越すため）。
        self._failures = failures if failures is not None else []
        self.executes = 0

    def execute(self):
        self.executes += 1
        failure = self._failures.pop(0) if self._failures else None
        if failure is not None:
            raise failure
        return self._action()


def _blank_row(width: int = 18) -> list:
    return [""] * width


def _log_row(file_id: str, receipt_index: int, status: str, row: int = 0) -> list:
    values = [""] * 17
    values[0] = file_id
    values[1] = f"{file_id}.jpg"
    values[2] = receipt_index
    values[5] = status
    values[6] = row
    return values


class FakeSheets:
    """CashbookClient が使う範囲を、マスの中身を持って真似る表。"""

    def __init__(
        self, *, seeded_log: list[list] | None = None, seeded_lock: list[list] | None = None
    ):
        tabs: dict[str, list[list]] = {
            "入力用": [_blank_row() for _ in range(5)],
            "処理管理": [list(PROCESS_LOG_HEADERS)],
            "AI詳細ログ": [list(AI_LOG_HEADERS)],
        }
        for row in seeded_log or []:
            tabs["処理管理"].append(list(row))
        if seeded_lock is not None:
            tabs[LOCK_TITLE] = [list(RUN_LOCK_HEADERS)] + [list(row) for row in seeded_lock]
        self.tabs = tabs
        # 勘定科目コードの参照表（Q1=コード, R1=名前）。
        self.tabs["入力用"][0][16] = "703"
        self.tabs["入力用"][0][17] = "消耗品費"
        # 数式の写しが実際に写るよう、1 つの元を作っておく。
        self.tabs["入力用"][4][3] = "=SAMPLE(5)"
        self.tabs["入力用"][4][13] = "=SAMPLE_N(5)"

        self.requests: list[dict] = []
        self.lock_requests: list[dict] = []
        self.append_requests: list[_Request] = []
        self.append_failures: dict[str, list] = {}
        self.update_failures: dict[str, list] = {}
        self.batch_get_calls = 0
        self.batch_get_failures: dict[int, list] = {}
        self.copy_failures: list = []
        self.data_update_failures: list = []
        self.final_status_failures: list = []

    # ── API の形 ──────────────────────────────
    def spreadsheets(self):
        return self

    def values(self):
        return self

    def get(self, **kwargs):
        if "range" in kwargs:
            rng = kwargs["range"]
            if _split_range(rng)[0] == LOCK_TITLE:
                self.lock_requests.append({"kind": "read", "range": rng})
            else:
                self.requests.append({"kind": "read", "range": rng})
            return _Request(lambda: {"values": self._read(rng)})
        self.requests.append({"kind": "meta"})
        return _Request(
            lambda: {
                "sheets": [
                    {"properties": {"title": title, "sheetId": index}}
                    for index, title in enumerate(self.tabs)
                ]
            }
        )

    def batchGet(self, **kwargs):  # noqa: N802 - Google Sheets API の名前
        self.batch_get_calls += 1
        ranges = list(kwargs["ranges"])
        self.requests.append({"kind": "batchGet", "ranges": ranges})
        failures = self.batch_get_failures.get(self.batch_get_calls)
        return _Request(
            lambda: {"valueRanges": [{"values": self._read(r)} for r in ranges]},
            failures,
        )

    def append(self, **kwargs):
        title, _ = _split_range(kwargs["range"])
        values = [list(row) for row in kwargs["body"]["values"]]
        # 記録は写しにする（表の行は後から状態の書き換えで変わるため）。
        entry = {"kind": "append", "sheet": title, "values": [list(row) for row in values]}
        if title == LOCK_TITLE:
            self.lock_requests.append(entry)
        else:
            self.requests.append(entry)
        failures = self.append_failures.get(title, [])
        request = _Request(lambda: self._apply_append(title, values), failures)
        self.append_requests.append(request)
        return request

    def update(self, **kwargs):
        title, cells = _split_range(kwargs["range"])
        values = kwargs["body"]["values"]
        entry = {
            "kind": "update",
            "sheet": title,
            "range": kwargs["range"],
            "values": values,
        }
        if title == LOCK_TITLE:
            self.lock_requests.append(entry)
        else:
            self.requests.append(entry)
        failures = self.update_failures.get(title, [])
        return _Request(lambda: self._write(title, cells, values), failures)

    def batchUpdate(self, **kwargs):  # noqa: N802 - Google Sheets API の名前
        body = kwargs["body"]
        if "data" in body:
            data = body["data"]
            ranges = [item["range"] for item in data]
            lock_only = all(_split_range(rng)[0] == LOCK_TITLE for rng in ranges)
            entry = {"kind": "values.batchUpdate", "data": data}
            if lock_only:
                self.lock_requests.append(entry)
            else:
                self.requests.append(entry)
            if self.final_status_failures and all(_F_STATUS_RE.match(r) for r in ranges):
                failures = self.final_status_failures
            else:
                failures = self.data_update_failures
            return _Request(lambda: self._apply_values_batch_update(data), failures)
        requests = body["requests"]
        kind = "copy" if any("copyPaste" in item for item in requests) else "addSheet"
        entry = {"kind": kind, "requests": requests}
        is_lock = any(
            item.get("addSheet", {}).get("properties", {}).get("title") == LOCK_TITLE
            for item in requests
        )
        if is_lock:
            self.lock_requests.append(entry)
        else:
            self.requests.append(entry)
        failures = self.copy_failures if kind == "copy" else []
        return _Request(lambda: self._apply_batch_update(requests), failures)

    # ── 表の読み書き ──────────────────────────
    def _apply_append(self, title: str, values: list[list]) -> dict:
        self.tabs.setdefault(title, []).extend(values)
        return {}

    def _apply_values_batch_update(self, data: list[dict]) -> dict:
        for item in data:
            title, cells = _split_range(item["range"])
            self._write(title, cells, item["values"])
        return {}

    def _apply_batch_update(self, requests: list[dict]) -> dict:
        for item in requests:
            if "copyPaste" not in item:
                continue
            copy = item["copyPaste"]
            source = copy["source"]
            destination = copy["destination"]
            title = list(self.tabs)[source["sheetId"]]
            rows = self.tabs[title]
            src_row = rows[source["startRowIndex"]]
            src_col = source["startColumnIndex"]
            value = src_row[src_col] if src_col < len(src_row) else ""
            dst_row = destination["startRowIndex"]
            while len(rows) <= dst_row:
                rows.append(_blank_row())
            target = rows[dst_row]
            dst_col = destination["startColumnIndex"]
            while len(target) <= dst_col:
                target.append("")
            target[dst_col] = value
        return {}

    def _read(self, range_text: str) -> list[list]:
        title, cells = _split_range(range_text)
        rows = self.tabs.get(title, [])
        if not cells:
            return [list(row) for row in rows]
        match = _CELL_RE.match(cells)
        assert match, cells
        start_col = _col_index(match.group(1))
        start_row = int(match.group(2)) - 1 if match.group(2) else 0
        end_col = _col_index(match.group(3) or match.group(1))
        end_row = int(match.group(4)) - 1 if match.group(4) else None
        selected = rows[start_row : (end_row + 1 if end_row is not None else None)]
        return [list(row[start_col : end_col + 1]) for row in selected]

    def _write(self, title: str, cells: str, values: list[list]) -> None:
        match = _CELL_RE.match(cells)
        assert match, cells
        start_col = _col_index(match.group(1))
        start_row = int(match.group(2)) - 1
        tab = self.tabs.setdefault(title, [])
        for offset, row in enumerate(values):
            row_index = start_row + offset
            while len(tab) <= row_index:
                tab.append(_blank_row())
            target = tab[row_index]
            while len(target) < start_col + len(row):
                target.append("")
            for index, value in enumerate(row):
                target[start_col + index] = value

    # ── 確かめ用 ──────────────────────────────
    def write_requests(self) -> list[dict]:
        return [entry for entry in self.requests if entry["kind"] in WRITE_KINDS]

    def request_kinds(self) -> Counter:
        return Counter(entry["kind"] for entry in self.write_requests())

    def data_rows(self) -> list[list]:
        """「入力用」の、A 列に値のある行（データ行）だけ。"""
        return [row for row in self.tabs["入力用"][4:] if row and str(row[0]).strip()]


def _client(fake: FakeSheets, config: SheetsConfig | None = None) -> CashbookClient:
    cb = CashbookClient.__new__(CashbookClient)
    cb._config = config or SheetsConfig()
    cb._spreadsheet_id = "sample-sheet-1"
    cb._sheet_id_cache = {}
    cb._account_code_cache = None
    cb._reservation_rows = {}
    cb._sleep = MagicMock()
    cb._sheets = fake
    return cb


class _Capture(logging.Handler):
    def __init__(self):
        super().__init__()
        self.records: list[logging.LogRecord] = []

    def emit(self, record: logging.LogRecord) -> None:
        self.records.append(record)


class _CaptureLogs:
    def __enter__(self):
        self._handler = _Capture()
        self._level = manager_module.logger.level
        manager_module.logger.addHandler(self._handler)
        manager_module.logger.setLevel(logging.INFO)
        return self._handler.records

    def __exit__(self, *_exc):
        manager_module.logger.removeHandler(self._handler)
        manager_module.logger.setLevel(self._level)
        return False


def _messages(records, step: str) -> list[str]:
    return [r.getMessage() for r in records if getattr(r, "step", None) == step]


@dataclass
class GroupRun:
    result: object
    fake: FakeSheets | None
    cb: object
    drive: ScenarioDrive
    master: RecordingMaster
    scenario: Scenario
    logs: list
    manager: ProcessingManager
    error: Exception | None = None


def _config(*, group: int, workers: int, dry_run: bool, flow: str) -> AppConfig:
    return AppConfig(
        master=MasterConfig(spreadsheet_id="sample-master"),
        template=TemplateConfig(),
        drive=DriveConfig(),
        sheets=SheetsConfig(),
        ocr=OcrConfig(),
        ai=AiConfig(flow=flow, second_reader_model="gemini-3.8-flash"),
        dry_run=dry_run,
        runtime=RuntimeConfig(),
        read_workers=workers,
        write_group_files=group,
    )


def _run_group(
    monkeypatch,
    scenario: Scenario,
    *,
    group: int,
    workers: int,
    dry_run: bool = False,
    flow: str = "dual",
    fake: FakeSheets | None = None,
    recording: RecordingCashbook | None = None,
    corrector=None,
    setup=None,
    allow_error: bool = False,
) -> GroupRun:
    config = _config(group=group, workers=workers, dry_run=dry_run, flow=flow)
    drive = ScenarioDrive(scenario, main=True, files=scenario.files)
    master = RecordingMaster()
    manager = ProcessingManager(
        config=config,
        drive=drive,
        master=master,
        ocr=ScenarioOcr(scenario, main=True),
        ai=ScenarioAi(scenario, main=True),
        corrector=corrector if corrector is not None else _corrector(),
        second_ai=ScenarioSecond(scenario, main=True),
        read_resources_factory=_make_factory(scenario),
    )
    if fake is not None:
        cb: object = _client(fake)
    else:
        cb = recording if recording is not None else RecordingCashbook()
    monkeypatch.setattr(manager_module, "CashbookClient", lambda **kwargs: cb)
    if setup is not None:
        setup(manager, cb)

    error = None
    result = None
    with _CaptureLogs() as records:
        try:
            result = manager._process_customer(_customer())
        except Exception as e:  # noqa: BLE001 - テストで同じ例外を確かめる
            if not allow_error:
                raise
            error = e
    return GroupRun(
        result=result,
        fake=fake,
        cb=cb,
        drive=drive,
        master=master,
        scenario=scenario,
        logs=records,
        manager=manager,
        error=error,
    )


def _script(
    *,
    ocr_text: str = OCR_TEXT,
    ocr_error=None,
    image=None,
    text=None,
    second=None,
    download_error=None,
) -> Script:
    return Script(
        ocr_text=ocr_text,
        ocr_error=ocr_error,
        image_items=list(image or []),
        text_items=list(text or []),
        second_items=list(second or []),
        download_error=download_error,
    )


def _drive_calls(run: GroupRun) -> list[tuple]:
    return [(name, file_id, tuple(extra)) for name, file_id, _thread, *extra in run.drive.writes()]


def _drive_file_ids(run: GroupRun) -> list[str]:
    return [call[1] for call in _drive_calls(run)]


def _thread_names() -> list[str]:
    return [t.name for t in threading.enumerate() if t.name.startswith("read")]


@pytest.fixture
def fixed_time(monkeypatch):
    monkeypatch.setattr(manager_module, "datetime", FixedDatetime)


# ── U9: まとめ 1 本と N 本で中身が同じ ────────────────────────


def _u9_setup() -> tuple[list, dict]:
    files = [
        _file("g-auto", "auto.jpg"),
        _file("g-review", "review.jpg"),
        _file("g-second", "second.jpg"),
        _file("g-samedup", "same-dup.jpg"),
        _file("g-review-amount", "review-amount.jpg"),
        _file("g-dlfail", "dlfail.jpg"),
        _file("g-marked", "marked.jpg"),
        _file("g-word", "word.doc", "application/msword"),
        _file("g-dup-1a", "dup-1a.jpg"),
        _file("g-dup-1b", "dup-1b.jpg"),
        _file("g-mixed", "mixed.jpg"),
        _file("g-partial", "partial.jpg"),
        _file("g-dup-2a", "dup-2a.jpg"),
        _file("g-dup-2b", "dup-2b.jpg"),
        _file("g-ocrfail", "ocrfail.jpg"),
        _file("g-imageempty", "image-empty.jpg"),
        _file("g-bothempty", "both-empty.jpg"),
        _file("g-reread", "reread.jpg"),
    ]
    auto = _item("2031-02-01", 1200)
    same_dup_item = _item("2031-02-25", 650)
    scripts = {
        "g-auto": _script(image=[auto], text=[auto]),
        "g-review": _script(
            image=[_item("2031-02-02", 900)],
            text=[_item("2031-02-02", 1500)],
        ),
        "g-second": _script(
            image=[_item("2031-02-03", 800)],
            text=[_item("2031-02-03", 1800)],
            second=[_item("2031-02-03", 800)],
        ),
        # 同じファイルの中に同じ内容の明細が 2 枚（2 枚目の O 列に注記）
        "g-samedup": _script(
            image=[same_dup_item, same_dup_item],
            text=[same_dup_item, same_dup_item],
        ),
        # 日付だけ食い違う → M 列に金額（1000）を書く要確認の行
        "g-review-amount": _script(
            image=[_item("2031-02-10", 1000)],
            text=[_item("2031-02-11", 1000)],
        ),
        "g-dlfail": _script(download_error=RuntimeError("見本のDL失敗")),
        "g-marked": _script(image=[_item("2031-02-20", 100)]),
        "g-word": _script(text=[_item("2031-02-04", 1000)]),
        "g-dup-1a": _script(image=[_item("2031-02-05", 700)], text=[_item("2031-02-05", 700)]),
        "g-dup-1b": _script(image=[_item("2031-02-05", 700)], text=[_item("2031-02-05", 700)]),
        # 2 枚のうち 1 枚だけが別のファイルの重複（【重複】にはしない）
        "g-mixed": _script(
            image=[_item("2031-02-14", 450), _item("2031-02-05", 700)],
            text=[_item("2031-02-14", 450), _item("2031-02-05", 700)],
        ),
        # 自動 1 枚＋要確認 1 枚（【済】を付けない）
        "g-partial": _script(
            image=[_item("2031-02-15", 600), _item("2031-02-16", 900)],
            text=[_item("2031-02-15", 600), _item("2031-02-16", 1500)],
        ),
        "g-dup-2a": _script(image=[_item("2031-02-06", 500)], text=[_item("2031-02-06", 500)]),
        "g-dup-2b": _script(image=[_item("2031-02-06", 500)], text=[_item("2031-02-06", 500)]),
        "g-ocrfail": _script(
            ocr_text="",
            ocr_error="ocr error",
            image=[_item("2031-02-07", 600)],
        ),
        "g-imageempty": _script(image=[], text=[_item("2031-02-08", 400)]),
        "g-bothempty": _script(),
        "g-reread": _script(
            image=[_item("2031-02-12", 300), _item("2031-02-01", 1200)],
            text=[_item("2031-02-12", 300), _item("2031-02-01", 1200)],
        ),
    }
    return files, scripts


def _seeded_log() -> list[list]:
    # `:-1` の印と、前の回の印（番号 0）を処理管理に置く。
    return [
        _log_row("g-marked", -1, ProcessStatus.SUCCESS.value),
        _log_row("g-reread", 0, ProcessStatus.SUCCESS.value),
    ]


def _normalized_log(fake: FakeSheets) -> list[list]:
    """処理管理の中身。`processedAt`（E）と `reservationId`（K）を外す。"""
    rows = []
    for row in fake.tabs["処理管理"]:
        padded = list(row) + [""] * (17 - len(row))
        rows.append([cell for index, cell in enumerate(padded) if index not in (4, 10)])
    return rows


class TestU9SameContentForEveryGroupSize:
    @pytest.mark.parametrize("workers", WORKER_COUNTS)
    def test_cells_rows_logs_drive_and_result_are_identical(self, monkeypatch, fixed_time, workers):
        files, scripts = _u9_setup()
        runs = {}
        for group in (1, 3, 10):
            fake = FakeSheets(seeded_log=_seeded_log())
            runs[group] = _run_group(
                monkeypatch,
                Scenario(files, scripts),
                group=group,
                workers=workers,
                fake=fake,
            )

        base = runs[1]
        for group in (3, 10):
            run = runs[group]
            assert run.result == base.result
            assert run.fake.tabs["入力用"] == base.fake.tabs["入力用"]
            assert _normalized_log(run.fake) == _normalized_log(base.fake)
            assert run.fake.tabs["AI詳細ログ"] == base.fake.tabs["AI詳細ログ"]
            assert _drive_calls(run) == _drive_calls(base)

        # 比較が空で通らないこと（M 列の金額・重複・rename が出ている）
        cashbook = runs[10].fake.tabs["入力用"]
        # M 列の金額は、その要確認の行（日付 2031-02-10・日付要確認）にだけ入る。
        review_amount_row = next(
            row
            for row in cashbook
            if row[1] == "2031-02-10" and str(row[10]).startswith("※日付要確認")
        )
        assert review_amount_row[12] == 1000
        assert any(
            name == "rename_file_as_duplicate" for name, _file_id, _extra in _drive_calls(runs[10])
        )
        assert runs[1].result.skipped > 0

        # 同じファイルの中の重複: 2 枚目の行だけ O 列に注記。
        samedup_rows = [row for row in cashbook if "g-samedup" in str(row[0])]
        assert len(samedup_rows) == 2
        assert [row[14] for row in samedup_rows].count(SAME_FILE_DUPLICATE_NOTE) == 1

        # 前の回の印があるファイルの要確認の行は M 列を書かず、別ファイルの重複の
        # 注記を O 列に入れる（duplicate の記録は作らない）。
        reread_row = next(
            row
            for row in cashbook
            if row[1] == "2031-02-01" and str(row[10]).startswith("※再読取要確認")
        )
        assert reread_row[12] == ""
        assert str(reread_row[10]).startswith("※再読取要確認")
        assert "別のファイルに同じ内容の明細があります（重複元 auto.jpg 1 枚目）" in reread_row[14]
        assert not any(
            row[0] == "g-reread" and row[5] == ProcessStatus.DUPLICATE.value
            for row in runs[10].fake.tabs["処理管理"][1:]
        )


def _low_confidence_corrector():
    """全部の明細を要確認（needs_review）にする補正器。"""
    corrector = _corrector()
    original = _corrector()

    def apply(item):
        corrected = original.apply(item)
        corrected.needs_review = True
        return corrected

    corrector.apply.side_effect = apply
    return corrector


class TestU9LowConfidence:
    @pytest.mark.parametrize("workers", WORKER_COUNTS)
    def test_needs_review_rows_keep_low_confidence_in_a_group(
        self, monkeypatch, fixed_time, workers
    ):
        files = [_file(f"u9l-{index}", f"u9l-{index}.jpg") for index in range(3)]
        scripts = {
            file.file_id: _script(
                image=[_item(f"2031-02-2{index}", 800)],
                text=[_item(f"2031-02-2{index}", 800)],
            )
            for index, file in enumerate(files)
        }
        base = _run_group(
            monkeypatch,
            Scenario(files, scripts),
            group=1,
            workers=workers,
            fake=FakeSheets(),
            corrector=_low_confidence_corrector(),
        )
        grouped = _run_group(
            monkeypatch,
            Scenario(files, scripts),
            group=3,
            workers=workers,
            fake=FakeSheets(),
            corrector=_low_confidence_corrector(),
        )

        assert grouped.result == base.result
        assert grouped.result.low_confidence == 3
        assert grouped.fake.tabs["入力用"] == base.fake.tabs["入力用"]
        assert [row[5] for row in grouped.fake.tabs["処理管理"][1:]] == [
            ProcessStatus.LOW_CONFIDENCE.value
        ] * 3


# ── U10: 1 組あたりの書き込みの数 ─────────────────────────────


class TestU10WriteRequestsPerGroup:
    @pytest.mark.parametrize("workers", WORKER_COUNTS)
    def test_five_or_fewer_writes_per_group_with_the_u9_files(
        self, monkeypatch, fixed_time, workers
    ):
        files, scripts = _u9_setup()
        fake = FakeSheets(seeded_log=_seeded_log())
        per_group: list[int] = []

        def setup(manager, _cb) -> None:
            original = manager._commit_group

            def commit(plans, cb):
                before = len(fake.write_requests())
                result = original(plans, cb)
                per_group.append(len(fake.write_requests()) - before)
                return result

            manager._commit_group = commit

        run = _run_group(
            monkeypatch,
            Scenario(files, scripts),
            group=10,
            workers=workers,
            fake=fake,
            setup=setup,
        )

        groups = _messages(run.logs, "group_timing")
        # `:-1` のファイル・使えない MIME・重複の元が同じ組にいる所で組が切れる。
        assert len(groups) == len(per_group) >= 3
        assert all(count <= 5 for count in per_group)


# ── U11: 状態の順 ────────────────────────────────────────


class TestU11StatusOrder:
    @pytest.mark.parametrize("workers", WORKER_COUNTS)
    def test_reserved_then_verified_then_written_then_final(self, monkeypatch, fixed_time, workers):
        files = [_file(f"u11-{index}", f"u11-{index}.jpg") for index in range(5)]
        scripts = {
            file.file_id: _script(
                image=[_item(f"2031-06-{index + 1:02d}", 400)],
                text=[_item(f"2031-06-{index + 1:02d}", 400)],
            )
            for index, file in enumerate(files)
        }
        fake = FakeSheets()
        run = _run_group(
            monkeypatch,
            Scenario(files, scripts),
            group=3,
            workers=workers,
            fake=fake,
        )

        requests = fake.requests
        log = fake.tabs["処理管理"]
        remembered = run.cb._reservation_rows
        assert len(log) == 1 + len(files)
        for index, row in enumerate(log[1:], start=2):
            rid = row[10]
            cashbook_row = int(row[6])
            assert row[5] == ProcessStatus.SUCCESS.value

            append_index = next(
                i
                for i, entry in enumerate(requests)
                if entry["kind"] == "append" and any(value[10] == rid for value in entry["values"])
            )
            verify_index = next(
                i
                for i, entry in enumerate(requests)
                if i > append_index and entry["kind"] == "batchGet"
            )
            # この予約の行の値を書く要求（A 列は必ず書く）。
            row_value_index = next(
                i
                for i, entry in enumerate(requests)
                if entry["kind"] == "values.batchUpdate"
                and any(item["range"] == f"'入力用'!A{cashbook_row}" for item in entry["data"])
            )
            written_indexes = [
                i
                for i, entry in enumerate(requests)
                if entry["kind"] == "values.batchUpdate"
                and any(
                    item["range"] == f"'処理管理'!F{index}"
                    and item["values"] == [[ProcessStatus.WRITTEN.value]]
                    for item in entry["data"]
                )
            ]
            if rid in remembered:
                # 覚えている予約 ID の `written` は、行の値と同じ 1 回の要求。
                assert written_indexes == [row_value_index]
                written_index = row_value_index
            else:
                # 覚えの無い予約 ID の `written` は、行の値より前。
                assert written_indexes
                written_index = written_indexes[0]
                assert written_index < row_value_index

            # 行の値より前に、この予約の完了（success）を書いていない。
            for i, entry in enumerate(requests[:row_value_index]):
                assert not (
                    entry["kind"] == "values.batchUpdate"
                    and any(
                        item["range"] == f"'処理管理'!F{index}"
                        and item["values"] == [[ProcessStatus.SUCCESS.value]]
                        for item in entry["data"]
                    )
                ), f"行より前に完了: {rid}"

            final_index = next(
                i
                for i, entry in enumerate(requests)
                if i > written_index
                and entry["kind"] == "values.batchUpdate"
                and any(
                    item["range"] == f"'処理管理'!F{index}"
                    and item["values"] == [[ProcessStatus.SUCCESS.value]]
                    for item in entry["data"]
                )
            )
            assert append_index < verify_index < written_index < final_index


# ── U12: 止まる所 ────────────────────────────────────────


def _u12_files() -> tuple[list, dict]:
    files = [_file(f"u12-{index}", f"u12-{index}.jpg") for index in range(6)]
    scripts = {
        file.file_id: _script(
            image=[_item(f"2031-07-{index + 1:02d}", 400)],
            text=[_item(f"2031-07-{index + 1:02d}", 400)],
        )
        for index, file in enumerate(files)
    }
    return files, scripts


def _failing_request_index(fake: FakeSheets, where: str) -> int:
    """U12 で失敗させた要求の、`fake.requests` の中の位置。"""
    if where == "reserve":
        indexes = [
            i
            for i, entry in enumerate(fake.requests)
            if entry["kind"] == "append" and entry["sheet"] == "処理管理"
        ]
        return indexes[1]
    if where == "verify":
        return [i for i, entry in enumerate(fake.requests) if entry["kind"] == "batchGet"][3]
    if where == "formula":
        return [i for i, entry in enumerate(fake.requests) if entry["kind"] == "copy"][1]
    # 1 組目の行＋written（1 つ目）、1 組目の完了（2 つ目）、2 組目の行＋written（3 つ目）
    return [i for i, entry in enumerate(fake.requests) if entry["kind"] == "values.batchUpdate"][2]


class TestU12StoppingPoints:
    @pytest.mark.parametrize("workers", WORKER_COUNTS)
    @pytest.mark.parametrize("where", ["reserve", "verify", "formula", "rows"])
    def test_the_exception_is_raised_and_nothing_after_is_written(
        self, monkeypatch, fixed_time, workers, where
    ):
        files, scripts = _u12_files()
        fake = FakeSheets()
        boom = RuntimeError("見本の書きの失敗")
        if where == "reserve":
            fake.append_failures["処理管理"] = [None, boom]
        elif where == "verify":
            fake.batch_get_failures = {4: [boom]}
        elif where == "formula":
            fake.copy_failures = [None, boom]
        else:
            # 1 組目の行＋written、1 組目の完了、2 組目の行＋written の順
            fake.data_update_failures = [None, None, boom]

        run = _run_group(
            monkeypatch,
            Scenario(files, scripts),
            group=3,
            workers=workers,
            fake=fake,
            allow_error=True,
        )

        assert run.error is boom
        # 失敗した要求より後に、Sheets への書き込みの要求が 1 つも無い。
        fail_index = _failing_request_index(fake, where)
        after = fake.requests[fail_index + 1 :]
        assert [entry for entry in after if entry["kind"] in WRITE_KINDS] == []
        # 前の組（3 本）は書き終えている
        assert len(_messages(run.logs, "group_timing")) == 1
        assert len(_messages(run.logs, "file_timing")) == 3
        assert _drive_file_ids(run) == ["u12-0", "u12-1", "u12-2"]
        assert len(fake.data_rows()) == 3
        assert len(fake.tabs["AI詳細ログ"]) == 1 + 3
        statuses = [row[5] for row in fake.tabs["処理管理"][1:]]
        assert statuses[:3] == [ProcessStatus.SUCCESS.value] * 3
        assert ProcessStatus.SUCCESS.value not in statuses[3:]
        assert _thread_names() == []

    @pytest.mark.parametrize("workers", WORKER_COUNTS)
    @pytest.mark.parametrize("where", ["reserve", "verify", "formula", "rows"])
    def test_no_rename_or_description_for_the_stopped_group(
        self, monkeypatch, fixed_time, workers, where
    ):
        files, scripts = _u12_files()
        fake = FakeSheets()
        boom = RuntimeError("見本の書きの失敗")
        if where == "reserve":
            fake.append_failures["処理管理"] = [None, boom]
        elif where == "verify":
            fake.batch_get_failures = {4: [boom]}
        elif where == "formula":
            fake.copy_failures = [None, boom]
        else:
            fake.data_update_failures = [None, None, boom]

        run = _run_group(
            monkeypatch,
            Scenario(files, scripts),
            group=3,
            workers=workers,
            fake=fake,
            allow_error=True,
        )

        assert run.error is boom
        fail_index = _failing_request_index(fake, where)
        after = fake.requests[fail_index + 1 :]
        assert [entry for entry in after if entry["kind"] in WRITE_KINDS] == []
        assert "u12-3" not in _drive_file_ids(run)
        assert "u12-4" not in _drive_file_ids(run)
        assert "u12-5" not in _drive_file_ids(run)


class TestU12PendingPlansAreDropped:
    @pytest.mark.parametrize("workers", WORKER_COUNTS)
    def test_a_reading_exception_drops_the_plans_that_were_not_written(
        self, monkeypatch, fixed_time, workers
    ):
        files = [_file(f"u12e-{index}", f"u12e-{index}.jpg") for index in range(4)]
        scripts = {
            file.file_id: _script(
                image=[_item(f"2031-07-2{index}", 400)],
                text=[_item(f"2031-07-2{index}", 400)],
            )
            for index, file in enumerate(files)
        }
        boom = RuntimeError("見本の読みの失敗")
        scripts["u12e-3"].ocr_exception = boom
        fake = FakeSheets()

        run = _run_group(
            monkeypatch,
            Scenario(files, scripts),
            group=10,
            workers=workers,
            fake=fake,
            allow_error=True,
        )

        assert run.error is boom
        assert fake.write_requests() == []
        assert fake.data_rows() == []
        assert run.drive.writes() == []
        assert _thread_names() == []


# ── U13: 続ける所 ────────────────────────────────────────


def _u13_setup() -> tuple[list, dict]:
    files = [_file(f"u13-{index}", f"u13-{index}.jpg") for index in range(5)]
    scripts = {
        file.file_id: _script(
            image=[_item(f"2031-08-{index + 1:02d}", 500)],
            text=[_item(f"2031-08-{index + 1:02d}", 500)],
        )
        for index, file in enumerate(files)
    }
    return files, scripts


def _u13_duplicate_setup() -> tuple[list, dict]:
    """U13 の最後に、1 本目と同じ証憑のファイルを 1 つ足す（説明欄・【重複】用）。"""
    files, scripts = _u13_setup()
    files = files + [_file("u13-dup", "u13-dup.jpg")]
    dup_item = _item("2031-08-01", 500)
    scripts = dict(scripts)
    scripts["u13-dup"] = _script(image=[dup_item], text=[dup_item])
    return files, scripts


def _row_value_requests(fake: FakeSheets) -> list[dict]:
    return [
        entry
        for entry in fake.requests
        if entry["kind"] == "values.batchUpdate"
        and any(item["range"].startswith("'入力用'!") for item in entry["data"])
    ]


class TestU13Continues:
    @pytest.mark.parametrize("workers", WORKER_COUNTS)
    def test_an_ai_log_failure_does_not_stop_the_group(self, monkeypatch, fixed_time, workers):
        files, scripts = _u13_setup()
        serial = _run_group(
            monkeypatch,
            Scenario(files, scripts),
            group=1,
            workers=workers,
            fake=FakeSheets(),
        )
        normal = _run_group(
            monkeypatch,
            Scenario(files, scripts),
            group=10,
            workers=workers,
            fake=FakeSheets(),
        )
        fake = FakeSheets()
        fake.append_failures["AI詳細ログ"] = [RuntimeError("見本のログ失敗")]
        broken = _run_group(
            monkeypatch,
            Scenario(files, scripts),
            group=10,
            workers=workers,
            fake=fake,
        )

        assert broken.error is None
        assert broken.result == serial.result
        assert _drive_calls(broken) == _drive_calls(serial)
        assert fake.tabs["AI詳細ログ"] == [list(AI_LOG_HEADERS)]
        # 行の値を書く要求は増えない
        assert len(_row_value_requests(fake)) == len(_row_value_requests(normal.fake))
        # 完了の状態は書かれている
        assert [row[5] for row in fake.tabs["処理管理"][1:]] == [ProcessStatus.SUCCESS.value] * 5
        messages = _messages(broken.logs, "group_ai_log_error")
        assert messages == ["AI詳細ログの追記に失敗（まとめ）: 明細=5 RuntimeError"]
        assert "見本商店" not in messages[0]
        assert "500" not in messages[0]

    @pytest.mark.parametrize("workers", WORKER_COUNTS)
    def test_a_final_status_failure_still_renames_and_describes(
        self, monkeypatch, fixed_time, workers
    ):
        files, scripts = _u13_duplicate_setup()
        serial = _run_group(
            monkeypatch,
            Scenario(files, scripts),
            group=1,
            workers=workers,
            fake=FakeSheets(),
        )
        fake = FakeSheets()
        fake.final_status_failures = [RuntimeError("見本の状態失敗")]
        broken = _run_group(
            monkeypatch,
            Scenario(files, scripts),
            group=10,
            workers=workers,
            fake=fake,
        )

        assert broken.error is None
        assert _drive_calls(broken) == _drive_calls(serial)
        # 行の 5 本は written のまま（処理済みの印として数えられる）。
        # 重複の記録は duplicate のまま（完了の状態は行にだけ書く）。
        assert [row[5] for row in fake.tabs["処理管理"][1:]] == [
            ProcessStatus.WRITTEN.value
        ] * 5 + [ProcessStatus.DUPLICATE.value]
        assert len(fake.tabs["AI詳細ログ"]) == 1 + 5
        assert len(fake.data_rows()) == 5
        messages = _messages(broken.logs, "group_final_status_error")
        assert messages == ["完了の状態にできない（まとめ）: 明細=5 RuntimeError"]
        assert "見本商店" not in messages[0]
        assert "500" not in messages[0]
        # 重複の説明欄と【重複】も、完了の状態の失敗に関係なく行う。
        calls = _drive_calls(broken)
        assert ("rename_file_as_duplicate", "u13-dup", ()) in calls
        assert any(
            name == "append_description_lines" and file_id == "u13-dup"
            for name, file_id, _extra in calls
        )

    @pytest.mark.parametrize("workers", WORKER_COUNTS)
    def test_rename_happens_after_the_final_status_attempt(self, monkeypatch, fixed_time, workers):
        files, scripts = _u13_duplicate_setup()
        fake = FakeSheets()
        fake.final_status_failures = [RuntimeError("見本の状態失敗")]
        marks: list[bool] = []

        def setup(manager, _cb) -> None:
            original = manager._drive.rename_file_as_done

            def wrapped(file):
                marks.append(
                    any(
                        entry["kind"] == "values.batchUpdate"
                        and all(_F_STATUS_RE.match(item["range"]) for item in entry["data"])
                        for entry in fake.requests
                    )
                )
                original(file)

            manager._drive.rename_file_as_done = wrapped

        run = _run_group(
            monkeypatch,
            Scenario(files, scripts),
            group=10,
            workers=workers,
            fake=fake,
            setup=setup,
        )

        assert run.error is None
        assert len(marks) == 5
        assert all(marks)
        assert ("rename_file_as_duplicate", "u13-dup", ()) in _drive_calls(run)


# ── U14: 組を先に書き終えてから今の入口を呼ぶ ────────────────


class TestU14FlushBeforeTheOtherEntryPoints:
    @pytest.mark.parametrize("workers", WORKER_COUNTS)
    def test_a_marked_file_breaks_the_group(self, monkeypatch, fixed_time, workers):
        files = [
            _file("u14a-1", "u14a-1.jpg"),
            _file("u14a-marked", "marked.jpg"),
            _file("u14a-2", "u14a-2.jpg"),
        ]
        scripts = {
            "u14a-1": _script(image=[_item("2031-09-01", 100)]),
            "u14a-2": _script(image=[_item("2031-09-02", 200)]),
        }
        fake = FakeSheets(seeded_log=[_log_row("u14a-marked", -1, ProcessStatus.SUCCESS.value)])

        _run_group(
            monkeypatch,
            Scenario(files, scripts),
            group=10,
            workers=workers,
            fake=fake,
        )

        appends = [
            entry
            for entry in fake.requests
            if entry["kind"] == "append" and entry["sheet"] == "処理管理"
        ]
        assert [[value[0] for value in entry["values"]] for entry in appends] == [
            ["u14a-1"],
            ["u14a-2"],
        ]

    @pytest.mark.parametrize("workers", WORKER_COUNTS)
    def test_an_unsupported_mime_file_breaks_the_group(self, monkeypatch, fixed_time, workers):
        files = [
            _file("u14b-1", "u14b-1.jpg"),
            _file("u14b-word", "word.doc", "application/msword"),
            _file("u14b-2", "u14b-2.jpg"),
        ]
        scripts = {
            "u14b-1": _script(image=[_item("2031-09-11", 100)]),
            "u14b-word": _script(text=[_item("2031-09-12", 300)]),
            "u14b-2": _script(image=[_item("2031-09-13", 200)]),
        }
        fake = FakeSheets()

        _run_group(
            monkeypatch,
            Scenario(files, scripts),
            group=10,
            workers=workers,
            fake=fake,
        )

        appends = [
            entry
            for entry in fake.requests
            if entry["kind"] == "append" and entry["sheet"] == "処理管理"
        ]
        assert [[value[0] for value in entry["values"]] for entry in appends] == [
            ["u14b-1"],
            ["u14b-word"],
            ["u14b-2"],
        ]


# ── U15: 同じ組の中の重複の向き ──────────────────────────


class TestU15DuplicateInsideOneGroup:
    @pytest.mark.parametrize("workers", WORKER_COUNTS)
    def test_the_later_file_is_the_duplicate_and_comes_after_the_reservation(
        self, monkeypatch, fixed_time, workers
    ):
        files = [_file("u15-first", "first.jpg"), _file("u15-second", "second.jpg")]
        item = _item("2031-10-01", 700)
        scripts = {
            "u15-first": _script(image=[item], text=[item]),
            "u15-second": _script(image=[item], text=[item]),
        }
        fake = FakeSheets()

        run = _run_group(
            monkeypatch,
            Scenario(files, scripts),
            group=10,
            workers=workers,
            fake=fake,
        )

        # 元のファイルと重複の記録は別の組で書かれる（W14）。
        assert len(_messages(run.logs, "group_timing")) == 2

        appends = [
            entry
            for entry in fake.requests
            if entry["kind"] == "append" and entry["sheet"] == "処理管理"
        ]
        rows = [value for entry in appends for value in entry["values"]]
        assert [row[0] for row in rows] == ["u15-first", "u15-second"]
        assert [row[5] for row in rows] == [
            ProcessStatus.RESERVED.value,
            ProcessStatus.DUPLICATE.value,
        ]
        assert rows[1][16] == "'u15-first:0"

        # 前のファイルの組（完了の状態まで）を書き終えてから、重複の記録を追記する。
        status_indexes = [
            i
            for i, entry in enumerate(fake.requests)
            if entry["kind"] == "values.batchUpdate"
            and all(_F_STATUS_RE.match(item["range"]) for item in entry["data"])
        ]
        duplicate_append_index = next(
            i
            for i, entry in enumerate(fake.requests)
            if entry["kind"] == "append"
            and any(value[0] == "u15-second" for value in entry["values"])
        )
        assert status_indexes and status_indexes[0] < duplicate_append_index

        assert _drive_calls(run) == [
            ("rename_file_as_done", "u15-first", ()),
            (
                "append_description_lines",
                "u15-second",
                (
                    (
                        "重複: 1 枚目 → 重複元 first.jpg "
                        "https://drive.google.com/file/d/u15-first/view（1 枚目）",
                    ),
                ),
            ),
            ("rename_file_as_duplicate", "u15-second", ()),
        ]


# ── U7b: 重複の記録を元と同じ組で書かない（W14） ────────────────


def _u7b_setup() -> tuple[list, dict]:
    files = [_file("u7b-first", "first.jpg"), _file("u7b-second", "second.jpg")]
    item = _item("2031-10-11", 750)
    return files, {
        "u7b-first": _script(image=[item], text=[item]),
        "u7b-second": _script(image=[item], text=[item]),
    }


class TestU7bDuplicateIsNotInItsSourceGroup:
    @pytest.mark.parametrize("workers", WORKER_COUNTS)
    def test_the_source_group_is_written_before_the_duplicate_record(
        self, monkeypatch, fixed_time, workers
    ):
        files, scripts = _u7b_setup()
        fake = FakeSheets()

        run = _run_group(
            monkeypatch,
            Scenario(files, scripts),
            group=10,
            workers=workers,
            fake=fake,
        )

        assert run.error is None
        requests = fake.requests
        appends = [
            i
            for i, entry in enumerate(requests)
            if entry["kind"] == "append" and entry["sheet"] == "処理管理"
        ]
        # 1 つ目が元のファイルの予約、2 つ目が後ろのファイルの duplicate の記録。
        assert len(appends) == 2
        first_reservation, duplicate_append = appends[0], appends[1]
        values = requests[first_reservation]["values"] + requests[duplicate_append]["values"]
        assert [row[0] for row in values] == ["u7b-first", "u7b-second"]
        assert [row[5] for row in values] == [
            ProcessStatus.RESERVED.value,
            ProcessStatus.DUPLICATE.value,
        ]

        row_value_index = next(
            i
            for i, entry in enumerate(requests)
            if entry["kind"] == "values.batchUpdate"
            and any(itemdata["range"].startswith("'入力用'!") for itemdata in entry["data"])
        )
        final_status_index = next(
            i
            for i, entry in enumerate(requests)
            if entry["kind"] == "values.batchUpdate"
            and all(_F_STATUS_RE.match(itemdata["range"]) for itemdata in entry["data"])
        )
        # 元のファイルの組（予約 → 行＋written → 完了）を書き終えてから duplicate。
        assert first_reservation < row_value_index < final_status_index < duplicate_append

        assert _drive_calls(run) == [
            ("rename_file_as_done", "u7b-first", ()),
            (
                "append_description_lines",
                "u7b-second",
                (
                    (
                        "重複: 1 枚目 → 重複元 first.jpg "
                        "https://drive.google.com/file/d/u7b-first/view（1 枚目）",
                    ),
                ),
            ),
            ("rename_file_as_duplicate", "u7b-second", ()),
        ]

    @pytest.mark.parametrize("workers", WORKER_COUNTS)
    def test_a_source_rows_failure_leaves_no_duplicate_record(
        self, monkeypatch, fixed_time, workers
    ):
        files, scripts = _u7b_setup()
        fake = FakeSheets()
        boom = RuntimeError("見本の行の失敗")
        fake.data_update_failures = [boom]

        run = _run_group(
            monkeypatch,
            Scenario(files, scripts),
            group=10,
            workers=workers,
            fake=fake,
            allow_error=True,
        )

        assert run.error is boom
        log = fake.tabs["処理管理"]
        # 元のファイルの予約の行だけ。後ろのファイルの duplicate の行は無い。
        assert [row[0] for row in log[1:]] == ["u7b-first"]
        assert not any(row[5] == ProcessStatus.DUPLICATE.value for row in log[1:])
        assert run.drive.writes() == []


# ── 計画がファイルの中身を持たない（L3） ─────────────────────


class TestPlansKeepNoFileBytes:
    def test_a_plan_from_read_file_dual_holds_an_empty_content(self, monkeypatch, fixed_time):
        files = [_file("u9c-1", "one.jpg")]
        item = _item("2031-02-28", 321)
        scripts = {"u9c-1": _script(image=[item], text=[item])}
        captured: list = []

        def setup(manager, _cb) -> None:
            original = manager._plan_file_dual

            def plan(*args, **kwargs):
                result = original(*args, **kwargs)
                captured.append(result)
                return result

            manager._plan_file_dual = plan

        run = _run_group(
            monkeypatch,
            Scenario(files, scripts),
            group=10,
            workers=4,
            fake=FakeSheets(),
            setup=setup,
        )

        assert run.error is None
        assert len(captured) == 1
        assert captured[0].file.content == b""
        assert captured[0].reading.file.content == b""


# ── U16: まとめの道に入らない条件 ────────────────────────


def _counting_setup(counts: dict):
    def setup(manager: ProcessingManager, _cb) -> None:
        original_plan = manager._plan_file_dual
        original_commit = manager._commit_group

        def plan(*args, **kwargs):
            counts["plan"] += 1
            return original_plan(*args, **kwargs)

        def commit(*args, **kwargs):
            counts["commit"] += 1
            return original_commit(*args, **kwargs)

        manager._plan_file_dual = plan
        manager._commit_group = commit

    return setup


def _u16_setup():
    files = [_file("u16-a", "a.jpg")]
    item = _item("2031-11-01", 1000)
    return files, {"u16-a": _script(image=[item], text=[item])}


class TestU16NoGroupedPath:
    def test_write_group_files_one_does_not_enter(self, monkeypatch, fixed_time):
        files, scripts = _u16_setup()
        counts = {"plan": 0, "commit": 0}
        fake = FakeSheets()

        run = _run_group(
            monkeypatch,
            Scenario(files, scripts),
            group=1,
            workers=4,
            fake=fake,
            setup=_counting_setup(counts),
        )

        assert counts == {"plan": 0, "commit": 0}
        assert run.result.success == 1
        assert fake.tabs["AI詳細ログ"][1][0]

    def test_dry_run_does_not_enter_and_writes_nothing(self, monkeypatch, fixed_time):
        files, scripts = _u16_setup()
        counts = {"plan": 0, "commit": 0}
        fake = FakeSheets()

        grouped = _run_group(
            monkeypatch,
            Scenario(files, scripts),
            group=10,
            workers=4,
            dry_run=True,
            fake=fake,
            setup=_counting_setup(counts),
        )
        base = _run_group(
            monkeypatch,
            Scenario(files, scripts),
            group=1,
            workers=4,
            dry_run=True,
            fake=FakeSheets(),
        )

        assert counts == {"plan": 0, "commit": 0}
        assert fake.write_requests() == []
        assert grouped.result == base.result

    def test_read_workers_one_does_not_enter(self, monkeypatch, fixed_time):
        files, scripts = _u16_setup()
        counts = {"plan": 0, "commit": 0}

        _run_group(
            monkeypatch,
            Scenario(files, scripts),
            group=10,
            workers=1,
            recording=RecordingCashbook(),
            setup=_counting_setup(counts),
        )

        assert counts == {"plan": 0, "commit": 0}

    def test_text_first_does_not_enter(self, monkeypatch, fixed_time):
        files, scripts = _u16_setup()
        counts = {"plan": 0, "commit": 0}

        _run_group(
            monkeypatch,
            Scenario(files, scripts),
            group=10,
            workers=4,
            flow="text_first",
            recording=RecordingCashbook(),
            setup=_counting_setup(counts),
        )

        assert counts == {"plan": 0, "commit": 0}


# ── U18: 所要のログ ─────────────────────────────────────


class TestU18TimingLogs:
    def test_group_and_file_lines_without_receipt_text(self, monkeypatch, fixed_time):
        files = [
            _file("u18-auto-1", "auto-1.jpg"),
            _file("u18-auto-2", "auto-2.jpg"),
            _file("u18-dl", "dlfail.jpg"),
            _file("u18-empty", "empty.jpg"),
            _file("u18-auto-3", "auto-3.jpg"),
            _file("u18-auto-4", "auto-4.jpg"),
        ]
        scripts = {
            "u18-auto-1": _script(image=[_item("2031-12-01", 987654)]),
            "u18-auto-2": _script(image=[_item("2031-12-02", 987654)]),
            "u18-dl": _script(download_error=RuntimeError("見本のDL失敗")),
            "u18-empty": _script(),
            "u18-auto-3": _script(image=[_item("2031-12-03", 987654)]),
            "u18-auto-4": _script(image=[_item("2031-12-04", 987654)]),
        }
        fake = FakeSheets()

        run = _run_group(
            monkeypatch,
            Scenario(files, scripts),
            group=3,
            workers=4,
            fake=fake,
        )

        group_lines = _messages(run.logs, "group_timing")
        assert len(group_lines) == 2
        for line in group_lines:
            match = _GROUP_TIMING_RE.match(line)
            assert match, line
            assert OCR_TEXT not in line
            assert "見本商店" not in line
            assert "987654" not in line

        file_lines = _messages(run.logs, "file_timing")
        assert len(file_lines) == len(files)
        assert {_FILE_TIMING_RE.match(line).group("name") for line in file_lines} == {
            "auto-1.jpg",
            "auto-2.jpg",
            "dlfail.jpg",
            "empty.jpg",
            "auto-3.jpg",
            "auto-4.jpg",
        }
        for line in file_lines:
            assert OCR_TEXT not in line
            assert "見本商店" not in line
            assert "987654" not in line

        customer = _messages(run.logs, "customer_timing")
        assert len(customer) == 1
        assert _CUSTOMER_TIMING_RE.match(customer[0])
        assert _CUSTOMER_TIMING_RE.match(customer[0]).group("group") == "3"
        assert OCR_TEXT not in customer[0]
        assert "見本商店" not in customer[0]
        assert "987654" not in customer[0]
