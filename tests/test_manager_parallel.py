"""並行の道（仕様 docs/spec_speed_phase1.md §5.3）のテスト T5〜T13。

読みの偽物はスレッドごとに工場で作る（`last_extraction_error` も実体ごと）。
Drive・OCR・読み手・Sheets はすべて偽物。日付・金額・店名は架空のもの。
ネットワークは使わない。順と数は `threading.Event`／`Barrier`／`Lock` で決める。
"""

import os
import threading
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor as RealThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime
from unittest.mock import MagicMock

import pytest

import src.main as main_module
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
from src.models import CorrectedItem, CustomerRow, DriveFile, OcrResult, ReceiptItem
from src.processing.manager import ProcessingManager
from src.processing.reading import ReadResources
from src.sheets.run_lock import RUN_LOCK_HEADERS

# monkeypatch で包む前の `read_file_dual`（T5・T6 の読み終わりの記録用）。
_ORIGINAL_READ_FILE_DUAL = manager_module.read_file_dual

OCR_TEXT = "見本 合計 1000"
RATE_TEXT = "rate-limited-in-a-fake"

# 並行のテストは 4 本と 8 本の両方で動かす（§9 のテストの決まり）。
WORKER_COUNTS = (4, 8)

WAIT_SECONDS = 10


def _wait_for(event: threading.Event, what: str) -> None:
    """Event を待つ。10 秒で揃わなければ、はっきり失敗させる。"""
    if not event.wait(timeout=WAIT_SECONDS):
        raise TimeoutError(f"{what} が {WAIT_SECONDS} 秒以内に起きなかった")


def _wait_at(barrier: threading.Barrier) -> None:
    """Barrier で待つ。10 秒で揃わなければ、はっきり失敗させる。"""
    try:
        barrier.wait(timeout=WAIT_SECONDS)
    except threading.BrokenBarrierError as e:
        raise TimeoutError(f"Barrier が {WAIT_SECONDS} 秒以内に揃わなかった") from e


def _item(day: str, amount: int, vendor: str = "見本商店") -> ReceiptItem:
    return ReceiptItem(
        date=day,
        amount=amount,
        vendor=vendor,
        description="見本の摘要",
        account="雑費",
        tax_category="課税仕入10%",
        confidence=0.9,
    )


def _file(file_id: str, file_name: str, mime_type: str = "image/jpeg") -> DriveFile:
    return DriveFile(
        file_id=file_id,
        file_name=file_name,
        mime_type=mime_type,
        folder_id="sample-folder-1",
    )


def _customer() -> CustomerRow:
    return CustomerRow(
        row_number=2,
        customer_name="見本顧客",
        entry_type="当方記帳",
        folder_url="https://drive.google.com/drive/folders/sample-folder-1",
        sheet_url="https://docs.google.com/spreadsheets/d/sample-sheet-1/edit",
    )


class FixedDatetime(datetime):
    """予約 ID と同じく、日時も 3 回の実行で同じにする（T5 の比較用）。"""

    @classmethod
    def now(cls, tz=None):
        return datetime(2031, 1, 2, 10, 0, 0, tzinfo=tz)


@pytest.fixture
def fixed_time(monkeypatch):
    monkeypatch.setattr(manager_module, "datetime", FixedDatetime)


@dataclass
class Script:
    """1 ファイルの読みの偽物が返すもの。"""

    ocr_text: str = OCR_TEXT
    ocr_error: str | None = None
    ocr_exception: Exception | None = None
    image_items: list = field(default_factory=list)
    image_error: str | None = None
    image_exception: Exception | None = None
    text_items: list = field(default_factory=list)
    text_error: str | None = None
    text_exception: Exception | None = None
    second_items: list = field(default_factory=list)
    second_error: str | None = None
    download_error: Exception | None = None
    delay: float = 0.0
    download_hook: Callable[[], None] | None = None


class Scenario:
    """ファイルごとの台本と、呼び出しの記録（スレッドをまたぐので Lock で守る）。"""

    def __init__(self, files: list[DriveFile], scripts: dict[str, Script] | None = None):
        self.files = list(files)
        self.scripts = dict(scripts or {})
        self.by_name = {file.file_name: file.file_id for file in self.files}
        self.lock = threading.Lock()
        self.downloads: list[tuple[str, str]] = []  # (file_id, thread name)
        self.download_finishes: list[str] = []
        self.read_finishes: list[str] = []  # read_file_dual が返った順（T5・T6）
        self.main_calls: list[tuple[str, str, str]] = []  # (what, file_id, thread name)
        self.reader_calls: list[tuple[str, str, str, int]] = []  # + id(instance)
        self.factory_calls: list[tuple[str, int, int, int, int]] = []
        self.forbidden_writes: list[tuple] = []  # 読みの係が呼んだ書き込み（P3・L5）

    def script(self, file_id: str) -> Script:
        return self.scripts.get(file_id, Script())

    def script_by_name(self, file_name: str) -> Script:
        return self.script(self.by_name.get(file_name, ""))

    def record(self, bucket: list, *values) -> None:
        with self.lock:
            bucket.append(values)


class ScenarioDrive:
    """ダウンロードと（主スレッドだけ）Drive の書き込み。"""

    def __init__(self, scenario: Scenario, *, main: bool, files: list[DriveFile] | None = None):
        self.scenario = scenario
        self.main = main
        self.files = list(files or [])
        if not main:
            # 読みの係は書き込みをしない（P3）。記録してから失敗させる（L5）。
            self.rename_file_as_done = self._forbidden_write("rename_file_as_done")
            self.rename_file_as_duplicate = self._forbidden_write("rename_file_as_duplicate")
            self.append_description_lines = self._forbidden_write("append_description_lines")

    def list_files(self, folder_id: str) -> list[DriveFile]:
        return list(self.files)

    def download_file(self, file: DriveFile) -> DriveFile:
        thread = threading.current_thread().name
        self.scenario.record(self.scenario.downloads, file.file_id, thread)
        if self.main:
            self.scenario.record(
                self.scenario.main_calls, "drive.download_file", file.file_id, thread
            )
        else:
            self.scenario.record(
                self.scenario.reader_calls, "drive.download_file", file.file_id, thread, id(self)
            )
        script = self.scenario.script(file.file_id)
        if script.download_hook is not None:
            script.download_hook()
        if script.delay:
            time.sleep(script.delay)
        self.scenario.record(self.scenario.download_finishes, file.file_id)
        if script.download_error is not None:
            raise script.download_error
        return DriveFile(
            file_id=file.file_id,
            file_name=file.file_name,
            mime_type=file.mime_type,
            folder_id=file.folder_id,
            content=b"sample-receipt-bytes",
        )

    def _forbidden_write(self, name: str):
        """記録してから失敗する（`except Exception` に握られても記録が残る。L5）。"""

        def fail(file: DriveFile | None = None, *_args, **_kwargs):
            self.scenario.record(
                self.scenario.forbidden_writes,
                name,
                getattr(file, "file_id", None),
                threading.current_thread().name,
            )
            raise AssertionError("読みの係が Drive の書き込みを呼んだ（P3）")

        return fail

    def _record_write(self, name: str, file: DriveFile, *extra) -> None:
        self.scenario.record(
            self.scenario.main_calls,
            name,
            file.file_id,
            threading.current_thread().name,
            *extra,
        )

    def rename_file_as_done(self, file: DriveFile) -> None:
        self._record_write("rename_file_as_done", file)

    def rename_file_as_duplicate(self, file: DriveFile) -> None:
        self._record_write("rename_file_as_duplicate", file)

    def append_description_lines(self, file: DriveFile, lines) -> None:
        self._record_write("append_description_lines", file, tuple(lines))

    def writes(self) -> list[tuple]:
        return [
            entry
            for entry in self.scenario.main_calls
            if entry[0]
            in ("rename_file_as_done", "rename_file_as_duplicate", "append_description_lines")
        ]


class ScenarioOcr:
    def __init__(self, scenario: Scenario, *, main: bool):
        self.scenario = scenario
        self.main = main

    def extract_text(self, file: DriveFile) -> OcrResult:
        thread = threading.current_thread().name
        if self.main:
            self.scenario.record(self.scenario.main_calls, "ocr.extract_text", file.file_id, thread)
        else:
            self.scenario.record(
                self.scenario.reader_calls, "ocr.extract_text", file.file_id, thread, id(self)
            )
        script = self.scenario.script(file.file_id)
        if script.ocr_exception is not None:
            raise script.ocr_exception
        return OcrResult(
            raw_text=script.ocr_text,
            engine="fake-vision",
            confidence=0.9,
            error=script.ocr_error,
        )


class ScenarioAi:
    """1 つの実体が `last_extraction_error` を 1 つ持つ（スレッドごとに別の実体）。"""

    def __init__(self, scenario: Scenario, *, main: bool):
        self.scenario = scenario
        self.main = main
        self.last_extraction_error: str | None = None
        self.last_call_info: dict | None = None

    def _record(self, method: str, file_id: str) -> None:
        thread = threading.current_thread().name
        if self.main:
            self.scenario.record(self.scenario.main_calls, method, file_id, thread)
        else:
            self.scenario.record(self.scenario.reader_calls, method, file_id, thread, id(self))

    def extract_from_file(self, file: DriveFile) -> list[ReceiptItem]:
        self._record("ai.extract_from_file", file.file_id)
        script = self.scenario.script(file.file_id)
        self.last_call_info = {"error_code": None}
        if script.image_exception is not None:
            raise script.image_exception
        self.last_extraction_error = script.image_error
        return list(script.image_items)

    def extract_receipt_data(self, ocr: OcrResult, file_name: str) -> list[ReceiptItem]:
        file_id = self.scenario.by_name.get(file_name, file_name)
        self._record("ai.extract_receipt_data", file_id)
        script = self.scenario.script_by_name(file_name)
        self.last_call_info = {"error_code": None}
        if script.text_exception is not None:
            raise script.text_exception
        self.last_extraction_error = script.text_error
        return list(script.text_items)


class ScenarioSecond:
    def __init__(self, scenario: Scenario, *, main: bool):
        self.scenario = scenario
        self.main = main
        self.last_extraction_error: str | None = None
        self.last_call_info: dict | None = None

    def extract_from_file(self, file: DriveFile) -> list[ReceiptItem]:
        thread = threading.current_thread().name
        if self.main:
            self.scenario.record(
                self.scenario.main_calls, "second.extract_from_file", file.file_id, thread
            )
        else:
            self.scenario.record(
                self.scenario.reader_calls,
                "second.extract_from_file",
                file.file_id,
                thread,
                id(self),
            )
        script = self.scenario.script(file.file_id)
        self.last_call_info = {"error_code": None}
        self.last_extraction_error = script.second_error
        return list(script.second_items)


def _make_factory(scenario: Scenario) -> Callable[[], ReadResources]:
    def factory() -> ReadResources:
        thread = threading.current_thread().name
        resources = ReadResources(
            drive=ScenarioDrive(scenario, main=False),
            ocr=ScenarioOcr(scenario, main=False),
            ai=ScenarioAi(scenario, main=False),
            second_ai=ScenarioSecond(scenario, main=False),
        )
        scenario.record(
            scenario.factory_calls,
            thread,
            id(resources.drive),
            id(resources.ocr),
            id(resources.ai),
            id(resources.second_ai),
        )
        return resources

    return factory


def _details_of(details) -> tuple:
    if not details:
        return ()
    return tuple(
        sorted(
            (
                index,
                (value.date, value.time, value.amount, value.vendor, value.receipt_no),
            )
            for index, value in details.items()
        )
    )


class RecordingCashbook:
    """出納帳の偽物。予約 ID と行を決まった順に返し、呼び出しを記録する。"""

    WRITE_METHODS = (
        "reserve_rows",
        "copy_formulas_to_row",
        "write_cashbook_row",
        "write_manual_entry_row",
        "update_reservation_status",
        "append_ai_log",
        "append_process_record",
    )

    def __init__(self, processed_keys: set[str] | None = None):
        self.processed_keys = set(processed_keys or set())
        self.calls: list[tuple] = []
        # 名乗り（実行状況）の呼び出しは、出納帳の書き込みの比較（T5）を汚さないよう
        # 別に記録する。
        self.lock_calls: list[tuple] = []
        self.lock_rows: list[list] = [list(RUN_LOCK_HEADERS)]
        self._next_row = 100
        self._next_rid = 0
        self.reserve_calls = 0
        self.fail_reserve_on: int | None = None
        self.fail_boom: Exception | None = None
        self.fail_event: threading.Event | None = None
        self.write_guard = None

    def set_write_guard(self, fn=None) -> None:
        self.write_guard = fn

    def _record(self, name: str, *values) -> None:
        self.calls.append((name, *values))

    def ensure_log_sheets_exist(self, *, write: bool = True) -> None:
        self._record("ensure_log_sheets_exist", write)

    def cleanup_stale_reservations(self, ttl_minutes: int = 30) -> int:
        self._record("cleanup_stale_reservations", ttl_minutes)
        return 0

    def recover_stale_written(self, ttl_minutes: int = 30) -> int:
        self._record("recover_stale_written", ttl_minutes)
        return 0

    def get_processed_keys(self) -> set[str]:
        self._record("get_processed_keys")
        return set(self.processed_keys)

    def get_duplicate_candidates(self) -> list:
        self._record("get_duplicate_candidates")
        return []

    def reserve_rows(
        self,
        count: int,
        file_id: str,
        file_name: str,
        receipt_indices: list[int],
        details=None,
    ) -> list[tuple[int, str]]:
        self.reserve_calls += 1
        self._record(
            "reserve_rows",
            count,
            file_id,
            file_name,
            tuple(receipt_indices),
            _details_of(details),
        )
        if self.fail_reserve_on == self.reserve_calls:
            if self.fail_event is not None:
                self.fail_event.set()
            raise self.fail_boom
        rows = [
            (self._next_row + offset, f"rid-{self._next_rid + offset}") for offset in range(count)
        ]
        self._next_row += count
        self._next_rid += count
        return rows

    def copy_formulas_to_row(self, row: int) -> None:
        self._record("copy_formulas_to_row", row)

    def write_cashbook_row(
        self, row: int, item: CorrectedItem, file_link: str, *, error_detail=None
    ) -> int:
        self._record(
            "write_cashbook_row",
            row,
            item.date,
            item.amount,
            item.vendor,
            file_link,
            error_detail,
        )
        return row

    def write_manual_entry_row(
        self,
        row: int,
        file_link: str,
        date_hint: str,
        error_hint: str,
        *,
        corrected=None,
        short_label=None,
        amount=None,
    ) -> int:
        self._record(
            "write_manual_entry_row",
            row,
            file_link,
            date_hint,
            error_hint,
            short_label,
            amount,
            getattr(corrected, "amount", None),
        )
        return row

    def update_reservation_status(self, reservation_id: str, new_status: str) -> bool:
        self._record("update_reservation_status", reservation_id, new_status)
        return True

    def append_ai_log(self, record) -> None:
        self._record(
            "append_ai_log",
            record.timestamp,
            record.file_id,
            record.receipt_index,
            record.amount,
            record.needs_review,
            record.memo,
        )

    def append_process_record(self, record) -> None:
        self._record(
            "append_process_record",
            record.file_id,
            record.file_name,
            record.receipt_index,
            record.status,
            record.duplicate_of,
            _details_of({0: record.details}),
        )

    # ── 実行状況（名乗り）。T5 の比較のため calls には入れない ─────
    def read_lock_rows(self) -> list[list]:
        self.lock_calls.append(("read_lock_rows",))
        return [list(row) for row in self.lock_rows]

    def append_lock_row(self, values) -> int:
        self.lock_calls.append(("append_lock_row",))
        self.lock_rows.append(list(values))
        return len(self.lock_rows)

    def update_lock_row(
        self,
        row_number: int,
        *,
        heartbeat_at: str,
        state=None,
        summary=None,
        finished_at=None,
    ) -> None:
        self.lock_calls.append(("update_lock_row", row_number, state))
        row = self.lock_rows[row_number - 1]
        while len(row) < 8:
            row.append("")
        row[4] = heartbeat_at
        if state is not None:
            row[5] = state
        if summary is not None:
            row[6] = summary
        if finished_at is not None:
            row[7] = finished_at

    def write_calls(self) -> list[tuple]:
        return [call for call in self.calls if call[0] in self.WRITE_METHODS]

    def files_written(self) -> list[str]:
        """`write_cashbook_row` を受けたファイル ID の順（drive_link から引く）。"""
        written = []
        for call in self.calls:
            if call[0] == "write_cashbook_row":
                link = call[5]
                written.append(link.split("/d/")[1].split("/")[0])
        return written


class RecordingMaster:
    def __init__(self):
        self.calls: list[tuple] = []

    def update_customer_status(self, row: int, status: str, now: str) -> None:
        self.calls.append(("update_customer_status", row, status, now))


def _corrector() -> MagicMock:
    corrector = MagicMock()

    def apply(item: ReceiptItem) -> CorrectedItem:
        return CorrectedItem(
            original=item,
            date=item.date,
            amount=item.amount,
            time=item.time,
            receipt_no=item.receipt_no,
            vendor=item.vendor,
            description=item.description,
            account=item.account,
            tax_category=item.tax_category,
            confidence=item.confidence,
            is_expense=item.is_expense,
            memo=item.memo,
            needs_review=False,
        )

    corrector.apply.side_effect = apply
    return corrector


@dataclass
class Run:
    result: object
    cb: RecordingCashbook
    drive: ScenarioDrive
    master: RecordingMaster
    scenario: Scenario
    main_resources: list


def _run_customer(
    monkeypatch,
    scenario: Scenario,
    *,
    workers: int,
    dry_run: bool = False,
    validate: bool = False,
    flow: str = "dual",
    with_factory: bool = True,
    processed_keys: set[str] | None = None,
    cb: RecordingCashbook | None = None,
) -> Run:
    config = AppConfig(
        master=MasterConfig(spreadsheet_id="sample-master"),
        template=TemplateConfig(),
        drive=DriveConfig(),
        sheets=SheetsConfig(),
        ocr=OcrConfig(),
        ai=AiConfig(flow=flow, second_reader_model="gemini-3.8-flash"),
        dry_run=dry_run,
        runtime=RuntimeConfig(run_mode="validate") if validate else RuntimeConfig(),
        read_workers=workers,
    )
    drive = ScenarioDrive(scenario, main=True, files=scenario.files)
    master = RecordingMaster()
    main_ocr = ScenarioOcr(scenario, main=True)
    main_ai = ScenarioAi(scenario, main=True)
    main_second = ScenarioSecond(scenario, main=True)
    manager = ProcessingManager(
        config=config,
        drive=drive,
        master=master,
        ocr=main_ocr,
        ai=main_ai,
        corrector=_corrector(),
        second_ai=main_second,
        read_resources_factory=_make_factory(scenario) if with_factory else None,
    )
    cashbook = cb if cb is not None else RecordingCashbook(processed_keys)
    monkeypatch.setattr(manager_module, "CashbookClient", lambda **kwargs: cashbook)

    result = manager._process_customer(_customer())
    return Run(
        result=result,
        cb=cashbook,
        drive=drive,
        master=master,
        scenario=scenario,
        main_resources=[drive, main_ocr, main_ai, main_second],
    )


# ── T5: 並行と直列で書き込みが同じ（P2・P4） ─────────────────


def _t5_setup() -> tuple[list[DriveFile], dict[str, Script]]:
    files = [
        _file("t5-auto", "auto.jpg"),
        _file("t5-review", "review.jpg"),
        _file("t5-second", "second.jpg"),
        _file("t5-dlfail", "dlfail.jpg"),
        _file("t5-marked", "marked.jpg"),
        _file("t5-word", "word.doc", "application/msword"),
        _file("t5-dup-1", "dup-1.jpg"),
        _file("t5-dup-2", "dup-2.jpg"),
        _file("t5-ocrfail", "ocrfail.jpg"),
        _file("t5-imageempty", "image-empty.jpg"),
        _file("t5-bothempty", "both-empty.jpg"),
        _file("t5-reread", "reread.jpg"),
    ]
    auto = _item("2031-02-01", 1200)
    scripts = {
        "t5-auto": Script(image_items=[auto], text_items=[auto]),
        "t5-review": Script(
            image_items=[_item("2031-02-02", 900)],
            text_items=[_item("2031-02-02", 1500)],
        ),
        "t5-second": Script(
            image_items=[_item("2031-02-03", 800)],
            text_items=[_item("2031-02-03", 1800)],
            second_items=[_item("2031-02-03", 800)],
        ),
        "t5-dlfail": Script(download_error=RuntimeError("見本のDL失敗")),
        "t5-marked": Script(image_items=[_item("2031-02-10", 100)]),
        "t5-word": Script(text_items=[_item("2031-02-04", 1000)]),
        "t5-dup-1": Script(
            image_items=[_item("2031-02-05", 700)],
            text_items=[_item("2031-02-05", 700)],
        ),
        "t5-dup-2": Script(
            image_items=[_item("2031-02-05", 700)],
            text_items=[_item("2031-02-05", 700)],
        ),
        "t5-ocrfail": Script(
            ocr_text="",
            ocr_error="ocr error",
            image_items=[_item("2031-02-06", 600)],
        ),
        "t5-imageempty": Script(image_items=[], text_items=[_item("2031-02-07", 400)]),
        "t5-bothempty": Script(),
        "t5-reread": Script(
            image_items=[_item("2031-02-08", 300), _item("2031-02-09", 200)],
            text_items=[_item("2031-02-08", 300), _item("2031-02-09", 200)],
        ),
    }
    # 番号が若いほど長く待たせて、読みの終わる順を逆にする（0.048 秒まで）。
    for index, file in enumerate(files):
        scripts[file.file_id].delay = 0.004 * (len(files) - index)
    return files, scripts


def _t5_run(monkeypatch, fixed_time, workers: int) -> tuple[Run, list, list, list]:
    files, scripts = _t5_setup()
    scenario = Scenario(files, scripts)

    def wrapped(file, resources, **kwargs):
        reading = _ORIGINAL_READ_FILE_DUAL(file, resources, **kwargs)
        with scenario.lock:
            scenario.read_finishes.append(file.file_id)
        return reading

    monkeypatch.setattr(manager_module, "read_file_dual", wrapped)
    processed = {"t5-marked:-1", "t5-reread:0"}
    run = _run_customer(
        monkeypatch,
        scenario,
        workers=workers,
        processed_keys=processed,
        cb=RecordingCashbook(processed),
    )
    return run, run.cb.calls, run.drive.writes(), list(run.master.calls)


class TestT5SameWritesInSerialAndParallel:
    """T5: 1・4・8 本で、cb・Drive の書き込み・マスターの呼び出しが完全に同じ。"""

    def test_the_recorded_writes_are_identical(self, monkeypatch, fixed_time):
        serial, serial_cb, serial_drive, serial_master = _t5_run(monkeypatch, fixed_time, 1)
        parallel4, cb4, drive4, master4 = _t5_run(monkeypatch, fixed_time, 4)
        parallel8, cb8, drive8, master8 = _t5_run(monkeypatch, fixed_time, 8)

        assert cb4 == serial_cb
        assert cb8 == serial_cb
        assert drive4 == serial_drive
        assert drive8 == serial_drive
        assert master4 == serial_master
        assert master8 == serial_master
        assert parallel4.result == serial.result
        assert parallel8.result == serial.result
        # 読みは本当にファイルの順と違う順で終わっている（比較が空でない。L7）。
        read_file_order = [
            file.file_id
            for file in serial.scenario.files
            if file.file_id in set(serial.scenario.read_finishes)
        ]
        assert serial.scenario.read_finishes == read_file_order
        assert parallel4.scenario.read_finishes != read_file_order
        assert parallel8.scenario.read_finishes != read_file_order
        assert sorted(parallel4.scenario.read_finishes) == sorted(read_file_order)
        assert sorted(parallel8.scenario.read_finishes) == sorted(read_file_order)
        # 読みの係は書き込みの口を呼んでいない（P3・L5）。
        assert parallel4.scenario.forbidden_writes == []
        assert parallel8.scenario.forbidden_writes == []
        # 台本どおりに、全部の種類の結果が出ている（比較が空で通らないように）
        assert serial.result.success > 0
        assert serial.result.manual_entry > 0
        assert serial.result.skipped > 0
        assert serial_drive
        assert serial_master
        assert len(serial_cb) > 10

    def test_the_duplicate_is_the_later_file_in_every_case(self, monkeypatch, fixed_time):
        for workers in (1, *WORKER_COUNTS):
            run, _, _, _ = _t5_run(monkeypatch, fixed_time, workers)
            records = [call for call in run.cb.calls if call[0] == "append_process_record"]
            duplicates = [call for call in records if call[4] == "duplicate"]
            assert [call[1] for call in duplicates] == ["t5-dup-2"]
            assert run.cb.files_written() == [
                "t5-auto",
                "t5-second",
                "t5-word",
                "t5-dup-1",
            ]


# ── T6: 重複の向き（P4） ────────────────────────────────


def _t6_setup() -> tuple[list[DriveFile], dict[str, Script]]:
    same = _item("2031-03-01", 700)
    files = [_file("t6-first", "first.jpg"), _file("t6-second", "second.jpg")]
    scripts = {
        "t6-first": Script(image_items=[same], text_items=[same]),
        "t6-second": Script(image_items=[same], text_items=[same]),
    }
    return files, scripts


class TestT6DuplicateDirection:
    @pytest.mark.parametrize("workers", WORKER_COUNTS)
    def test_the_later_file_is_the_duplicate_even_if_it_finishes_first(
        self, monkeypatch, fixed_time, workers
    ):
        files, scripts = _t6_setup()
        second_finished = threading.Event()

        def wait_for_the_second_reading() -> None:
            # 前のファイルの読みは、後ろのファイルの読みが終わるまで進まない（L6）。
            _wait_for(second_finished, "後ろのファイルの読み")

        def wrapped(file, resources, **kwargs):
            reading = _ORIGINAL_READ_FILE_DUAL(file, resources, **kwargs)
            with scenario.lock:
                scenario.read_finishes.append(file.file_id)
            if file.file_id == "t6-second":
                second_finished.set()
            return reading

        scripts["t6-first"].download_hook = wait_for_the_second_reading
        monkeypatch.setattr(manager_module, "read_file_dual", wrapped)
        scenario = Scenario(files, scripts)

        run = _run_customer(monkeypatch, scenario, workers=workers)

        # 後ろのファイルの読みが先に終わっている
        assert scenario.read_finishes == ["t6-second", "t6-first"]
        assert scenario.forbidden_writes == []
        records = [call for call in run.cb.calls if call[0] == "append_process_record"]
        assert [(call[1], call[4]) for call in records] == [("t6-second", "duplicate")]
        assert run.cb.files_written() == ["t6-first"]


# ── T7: スレッドごとの資源（P5） ──────────────────────────


class TestT7ResourcesPerThread:
    @pytest.mark.parametrize("workers", WORKER_COUNTS)
    def test_each_reading_thread_has_its_own_resources(self, monkeypatch, fixed_time, workers):
        barrier = threading.Barrier(2, timeout=WAIT_SECONDS)
        files = [_file(f"t7-{index}", f"t7-{index}.jpg") for index in range(8)]
        scripts = {
            file.file_id: Script(
                image_items=[_item(f"2031-04-{index + 1:02d}", 500)],
                text_items=[_item(f"2031-04-{index + 1:02d}", 500)],
                download_hook=lambda: _wait_at(barrier),
            )
            for index, file in enumerate(files)
        }
        scenario = Scenario(files, scripts)
        run = _run_customer(monkeypatch, scenario, workers=workers)

        factories = scenario.factory_calls
        assert factories
        assert len(factories) >= 2  # Barrier で 2 本以上のスレッドが実際に読みを進めた
        assert len(factories) <= workers
        thread_names = [entry[0] for entry in factories]
        assert len(set(thread_names)) == len(thread_names)
        assert all(name.startswith("read") for name in thread_names)

        # どの資源の実体もスレッドをまたいで共有しない
        for column in range(1, 5):
            ids = [entry[column] for entry in factories]
            assert len(set(ids)) == len(ids)

        # 読みの係は自分の実体だけを使い、主スレッドの実体には触れない
        reader_threads = {entry[2] for entry in scenario.reader_calls}
        assert reader_threads
        assert all(name.startswith("read") for name in reader_threads)
        reader_ids = {entry[3] for entry in scenario.reader_calls}
        main_ids = {id(resource) for resource in run.main_resources}
        assert reader_ids.isdisjoint(main_ids)
        assert all(entry[2] == "MainThread" for entry in scenario.main_calls)
        assert scenario.forbidden_writes == []

        # 主スレッドの Drive でダウンロードしていない（すべて読みの係）
        assert not any(
            name == "drive.download_file" and thread == "MainThread"
            for name, _file_id, thread in scenario.main_calls
        )
        assert run.result.success == 8


# ── T8: 同時に読む本数（P7） ────────────────────────────


class ExecutorStats:
    def __init__(self):
        self.lock = threading.Lock()
        self.live = 0
        self.max_live = 0
        self.running = 0
        self.max_running = 0
        self.cancelled = 0


def _recording_executor(stats: ExecutorStats):
    class RecordingExecutor(RealThreadPoolExecutor):
        def submit(self, fn, *args, **kwargs):
            def wrapped(*call_args, **call_kwargs):
                with stats.lock:
                    stats.running += 1
                    stats.max_running = max(stats.max_running, stats.running)
                try:
                    return fn(*call_args, **call_kwargs)
                finally:
                    with stats.lock:
                        stats.running -= 1

            future = super().submit(wrapped, *args, **kwargs)
            with stats.lock:
                stats.live += 1
                stats.max_live = max(stats.max_live, stats.live)
            original_result = future.result
            original_cancel = future.cancel

            def result(*result_args, **result_kwargs):
                try:
                    return original_result(*result_args, **result_kwargs)
                finally:
                    with stats.lock:
                        stats.live -= 1

            def cancel():
                cancelled = original_cancel()
                if cancelled:
                    with stats.lock:
                        stats.cancelled += 1
                return cancelled

            future.result = result
            future.cancel = cancel
            return future

    return RecordingExecutor


class TestT8WindowAndConcurrency:
    @pytest.mark.parametrize("workers", WORKER_COUNTS)
    def test_at_most_n_run_and_2n_wait(self, monkeypatch, fixed_time, workers):
        barrier = threading.Barrier(workers, timeout=10)
        files = [_file(f"t8-{index}", f"t8-{index}.jpg") for index in range(16)]
        scripts = {
            file.file_id: Script(
                image_items=[_item(f"2031-05-{index + 1:02d}", 300)],
                text_items=[_item(f"2031-05-{index + 1:02d}", 300)],
                download_hook=lambda: barrier.wait(timeout=10),
            )
            for index, file in enumerate(files)
        }
        stats = ExecutorStats()
        monkeypatch.setattr(manager_module, "ThreadPoolExecutor", _recording_executor(stats))

        run = _run_customer(monkeypatch, Scenario(files, scripts), workers=workers)

        assert run.result.success == 16
        assert stats.max_running <= workers
        assert stats.max_running == workers  # Barrier が揃ったので N 本は同時に走った
        assert stats.max_live <= workers * 2


# ── T9: 書きの例外（P7） ────────────────────────────────


class TestT9BookingException:
    @pytest.mark.parametrize("workers", WORKER_COUNTS)
    def test_the_same_exception_is_raised_and_no_read_thread_remains(
        self, monkeypatch, fixed_time, workers
    ):
        failed = threading.Event()
        files = [_file(f"t9-{index}", f"t9-{index}.jpg") for index in range(20)]

        def hook_for(index: int):
            return failed.wait if index >= 6 else None

        scripts = {}
        for index, file in enumerate(files):
            hook = hook_for(index)
            scripts[file.file_id] = Script(
                image_items=[_item(f"2031-06-{index + 1:02d}", 400)],
                text_items=[_item(f"2031-06-{index + 1:02d}", 400)],
                download_hook=(lambda hook=hook: hook(timeout=10)) if hook else None,
            )
        boom = RuntimeError("見本の書きの失敗")
        cb = RecordingCashbook()
        cb.fail_reserve_on = 5
        cb.fail_boom = boom
        cb.fail_event = failed
        stats = ExecutorStats()
        monkeypatch.setattr(manager_module, "ThreadPoolExecutor", _recording_executor(stats))

        with pytest.raises(RuntimeError) as error:
            _run_customer(monkeypatch, Scenario(files, scripts), workers=workers, cb=cb)

        assert error.value is boom
        assert cb.reserve_calls == 5
        assert len([call for call in cb.calls if call[0] == "write_cashbook_row"]) == 4
        # 未着手の読みは取り消され、始まっていない
        assert stats.cancelled >= 1
        assert [t.name for t in threading.enumerate() if t.name.startswith("read")] == []


# ── T10: 読みの係の例外（P7） ───────────────────────────


class TestT10ReadingException:
    @pytest.mark.parametrize("workers", WORKER_COUNTS)
    def test_the_same_exception_is_raised_at_that_files_position(
        self, monkeypatch, fixed_time, workers
    ):
        boom = RuntimeError("見本の読みの失敗")
        files = [_file(f"t10-{index}", f"t10-{index}.jpg") for index in range(6)]
        scripts = {
            file.file_id: Script(
                image_items=[_item(f"2031-07-{index + 1:02d}", 600)],
                text_items=[_item(f"2031-07-{index + 1:02d}", 600)],
            )
            for index, file in enumerate(files)
        }
        scripts["t10-2"].ocr_exception = boom

        with pytest.raises(RuntimeError) as error:
            _run_customer(monkeypatch, Scenario(files, scripts), workers=workers)

        assert error.value is boom
        assert [t.name for t in threading.enumerate() if t.name.startswith("read")] == []

    @pytest.mark.parametrize("workers", WORKER_COUNTS)
    def test_files_before_the_failure_are_booked(self, monkeypatch, fixed_time, workers):
        boom = RuntimeError("見本の読みの失敗")
        files = [_file(f"t10b-{index}", f"t10b-{index}.jpg") for index in range(6)]
        scripts = {
            file.file_id: Script(
                image_items=[_item(f"2031-07-{index + 11:02d}", 600)],
                text_items=[_item(f"2031-07-{index + 11:02d}", 600)],
            )
            for index, file in enumerate(files)
        }
        scripts["t10b-2"].ocr_exception = boom
        cb = RecordingCashbook()

        with pytest.raises(RuntimeError) as error:
            _run_customer(monkeypatch, Scenario(files, scripts), workers=workers, cb=cb)

        assert error.value is boom
        assert cb.files_written() == ["t10b-0", "t10b-1"]
        assert cb.reserve_calls == 2


# ── T11: 印と使えない MIME（P9） ────────────────────────


class TestT11MarksAndUnsupportedMime:
    @pytest.mark.parametrize("workers", WORKER_COUNTS)
    def test_marked_files_are_not_read_and_the_mime_fallback_keeps_the_order(
        self, monkeypatch, fixed_time, workers
    ):
        files = [
            _file("t11-a", "a.jpg"),
            _file("t11-marked", "marked.jpg"),
            _file("t11-word", "word.doc", "application/msword"),
            _file("t11-b", "b.jpg"),
        ]
        item_a = _item("2031-08-01", 450)
        item_word = _item("2031-08-02", 1000)
        item_b = _item("2031-08-03", 350)
        scripts = {
            "t11-a": Script(image_items=[item_a], text_items=[item_a]),
            "t11-marked": Script(image_items=[item_a], text_items=[item_a]),
            "t11-word": Script(text_items=[item_word]),
            "t11-b": Script(image_items=[item_b], text_items=[item_b]),
        }
        scenario = Scenario(files, scripts)

        run = _run_customer(
            monkeypatch,
            scenario,
            workers=workers,
            processed_keys={"t11-marked:-1"},
            cb=RecordingCashbook({"t11-marked:-1"}),
        )

        assert "t11-marked" not in [entry[0] for entry in scenario.downloads]
        assert run.cb.files_written() == ["t11-a", "t11-word", "t11-b"]
        # 使えない MIME は主スレッドの今の入口（text_first）で、その順番のときに
        assert any(
            name == "ocr.extract_text" and file_id == "t11-word" and thread == "MainThread"
            for name, file_id, thread in scenario.main_calls
        )
        assert any(
            name == "ai.extract_receipt_data" and file_id == "t11-word"
            for name, file_id, _thread in scenario.main_calls
        )


# ── T12: dry_run（P10） ────────────────────────────────


def _t12_setup() -> tuple[list[DriveFile], dict[str, Script]]:
    files = [
        _file("t12-auto", "auto.jpg"),
        _file("t12-review", "review.jpg"),
        _file("t12-dlfail", "dlfail.jpg"),
        _file("t12-marked", "marked.jpg"),
        _file("t12-bothempty", "both-empty.jpg"),
    ]
    auto = _item("2031-09-01", 1000)
    scripts = {
        "t12-auto": Script(image_items=[auto], text_items=[auto]),
        "t12-review": Script(
            image_items=[_item("2031-09-02", 900)],
            text_items=[_item("2031-09-02", 1500)],
        ),
        "t12-dlfail": Script(download_error=RuntimeError("見本のDL失敗")),
        "t12-marked": Script(),
        "t12-bothempty": Script(),
    }
    return files, scripts


class TestT12DryRun:
    @pytest.mark.parametrize("workers", WORKER_COUNTS)
    def test_nothing_is_written_and_the_counts_match_serial(self, monkeypatch, fixed_time, workers):
        files, scripts = _t12_setup()
        processed = {"t12-marked:-1"}
        serial = _run_customer(
            monkeypatch,
            Scenario(files, scripts),
            workers=1,
            dry_run=True,
            validate=True,
            processed_keys=processed,
            cb=RecordingCashbook(processed),
        )
        parallel = _run_customer(
            monkeypatch,
            Scenario(files, scripts),
            workers=workers,
            dry_run=True,
            validate=True,
            processed_keys=processed,
            cb=RecordingCashbook(processed),
        )

        assert parallel.cb.write_calls() == []
        assert parallel.drive.writes() == []
        assert parallel.master.calls == []
        assert parallel.result == serial.result


# ── T13: 並行の道に入らない条件（P1） ────────────────────


class TestT13NoParallelPath:
    @pytest.mark.parametrize(
        ("workers", "with_factory", "flow"),
        [
            (4, False, "dual"),
            (1, True, "dual"),
            (4, True, "text_first"),
        ],
    )
    def test_no_thread_pool_is_created(self, monkeypatch, fixed_time, workers, with_factory, flow):
        files = [_file("t13-a", "a.jpg")]
        item = _item("2031-10-01", 1000)
        scripts = {"t13-a": Script(image_items=[item], text_items=[item])}
        executor = MagicMock()
        monkeypatch.setattr(manager_module, "ThreadPoolExecutor", executor)

        run = _run_customer(
            monkeypatch,
            Scenario(files, scripts),
            workers=workers,
            with_factory=with_factory,
            flow=flow,
        )

        executor.assert_not_called()
        assert run.result.success == 1


# ── §4.3: main の工場は呼ぶたびに新しい実体を作る（P5） ─────────


MAIN_ENV = (
    "RUN_MODE",
    "TARGET_SCOPE",
    "TARGET_ROW",
    "MASTER_SPREADSHEET_ID",
    "AI_MODEL",
    "AI_FLOW",
    "AI_SECOND_READER",
    "GEMINI_API_KEY",
)


def test_main_passes_a_factory_that_makes_new_instances(monkeypatch):
    for name in MAIN_ENV:
        monkeypatch.delenv(name, raising=False)
    for name in list(os.environ):
        if name.startswith("COMPARE_"):
            monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("RUN_MODE", "prod")
    monkeypatch.setenv("MASTER_SPREADSHEET_ID", "sample-master")
    monkeypatch.setenv("AI_FLOW", "dual")
    monkeypatch.setenv("GEMINI_API_KEY", "fake-key-sample")

    drives: list = []
    ocrs: list = []
    readers: list = []

    def drive_factory(config, credentials_path):
        instance = MagicMock()
        drives.append(instance)
        return instance

    def ocr_factory(config):
        instance = MagicMock()
        ocrs.append(instance)
        return instance

    def ai_factory(config, api_key=None):
        instance = MagicMock()
        readers.append(instance)
        return instance

    managers = MagicMock()
    managers.return_value.run.return_value = {}
    monkeypatch.setattr(main_module, "DriveClient", drive_factory)
    monkeypatch.setattr(main_module, "create_ocr_engine", ocr_factory)
    monkeypatch.setattr(main_module, "create_ai_extractor", ai_factory)
    monkeypatch.setattr(main_module, "MasterSheetClient", lambda config, cp: MagicMock())
    monkeypatch.setattr(main_module, "ProcessingManager", managers)
    monkeypatch.setattr(main_module, "RuleCorrector", MagicMock())
    monkeypatch.setattr(main_module, "setup_logger", MagicMock(return_value=MagicMock()))
    monkeypatch.setattr(main_module, "run_compare", MagicMock(return_value=0))

    assert main_module.main() == 0

    # 主スレッド用は今までどおりの順で 1 回ずつ（Drive・OCR・主の読み手・もう 1 人）
    assert len(drives) == 1
    assert len(ocrs) == 1
    assert len(readers) == 2
    main_instances = [drives[0], ocrs[0], readers[0], readers[1]]

    factory = managers.call_args.kwargs["read_resources_factory"]
    first = factory()
    second = factory()

    assert [first.drive, first.ocr, first.ai, first.second_ai] == [
        drives[1],
        ocrs[1],
        readers[2],
        readers[3],
    ]
    assert [second.drive, second.ocr, second.ai, second.second_ai] == [
        drives[2],
        ocrs[2],
        readers[4],
        readers[5],
    ]
    made = [
        first.drive,
        first.ocr,
        first.ai,
        first.second_ai,
        second.drive,
        second.ocr,
        second.ai,
        second.second_ai,
    ]
    assert len({id(instance) for instance in made}) == len(made)
    assert {id(instance) for instance in made}.isdisjoint(
        {id(instance) for instance in main_instances}
    )
